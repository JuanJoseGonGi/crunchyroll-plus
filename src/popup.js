// Popup controller
const { t, applyDom } = window.CRPlusI18n;

const tabs = document.querySelectorAll('.tab');
const panels = document.querySelectorAll('.panel');
const saveStatusEl = document.getElementById('saveStatus');

let currentSettings = {};
let droppedAnime = {};
let confirmClearTimer = null;

tabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    tabs.forEach((el) => {
      el.classList.remove('active');
      el.setAttribute('aria-selected', 'false');
    });
    panels.forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
  });
});

async function init() {
  applyDom();
  const [settingsResp, droppedResp] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }),
    chrome.runtime.sendMessage({ type: 'GET_DROPPED_ANIME' })
  ]);

  if (settingsResp?.ok) {
    currentSettings = settingsResp.settings;
    bindSettingsToUI();
  }
  if (droppedResp?.ok) {
    droppedAnime = droppedResp.droppedAnime || {};
    const badge = document.getElementById('activeProfileBadge');
    if (badge && droppedResp.activeProfile?.name) {
      badge.textContent = droppedResp.activeProfile.name;
      badge.hidden = false;
    }
    renderDroppedList();
  }
}

function bindSettingsToUI() {
  const checkboxes = [
    'autoSyncWithOfficial',
    'autoLoadPreferredFansub',
    'autoTranslateWhenNoEs',
    'hideNativeSubsWhenActive',
    'dualSubtitles',
    'showFilterBar',
    'showRatingBadges',
    'hideDroppedInCatalog',
    'syncDeleteWithCrunchyroll'
  ];

  for (const id of checkboxes) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.checked = Boolean(currentSettings[id]);
    el.addEventListener('change', () => savePartial({ [id]: el.checked }));
  }

  for (const fieldId of [
    'subdlApiKey',
    'openSubtitlesApiKey',
    'communityApiUrl',
    'subdivxBridgeUrl',
    'subdivxBridgeToken'
  ]) {
    const el = document.getElementById(fieldId);
    if (!el) continue;
    el.value = currentSettings[fieldId] || '';
    el.addEventListener('change', () => {
      const value = el.value.trim();
      if (fieldId === 'subdivxBridgeUrl') {
        ensureBridgePermission(value);
        refreshSubdivxStatus();
      }
      savePartial({ [fieldId]: value });
    });
  }

  refreshSubdivxStatus();

function subdivxLabel(key, fallback) {
  try {
    return chrome.i18n?.getMessage?.(key) || fallback;
  } catch {
    return fallback;
  }
}

// Subdivx needs no configuration: the work happens in the user's own browser.
// The status line exists so the panel is not silent about it.
async function refreshSubdivxStatus() {
  const el = document.getElementById('subdivxStatus');
  if (!el) return;
  if (String(currentSettings.subdivxBridgeUrl || '').trim()) {
    el.textContent = subdivxLabel('subdivxStatusBridge', 'Bridge propio configurado');
    return;
  }
  let open = false;
  try {
    open = (await chrome.tabs.query({ url: 'https://www.subdivx.com/*' })).length > 0;
  } catch {
    open = false;
  }
  el.textContent = open
    ? subdivxLabel('subdivxStatusReady', 'Listo')
    : subdivxLabel('subdivxStatusIdle', 'Sin configuración: se activa al buscar');
}

  const targetLangEl = document.getElementById('targetLanguage');
  if (targetLangEl) {
    targetLangEl.value = currentSettings.targetLanguage || 'es';
    targetLangEl.addEventListener('change', () => {
      savePartial({ targetLanguage: targetLangEl.value });
    });
  }

  const engineEl = document.getElementById('translatorEngine');
  const deeplGroup = document.getElementById('deeplKeyGroup');
  const deeplKeyEl = document.getElementById('deeplApiKey');

  engineEl.value = currentSettings.translatorEngine || 'google';
  deeplKeyEl.value = currentSettings.deeplApiKey || '';
  deeplGroup.hidden = engineEl.value !== 'deepl';

  engineEl.addEventListener('change', () => {
    deeplGroup.hidden = engineEl.value !== 'deepl';
    savePartial({ translatorEngine: engineEl.value });
  });

  deeplKeyEl.addEventListener('change', () => {
    savePartial({ deeplApiKey: deeplKeyEl.value.trim() });
  });

  const fontSizeEl = document.getElementById('subtitleFontSize');
  const fontSizeVal = document.getElementById('fontSizeVal');
  fontSizeEl.value = currentSettings.subtitleFontSize || 22;
  fontSizeVal.textContent = `${fontSizeEl.value}px`;
  fontSizeEl.addEventListener('input', () => {
    fontSizeVal.textContent = `${fontSizeEl.value}px`;
    savePartial({ subtitleFontSize: Number(fontSizeEl.value) });
  });

  const bgOpEl = document.getElementById('subtitleBgOpacity');
  const bgOpVal = document.getElementById('bgOpacityVal');
  bgOpEl.value = currentSettings.subtitleBgOpacity ?? 0.72;
  bgOpVal.textContent = `${Math.round(Number(bgOpEl.value) * 100)}%`;
  bgOpEl.addEventListener('input', () => {
    bgOpVal.textContent = `${Math.round(Number(bgOpEl.value) * 100)}%`;
    savePartial({ subtitleBgOpacity: Number(bgOpEl.value) });
  });

  const minRatingEl = document.getElementById('defaultMinRating');
  const minRatingVal = document.getElementById('minRatingVal');
  minRatingEl.value = currentSettings.defaultMinRating || 0;
  minRatingVal.textContent = Number(minRatingEl.value).toFixed(1);
  minRatingEl.addEventListener('input', () => {
    minRatingVal.textContent = Number(minRatingEl.value).toFixed(1);
    savePartial({ defaultMinRating: Number(minRatingEl.value) });
  });
}

