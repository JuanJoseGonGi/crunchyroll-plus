// Crunchyroll+ MAIN-world Hook
// Passively observes Crunchyroll's own API responses to:
// 1. Discover subtitle tracks (.ass/.vtt) in the Vilos player.
// 2. Capture catalog metadata (available Spanish subtitles & CR ratings).
// 3. Allow deleting individual episodes from watch history upon user click.

(function () {
  if (window.__CRPLUS_HOOK_INSTALLED__) return;
  window.__CRPLUS_HOOK_INSTALLED__ = true;

  let authToken = null;
  let accountId = null;
  let activeProfileId = null;
  let activeProfileName = null;
  const knownProfiles = new Map(); // profile_id -> profile_name

  function postToContent(type, payload) {
    try {
      window.postMessage({ source: 'CRPLUS_HOOK', type, payload }, window.location.origin);
    } catch {
      // ignore
    }
  }

  function emitActiveProfile() {
    if (!activeProfileId && !activeProfileName) return;
    postToContent('PROFILE_ACTIVE', {
      id: activeProfileId || activeProfileName,
      name: activeProfileName || knownProfiles.get(activeProfileId) || null
    });
  }

  function decodeJwtProfileId(bearerToken) {
    try {
      const token = String(bearerToken).replace(/^Bearer\s+/i, '').trim();
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(atob(b64));
      return json.profile_id || json.profileId || null;
    } catch {
      return null;
    }
  }

  function extractAuthFromUrlAndHeaders(url, headers) {
    try {
      if (typeof url === 'string') {
        const accMatch = url.match(/\/content\/v2\/([a-f0-9-]{20,})\//i);
        if (accMatch && accMatch[1]) {
          accountId = accMatch[1];
        }
      }
      if (headers) {
        let auth = null;
        if (headers instanceof Headers) {
          auth = headers.get('Authorization') || headers.get('authorization');
        } else if (Array.isArray(headers)) {
          const found = headers.find(([k]) => String(k).toLowerCase() === 'authorization');
          if (found) auth = found[1];
        } else if (typeof headers === 'object') {
          auth = headers.Authorization || headers.authorization;
        }
        if (auth && String(auth).startsWith('Bearer ')) {
          authToken = String(auth);
          const pid = decodeJwtProfileId(authToken);
          if (pid && pid !== activeProfileId) {
            activeProfileId = pid;
            if (knownProfiles.has(pid)) {
              activeProfileName = knownProfiles.get(pid);
            }
            emitActiveProfile();
          }
        }
      }
    } catch {
      // ignore
    }
  }

  function inspectJsonPayload(url, data) {
    if (!data || typeof data !== 'object') return;

    // 1. Account ID & Active Profile from /accounts/v1/me*
    if (data.account_id && typeof data.account_id === 'string') {
      accountId = data.account_id;
    }
    if (Array.isArray(data.profiles)) {
      for (const p of data.profiles) {
        if (p?.profile_id && p?.profile_name) {
          knownProfiles.set(p.profile_id, p.profile_name);
        }
      }
      if (activeProfileId && knownProfiles.has(activeProfileId)) {
        activeProfileName = knownProfiles.get(activeProfileId);
        emitActiveProfile();
      }
    }
    if (data.profile_id && typeof data.profile_id === 'string') {
      activeProfileId = data.profile_id;
      if (data.profile_name) {
        activeProfileName = data.profile_name;
        knownProfiles.set(data.profile_id, data.profile_name);
      }
      emitActiveProfile();
    } else if (url.includes('/accounts/v1/me/profile') && (data.profile_name || data.username)) {
      activeProfileName = data.profile_name || data.username;
      emitActiveProfile();
    }

    // 2. Playback subtitles (/playback/v3/.../play or Vilos config)
    const subs = data.subtitles || data.captions || data?.data?.subtitles;
    if (subs && typeof subs === 'object' && Object.keys(subs).length > 0) {
      const tracks = {};
      for (const [locale, info] of Object.entries(subs)) {
        if (info && info.url) {
          tracks[locale] = {
            locale,
            url: info.url,
            format: info.format || (info.url.includes('.vtt') ? 'vtt' : 'ass')
          };
        }
      }
      if (Object.keys(tracks).length > 0) {
        postToContent('SUBTITLES_FOUND', {
          tracks,
          audioLocale: data.audioLocale || data.audio_locale || null,
          mediaId: data.assetId || data.mediaId || null
        });
      }
    }

    // 3. Series seasons metadata (/content/v2/cms/series/*/seasons)
    const seasonsMatch = String(url || '').match(/\/content\/v2\/cms\/series\/([^/?#]+)\/seasons(?:[/?#]|$)/i);
    if (seasonsMatch) {
      const seasons = extractSeasonsMeta(seasonsMatch[1], data);
      if (seasons.length > 0) {
        postToContent('SEASONS_META', {
          seriesId: seasonsMatch[1],
          seasons
        });
      }
    }

    // 4. Catalog / Browse / Search / History metadata
    if (
      url.includes('/content/v2/discover/') ||
      url.includes('/content/v2/cms/') ||
      url.includes('/watch-history')
    ) {
      const items = extractCatalogItems(data);
      if (items.length > 0) {
        postToContent('CATALOG_META', { items });
      }
    }
  }

  function extractSeasonsMeta(seriesId, data) {
    const rawSeasons = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.items)
        ? data.items
        : [];
    const out = [];
    for (const s of rawSeasons) {
      if (!s || typeof s !== 'object') continue;
      const seasonNumber =
        s.season_number != null && s.season_number !== '' && Number.isFinite(Number(s.season_number))
          ? Number(s.season_number)
          : null;
      const seasonSequenceNumber =
        s.season_sequence_number != null &&
        s.season_sequence_number !== '' &&
        Number.isFinite(Number(s.season_sequence_number))
          ? Number(s.season_sequence_number)
          : null;
      const id = s.id || null;
      if (!id && seasonNumber == null) continue;

      out.push({
        id,
        seriesId: s.series_id || seriesId || null,
        seasonNumber,
        seasonSequenceNumber,
        title: s.title || null,
        slugTitle: s.slug_title || null,
        numberOfEpisodes: typeof s.number_of_episodes === 'number' ? s.number_of_episodes : null,
        audioLocale: s.audio_locale || null
      });
    }
    return out;
  }

  function extractCatalogItems(data) {
    const out = [];
    const candidates = [];

    if (Array.isArray(data.data)) {
      for (const entry of data.data) {
        if (Array.isArray(entry.items)) {
          candidates.push(...entry.items);
        } else {
          candidates.push(entry);
        }
      }
    } else if (Array.isArray(data.items)) {
      candidates.push(...data.items);
    }

    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      const panel = item.panel || item;
      const meta = panel.series_metadata || panel.episode_metadata || item.series_metadata || {};
      const id = panel.id || item.id || meta.series_id;
      const title = panel.title || meta.series_title || item.title;
      if (!id && !title) continue;

      const subtitleLocales = Array.isArray(meta.subtitle_locales)
        ? meta.subtitle_locales
        : Array.isArray(panel.subtitle_locales)
          ? panel.subtitle_locales
          : null;

      const hasSpanishSubs = subtitleLocales
        ? subtitleLocales.some((l) => /^es(-|$)/i.test(String(l)))
        : null;

      const crRating =
        panel.rating?.average ||
        item.rating?.average ||
        meta.rating?.average ||
        null;

      out.push({
        id: id || null,
        seriesId: meta.series_id || (panel.type === 'series' ? panel.id : null),
        slugTitle: panel.slug_title || meta.series_slug_title || null,
        title: title || null,
        subtitleLocales,
        hasSpanishSubs,
        crRating: crRating ? Number(crRating) : null
      });
    }
    return out;
  }

  // --- Patch window.fetch ---
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input?.url || '';
      extractAuthFromUrlAndHeaders(url, init?.headers || (input instanceof Request ? input.headers : null));

      const promise = origFetch.apply(this, arguments);
      if (
        url.includes('crunchyroll.com') ||
        url.includes('/playback/') ||
        url.includes('/content/v2/') ||
        url.includes('/accounts/v1/me')
      ) {
        promise
          .then((resp) => {
            try {
              const ct = resp.headers.get('content-type') || '';
              if (ct.includes('application/json')) {
                resp
                  .clone()
                  .json()
                  .then((json) => inspectJsonPayload(url, json))
                  .catch(() => {});
              } else if (url.includes('.ass') || url.includes('.vtt')) {
                resp
                  .clone()
                  .text()
                  .then((text) => {
                    postToContent('RAW_SUBTITLE_LOADED', {
                      url,
                      format: url.includes('.vtt') ? 'vtt' : 'ass',
                      text
                    });
                  })
                  .catch(() => {});
              }
            } catch {
              // ignore
            }
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // --- Patch XMLHttpRequest ---
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__crplusUrl = typeof url === 'string' ? url : '';
    extractAuthFromUrlAndHeaders(this.__crplusUrl, null);
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (String(name).toLowerCase() === 'authorization' && String(value).startsWith('Bearer ')) {
      authToken = String(value);
    }
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', function () {
      try {
        const url = this.__crplusUrl || '';
        if (
          url.includes('/playback/') ||
          url.includes('/content/v2/') ||
          url.includes('/accounts/v1/me')
        ) {
          if (this.responseType === '' || this.responseType === 'text') {
            const json = JSON.parse(this.responseText);
            inspectJsonPayload(url, json);
          } else if (this.responseType === 'json' && this.response) {
            inspectJsonPayload(url, this.response);
          }
        }
      } catch {
        // ignore
      }
    });
    return origSend.apply(this, arguments);
  };

  // --- Listen for Watch History Delete commands from content script ---
  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CRPLUS_CS') return;

    if (event.data.type === 'DELETE_WATCH_HISTORY') {
      const { contentId, requestId } = event.data;
      if (!authToken || !accountId || !contentId) {
        postToContent('DELETE_WATCH_HISTORY_RESULT', {
          requestId,
          ok: false,
          reason: 'missing_auth_or_id'
        });
        return;
      }

      try {
        const endpoint = `https://www.crunchyroll.com/content/v2/${encodeURIComponent(
          accountId
        )}/watch-history/${encodeURIComponent(contentId)}`;
        const resp = await origFetch.call(window, endpoint, {
          method: 'DELETE',
          headers: {
            Authorization: authToken,
            'Content-Type': 'application/json'
          }
        });
        postToContent('DELETE_WATCH_HISTORY_RESULT', {
          requestId,
          ok: resp.ok,
          status: resp.status
        });
      } catch (err) {
        postToContent('DELETE_WATCH_HISTORY_RESULT', {
          requestId,
          ok: false,
          reason: err.message
        });
      }
    }
  });
})();
