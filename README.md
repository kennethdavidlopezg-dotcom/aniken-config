# aniken-config

Configuración remota y versiones publicadas de **Aniken** (app Android).

- `config.json` — dominios, patrones de extracción, servidores desactivados,
  avisos y la última versión disponible. La app la descarga cada pocas horas.
- `config.json.sig` — firma Ed25519 de `config.json`. La app rechaza cualquier
  configuración que no esté firmada con la clave del autor, así que editar este
  repositorio sin esa clave no afecta a nadie.
- **Releases** — los APK de cada versión, uno por arquitectura.

No edites `config.json` sin volver a firmarlo: usa `tool/publish_config.ps1`
desde el proyecto de la app.

## Campos de `config.json`

| Campo | Para qué |
|---|---|
| `revision` | Sube en cada cambio; la app nunca aplica una revisión más antigua. |
| `domains.jkanime`, `domains.tioanime` | Dominio actual de cada web. |
| `backupSources` | `false` desactiva TioAnime como respaldo. |
| `aniskip` | `false` desactiva los saltos de intro/créditos. |
| `disabledServers` | Servidores que no se prueban, como `"jkanime:Magi"`. |
| `patterns` | Sustituye expresiones regulares de extracción (`jk.videoIframe`, `jk.serversArray`, `tio.videos`, `media.quoted`…). |
| `notice` | `{ "id": "…", "text": "…" }` muestra un aviso una vez. |
| `update` | Lo rellena `tool/publish_release.ps1` al publicar una versión. |

## Directorio

- `directory.json` — anime de JKAnime y TioAnime unidos por su id de AniList
  (de AniList solo se añaden temporada, portada, nota y popularidad) y manga
  popular de AniList. Lo genera cada día la tarea **Directorio**
  (`.github/workflows/directory.yml` con `tool/build_directory.py`).
- `directory.json.sig` — firma Ed25519 con una clave propia del directorio
  (secreto `DIRECTORY_SIGNING_KEY`), distinta de la de `config.json`.
- `directory_unmatched.txt` — títulos que no encajaron con AniList.
- `directory_overrides.json` — correcciones a mano: `"jk:slug": 12345`.
