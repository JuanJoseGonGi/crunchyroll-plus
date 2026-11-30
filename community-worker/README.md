# Crunchyroll+ Community Worker

Lightweight Cloudflare Worker + D1 (SQLite) backend for community-curated fansub matches and sync offsets. Stores only episode metadata (`episode_id`, `provider`, `download_url`, `offset_sec`, and aggregated votes), never subtitle files.

## Endpoints

- `GET /v1/search?q=&s=&e=&lang=es&episodeId=` — Aggregates community-curated pre-synced entries from D1 with keyless OpenSubtitles v3 and optional server-side SubDL (`SUBDL_API_KEY` secret).
- `GET /v1/episodes/:episodeId` — Returns the top-ranked fansub match (Wilson score) and weighted-median `offsetSec`, or `404` if none.
- `POST /v1/votes` — Records or updates a vote (`1` or `-1`) with SHA-256 `voter_hash` deduplication and per-minute rate limiting.
- `GET /health` — Health check (`{ "ok": true }`).

## Deploy (Cloudflare Free Tier)

```bash
cd community-worker
npx wrangler login
npx wrangler d1 create crunchyroll-plus-community
# Paste the returned database_id into wrangler.toml
npx wrangler d1 execute crunchyroll-plus-community --remote --file=schema.sql
npx wrangler secret put VOTER_SALT # optional
npx wrangler deploy
```

Paste the deployed `https://*.workers.dev` URL into **Community server** in the Crunchyroll+ popup.

## Local Tests

Requires Node.js 22+ (in-memory `node:sqlite`):

```bash
node tests/worker.test.mjs
```
