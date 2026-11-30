// Crunchyroll+ Community Curation Client (SponsorBlock-style metadata protocol)
// Only stores/fetches lightweight episode metadata (episodeId -> { provider, fileId, offsetSec, votes }).
// Remains inactive (no fabricated data) unless a real communityApiUrl is configured.

export async function fetchCommunityMatch(apiUrl, episodeId) {
  const base = (apiUrl || '').trim().replace(/\/+$/, '');
  if (!base || !episodeId) return null;

  try {
    const resp = await fetch(`${base}/v1/episodes/${encodeURIComponent(episodeId)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data || !data.provider || !data.downloadUrl) return null;
    return {
      provider: data.provider,
      name: data.name || 'Community fansub',
      author: data.author || '',
      downloadUrl: data.downloadUrl,
      fileId: data.fileId || null,
      offsetSec: typeof data.offsetSec === 'number' ? data.offsetSec : 0,
      votes: Number(data.votes || 0)
    };
  } catch {
    return null;
  }
}

export async function searchCommunityFansubs(apiUrl, { query, season, episode, lang, episodeId }) {
  const base = (apiUrl || '').trim().replace(/\/+$/, '');
  if (!base || (!query && !episodeId)) return [];
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (season) params.set('s', String(season));
  if (episode) params.set('e', String(episode));
  if (lang) params.set('lang', lang);
  if (episodeId) params.set('episodeId', episodeId);

  try {
    const resp = await fetch(`${base}/v1/search?${params.toString()}`, {
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data.subtitles) ? data.subtitles : [];
  } catch {
    return [];
  }
}

export async function submitCommunityVote(apiUrl, payload) {
  const base = (apiUrl || '').trim().replace(/\/+$/, '');
  if (!base || !payload?.episodeId) {
    return { ok: false, reason: 'not_configured' };
  }

  try {
    const resp = await fetch(`${base}/v1/votes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return { ok: resp.ok, status: resp.status };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}
