// Catalog rating filter, subtitle badges, and per-profile dismissed anime manager.
(function () {
  if (window.__CRPLUS_CATALOG_LOADED__) return;
  window.__CRPLUS_CATALOG_LOADED__ = true;

  const t = window.CRPlusI18n ? window.CRPlusI18n.t : (k) => k;

  let settings = {
    showFilterBar: true,
    showRatingBadges: true,
    hideDroppedInCatalog: true,
    defaultMinRating: 0,
    syncDeleteWithCrunchyroll: true
  };

  let droppedAnime = {};
  let droppedIdSet = new Set();
  let droppedNormSet = new Set();
  let activeProfile = { id: 'default', name: null };
  const catalogMetaById = new Map();
  const catalogMetaBySlug = new Map();
  const catalogMetaByTitle = new Map();
  const cardSlotMap = new WeakMap();

  function setDroppedAnime(next) {
    droppedAnime = next || {};
    droppedIdSet = new Set();
    droppedNormSet = new Set();
    for (const [key, entry] of Object.entries(droppedAnime)) {
      if (key) droppedIdSet.add(key);
      if (entry?.id) droppedIdSet.add(entry.id);
      if (entry?.title) droppedNormSet.add(normalizeTitle(entry.title));
    }
  }

  // Filter state (starts collapsed for Zero-UI)
  const filterState = {
    minRating: 0,
    onlySpanishSubs: false,
    hideDropped: true,
    sortBy: 'default', // 'default' | 'rating_desc' | 'rating_asc'
    collapsed: true
  };

  const processedCards = new WeakSet();
  const trackedCards = new Set();
  let filterBarEl = null;
  let toastEl = null;
  let toastTimer = null;
  let scanTimer = null;
  let filterRafId = null;
  let lastUrl = location.href;

  function scheduleApplyFilters() {
    if (filterRafId !== null) return;
    filterRafId = requestAnimationFrame(() => {
      filterRafId = null;
      applyFiltersToAllCards();
    });
  }

  // --- Init ---
  init();

  async function init() {
    const [settingsResp, droppedResp] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }),
      chrome.runtime.sendMessage({ type: 'GET_DROPPED_ANIME' })
    ]);

    if (settingsResp?.ok && settingsResp.settings) {
      settings = { ...settings, ...settingsResp.settings };
      filterState.minRating = Number(settings.defaultMinRating || 0);
      filterState.hideDropped = Boolean(settings.hideDroppedInCatalog);
    }
    if (droppedResp?.ok) {
      setDroppedAnime(droppedResp.droppedAnime || {});
      if (droppedResp.activeProfile) activeProfile = droppedResp.activeProfile;
    }

    if (settings.showFilterBar) {
      ensureFilterBar();
    }

    updateFilterBarVisibility();
    scheduleScan();
    startObservers();
  }

  // Listen to storage changes (e.g., user restored an anime from Popup or switched profile)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.activeProfile?.newValue) {
      activeProfile = changes.activeProfile.newValue;
      updateFilterBarProfileLabel();
    }
    if (changes.droppedAnimeByProfile?.newValue || changes.activeProfile?.newValue) {
      chrome.runtime.sendMessage({ type: 'GET_DROPPED_ANIME' }, (resp) => {
        if (resp?.ok) {
          setDroppedAnime(resp.droppedAnime || {});
          scheduleApplyFilters();
        }
      });
    }
    if (changes.settings?.newValue) {
      settings = { ...settings, ...changes.settings.newValue };
      filterState.hideDropped = Boolean(settings.hideDroppedInCatalog);
      if (settings.showFilterBar) {
        ensureFilterBar();
      } else if (filterBarEl) {
        filterBarEl.remove();
        filterBarEl = null;
      }
      updateFilterBarVisibility();
      applyFiltersToAllCards();
    }
  });

  // Listen to MAIN-world hook for Crunchyroll API metadata & delete results
  const pendingDeletes = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CRPLUS_HOOK') return;

    if (event.data.type === 'CATALOG_META' && Array.isArray(event.data.payload?.items)) {
      for (const item of event.data.payload.items) {
        if (item.id) catalogMetaById.set(item.id, item);
        if (item.seriesId) catalogMetaById.set(item.seriesId, item);
        if (item.slugTitle) catalogMetaBySlug.set(item.slugTitle.toLowerCase(), item);
        if (item.title) catalogMetaByTitle.set(normalizeTitle(item.title), item);
      }
      refreshMetadataOnTrackedCards();
      applyFiltersToAllCards();
    } else if (event.data.type === 'PROFILE_ACTIVE' && event.data.payload) {
      const profile = event.data.payload;
      if (profile.id && (profile.id !== activeProfile.id || profile.name !== activeProfile.name)) {
        activeProfile = {
          id: profile.id,
          name: profile.name || activeProfile.name || null
        };
        chrome.runtime.sendMessage({ type: 'SET_ACTIVE_PROFILE', profile: activeProfile }, (resp) => {
          if (resp?.ok) {
            setDroppedAnime(resp.droppedAnime || {});
            updateFilterBarProfileLabel();
            scheduleApplyFilters();
          }
        });
      }
    } else if (event.data.type === 'DELETE_WATCH_HISTORY_RESULT') {
      const { requestId, ok } = event.data.payload || {};
      const info = pendingDeletes.get(requestId);
      if (info) {
        pendingDeletes.delete(requestId);
        const msg = ok
          ? t('toastHiddenDeleted', info.title)
          : t('toastHiddenDeleteFailed', info.title);
        showToast(msg, info.onUndo);
      }
    }
  });

  function startObservers() {
    const onUrlChange = () => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        for (const card of trackedCards) {
          if (!document.contains(card)) trackedCards.delete(card);
        }
        updateFilterBarVisibility();
      }
    };
    window.addEventListener('popstate', onUrlChange);
    const observer = new MutationObserver(() => {
      onUrlChange();
      scheduleScan();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanForCards();
      applyFiltersToAllCards();
    }, 250);
  }

  // --- Card Discovery ---

  // Match root cards across /discover, /videos, /search, /history & Continue Watching.
  // BEM sub-elements (__body, __title, __poster) are filtered out in scanForCards().
  const CARD_SELECTORS = [
    '[data-t="browse-card"]',
    '[data-t="watch-history-card"]',
    '[data-t="continue-watching-card"]',
    '[data-t="playable-card"]',
    '[class*="browse-card"]',
    '[class*="playable-card"]',
    '[class*="history-card"]',
    'article'
  ].join(',');

  const BEM_SUBELEMENT_RE = /(?:browse-card|playable-card|history-card)__/i;

  function findSlotContainer(card) {
    // Walk up at most 2 wrapper levels if the wrapper only holds this single card
    // and sits directly inside a flex/grid container (e.g. .carousel-scroller__card)
    let target = card;
    for (let depth = 0; depth < 2; depth++) {
      const parent = target.parentElement;
      if (!parent || parent === document.body) break;
      const grandParent = parent.parentElement;
      if (!grandParent) break;

      const isExplicitSlot =
        /(carousel.*card|grid-item|card-wrapper|slide)/i.test(parent.className || '') ||
        parent.tagName === 'LI';

      const singleChildWrapper = parent.children.length === 1;
      const grandStyle = getComputedStyle(grandParent);
      const grandIsLayout =
        grandStyle.display.includes('flex') || grandStyle.display.includes('grid');

      if ((isExplicitSlot || singleChildWrapper) && grandIsLayout) {
        target = parent;
      } else {
        break;
      }
    }
    return target;
  }

  function isProfilePickerVisible() {
    // 1. Explicit non-catalog routes (profile selector, login, account)
    if (/\/(profiles?|login|welcome|account|register)(\/|$)/i.test(location.pathname)) {
      return true;
    }

    // 2. Full-screen profile picker overlay ("Who's going on an adventure?" / "¿Quién se va de aventura?")
    const pickerEl = document.querySelector(
      '[data-t*="profile-selection"], [data-t*="select-profile"], [data-t*="manage-profiles"], [class*="profile-selection"], [class*="multiprofile-select"]'
    );
    if (pickerEl && pickerEl.offsetParent !== null) {
      return true;
    }

    // 3. Text heuristic fallback (EN/ES) for Crunchyroll's profile picker screen
    const headings = document.querySelectorAll('h1, h2');
    for (const h of headings) {
      if (h.offsetParent === null) continue;
      const txt = (h.textContent || '').trim();
      if (/who'?s going on an adventure|qui[eé]n se va de aventura|choose your profile|elige tu perfil/i.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function updateFilterBarVisibility() {
    if (!filterBarEl) return;
    const isWatchPage = /\/watch\//.test(location.pathname);
    const onProfilePicker = isProfilePickerVisible();
    // Stay hidden until we are NOT on profile/watch screens AND real visible cards exist
    const hasVisibleCards = trackedCards.size > 0;
    const shouldShow = !isWatchPage && !onProfilePicker && hasVisibleCards;
    filterBarEl.classList.toggle('crplus-ready', shouldShow);
  }

  function updateFilterBarProfileLabel() {
    // Profile name is shown in the popup header; keep the catalog pill compact
  }

  function scanForCards() {
    // Report current episode metadata when on a /watch/ page so the player iframe knows the anime & episode
    const isWatchPage = /\/watch\//.test(location.pathname);
    if (isWatchPage) {
      reportCurrentEpisodeMetadata();
    }

    const onProfilePicker = isProfilePickerVisible();
    if (onProfilePicker) {
      updateFilterBarVisibility();
      return;
    }

    // Skip mini episode cards ("Next Episode") on watch pages
    if (isWatchPage) {
      updateFilterBarVisibility();
      return;
    }

    const candidates = document.querySelectorAll(CARD_SELECTORS);
    for (const card of candidates) {
      if (processedCards.has(card)) continue;
      // Skip BEM sub-elements (e.g. browse-card__body, playable-card__title)
      if (typeof card.className === 'string' && BEM_SUBELEMENT_RE.test(card.className)) {
        continue;
      }
      // Never decorate nested elements inside an already-processed card (or vice versa)
      if (card.closest('[data-crplus-card="1"]') || card.querySelector('[data-crplus-card="1"]')) {
        continue;
      }
      // Ignore hidden/offscreen background cards (e.g., behind modals)
      if (card.offsetParent === null) continue;
      // A real media card must contain a poster/thumbnail image
      if (!card.querySelector('img, figure')) continue;

      const info = extractCardInfo(card);
      if (!info) continue;

      card.dataset.crplusCard = '1';
      processedCards.add(card);
      trackedCards.add(card);
      decorateCard(card, info);
    }

    updateFilterBarVisibility();
  }

  function extractCardInfo(card) {
    const seriesLink = card.querySelector('a[href*="/series/"]');
    const watchLink = card.querySelector('a[href*="/watch/"]');
    const primaryLink = seriesLink || watchLink;
    if (!primaryLink) return null;

    // Avoid matching huge page containers that wrap multiple cards
    if (card.querySelectorAll('a[href*="/series/"], a[href*="/watch/"]').length > 6) return null;

    const seriesHref = seriesLink?.getAttribute('href') || '';
    const watchHref = watchLink?.getAttribute('href') || '';
    const primaryHref = primaryLink.getAttribute('href') || '';

    const seriesMatch = seriesHref.match(/\/series\/([A-Z0-9]+)/i);
    const watchMatch = watchHref.match(/\/watch\/([A-Z0-9]+)/i);
    const slugMatch = primaryHref.match(/\/(?:series|watch)\/[A-Z0-9]+\/([^/?#]+)/i);

    const seriesId = seriesMatch ? seriesMatch[1] : null;
    const episodeId = watchMatch ? watchMatch[1] : null;
    const slug = slugMatch ? slugMatch[1].toLowerCase() : null;

    // Prefer series title over episode title (crucial for Continue Watching cards)
    const seriesLinksWithText = Array.from(card.querySelectorAll('a[href*="/series/"]')).find(
      (a) => !a.closest('.crplus-badge-wrap') && (a.textContent || '').trim().length >= 2
    );

    const titleEl =
      card.querySelector('[data-t="show-title"]') ||
      card.querySelector('[class*="show-title"], [class*="series-title"]') ||
      seriesLinksWithText ||
      card.querySelector('[data-t="title"]') ||
      card.querySelector('h4, h3, h2') ||
      card.querySelector('a[title]') ||
      primaryLink;

    let title = (
      titleEl?.getAttribute('title') ||
      titleEl?.textContent ||
      primaryLink.getAttribute('aria-label') ||
      (slug ? slug.replace(/-/g, ' ') : '')
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!title || title.length < 2) return null;

    return {
      seriesId,
      episodeId,
      slug,
      title,
      normTitle: normalizeTitle(title),
      url: new URL(primaryHref, location.origin).href
    };
  }

  function lookupCatalogMeta(info) {
    return (
      (info.seriesId && catalogMetaById.get(info.seriesId)) ||
      (info.episodeId && catalogMetaById.get(info.episodeId)) ||
      (info.slug && catalogMetaBySlug.get(info.slug)) ||
      catalogMetaByTitle.get(info.normTitle) ||
      null
    );
  }

  async function decorateCard(card, info) {
    card.dataset.crplusTitle = info.title;
    card.dataset.crplusNorm = info.normTitle;
    if (info.seriesId) card.dataset.crplusSeriesId = info.seriesId;
    if (info.episodeId) card.dataset.crplusEpisodeId = info.episodeId;

    // Find best image/thumbnail container to anchor badges & dismiss button
    const thumbAnchor =
      card.querySelector('figure') ||
      card.querySelector('[class*="thumbnail"]') ||
      card.querySelector('img')?.parentElement ||
      card;

    if (getComputedStyle(thumbAnchor).position === 'static') {
      thumbAnchor.style.position = 'relative';
    }

    // Dismiss button
    if (!thumbAnchor.querySelector('.crplus-drop-btn')) {
      const dropBtn = document.createElement('button');
      dropBtn.type = 'button';
      dropBtn.className = 'crplus-drop-btn';
      dropBtn.setAttribute('aria-label', `${t('btnHideAnime')}: ${info.title}`);
      dropBtn.title = t('btnHideAnime');
      dropBtn.innerHTML = '✕';
      dropBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handleDropAnime(card, info);
      });
      thumbAnchor.appendChild(dropBtn);
    }

    // 2. Badge container (Rating + Sub ES)
    let badgeWrap = thumbAnchor.querySelector('.crplus-badge-wrap');
    if (!badgeWrap) {
      badgeWrap = document.createElement('div');
      badgeWrap.className = 'crplus-badge-wrap';
      thumbAnchor.appendChild(badgeWrap);
    }

    // Apply Crunchyroll API metadata if already available
    applyMetaToCard(card, info, badgeWrap);

    // 3. Fetch AniList community rating if enabled
    if (settings.showRatingBadges) {
      const resp = await chrome.runtime.sendMessage({
        type: 'GET_ANIME_RATING',
        title: info.title
      });
      if (resp?.ok && resp.rating?.score) {
        card.dataset.crplusScore = String(resp.rating.score);
        renderCardBadges(card, badgeWrap);
        scheduleApplyFilters();
      }
    }
  }

  function applyMetaToCard(card, info, badgeWrap) {
    const meta = lookupCatalogMeta(info);
    if (!meta) return;

    if (typeof meta.hasSpanishSubs === 'boolean') {
      card.dataset.crplusHasEs = meta.hasSpanishSubs ? '1' : '0';
    }
    if (meta.crRating && !card.dataset.crplusScore) {
      // Convert 5-star Crunchyroll score to 10-point scale as fallback until AniList loads
      card.dataset.crplusCrScore = String((meta.crRating * 2).toFixed(1));
    }
    renderCardBadges(card, badgeWrap || card.querySelector('.crplus-badge-wrap'));
  }

  function refreshMetadataOnTrackedCards() {
    for (const card of trackedCards) {
      if (!document.contains(card)) continue;
      const info = {
        seriesId: card.dataset.crplusSeriesId || null,
        episodeId: card.dataset.crplusEpisodeId || null,
        normTitle: card.dataset.crplusNorm || '',
        slug: null
      };
      applyMetaToCard(card, info, card.querySelector('.crplus-badge-wrap'));
    }
  }

  function renderCardBadges(card, badgeWrap) {
    if (!badgeWrap) return;
    const score = Number(card.dataset.crplusScore || card.dataset.crplusCrScore || 0);
    const hasEs = card.dataset.crplusHasEs;

    const parts = [];
    if (settings.showRatingBadges && score > 0) {
      const tier = score >= 8.0 ? 'high' : score >= 7.0 ? 'mid' : 'low';
      const sourceLabel = card.dataset.crplusScore ? 'AniList' : 'CR';
      parts.push(
        `<span class="crplus-badge crplus-score-${tier}" title="Rating (${sourceLabel})">★ ${score.toFixed(
          1
        )}</span>`
      );
    }
    if (hasEs === '1') {
      parts.push(`<span class="crplus-badge crplus-sub-es">${escapeHtml(t('badgeHasSub'))}</span>`);
    } else if (hasEs === '0') {
      parts.push(`<span class="crplus-badge crplus-sub-no-es">${escapeHtml(t('badgeNoSub'))}</span>`);
    }

    badgeWrap.innerHTML = parts.join('');
  }

  // --- Drop / Hide / Watch History Deletion ---

  async function handleDropAnime(card, info) {
    const key = info.seriesId || info.normTitle;
    const item = {
      id: info.seriesId || null,
      episodeId: info.episodeId || null,
      title: info.title,
      url: info.url
    };

    const resp = await chrome.runtime.sendMessage({
      type: 'ADD_DROPPED_ANIME',
      item
    });
    if (resp?.ok && resp.droppedAnime) {
      setDroppedAnime(resp.droppedAnime);
    }

    applyFiltersToAllCards();

    const onUndo = async () => {
      const undoResp = await chrome.runtime.sendMessage({
        type: 'REMOVE_DROPPED_ANIME',
        key
      });
      if (undoResp?.ok && undoResp.droppedAnime) {
        setDroppedAnime(undoResp.droppedAnime);
        applyFiltersToAllCards();
      }
    };

    // Optionally try to delete from Crunchyroll's own watch history and report real outcome
    const contentIdToDelete = info.episodeId || info.seriesId;
    if (settings.syncDeleteWithCrunchyroll && contentIdToDelete) {
      const requestId = `del_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      pendingDeletes.set(requestId, { title: info.title, onUndo });
      showToast(t('toastHiddenDeleting', info.title), onUndo);
      window.postMessage(
        {
          source: 'CRPLUS_CS',
          type: 'DELETE_WATCH_HISTORY',
          contentId: contentIdToDelete,
          requestId
        },
        window.location.origin
      );
    } else {
      showToast(t('toastHiddenLocal', info.title), onUndo);
    }
  }

  function isCardDropped(card) {
    const sid = card.dataset.crplusSeriesId;
    const norm = card.dataset.crplusNorm;
    if (sid && droppedIdSet.has(sid)) return true;
    if (norm && (droppedIdSet.has(norm) || droppedNormSet.has(norm))) return true;
    return false;
  }

  function getCachedSlotContainer(card) {
    let slot = cardSlotMap.get(card);
    if (!slot || !document.contains(slot)) {
      slot = findSlotContainer(card);
      cardSlotMap.set(card, slot);
    }
    return slot;
  }

  // --- Filtering & Sorting ---

  function applyFiltersToAllCards() {
    let total = 0;
    let visible = 0;
    const sortBy = filterState.sortBy;
    const minRating = filterState.minRating;
    const onlyEs = filterState.onlySpanishSubs;
    const hideDropped = filterState.hideDropped;

    for (const card of trackedCards) {
      if (!card.isConnected) {
        trackedCards.delete(card);
        continue;
      }
      total++;

      const dropped = hideDropped && isCardDropped(card);
      const score = Number(card.dataset.crplusScore || card.dataset.crplusCrScore || 0);
      const hasEs = card.dataset.crplusHasEs;

      const hide =
        dropped ||
        (minRating > 0 && score > 0 && score < minRating) ||
        (onlyEs && hasEs === '0');

      const slotTarget = getCachedSlotContainer(card);
      slotTarget.classList.toggle('crplus-card-hidden', hide);

      // Safe React-friendly sorting via CSS order on the cached slot container
      const nextOrder =
        sortBy === 'rating_desc'
          ? score > 0 ? String(-Math.round(score * 100)) : '9999'
          : sortBy === 'rating_asc'
            ? score > 0 ? String(Math.round(score * 100)) : '9999'
            : '';
      if (slotTarget.style.order !== nextOrder) {
        slotTarget.style.order = nextOrder;
      }

      if (!hide) visible++;
    }

    updateFilterCounter(visible, total);
  }

  // --- Floating Filter Pill & Panel UI ---

  function ensureFilterBar() {
    if (filterBarEl && document.contains(filterBarEl)) return;

    filterBarEl = document.createElement('div');
    filterBarEl.id = 'crplus-filter-bar';
    filterBarEl.classList.toggle('collapsed', filterState.collapsed);
    filterBarEl.innerHTML = `
      <button type="button" id="crplus-fb-pill" class="crplus-fb-pill" aria-expanded="${!filterState.collapsed}" aria-controls="crplus-fb-panel">
        <span id="crplus-fb-summary" class="crplus-fb-summary">${escapeHtml(t('filtersTitle'))}</span>
        <span class="crplus-fb-chevron" aria-hidden="true">▴</span>
      </button>
      <div id="crplus-fb-panel" class="crplus-fb-panel" role="dialog" aria-label="${escapeHtml(t('filtersTitle'))}" ${filterState.collapsed ? 'hidden' : ''}>
        <div class="crplus-fb-header">
          <strong>${escapeHtml(t('filtersTitle'))}</strong>
          <div class="crplus-fb-actions">
            <button type="button" id="crplus-fb-reset" class="crplus-fb-reset" hidden>${escapeHtml(t('filtersReset'))}</button>
            <button type="button" id="crplus-fb-close" class="crplus-fb-icon-btn" aria-label="Close">✕</button>
          </div>
        </div>
        <div class="crplus-fb-body">
          <label class="crplus-fb-field">
            <span>${escapeHtml(t('filtersMinRating'))}: <strong id="crplus-fb-rating-val">${filterState.minRating.toFixed(1)}</strong> ★</span>
            <input id="crplus-fb-rating" type="range" min="0" max="9.5" step="0.5" value="${filterState.minRating}" />
          </label>
          <label class="crplus-fb-field">
            <span>${escapeHtml(t('filtersSort'))}</span>
            <select id="crplus-fb-sort">
              <option value="default">${escapeHtml(t('sortDefault'))}</option>
              <option value="rating_desc">${escapeHtml(t('sortRatingDesc'))}</option>
              <option value="rating_asc">${escapeHtml(t('sortRatingAsc'))}</option>
            </select>
          </label>
          <label class="crplus-fb-check">
            <input id="crplus-fb-es" type="checkbox" />
            <span>${escapeHtml(t('filtersOnlyTargetSub'))}</span>
          </label>
          <label class="crplus-fb-check">
            <input id="crplus-fb-dropped" type="checkbox" ${filterState.hideDropped ? 'checked' : ''} />
            <span>${escapeHtml(t('filtersHideDismissed'))}</span>
          </label>
        </div>
      </div>
    `;

    document.body.appendChild(filterBarEl);
    updateFilterBarVisibility();

    const pillBtn = filterBarEl.querySelector('#crplus-fb-pill');
    const panelEl = filterBarEl.querySelector('#crplus-fb-panel');
    const closeBtn = filterBarEl.querySelector('#crplus-fb-close');
    const resetBtn = filterBarEl.querySelector('#crplus-fb-reset');
    const ratingInput = filterBarEl.querySelector('#crplus-fb-rating');
    const ratingVal = filterBarEl.querySelector('#crplus-fb-rating-val');
    const sortSelect = filterBarEl.querySelector('#crplus-fb-sort');
    const esCheck = filterBarEl.querySelector('#crplus-fb-es');
    const droppedCheck = filterBarEl.querySelector('#crplus-fb-dropped');

    function setCollapsed(nextCollapsed, returnFocus = false) {
      filterState.collapsed = nextCollapsed;
      filterBarEl.classList.toggle('collapsed', nextCollapsed);
      panelEl.hidden = nextCollapsed;
      pillBtn.setAttribute('aria-expanded', String(!nextCollapsed));
      if (nextCollapsed && returnFocus) {
        pillBtn.focus();
      }
    }

    pillBtn.addEventListener('click', () => setCollapsed(!filterState.collapsed));
    closeBtn.addEventListener('click', () => setCollapsed(true, true));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !filterState.collapsed) {
        setCollapsed(true, true);
      }
    });

    resetBtn.addEventListener('click', () => {
      filterState.minRating = 0;
      filterState.sortBy = 'default';
      filterState.onlySpanishSubs = false;
      ratingInput.value = '0';
      ratingVal.textContent = '0.0';
      sortSelect.value = 'default';
      esCheck.checked = false;
      updateFilterSummary();
      applyFiltersToAllCards();
    });

    ratingInput.addEventListener('input', () => {
      filterState.minRating = Number(ratingInput.value);
      ratingVal.textContent = filterState.minRating.toFixed(1);
      updateFilterSummary();
      applyFiltersToAllCards();
    });

    sortSelect.addEventListener('change', () => {
      filterState.sortBy = sortSelect.value;
      updateFilterSummary();
      applyFiltersToAllCards();
    });

    esCheck.addEventListener('change', () => {
      filterState.onlySpanishSubs = esCheck.checked;
      updateFilterSummary();
      applyFiltersToAllCards();
    });

    droppedCheck.addEventListener('change', () => {
      filterState.hideDropped = droppedCheck.checked;
      applyFiltersToAllCards();
    });

    updateFilterSummary();
  }

  function updateFilterSummary() {
    if (!filterBarEl) return;
    const summaryEl = filterBarEl.querySelector('#crplus-fb-summary');
    const resetBtn = filterBarEl.querySelector('#crplus-fb-reset');
    const chips = [];
    if (filterState.minRating > 0) chips.push(`★ ${filterState.minRating.toFixed(1)}+`);
    if (filterState.onlySpanishSubs) chips.push(t('badgeHasSub'));
    if (filterState.sortBy === 'rating_desc') chips.push('↓ ★');
    if (filterState.sortBy === 'rating_asc') chips.push('↑ ★');

    const hasActive = chips.length > 0;
    if (summaryEl) {
      summaryEl.textContent = hasActive ? `${t('filtersTitle')} · ${chips.join(' · ')}` : t('filtersTitle');
    }
    if (resetBtn) {
      resetBtn.hidden = !hasActive;
    }
    filterBarEl.classList.toggle('has-active-filters', hasActive);
  }

  function updateFilterCounter() {
    updateFilterSummary();
  }

  // --- Toast Notification with Undo ---

  function showToast(message, onUndo) {
    if (!toastEl || !document.contains(toastEl)) {
      toastEl = document.createElement('div');
      toastEl.id = 'crplus-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }

    toastEl.innerHTML = `
      <span>${escapeHtml(message)}</span>
      <button type="button" class="crplus-toast-undo">${escapeHtml(t('btnUndo'))}</button>
    `;
    toastEl.classList.add('show');

    toastEl.querySelector('.crplus-toast-undo').addEventListener('click', () => {
      if (onUndo) onUndo();
      toastEl.classList.remove('show');
    });

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 4500);
  }

  let lastReportedEpisodeSig = '';

  function reportCurrentEpisodeMetadata() {
    const epIdMatch = location.pathname.match(/\/watch\/([A-Z0-9]+)/i);
    const episodeId = epIdMatch ? epIdMatch[1] : null;
    if (!episodeId) return;

    const seriesLink = document.querySelector('a[href*="/series/"]');
    const seriesTitle = (
      seriesLink?.textContent ||
      document.querySelector('[data-t="show-title"]')?.textContent ||
      document.title.split(' - ')[0] ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();

    const headingText = (
      document.querySelector('h1')?.textContent ||
      document.title ||
      ''
    ).replace(/\s+/g, ' ');

    const epMatch =
      headingText.match(/(?:E|Ep\.?|Episodio|Episode)\s*(\d+)/i) ||
      location.pathname.match(/episode-(\d+)/i);
    const seasonMatch = headingText.match(/(?:S|T|Temporada|Season)\s*(\d+)/i);

    const episode = epMatch ? Number(epMatch[1]) : null;
    const season = seasonMatch ? Number(seasonMatch[1]) : 1;
    const seriesKey = normalizeTitle(seriesTitle);

    const sig = `${episodeId}|${seriesTitle}|${season}|${episode}`;
    if (sig === lastReportedEpisodeSig || !seriesTitle) return;
    lastReportedEpisodeSig = sig;

    chrome.runtime.sendMessage({
      type: 'REPORT_CURRENT_EPISODE',
      episodeInfo: { episodeId, seriesTitle, seriesKey, season, episode }
    });
  }

  function normalizeTitle(title) {
    return (title || '')
      .toLowerCase()
      .replace(/\((dub|sub|spanish|español|season\s*\d+)\)/gi, '')
      .replace(/[^a-z0-9\u00c0-\u024f\s]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
})();
