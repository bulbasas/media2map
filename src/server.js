// Media2Map — lokalus Node.js backend (zero dependencies)
//
// Paleidimas:  node server.js          (portas 8765, arba PORT=xxxx)
// Duomenys:    ./data/db.json          (žemėlapių/skrydžių/foto metaduomenys)
//              ./data/media/<mapId>/…  (nuotraukos, SRT, KML — lokaliame diske)
//
// API (token-based, jokių raktų frontend'e):
//   POST /api/create                 {title?, is_public?}            => {id, view_token, edit_token}
//   GET  /api/map?token=…            view ARBA edit token            => {map, flights, photos, can_edit}
//   GET  /api/recent?limit=12        vieši žemėlapiai                => {maps:[…]}
//   POST /api/flights?token=…        edit; {flights:[…]}             => {inserted}
//   POST /api/photos?token=…         edit; {photos:[…]}              => {inserted}
//   POST /api/upload?token=…&path=…  edit; body = failo turinys      => {path}
//   POST /api/update?token=…         edit; {title?,is_public?,kml_path?} => {map}
//   POST /api/delete?token=…         edit                            => {deleted:true}
//
// Media:   GET /media/<mapId>/…  — statiniai failai iš data/media
// Statika: GET /…               — index.html, wizard.html, viewer.html, config.js

const http   = require("http");
const fs     = require("fs");
const fsp    = fs.promises;
const path   = require("path");
const crypto = require("crypto");

// ROOT = src/ (statiniai frontend failai). DATA pagal nutylėjimą — šalia src/.
// Konteineryje: ./src -> /usr/src/app/src (ro), ./data -> /usr/src/app/data
const ROOT    = __dirname;
const DATA    = process.env.DATA_DIR || path.join(ROOT, "..", "data");
const MEDIA   = path.join(DATA, "media");
const DB_FILE = path.join(DATA, "db.json");
const PORT    = process.env.PORT || 8765;

const MAX_UPLOAD   = 64 * 1024 * 1024; // 64 MB
const ALLOWED_EXT  = new Set([".jpg", ".jpeg", ".srt", ".kml"]);
const STATIC_EXT   = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8",
                       ".css":"text/css; charset=utf-8", ".json":"application/json",
                       ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg",
                       ".svg":"image/svg+xml", ".ico":"image/x-icon",
                       ".kml":"application/vnd.google-earth.kml+xml", ".srt":"text/plain; charset=utf-8" };

// ── DB (JSON failas, atominis įrašymas) ──────────────────────────────────────
let db = { maps: [], flights: [], photos: [] };
fs.mkdirSync(MEDIA, { recursive: true });
try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); } catch (e) { /* švarus startas */ }

let saveTimer = null;
function saveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = DB_FILE + ".tmp";
    fs.writeFile(tmp, JSON.stringify(db), (err) => {
      if (err) { console.error("DB save:", err); return; }
      fs.rename(tmp, DB_FILE, (err2) => { if (err2) console.error("DB rename:", err2); });
    });
  }, 150);
}

const now   = () => new Date().toISOString();
const token = () => crypto.randomBytes(16).toString("hex");
const uuid  = () => crypto.randomUUID();
const mediaUrl = (p) => (p ? "/media/" + p : null);

function resolveMap(tok) {
  if (!tok) return null;
  const map = db.maps.find((m) => m.view_token === tok || m.edit_token === tok);
  if (!map) return null;
  return { map, can_edit: map.edit_token === tok };
}

// kelias saugykloje: be '..', be absoliučių, tik leidžiami plėtiniai
function safeRel(rel) {
  const clean = String(rel).replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return null;
  if (!ALLOWED_EXT.has(path.extname(clean).toLowerCase())) return null;
  return clean;
}

function json(res, body, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
                          "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("payload too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  try { return JSON.parse(buf.toString("utf8") || "{}"); } catch (e) { return {}; }
}

