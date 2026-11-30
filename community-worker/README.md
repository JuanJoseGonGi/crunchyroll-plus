# Crunchyroll+ Community Worker

Backend ligero estilo SponsorBlock para la curación comunitaria de fansubs en **Crunchyroll+** usando **Cloudflare Workers + D1 (SQLite)** en el plan gratuito de Cloudflare.

Solo almacena metadatos mínimos por episodio (`episode_id`, `provider`, `download_url`, `offset_sec` y votos agregados), nunca archivos de subtítulos.

## Endpoints

- `GET /v1/episodes/:episodeId` — Devuelve el fansub con mayor confianza (Wilson score) y el `offsetSec` calculado con mediana ponderada. Responde `404` si no hay coincidencias positivas.
- `POST /v1/votes` — Registra o actualiza un voto (`1` o `-1`) con protección anti-duplicados por `voter_hash` (SHA-256) y límite de peticiones por minuto.
- `GET /health` — Comprobación de estado (`{ "ok": true }`).

## Despliegue en Cloudflare (plan gratuito)

### 1. Requisitos

- Cuenta gratuita en [Cloudflare](https://dash.cloudflare.com/)
- Node.js 18+

### 2. Iniciar sesión con Wrangler

```bash
cd community-worker
npx wrangler login
```

### 3. Crear la base de datos D1

```bash
npx wrangler d1 create crunchyroll-plus-community
```

Copia el `database_id` que devuelve el comando y pégalo en `wrangler.toml` reemplazando `REPLACE_WITH_YOUR_D1_DATABASE_ID`.

### 4. Aplicar el esquema SQL

```bash
npx wrangler d1 execute crunchyroll-plus-community --remote --file=schema.sql
```

### 5. (Opcional) Configurar una sal privada para anonimizar votantes

```bash
npx wrangler secret put VOTER_SALT
```

### 6. Desplegar el Worker

```bash
npx wrangler deploy
```

Cloudflare te dará una URL como `https://crunchyroll-plus-community.<tu-subdominio>.workers.dev`.

### 7. Conectar con la extensión Crunchyroll+

1. Abre el popup de **Crunchyroll+** en Chrome.
2. En **Servidor comunitario**, pega la URL de tu Worker (`https://...workers.dev`).
3. Guarda los cambios. La extensión consultará automáticamente los fansubs mejor votados y te permitirá votar con 👍 / 👎.

## Pruebas locales

Requiere Node.js 22+ (usa `node:sqlite` en memoria sin dependencias externas):

```bash
node tests/worker.test.mjs
```
