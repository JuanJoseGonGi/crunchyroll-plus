# Crunchyroll+ (v1.1)

Extensión para **Chrome, Brave, Edge, Arc y Opera** (Manifest V3) que mejora Crunchyroll legalmente con:

1. **Fansubs en español + Subtítulos al vuelo:**
   - **Carga de fansubs:** arrastra y suelta archivos `.ass` / `.ssa` / `.srt` / `.vtt` directamente sobre el reproductor, usa el botón **Archivo**, o busca en **SubDL** desde el botón **Fansubs** (con descompresión `.zip` automática).
   - **Sincronización (Offset ± ms):** ajusta el desfase con `-0.5s`, `-0.1s`, `+0.1s`, `+0.5s` o con las teclas **`G`** / **`H`** (guardado por episodio).
   - **Soporte `.ass` para notas y carteles:** separa líneas superiores (`\an7`/`\an8`/`\an9`, notas de traducción y carteles) arriba del video y diálogos abajo, respeta cursivas (`\i1`) y oculta los subtítulos nativos de Crunchyroll cuando está activo.
   - **Traducción automática + Modo Dual:** si un episodio no tiene español oficial, traduce los subtítulos en inglés al vuelo (Google Translate gratis o DeepL API).
2. **Filtro por valoración e idioma de subtítulos:**
   - Insignias de valoración comunitaria de **AniList (`★ 0–10`)** y etiquetas **`Sub ES` / `Sin ES`**.
   - Barra flotante colapsable para filtrar por nota mínima, idioma de subtítulos y ordenar tarjetas.
3. **Quitar del historial / "No me gustó":**
   - Botón **`✕`** en tarjetas de *Seguir viendo*, *Historial* y catálogo con botón **Deshacer**, confirmación honesta del borrado en Crunchyroll y gestión en la pestaña **Ocultos** del popup.

## Instalación (Modo desarrollador)

1. Abre `chrome://extensions/` (o `brave://extensions/` / `edge://extensions/`).
2. Activa **Modo de desarrollador**.
3. Haz clic en **Cargar descomprimida** (*Load unpacked*) y elige `~/dev/crunchyroll-plus`.
4. Abre [crunchyroll.com](https://www.crunchyroll.com) y recarga la página.

## Licencia

Este proyecto se distribuye bajo la **[PolyForm Noncommercial License 1.0.0](LICENSE)** (uso libre para fines personales y no comerciales; uso comercial no permitido).

Los binarios y fuentes de terceros en `vendor/libass/` conservan sus licencias originales detalladas en `vendor/libass/COPYRIGHT`.
