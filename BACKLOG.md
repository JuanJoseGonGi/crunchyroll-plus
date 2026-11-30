# Backlog — Crunchyroll+

## Próximos pasos priorizados

### 1. Fandubs en español (columna `Audio` nativa)
- Integrar `Fandub ES…` dentro del menú nativo `Audio` de Katamari (desactivándose automáticamente al volver a `Japanese`/`English`).
- Reproductor `<audio>` independiente sincronizado con `play`, `pause`, `waiting`, `seeked`, `ratechange`, volumen de Crunchyroll y corrección suave de drift (`>120 ms`).
- Soporte de carga local / Drag & Drop (`.mp3`, `.m4a`, `.opus`, `.ogg`, `.wav`) + URL directa.
- Extender `community-worker` con `type: 'fansub' | 'fandub'` para curación comunitaria de enlaces públicos y `offsetSec`.

### 2. Mapeo de IDs y búsqueda de fansubs SoTA
- Integrar mapeo `anilist_id → anidb_id / tmdb_id + episode_offset` usando `Fribb/anime-lists` (caché 7 días) para resolver numeración absoluta, OVAs y splits de temporada.
- Interceptar `/content/v2/cms/series/*/seasons` en `src/injected-hook.js` para metadatos exactos de temporada sin depender del DOM.
- En AnimeTosho, filtrar pistas `forced` (solo carteles) y distinguir `es-419` vs `es-ES`.

### 3. Aislamiento de UI y traducción contextual
- Migrar controles inyectados propios (`#crplus-menu`, `#crplus-filter-bar`) a Shadow DOM para inmunidad total frente a cambios CSS de Crunchyroll.
- Traducción con ventana de contexto y glosario de personajes desde AniList (para evitar errores de género y nombres propios).

### 4. Evolución de curación comunitaria (SponsorBlock-style)
- Consultas por prefijo SHA-256 de 4 hex (k-anonimato + caché CDN/ETag).
- Validación por `videoDuration` (invalidar offsets si el stream difiere `>2s`) y `userID` anónimo local para reputación.

### 5. Distribución multi-navegador
- Generador de `manifest.json` para Firefox (MV2) + Chrome (MV3) y empaquetado automatizado en GitHub Actions.
