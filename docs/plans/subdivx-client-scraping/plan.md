# Subdivx sin backend: scraping en el cliente

Reemplaza el bridge alojado por scraping en el navegador del usuario. Decisión tomada el
2026-11-30 tras descartar el endpoint público: el proxy residencial era coste puro y el token
compartido no protegía nada.

## Por qué es viable

El bridge ya contenía la respuesta: su `SEARCH_JS` es código que corre **en la página** y usa el
token que sirve el propio sitio. Eso mismo puede ejecutarse en un content script sobre una
pestaña real de subdivx.com del usuario.

## Evidencia (medida en un navegador real, sin proxy ni bridge)

Ejecutando el protocolo del bridge dentro de una pestaña normal de `subdivx.com`:

- **Turnstile**: la primera carga se resuelve sola en ~26 s (título pasa de desafío a `subdivx`).
- **Búsqueda** (`/` → versión, `/inc/gt.php?gt=1` → token, `POST /inc/ajax.php`):
  **780 ms**, `version 462`, `token` presente, `200`, 1 resultado, `id 687407` — el mismo pack que
  devolvía el bridge.
- **Descarga** (`fetch('/descargar.php?f=1&id=687407')` desde la página): **462 ms**,
  `1.288.326` bytes, `application/zip`, magic `PK`. Sin `chrome.downloads`, sin fichero temporal.

## Arquitectura

```
popup ──▶ background (SW)
              │  abre/reutiliza pestaña https://www.subdivx.com/ (active:false)
              │        │
              │        └─▶ content script subdivx-client.js
              │               fetch('/') → versión
              │               fetch('/inc/gt.php?gt=1') → token
              │               POST /inc/ajax.php → aaData
              │               fetch('/descargar.php?f=1&id=N') → bytes ZIP
              ▼
         descompresión (DecompressionStream, sin dependencias)
              ▼
         elección del episodio (misma lógica que subdivx.py)
              ▼
         caché local (IndexedDB) por (id, temporada, episodio)
```

- **Sin token, sin proxy, sin cuotas, sin Dokploy.** Coste marginal por usuario: cero.
- El servicio worker nunca habla con subdivx.com: solo con su propia pestaña.
- La caché es local: un SRT de `Frieren S01E01` es idéntico para todos, pero no se redistribuye.

## Riesgos y cómo se tratan

- **Pestaña visible.** Se crea `active:false`, se cierra al terminar. Si el usuario mira la barra,
  ve una pestaña de Subdivx unos segundos. Aceptado.
- **Turnstile que pide clic.** Si tras N segundos la pestaña sigue en desafío, se activa
  (`chrome.tabs.update({active:true})`) para que el usuario resuelva una vez. Después, cookie de
  clearance y búsquedas silenciosas.
- **Límite de Subdivx** (5 s entre búsquedas): se respeta en el cliente con la misma regla que
  `SUBDIVX_SEARCH_INTERVAL`.
- **Bytes no confiables.** El ZIP viene de un tercero: límite de tamaño (32 MB descomprimido, como
  hoy), rechazo de RAR, y nada se escribe en disco.

## Tareas

| ID | Tarea | Spec | Estado |
| --- | --- | --- | --- |
| C1 | Lector de ZIP con `DecompressionStream` (sin dependencias) + tests | S1 | pendiente |
| C2 | `src/subdivx-protocol.js`: versión, token, cuerpo de búsqueda, mapeo de `aaData` (puro) + tests | S1 | pendiente |
| C3 | `src/subdivx-client.js`: content script en subdivx.com, protocolo en page context | S2 | pendiente |
| C4 | Background: gestor de pestaña (abrir/reutilizar/cerrar), búsqueda y descarga por mensajes | S2 | pendiente |
| C5 | Caché local IndexedDB por `(id, temporada, episodio)` | S3 | pendiente |
| C6 | Popup y manifest: fuera URL/token, estado de Subdivx, permiso de host | S4 | pendiente |
| C7 | Prueba real: e2e contra subdivx.com con la extensión cargada | S5 | pendiente |
| C8 | Retirar el bridge del camino de ejecución; dejarlo en `tools/` como respaldo documentado | S4 | pendiente |

## Specs

- **S1** — El lector de ZIP acepta los ZIP de Subdivx y devuelve el `.srt`/`.ass` del episodio
  pedido; un RAR o un ZIP sin subtítulos termina en un error explícito, nunca en un fichero vacío.
- **S2** — La búsqueda devuelve los mismos campos que el bridge (`id`, `title`, `description`,
  `downloads`, `uploader`, `format`, `season`, `episode`, `isPack`) y la descarga devuelve el texto
  del episodio pedido.
- **S3** — Una segunda búsqueda del mismo episodio no repite red: resuelve desde caché.
- **S4** — El usuario no configura nada: no hay campos de URL ni de token.
- **S5** — Con la extensión cargada en un navegador real, buscar "Sousou no Frieren" devuelve el
  pack `687407` y descargar el episodio 1 devuelve texto no vacío.

## Log

- L1 (2026-11-30): "No podemos cachear? O incluso hacer los requests desde el cliente del usuario
  en lugar de hacerlo con un backend" — y la decisión: cliente + caché local, sin backend.
- L2: evidencia del spike (780 ms búsqueda, 462 ms descarga de 1.288.326 bytes) medida en un
  navegador real desde `subdivx.com`.
