# Media2Map

Turn DJI drone footage into an interactive shareable map — flight tracks from SRT telemetry,
geotagged photos with camera FOV cones, KML overlays, and YouTube video synchronized with the
drone's position on the map.

![Media2Map viewer — a demo flight over lake Talkša, photo markers and the layer panel](docs/screenshot.png)

*The screenshot shows a made-up demo flight. Map data © OpenStreetMap contributors.*

All media processing (EXIF/XMP parsing, SRT parsing, thumbnail generation) happens **in the
browser**. The backend is a single **zero-dependency Node.js file** (`src/server.js`) — no npm
install, no database server, no cloud. Data lives on your own disk.

**🇱🇹 Trumpai:** DJI skrydžiai (SRT), nuotraukos (EXIF/gimbal FOV) ir KML — interaktyviame
Leaflet žemėlapyje su YouTube sinchronizacija. Backend — vienas Node.js failas be priklausomybių,
viskas saugoma lokaliai. UI yra dvikalbis (LT/EN).

## Features

- 📷 **Photos** — GPS, gimbal yaw, relative altitude and focal length read from EXIF/XMP
  (DJI `drone-dji:` tags); each photo rendered as a marker with a field-of-view cone
- 🛩️ **Flights** — DJI `.SRT` subtitle telemetry parsed into a route polyline; attach a YouTube
  video and the drone marker follows playback (and vice versa — click the route to seek)
- 🗺️ **KML overlays** — upload `.kml` files (power lines, parcels, corridors…)
- 🔗 **Capability URLs** — no accounts, no login: a *view token* link to share, an *edit token*
  link to keep. Whoever has the link has the access.
- 🌐 **Public gallery** — maps can optionally be published to the landing page
- 🌍 **Bilingual UI** — Lithuanian / English
- 📦 **Self-hosted** — one container, one data folder, trivial to back up

## Quick start

**Without Docker** (Node.js ≥ 18):

```sh
node src/server.js        # or: npm start  →  http://localhost:8765
```

**Docker / NAS:**

```sh
docker compose up -d      # port 8765
```

No image build: the stock `node:22-alpine` image runs the source mounted read-only from `./src`.
Frontend edits apply instantly; after changing `server.js` run `docker compose restart`.

All state lives in `./data/` (`db.json` + `media/<mapId>/…`) — **back up this folder**.

## Reverse proxy

Point it at `http://<host>:8765` and raise the upload limit (original DJI photos are ~8 MB,
the server accepts up to 64 MB per file). Nginx / Nginx Proxy Manager → Advanced:

```nginx
client_max_body_size 64m;
proxy_read_timeout 120s;
```

Use HTTPS — capability tokens travel in URLs.

## Project layout

```
src/server.js     — API + static file server (zero npm dependencies)
src/index.html    — landing page, public gallery, "my maps" (localStorage)
src/wizard.html   — upload wizard: photos, SRT flights, KML, publish toggle, delete
src/viewer.html   — Leaflet map: FOV cones, routes, YouTube sync, KML, permalinks
src/config.js     — frontend settings (API path, thumbnail sizes)
src/vendor/       — vendored exifr (MIT) — no CDN at runtime
data/             — runtime state, created automatically (gitignored)
```

## API

Token-based: `view_token` grants read, `edit_token` grants write. 128-bit random hex.

```
POST /api/create                  {title?, is_public?}   → {id, view_token, edit_token}
GET  /api/map?token=…             view or edit token     → {map, flights, photos, can_edit}
GET  /api/recent?limit=12         public maps            → {maps: […]}
POST /api/flights?token=…         edit token, flight metadata + telemetry
POST /api/photos?token=…          edit token, photo metadata
POST /api/upload?token=…&path=…   edit token, body = file (.jpg/.srt/.kml, ≤ 64 MB)
POST /api/update?token=…          {title?, is_public?, kml_path?}
POST /api/delete?token=…          deletes the map and all its files
```

## Security model

- No accounts; access is purely capability-URL based (like Google Docs "anyone with the link")
- Edit tokens are never exposed on public pages; the public gallery returns view tokens only
- Upload paths are whitelisted by extension and confined to the map's own media directory
- `server.js` and `data/` are not reachable over HTTP
- Run it behind HTTPS; treat edit links like passwords

## License

[MIT](LICENSE). Bundles [exifr](https://github.com/MikeKovarik/exifr) (MIT) in `src/vendor/`.