// ── API maršrutai ────────────────────────────────────────────────────────────
async function handleApi(req, res, route, q) {
  const tok = q.get("token");

  if (route === "create" && req.method === "POST") {
    const body = await readJson(req);
    const isPublic = body.is_public === true;
    const map = {
      id: uuid(), title: String(body.title || "Žemėlapis").slice(0, 200),
      view_token: token(), edit_token: token(),
      settings: body.settings ?? {}, is_public: isPublic,
      published_at: isPublic ? now() : null, kml_path: null,
      created_at: now(), updated_at: now(),
    };
    db.maps.push(map); saveDb();
    return json(res, { id: map.id, view_token: map.view_token, edit_token: map.edit_token }, 201);
  }

  if (route === "recent" && req.method === "GET") {
    const limit = Math.min(Math.max(parseInt(q.get("limit") || "12") || 12, 1), 24);
    const maps = db.maps
      .filter((m) => m.is_public)
      .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)))
      .slice(0, limit)
      .map((m) => {
        const photos = db.photos.filter((p) => p.map_id === m.id);
        const flights = db.flights.filter((f) => f.map_id === m.id);
        const cover = photos.find((p) => p.medium_path || p.thumb_path);
        return {
          title: m.title, view_token: m.view_token,
          published_at: m.published_at ?? m.created_at,
          photos: photos.length, flights: flights.length,
          cover_url: mediaUrl(cover ? (cover.medium_path ?? cover.thumb_path) : null),
        };
      });
    return json(res, { maps });
  }

  if (route === "map" && req.method === "GET") {
    const r = resolveMap(tok);
    if (!r) return json(res, { error: "not found" }, 404);
    const flights = db.flights.filter((f) => f.map_id === r.map.id)
      .map((f) => ({ ...f, srt_url: mediaUrl(f.srt_path) }));
    const photos = db.photos.filter((p) => p.map_id === r.map.id)
      .map((p) => ({ ...p, thumb_url: mediaUrl(p.thumb_path),
                     medium_url: mediaUrl(p.medium_path), orig_url: mediaUrl(p.orig_path) }));
    const kmlName = r.map.kml_path ? decodeURIComponent(r.map.kml_path.split("/").pop()) : null;
    const map = {
      id: r.map.id, title: r.map.title, settings: r.map.settings,
      created_at: r.map.created_at, updated_at: r.map.updated_at,
      is_public: r.map.is_public,
      kml_url: mediaUrl(r.map.kml_path), kml_name: kmlName,
      view_token: r.can_edit ? r.map.view_token : undefined,
      edit_token: r.can_edit ? r.map.edit_token : undefined,
    };
    return json(res, { map, flights, photos, can_edit: r.can_edit });
  }

  // visi tolesni reikalauja edit token
  const r = resolveMap(tok);
  if (!r) return json(res, { error: "not found" }, 404);
  if (!r.can_edit) return json(res, { error: "edit token required" }, 403);

  if (route === "flights" && req.method === "POST") {
    const body = await readJson(req);
    const rows = (body.flights ?? []).map((f) => ({
      id: uuid(), map_id: r.map.id,
      name: String(f.name || "").slice(0, 200), title: f.title ?? null,
      youtube_url: f.youtube_url ?? null, color: f.color ?? null,
      points: Array.isArray(f.points) ? f.points : [], srt_path: f.srt_path ?? null,
      created_at: now(),
    }));
    db.flights.push(...rows);
    r.map.updated_at = now(); saveDb();
    return json(res, { inserted: rows });
  }

  if (route === "photos" && req.method === "POST") {
    const body = await readJson(req);
    const numOr = (v) => (Number.isFinite(+v) && v !== null ? +v : null);
    const rows = (body.photos ?? []).map((p) => ({
      id: uuid(), map_id: r.map.id,
      filename: String(p.filename || "").slice(0, 300),
      lat: numOr(p.lat), lng: numOr(p.lng), taken_at: p.taken_at ?? null,
      yaw: numOr(p.yaw), pitch: numOr(p.pitch), alt: numOr(p.alt), hfov: numOr(p.hfov),
      orig_path: p.orig_path ?? null, thumb_path: p.thumb_path ?? null, medium_path: p.medium_path ?? null,
      created_at: now(),
    }));
    db.photos.push(...rows);
    r.map.updated_at = now(); saveDb();
    return json(res, { inserted: rows });
  }

  if (route === "upload" && req.method === "POST") {
    const rel = safeRel(q.get("path") || "");
    if (!rel) return json(res, { error: "bad path (allowed: jpg, srt, kml)" }, 400);
    const buf = await readBody(req, MAX_UPLOAD);
    if (!buf.length) return json(res, { error: "empty body" }, 400);
    const storedRel = `${r.map.id}/${rel}`;
    const abs = path.join(MEDIA, storedRel);
    if (!abs.startsWith(MEDIA)) return json(res, { error: "bad path" }, 400);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, buf);
    return json(res, { path: storedRel });
  }

  if (route === "update" && req.method === "POST") {
    const body = await readJson(req);
    if (typeof body.title === "string" && body.title.trim()) r.map.title = body.title.trim().slice(0, 200);
    if (typeof body.is_public === "boolean") {
      r.map.is_public = body.is_public;
      r.map.published_at = body.is_public ? (r.map.published_at ?? now()) : null;
    }
    if (typeof body.kml_path === "string" || body.kml_path === null) {
      if (typeof body.kml_path === "string" && !body.kml_path.startsWith(`${r.map.id}/`))
        return json(res, { error: "kml_path must belong to this map" }, 400);
      r.map.kml_path = body.kml_path;
    }
    r.map.updated_at = now(); saveDb();
    return json(res, { map: { id: r.map.id, title: r.map.title, is_public: r.map.is_public,
                              published_at: r.map.published_at, kml_path: r.map.kml_path } });
  }

  if (route === "delete" && req.method === "POST") {
    await fsp.rm(path.join(MEDIA, r.map.id), { recursive: true, force: true });
    db.photos  = db.photos.filter((p) => p.map_id !== r.map.id);
    db.flights = db.flights.filter((f) => f.map_id !== r.map.id);
    db.maps    = db.maps.filter((m) => m.id !== r.map.id);
    saveDb();
    return json(res, { deleted: true });
  }

  return json(res, { error: "unknown route", route }, 404);
}

