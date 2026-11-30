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
| C1 | Lector de ZIP con `DecompressionStream` (sin dependencias) + tests | S1 | hecho |
| C2 | `src/subdivx-protocol.js`: versión, token, cuerpo de búsqueda, mapeo de `aaData` (puro) + tests | S1 | hecho |
| C3 | `src/subdivx-client.js`: content script en subdivx.com, protocolo en page context | S2 | hecho |
| C4 | Background: gestor de pestaña (abrir/reutilizar/cerrar), búsqueda y descarga por mensajes | S2 | hecho |
| C5 | Caché local IndexedDB por `(id, temporada, episodio)` | S3 | hecho |
| C6 | Popup y manifest: fuera URL/token, estado de Subdivx, permiso de host | S4 | hecho |
| C7 | Prueba real: e2e contra subdivx.com con la extensión cargada | S5 | hecho |
| C8 | Retirar el bridge del camino de ejecución; dejarlo en `tools/` como respaldo documentado | S4 | hecho |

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

## Evidencia de ejecución

- C1: `node tests/test-subdivx-zip.mjs` -> 7 grupos OK, construyendo ZIPs reales con `node:zlib`.
  Contra el ZIP real de Subdivx: 28 entradas, `deflate-raw` OK, 391.366 caracteres.
- C2: `node tests/test-subdivx-protocol.mjs` -> 6 grupos OK (versión, desafío, cuerpo, mapeo,
  temporada/episodio, ranking).
- C3, en la extensión cargada sobre subdivx.com: `SUBDIVX_SEARCH` 910 ms -> `687407`;
  `SUBDIVX_DOWNLOAD` 587 ms -> `pickedBy=episode`, 391.366 caracteres.
- C4, sin bridge configurado: `SEARCH_FANSUBS` -> `subdivx:687407` en 1.042 ms, pestaña reutilizada.
- C5: búsqueda fría escribe una entrada; con la pestaña de Subdivx cerrada, la repetición devuelve
  el item sin crear pestaña (`servedFromCache=true`).
- C6: el popup muestra "Subdivx / No setup needed: it activates on search" y `Advanced` colapsado
  con URL y token dentro. La captura se genera al probar y no se versiona
  (`tests/screenshots/` está en .gitignore).
- Nota operativa que costó varias rondas: al iterar sobre un service worker MV3 cargado con
  `--load-extension`, Chrome cachea el script en `<perfil>/Default/Service Worker`; hay que borrar
  ese directorio o subir la versión del manifest, o se ejecuta código viejo sin ningún aviso.

### Calentamiento de la pestaña (aprendido en C7)

La primera búsqueda no puede pagar Turnstile dentro de la ventana de gracia: la pestaña
recién creada cae en el desafío y tarda ~26 s en resolverlo sola. Por eso:

- `subdivxTabId()` espera a que el estado sea `ready`, no solo a que el content script
  responda, y si detecta desafío **activa la pestaña** una vez (Cloudflare necesita una pestaña
  visible para terminar; si pide un clic, el usuario lo da ahí).
- El player envía `SUBDIVX_PREPARE` al cargar el episodio, así que cuando el usuario abre el
  menú de subtítulos la pestaña ya está resuelta y la búsqueda cuesta ~1 s.

Ese es el reparto correcto: el coste único (26 s) se paga mientras el episodio carga, no cuando
el usuario busca.

### Turnstile y headless (C7)

Turnstile no se resuelve de forma fiable en un Chrome **headless**: el e2e local corría así y
fallaba con "wants a verification click". No es un defecto del camino cliente — es que Cloudflare
necesita una pestaña visible. Consecuencias:

- El e2e local acepta `--headed` (antes solo lo aceptaba el camino de Crunchyroll) y es la forma
  de probar Subdivx.
- En headless, un desafío sin resolver se reporta como *skip con motivo*, nunca como fallo: el
  test no puede exigir algo que el entorno hace imposible.
- En el producto, la pestaña se activa una vez al detectar el desafío; de ahí el `SUBDIVX_PREPARE`
  del player, para que ese coste caiga en la carga del episodio.

### Lo que cazó el e2e (C7)

Al retirar el bridge cambié la firma de `downloadSubdivxSubtitle(item)` pero no su llamador, que
seguía pasando `(settings, item)`. El síntoma fue `Invalid Subdivx item` en la descarga, con la
búsqueda funcionando perfectamente: ningún test unitario podía verlo porque `handleDownloadFansub`
vive detrás de APIs de `chrome`. Es exactamente el motivo por el que C7 existe.

Con el llamador corregido, el camino completo queda probado de punta a punta: búsqueda por el
content script y descarga por el service worker, con el ZIP descomprimido en el navegador.

### C7 verde (2026-11-30)

`node tests/e2e-live.mjs --local --headed`, con el perfil temporal borrado antes de arrancar
(primera visita con desafío) y sin bridge ni token:

```
subdivxCheck: ok=true
  item:        subdivx:687407
  filename:    [DB]Sousou no Frieren_-_01_(Dual Audio_10bit_1080p_x265).srt
  textLength:  391366
  downloadError: null
ALL REAL MV3 EXTENSION TESTS PASSED
```

Es el camino completo: `SEARCH_FANSUBS` por el content script sobre subdivx.com y
`DOWNLOAD_FANSUB` por el service worker, con el ZIP descomprimido dentro del navegador y sin
ningún servicio intermedio.
