// Shadow DOM isolation helper for Crunchyroll+ custom floating/overlay UI.
// Native Crunchyroll menu rows stay in host DOM; only Crunchyroll+'s own
// overlays (subtitles, toast notice, dropzone, launcher, sync/fansub popover)
// are mounted inside open Shadow Roots with encapsulated styles.
(function () {
  if (window.CRPlusShadowUI) return;

  const SUBTITLE_OVERLAY_STYLES = `
:host {
  all: initial;
  position: absolute;
  inset: 0;
  z-index: 2147483640;
  pointer-events: none;
  display: block;
}

#crplus-subtitle-overlay,
#crplus-subtitle-top {
  --crplus-font-size: 22px;
  --crplus-bg-opacity: 0.72;
  position: absolute;
  left: 5%;
  right: 5%;
  z-index: 2;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  text-align: center;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}

#crplus-subtitle-overlay {
  bottom: 11%;
}

#crplus-subtitle-top {
  top: 8%;
}

.crplus-sub-line {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  background: rgba(12, 13, 18, var(--crplus-bg-opacity));
  padding: 5px 14px;
  border-radius: 6px;
  max-width: 90%;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.55);
}

.crplus-sub-es {
  color: #ffffff;
  font-size: var(--crplus-font-size);
  font-weight: 600;
  line-height: 1.32;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.95);
}

.crplus-sub-es.crplus-italic {
  font-style: italic;
}

.crplus-sub-orig {
  color: #d8dce6;
  font-size: calc(var(--crplus-font-size) * 0.74);
  font-weight: 400;
  line-height: 1.25;
  margin-top: 3px;
}
`;

  const PLAYER_OVERLAY_STYLES = `
:host {
  all: initial;
  position: absolute;
  inset: 0;
  z-index: 2147483645;
  pointer-events: none;
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color: #f3f4f6;
  font-size: 12px;
  line-height: 1.4;
}

*, *::before, *::after {
  box-sizing: border-box;
}

button, input {
  font-family: inherit;
}

p {
  margin: 0;
}

.crplus-tabular {
  font-variant-numeric: tabular-nums;
}

/* Drag & Drop zone */
#crplus-dropzone {
  position: absolute;
  inset: 16px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed #f47521;
  border-radius: 12px;
  background: rgba(16, 18, 24, 0.9);
  color: #ffffff;
  font-size: 16px;
  font-weight: 600;
  pointer-events: none;
}

#crplus-dropzone[hidden] {
  display: none !important;
}

/* Fallback floating launcher (legacy Vilos iframe without native controls stack) */
#crplus-launcher[hidden] {
  display: none !important;
}

#crplus-launcher:not(.crplus-in-stack) {
  position: absolute;
  bottom: 66px;
  right: 18px;
  z-index: 10;
  padding: 6px 11px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(20, 21, 25, 0.88);
  color: #f3f4f6;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  pointer-events: auto;
  opacity: 0;
  transition: opacity 0.16s ease, background 0.14s ease;
}

#crplus-launcher:not(.crplus-in-stack).crplus-visible,
#crplus-launcher:not(.crplus-in-stack):hover,
#crplus-launcher:not(.crplus-in-stack):focus-visible {
  opacity: 1;
}

#crplus-launcher:not(.crplus-in-stack).active {
  background: #f47521;
  border-color: #f47521;
  color: #141519;
}

/* Subtle Non-Intrusive Notice (bottom-left, auto-dismisses) */
#crplus-notice {
  position: absolute;
  bottom: 66px;
  left: 18px;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-radius: 7px;
  background: rgba(20, 21, 25, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #f3f4f6;
  font-size: 12px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}

#crplus-notice.show {
  opacity: 1;
  pointer-events: auto;
}

.crplus-notice-btn {
  background: rgba(255, 148, 77, 0.16);
  color: #ff944d;
  border: 1px solid rgba(255, 148, 77, 0.45);
  border-radius: 5px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.crplus-notice-btn:hover {
  background: #f47521;
  color: #141519;
}

/* Single Progressive Menu Popover (Sync HUD / Tap-Sync / Fansub Search) */
#crplus-menu {
  position: absolute;
  bottom: 106px;
  right: 18px;
  z-index: 20;
  width: 340px;
  max-width: calc(100% - 36px);
  max-height: calc(100% - 126px);
  overflow-y: auto;
  border-radius: 10px;
  background: #171920;
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.72);
  color: #f3f4f6;
  font-size: 12px;
  pointer-events: auto;
}

#crplus-menu[hidden] {
  display: none !important;
}

#crplus-menu:not([hidden]) {
  display: block !important;
}

.crplus-menu-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  background: #1f222c;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.crplus-menu-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.crplus-icon-btn {
  background: transparent;
  border: none;
  color: #e5e7eb;
  font-size: 14px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}

.crplus-icon-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}

.crplus-section {
  padding: 10px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.crplus-section[hidden] {
  display: none !important;
}

.crplus-section:last-child {
  border-bottom: none;
}

.crplus-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 600;
  color: #e5e7eb;
}

.crplus-mode-group {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}

.crplus-mode-btn {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #222530;
  color: #e5e7eb;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.crplus-mode-btn:hover {
  background: #2b2f3d;
}

.crplus-mode-btn.active {
  background: #f47521;
  border-color: #f47521;
  color: #141519;
}

.crplus-inline-check {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #d1d5db;
  cursor: pointer;
}

.crplus-inline-check[hidden] {
  display: none !important;
}

.crplus-inline-check input {
  accent-color: #f47521;
}

.crplus-link-btn {
  color: #ff944d;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}

.crplus-ep-context {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.crplus-ep-label {
  color: #d1d5db;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.crplus-subtle-btn {
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 5px;
  color: #d1d5db;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  cursor: pointer;
  flex-shrink: 0;
}

.crplus-subtle-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
}

.crplus-search-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.crplus-search-form[hidden] {
  display: none !important;
}

.crplus-search-form input {
  width: 100%;
  min-width: 0;
  background: #222530;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  color: #f9fafb;
  padding: 6px 8px;
  font-size: 12px;
}

.crplus-search-row {
  display: grid;
  grid-template-columns: 74px 78px minmax(0, 1fr);
  gap: 6px;
}

.crplus-num-field {
  display: flex;
  align-items: center;
  gap: 4px;
  background: #222530;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  padding: 0 7px;
  min-width: 0;
}

.crplus-num-field:focus-within {
  border-color: #f47521;
}

.crplus-num-field span {
  color: #9ca3af;
  font-size: 11px;
  font-weight: 600;
  user-select: none;
  flex-shrink: 0;
}

.crplus-num-field input {
  border: none;
  background: transparent;
  padding: 6px 0;
  width: 100%;
  min-width: 0;
  outline: none;
}

.crplus-empty-state {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 0 2px;
}

.crplus-empty-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.crplus-btn-primary {
  background: #f47521;
  color: #141519;
  border: none;
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.crplus-btn-primary:hover {
  background: #ff8737;
}

.crplus-btn-primary:disabled {
  opacity: 0.6;
  cursor: wait;
}

.crplus-results {
  max-height: 165px;
  overflow-y: auto;
}

.crplus-muted {
  color: #b7becb;
  line-height: 1.4;
}

.crplus-error {
  color: #fca5a5;
  line-height: 1.4;
}

.crplus-subdl-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.crplus-subdl-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #21242f;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.crplus-subdl-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.crplus-subdl-name {
  color: #f9fafb;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.crplus-subdl-meta {
  color: #b7becb;
  font-size: 11px;
}

.crplus-btn-use {
  background: rgba(255, 148, 77, 0.16);
  color: #ff944d;
  border: 1px solid rgba(255, 148, 77, 0.5);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  flex-shrink: 0;
}

.crplus-btn-use:hover {
  background: #f47521;
  color: #141519;
}

/* Accordion Sync Controls */
.crplus-accordion-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: transparent;
  border: none;
  color: #f3f4f6;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 0;
}

.crplus-sync-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 4px;
}

.crplus-sync-body[hidden] {
  display: none !important;
}

.crplus-sync-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.crplus-btn-secondary {
  background: #222530;
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #f3f4f6;
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.crplus-btn-secondary:hover {
  background: #2b2f3d;
}

.crplus-tapsync-box {
  padding: 8px;
  border-radius: 6px;
  background: #21242f;
  border: 1px solid rgba(255, 148, 77, 0.45);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.crplus-tapsync-box[hidden] {
  display: none !important;
}

.crplus-tapsync-line {
  color: #f9fafb;
  font-size: 12px;
  font-style: italic;
}

.crplus-sync-fine {
  display: grid;
  grid-template-columns: 1fr 1fr 1.2fr 1fr 1fr;
  gap: 4px;
}

.crplus-fine-btn,
.crplus-fine-readout {
  background: #222530;
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #f3f4f6;
  border-radius: 5px;
  padding: 5px 4px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
}

.crplus-fine-readout {
  color: #ff944d;
}

.crplus-fine-btn:hover,
.crplus-fine-readout:hover {
  background: #2b2f3d;
}

.crplus-tiny-hint {
  color: #b7becb;
  font-size: 11px;
}

.crplus-vote-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: #d1d5db;
  font-size: 11px;
}

.crplus-vote-row[hidden] {
  display: none !important;
}

#crplus-launcher:focus-visible,
#crplus-notice :focus-visible,
#crplus-menu :focus-visible {
  outline: 2px solid #ff944d;
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  #crplus-launcher,
  #crplus-notice {
    transition: none;
  }
}
`;

  function createShadowHost({ id, container, styles }) {
    let host = id ? document.getElementById(id) : null;
    if (!host) {
      host = document.createElement('div');
      if (id) host.id = id;
      host.className = 'crplus-shadow-host';
      host.dataset.crplusShadowHost = '1';
    }

    const shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
    let styleEl = shadowRoot.querySelector('style[data-crplus-shadow-style]');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.dataset.crplusShadowStyle = '1';
      shadowRoot.appendChild(styleEl);
    }
    if (styles && styleEl.textContent !== styles) {
      styleEl.textContent = styles;
    }

    const mount = (targetContainer) => {
      if (!targetContainer) return;
      if (getComputedStyle(targetContainer).position === 'static') {
        targetContainer.style.position = 'relative';
      }
      if (host.parentElement !== targetContainer) {
        targetContainer.appendChild(host);
      }
    };

    if (container) mount(container);

    return { host, shadowRoot, mount };
  }

  function isTypingEvent(e) {
    const path = typeof e?.composedPath === 'function' ? e.composedPath() : [];
    const target = path[0] || e?.target;
    const tag = (target?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
  }

  window.CRPlusShadowUI = {
    SUBTITLE_OVERLAY_STYLES,
    PLAYER_OVERLAY_STYLES,
    createShadowHost,
    isTypingEvent
  };
})();