async function ensureBridgePermission(rawUrl) {
  if (!rawUrl || !chrome.permissions?.request) return;
  try {
    const url = new URL(rawUrl);
    // Chrome match patterns ignore ports; a pattern with :8787 is rejected.
    const origin = `${url.protocol}//${url.hostname}/*`;
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (!granted) await chrome.permissions.request({ origins: [origin] });
  } catch {
    // The background fetch will report a clear error if the origin stays denied.
  }
}

async function savePartial(partial) {
  currentSettings = { ...currentSettings, ...partial };
  const resp = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: partial });
  if (resp?.ok) {
    saveStatusEl.textContent = t('statusSaved');
    setTimeout(() => {
      saveStatusEl.textContent = '';
    }, 1200);
  } else {
    saveStatusEl.textContent = t('statusError');
  }
}

const droppedListEl = document.getElementById('droppedList');
const droppedEmptyEl = document.getElementById('droppedEmpty');
const droppedCountEl = document.getElementById('dropped-count');
const droppedSearchEl = document.getElementById('droppedSearch');
const clearAllBtn = document.getElementById('clearAllDropped');

droppedSearchEl.addEventListener('input', renderDroppedList);

clearAllBtn.addEventListener('click', async () => {
  if (Object.keys(droppedAnime).length === 0) return;

  if (!clearAllBtn.classList.contains('confirming')) {
    clearAllBtn.classList.add('confirming');
    clearAllBtn.textContent = t('btnConfirm');
    clearTimeout(confirmClearTimer);
    confirmClearTimer = setTimeout(() => {
      clearAllBtn.classList.remove('confirming');
      clearAllBtn.textContent = t('btnClear');
    }, 3500);
    return;
  }

  clearTimeout(confirmClearTimer);
  clearAllBtn.classList.remove('confirming');
  clearAllBtn.textContent = t('btnClear');
  await chrome.runtime.sendMessage({ type: 'CLEAR_DROPPED_ANIME' });
  droppedAnime = {};
  renderDroppedList();
  saveStatusEl.textContent = t('statusCleared');
});

function renderDroppedList() {
  const query = (droppedSearchEl.value || '').trim().toLowerCase();
  const entries = Object.values(droppedAnime).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

  droppedCountEl.textContent = String(entries.length);
  clearAllBtn.disabled = entries.length === 0;

  const filtered = query
    ? entries.filter((item) => (item.title || '').toLowerCase().includes(query))
    : entries;

  droppedListEl.innerHTML = '';
  droppedEmptyEl.hidden = entries.length > 0;

  for (const item of filtered) {
    const li = document.createElement('li');
    li.className = 'dropped-item';
    li.innerHTML = `
      <span class="dropped-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
      <button class="btn-restore" type="button">${escapeHtml(t('btnRestore'))}</button>
    `;
    li.querySelector('.btn-restore').addEventListener('click', async () => {
      const resp = await chrome.runtime.sendMessage({
        type: 'REMOVE_DROPPED_ANIME',
        key: item.key
      });
      if (resp?.ok) {
        droppedAnime = resp.droppedAnime || {};
        renderDroppedList();
      }
    });
    droppedListEl.appendChild(li);
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