// ── statiniai failai ─────────────────────────────────────────────────────────
function serveFile(res, absPath) {
  const ext = path.extname(absPath).toLowerCase();
  const mime = STATIC_EXT[ext];
  if (!mime) { res.writeHead(404); res.end("not found"); return; }
  fs.stat(absPath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": mime, "Content-Length": st.size,
                         "Cache-Control": absPath.startsWith(MEDIA) ? "public, max-age=86400" : "no-cache" });
    fs.createReadStream(absPath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*",
                         "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
                         "Access-Control-Allow-Headers": "content-type" });
    return res.end();
  }
  const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = decodeURIComponent(u.pathname);

  try {
    if (p.startsWith("/api/")) {
      const route = p.slice(5).replace(/\/+$/, "");
      return await handleApi(req, res, route, u.searchParams);
    }
    if (p.startsWith("/media/")) {
      const rel = p.slice(7);
      if (rel.includes("..")) { res.writeHead(400); return res.end(); }
      return serveFile(res, path.join(MEDIA, rel));
    }
    // frontend statika iš projekto šaknies
    const rel = p === "/" ? "index.html" : p.slice(1);
    if (rel.includes("..") || rel.startsWith("data/") || rel === "server.js") { res.writeHead(404); return res.end("not found"); }
    return serveFile(res, path.join(ROOT, rel));
  } catch (e) {
    console.error(req.method, p, e);
    return json(res, { error: String(e.message || e) }, 500);
  }
});

server.listen(PORT, () => console.log(`Media2Map → http://localhost:${PORT}  (data: ${DATA})`));
