/* ECMWF viewer: Leaflet map + canvas layers (colour shading, particles, isobars, barbs). */
(function () {
'use strict';
const MS2KT = 1.943844;
let INDEX = null, meta = null, field = null, stepIdx = 0;
// ---------- models ----------
// What each model offers comes from index.json ("models": gust yes/no, precip periods, runs, data path).
// MODEL_INFO only adds wording for the menus. To add a model: add it in update_data.py MODELS (+ a line here).
const ECMWF_CREDIT = 'ECMWF open data (CC BY 4.0)', NOAA_CREDIT = 'NOAA/NCEP via AWS Open Data';
const MODEL_INFO = {
  ifs:  { short: 'IFS',  label: 'ECMWF IFS (global, physics)', title: 'ECMWF IFS forecast', stepTxt: '3-hourly', credit: ECMWF_CREDIT,
          link: 'https://www.ecmwf.int/en/forecasts/datasets/open-data' },
  aifs: { short: 'AIFS', label: 'ECMWF AIFS (global, AI)',     title: 'ECMWF AIFS forecast', stepTxt: '6-hourly', credit: ECMWF_CREDIT,
          link: 'https://www.ecmwf.int/en/forecasts/datasets/open-data' },
  hrrr: { short: 'HRRR', label: 'NOAA HRRR (3 km, US)',        title: 'NOAA HRRR forecast',  stepTxt: 'hourly', credit: NOAA_CREDIT + ' (HRRR)',
          link: 'https://registry.opendata.aws/noaa-hrrr-pds/' },
  rrfs: { short: 'RRFS', label: 'NOAA RRFS (3 km, US)',        title: 'NOAA RRFS forecast',  stepTxt: 'hourly', credit: NOAA_CREDIT + ' (RRFS)',
          link: 'https://registry.opendata.aws/noaa-rrfs-ops/' },
  ens:  { short: 'ENS',  label: 'ECMWF ENS (global, ensemble)', title: 'ECMWF Ensemble forecast', stepTxt: '3-hourly', credit: ECMWF_CREDIT,
          link: 'https://www.ecmwf.int/en/forecasts/datasets/open-data' }
};
let MODEL = null;   // current entry of INDEX.models
function minfo(m) { m = m || MODEL; return MODEL_INFO[m.key] || { short: m.name, label: m.name, title: m.name + ' forecast', stepTxt: '' }; }
const MODEL_PLAIN = {
  ifs: 'ECMWF IFS: the main European global model, trusted for big storms. Runs 4× a day.',
  aifs: 'ECMWF AIFS: the newer AI model from ECMWF, global, every 6 hours.',
  hrrr: 'NOAA HRRR: very detailed (3 km) model for the US, updated every hour. Short range.',
  rrfs: 'NOAA RRFS: detailed (3 km) US model, the successor to the HRRR.',
  ens: 'ECMWF ENS: 50 slightly different forecasts (\"members\"). Where they agree, confidence is higher.'
};
const cache = new Map();   // "run:step" -> decoded step (small LRU so long scrubbing doesn't eat memory)
const CACHE_MAX = (navigator.deviceMemory && navigator.deviceMemory <= 4) ? 12 : 28;   // decoded steps kept in memory
const $ = id => document.getElementById(id);

// ---------- user settings (saved in localStorage) ----------
const DEFAULTS = { units: 'kt', tempUnit: 'F', precipUnit: 'in', shade: 'speed', precipPeriod: '3',
  speed: 0.4, width: 1.0, trail: 6, density: 1.0, particles: true, barbs: true, barbKey: true, isobars: false, ensIso: true,
  ensView: 'stats', ensMember: 1,
  // pinpoint readout options ("Additional Map Settings" menu)
  // hoverAuto: show the variable(s) matching the displayed layer; hv* = extra (or, with auto off, the full manual set)
  hoverOn: true, hoverAuto: true, hoverStyle: 'compact', hvSpeed: false, hvDir: false, hvGust: false, hvTemp: false,
  hvPres: false, hvPcp: false, hvPcpTot: false, hvRefl: false, hvCoord: false,
  dropPins: false };
const HOVER_KEYS = ['hoverOn', 'hoverAuto', 'hoverStyle', 'hvSpeed', 'hvDir', 'hvGust', 'hvTemp', 'hvPres', 'hvPcp', 'hvPcpTot', 'hvRefl', 'hvCoord'];
const UNITS = {
  kt:  { f: 1.943844, label: 'kt',   name: 'knots', ticks: [0, 10, 20, 30, 40, 50, 60, 80, 100] },
  mph: { f: 2.236936, label: 'mph',  name: 'mph',   ticks: [0, 20, 40, 60, 80, 100] },
  kmh: { f: 3.6,      label: 'km/h', name: 'km/h',  ticks: [0, 20, 40, 60, 80, 100, 140, 180] },
  ms:  { f: 1,        label: 'm/s',  name: 'm/s',   ticks: [0, 5, 10, 15, 20, 25, 30, 40, 50] }
};
const settings = Object.assign({}, DEFAULTS);
try {
  const saved = JSON.parse(localStorage.getItem('windSettings') || '{}');
  for (const k in DEFAULTS) if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) settings[k] = saved[k];
  if (!UNITS[settings.units]) settings.units = DEFAULTS.units;
  if (!['speed', 'gust', 'temp', 'precip', 'refl', 'msl', 'mslmin', 'mslmean', 'mslmax', 'off'].includes(settings.shade)) settings.shade = DEFAULTS.shade;
  if (settings.ensView !== 'member') settings.ensView = 'stats';
  settings.ensMember = Math.min(50, Math.max(1, parseInt(settings.ensMember, 10) || 1));
  if (!['1', '3', '6', '24', 'total'].includes(settings.precipPeriod)) settings.precipPeriod = DEFAULTS.precipPeriod;
  if (!['F', 'C'].includes(settings.tempUnit)) settings.tempUnit = 'F';
  if (!['in', 'mm'].includes(settings.precipUnit)) settings.precipUnit = 'in';
  if (!['compact', 'detailed'].includes(settings.hoverStyle)) settings.hoverStyle = 'compact';
} catch (e) {}
function saveSettings() { try { localStorage.setItem('windSettings', JSON.stringify(settings)); } catch (e) {} }
var pinCtl = null;
function refreshPins() { if (pinCtl) pinCtl.refresh(); }
function fmtSpeed(ms) { const u = UNITS[settings.units]; const v = ms * u.f; return (settings.units === 'ms' ? v.toFixed(1) : v.toFixed(0)) + ' ' + u.label; }
function fmtTemp(c) { return settings.tempUnit === 'F' ? (c * 9 / 5 + 32).toFixed(0) + '°F' : c.toFixed(1) + '°C'; }
function fmtPrecip(mm) {
  if (settings.precipUnit === 'mm') return (mm < 10 ? mm.toFixed(1) : mm.toFixed(0)) + ' mm';
  const i = mm / 25.4; return (i < 10 ? i.toFixed(2) : i.toFixed(1)) + ' in';
}
// trail length 1..10 -> per-frame fade (how much of the old trail survives each frame)
function trailFade() { return 0.80 + settings.trail * 0.0185; }

// ---------- map & basemap ----------
const map = L.map('map', { center: [30, 0], zoom: 2, minZoom: 1, maxZoom: 12, worldCopyJump: true, preferCanvas: true });
map.createPane('shade'); map.getPane('shade').style.zIndex = 350;
map.createPane('particles'); map.getPane('particles').style.zIndex = 420;
map.createPane('barbs'); map.getPane('barbs').style.zIndex = 430;
map.createPane('isobars'); map.getPane('isobars').style.zIndex = 425; map.getPane('isobars').style.pointerEvents = 'none';
map.createPane('pins'); map.getPane('pins').style.zIndex = 450;
map.createPane('coast'); map.getPane('coast').style.zIndex = 400; map.getPane('coast').style.pointerEvents = 'none';
const dataAttrib = 'Borders: Natural Earth';
const esriAttrib = 'Basemap &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
// Basemaps are label-free: place names come only from the "City names" layer (lines.js).
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const satAttrib = 'Basemap &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const dark = L.tileLayer(ESRI + 'Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { attribution: esriAttrib + ' | ' + dataAttrib, maxZoom: 16, crossOrigin: 'anonymous' }).addTo(map);
const light = L.tileLayer(ESRI + 'Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', { attribution: esriAttrib + ' | ' + dataAttrib, maxZoom: 16, crossOrigin: 'anonymous' });
const sat = L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: satAttrib + ' | ' + dataAttrib, maxZoom: 18, crossOrigin: 'anonymous' });
L.control.layers({ 'Dark (Esri)': dark, 'Light grey (Esri)': light, 'Satellite (Esri)': sat }, null, { position: window.innerWidth < 600 ? 'topleft' : 'topright' }).addTo(map);
// coastlines, borders, counties, grid etc. are drawn by lines.js in the 'coast' pane (above the colour shading)

// ---------- canvas layers ----------
function makeCanvas(pane) { return L.DomUtil.create('canvas', 'wind-canvas', map.getPane(pane)); }
const dpr = Math.min(window.devicePixelRatio || 1, 2);
const shadeCv = makeCanvas('shade'), partCv = makeCanvas('particles'), isoCv = makeCanvas('isobars'), barbCv = makeCanvas('barbs');
function fitCanvas(c, ratio) {
  const s = map.getSize();
  c.width = Math.round(s.x * ratio); c.height = Math.round(s.y * ratio);
  c.style.width = s.x + 'px'; c.style.height = s.y + 'px';
  L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
}

// ---------- data loading ----------
// Each forecast step = PNG images whose colour channels hold 8-bit scaled values:
//   wind_XXX.png: R=u, G=v, B=gust   met_XXX.png: R=2 m temp, G=MSL pressure, B=precip since run start
//   pcp_XXX.png:  R/G/B = precip in previous 3 h / 6 h / 24 h  (loaded only when the precip layer is on)
//   rad_XXX.png:  R = composite reflectivity (dBZ = v/2 - 32), G = precip in previous 1 h  (HRRR/RRFS only)
// Regional models (HRRR/RRFS) cover only part of the lat/lon box: wind_XXX.png alpha = 0 outside the model domain.
// Forecast data lives in a Cloudflare R2 bucket (DATA_BASE is set in config.js; 'data/' = served with the site).
// Paths in index.json are relative to that root; each run entry has its folder in "dir".
const DATA_BASE = window.DATA_BASE || 'data/';
function modelBase(m) { m = m || MODEL; return /^(https?:|data\/)/.test(m.path) ? m.path : DATA_BASE + m.path; }
function runDir(id) { const r = MODEL.runs.find(x => x.id === id); return (r && r.dir) || id; }
function runBase() { return modelBase() + runDir(meta.id) + '/'; }
function bust() { return '?v=' + encodeURIComponent(meta.generated + meta.res); }
const decodeCv = document.createElement('canvas');
async function pixelsOf(bmp) {
  // decode into pixels off the <img> path; one shared canvas avoids allocating a new one per image
  const w = bmp.width, h = bmp.height;
  decodeCv.width = w; decodeCv.height = h;
  const ctx = decodeCv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  if (bmp.close) bmp.close();
  return { w, h, px };
}
const bgControllers = new Set();   // abortable background (prefetch) downloads
function abortBackground() { bgControllers.forEach(c => c.abort()); bgControllers.clear(); }
async function loadImg(src, low) {
  if (window.createImageBitmap && (low || window.AbortController)) {
    const ac = low ? new AbortController() : null;
    if (ac) bgControllers.add(ac);
    try {
      const r = await fetch(src, { priority: low ? 'low' : 'auto', mode: 'cors', credentials: 'omit', signal: ac ? ac.signal : undefined });
      if (!r.ok) throw new Error('failed to load ' + src);
      return await pixelsOf(await createImageBitmap(await r.blob()));
    } catch (e) { if (e && e.name === 'AbortError') throw e; }
    finally { if (ac) bgControllers.delete(ac); }
  }
  return new Promise((res, rej) => {
    const img = new Image(); img.crossOrigin = 'anonymous';   // data host sends CORS headers (needed to read pixels)
    if (low) img.fetchPriority = 'low';
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
      res({ w: img.width, h: img.height, px: ctx.getImageData(0, 0, img.width, img.height).data });
    };
    img.onerror = () => rej(new Error('failed to load ' + src));
    img.src = src;
  });
}
function cacheGet(k) { if (!cache.has(k)) return null; const f = cache.get(k); cache.delete(k); cache.set(k, f); return f; }
function cachePut(k, f) { cache.set(k, f); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
function stepKey(i) {
  return MODEL.key + ':' + meta.id + ':' + meta.res + ':' + (isEnsMember() ? 'm' + memberNum() + ':' : '') + i;
}
const inflight = new Map();   // key -> promise, so a prefetch and a user request share one download
let fgLoads = 0;   // foreground (user-visible) loads in progress
function loadStep(i, low) {
  const key = stepKey(i);
  const hit = cacheGet(key); if (hit) return Promise.resolve(hit);
  if (inflight.has(key)) return inflight.get(key);
  const p = fetchStep(i, key, low).then(f => { cachePut(key, f); return f; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
async function fetchStep(i, key, low) {
  const grid = meta;
  const f = await fetchStepData(i, key, low);
  f.grid = grid;
  return f;
}
async function fetchStepData(i, key, low) {
  const st = meta.steps[i], n = String(st.hour).padStart(3, '0'), base = runBase(), bq = bust();
  // base + cache-buster are kept with the step so a late extra layer load still reads this run's folder
  if (isEnsMember()) {
    const mem = String(memberNum()).padStart(2, '0');
    const mb = memberBase(), bq2 = bust();
    const w = await loadImg(mb + 'm' + mem + '/wind_' + n + '.png' + bq2, low);
    return { key, st: memberStep(st), w: w.w, h: w.h, ens: null, wind: w.px, met: null, pcp: null, rad: null, iso: null, isoAll: null, base: mb + 'm' + mem + '/', bq: bq2 };
  }
  if (isEnsStats()) {
    const e = await loadImg(base + 'ens_' + n + '.png' + bq, low);
    return { key, st, w: e.w, h: e.h, ens: e.px, wind: null, met: null, pcp: null, rad: null, iso: null, isoAll: null, base, bq };
  }
  const [w, m] = await Promise.all([loadImg(base + 'wind_' + n + '.png' + bq, low), loadImg(base + 'met_' + n + '.png' + bq, low)]);
  return { key, st, w: w.w, h: w.h, wind: w.px, met: m.px, pcp: null, rad: null, iso: null, base, bq };
}
// Load the extra image a step needs for the layer on screen (precipitation periods / radar), so prefetched frames draw at once.
function warmExtras(f) {
  if (!f) return Promise.resolve();
  const mode = effShade(), jobs = [];
  if (mode === 'precip' && !isEns()) {
    const p = settings.precipPeriod, img = p === 'total' ? null : pcpImg(p);
    if (img === 'rad' && !f.rad) jobs.push(loadRad(f).catch(() => {}));
    else if (img === 'pcp' && !f.pcp) jobs.push(loadPcp(f).catch(() => {}));
  } else if (mode === 'refl' && hasRefl() && !f.rad) jobs.push(loadRad(f).catch(() => {}));
  if (isoOn() && !f.iso && !isEnsMember()) jobs.push(loadIso(f).catch(() => {}));
  return Promise.all(jobs);
}
// Background prefetch of the upcoming frames (and the one before), a couple at a time, never competing with the frame being shown.
let prefetchGen = 0, prefetchDir = 1;
const PREFETCH_AHEAD = 4;
function prefetchAround(i) {
  const gen = ++prefetchGen, n = meta.steps.length, order = [];
  for (let k = 1; k <= PREFETCH_AHEAD; k++) { const j = i + k * prefetchDir; if (j >= 0 && j < n) order.push(j); }
  const back = i - prefetchDir; if (back >= 0 && back < n) order.push(back);
  if (prefetchDir > 0 && i + PREFETCH_AHEAD >= n && n > 1) order.push(0);   // playback loops back to the start
  const queue = order.filter(j => !cache.has(stepKey(j)) || true);
  const worker = async () => {
    while (queue.length) {
      if (gen !== prefetchGen) return;
      if (fgLoads > 0) { await new Promise(r => setTimeout(r, 120)); continue; }   // let the hour the user asked for finish first
      const j = queue.shift();
      try { const f = await loadStep(j, true); if (gen !== prefetchGen) return; await warmExtras(f); } catch (e) {}
    }
  };
  worker();
}
async function loadPcp(f) {
  if (f.pcp) return f;
  const n = String(f.st.hour).padStart(3, '0');
  f.pcp = (await loadImg(f.base + 'pcp_' + n + '.png' + f.bq)).px; return f;
}
function loadRad(f) {
  if (f.rad) return Promise.resolve(f);
  const n = String(f.st.hour).padStart(3, '0');
  return f._radP || (f._radP = loadImg(f.base + 'rad_' + n + '.png' + f.bq).then(r => { f.rad = r.px; return f; }, e => { f._radP = null; throw e; }));
}
function decodeIso(j) {
  // decode delta-encoded integer tenths of a degree
  (j.lines || []).forEach(l => {
    const d = l.d, pts = new Float32Array(d.length); let x = 0, y = 0, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let k = 0; k < d.length; k += 2) { x += d[k]; y += d[k + 1]; pts[k] = x / 10; pts[k + 1] = y / 10;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    l.pts = pts; l.bb = [x0 / 10, y0 / 10, x1 / 10, y1 / 10]; delete l.d;
  });
  return j;
}
function isoKind() { return ({ mslmin: 'min', mslmean: 'mean', mslmax: 'max' })[effShade()] || 'min'; }
function pickIso(f) { if (f && f.isoAll) f.iso = f.isoAll[isoKind()] || f.isoAll.min; }
async function loadIso(f) {
  if (f.isoAll) { pickIso(f); return f; }
  if (f.iso) return f;
  const n = String(f.st.hour).padStart(3, '0');
  const j = await fetch(f.base + 'isobars_' + n + '.json' + f.bq).then(r => r.json());
  if (j.min) { f.isoAll = { min: decodeIso(j.min), mean: decodeIso(j.mean || j.min), max: decodeIso(j.max || j.min) }; pickIso(f); }
  else f.iso = decodeIso(j);
  return f;
}

// ---------- field sampling (bilinear on the 8-bit values) ----------
// returns [x0, x1, y0, y1 indices, weights] for a lat/lon, or null
function cell(lat, lon) {
  if (!field || lat > 90 || lat < -90 || field.w !== meta.width) return null;   // (step of a previous model/grid still shown)
  lon = ((lon + 180) % 360 + 360) % 360 - 180;
  const x = (lon - meta.lon0) / meta.dlon, y = (meta.lat0 - lat) / meta.dlat;
  if (meta.global === false && (x < 0 || y < 0 || x > field.w - 1 || y > field.h - 1)) return null;   // outside a regional model
  const x0 = Math.min(Math.floor(x), field.w - 1), y0 = Math.min(Math.floor(y), field.h - 2), fx = x - x0, fy = y - y0;
  const W = field.w, x1 = meta.global === false ? Math.min(x0 + 1, W - 1) : (x0 + 1) % W;
  const c = [(y0 * W + x0) * 4, (y0 * W + x1) * 4, ((y0 + 1) * W + x0) * 4, ((y0 + 1) * W + x1) * 4,
          (1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
  // masked grids: all 4 surrounding points must be inside the model domain (alpha of the wind image)
  if (meta.masked) { const px = field.wind; if (!px[c[0] + 3] || !px[c[1] + 3] || !px[c[2] + 3] || !px[c[3] + 3]) return null; }
  return c;
}
function bil(px, c, ch) { return px[c[0] + ch] * c[4] + px[c[1] + ch] * c[5] + px[c[2] + ch] * c[6] + px[c[3] + ch] * c[7]; }
const lin = (b, lo, hi) => lo + b / 255 * (hi - lo);
const sq = (b, mx) => { const t = b / 255; return t * t * mx; };
// wind [u,v] m/s or null
function sample(lat, lon) {
  const c = cell(lat, lon); if (!c || !field.wind) return null; const s = field.st;
  return [lin(bil(field.wind, c, 0), s.uMin, s.uMax), lin(bil(field.wind, c, 1), s.vMin, s.vMax)];
}
function sampleGust(lat, lon) {
  const s = field && field.st; if (!s || s.gMax === undefined) return null;
  const c = cell(lat, lon); return c ? lin(bil(field.wind, c, 2), s.gMin, s.gMax) : null;
}
function sampleTemp(lat, lon) { const c = cell(lat, lon); return c ? lin(bil(field.met, c, 0), field.st.tMin, field.st.tMax) : null; }
// A single lightly smoothed pressure grid is shared by colours, isobars, centres and readouts.
// Smoothing at full resolution removes small 8-bit steps while preserving pressure centres.
const pressureCache = [];
function pressureGrid(f, channel) {
  if (!f) return null;
  let px, ch, lo, hi;
  if (f.ens) {
    ch = channel == null ? 0 : channel;
    px = f.ens; lo = f.st.pLo != null ? f.st.pLo : 870; hi = f.st.pHi != null ? f.st.pHi : 1080;
  } else if (f.met) {
    ch = 1; px = f.met; lo = f.st.pMin; hi = f.st.pMax;
  } else if (f.wind && f.key.includes(':m')) {
    ch = 3; px = f.wind; const g0 = f.grid || meta;
    lo = g0.pLo != null ? g0.pLo : 870; hi = g0.pHi != null ? g0.pHi : 1080;
  } else return null;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const cache = f.pressureGrids || (f.pressureGrids = {});
  if (cache[ch]) return cache[ch];

  const g = f.grid || meta, W = f.w, H = f.h;
  const regional = g.global === false, scale = (hi - lo) / 255;
  let z = new Float32Array(W * H);
  for (let k = 0, o = 0; k < z.length; k++, o += 4) {
    z[k] = g.masked && f.wind && !f.wind[o + 3] ? NaN : lo + px[o + ch] * scale;
  }

  // Sliding averages run in linear time even on the high-resolution grids.
  // Horizontal pass; vertical pass accumulates whole rows for better memory access.
  function blur(src, horizontal, radius) {
    if (radius <= 0) return src;
    const dst = new Float32Array(src.length);
    if (!g.masked || !f.wind) {
      if (horizontal) {
        const count = 2 * radius + 1;
        for (let j = 0; j < H; j++) {
          const base = j * W;
          let sum = 0;
          for (let q = -radius; q <= radius; q++) {
            const x = regional ? Math.max(0, Math.min(W - 1, q)) : (q + W) % W;
            sum += src[base + x];
          }
          for (let i = 0; i < W; i++) {
            dst[base + i] = sum / count;
            let enter = i + radius + 1, leave = i - radius;
            if (enter >= W) enter = regional ? W - 1 : enter - W;
            if (leave < 0) leave = regional ? 0 : leave + W;
            sum += src[base + enter] - src[base + leave];
          }
        }
        return dst;
      }
      const sums = new Float64Array(W), count = 2 * radius + 1;
      for (let q = -radius; q <= radius; q++) {
        const y = Math.max(0, Math.min(H - 1, q)), base = y * W;
        for (let i = 0; i < W; i++) sums[i] += src[base + i];
      }
      for (let j = 0; j < H; j++) {
        const base = j * W;
        const enter = Math.min(H - 1, j + radius + 1) * W;
        const leave = Math.max(0, j - radius) * W;
        for (let i = 0; i < W; i++) {
          dst[base + i] = sums[i] / count;
          sums[i] += src[enter + i] - src[leave + i];
        }
      }
      return dst;
    }
    // Regional edges: ignore masked cells and preserve the model boundary.
    {
      const sums = new Float64Array(W), counts = new Int32Array(W);
      if (horizontal) {
        for (let j = 0; j < H; j++) {
          const base = j * W;
          let sum = 0, count = 0;
          for (let q = 0; q <= Math.min(W - 1, radius); q++) {
            const v = src[base + q]; if (v === v) { sum += v; count++; }
          }
          for (let i = 0; i < W; i++) {
            const k = base + i;
            dst[k] = src[k] === src[k] && count ? sum / count : NaN;
            const enter = i + radius + 1, leave = i - radius;
            if (enter < W) { const v = src[base + enter]; if (v === v) { sum += v; count++; } }
            if (leave >= 0) { const v = src[base + leave]; if (v === v) { sum -= v; count--; } }
          }
        }
      } else {
        for (let q = 0; q <= Math.min(H - 1, radius); q++) {
          for (let i = 0; i < W; i++) {
            const v = src[q * W + i]; if (v === v) { sums[i] += v; counts[i]++; }
          }
        }
        for (let j = 0; j < H; j++) {
          const base = j * W, enter = j + radius + 1, leave = j - radius;
          for (let i = 0; i < W; i++) {
            const k = base + i;
            dst[k] = src[k] === src[k] && counts[i] ? sums[i] / counts[i] : NaN;
            if (enter < H) { const v = src[enter * W + i]; if (v === v) { sums[i] += v; counts[i]++; } }
            if (leave >= 0) { const v = src[leave * W + i]; if (v === v) { sums[i] -= v; counts[i]--; } }
          }
        }
      }
      return dst;
    }
  }
  if (!regional && g.dlon >= 0.5) {
    // Weighted 1-2-1 filter for the coarser grids.
    const smooth3 = (src, horizontal) => {
      const dst = new Float32Array(src.length);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const k = j * W + i, v = src[k];
        if (v !== v) { dst[k] = NaN; continue; }
        const a = horizontal ? src[j * W + (i + W - 1) % W] : src[Math.max(0, j - 1) * W + i];
        const b = horizontal ? src[j * W + (i + 1) % W] : src[Math.min(H - 1, j + 1) * W + i];
        let sum = 2 * v, n = 2;
        if (a === a) { sum += a; n++; }
        if (b === b) { sum += b; n++; }
        dst[k] = sum / n;
      }
      return dst;
    };
    z = smooth3(smooth3(z, true), false);
  } else {
    const rx = Math.max(1, Math.round((regional ? 0.16 : 0.3) / g.dlon));
    const ry = Math.max(1, Math.round((regional ? 0.12 : 0.3) / g.dlat));
    for (let pass = 0; pass < 2; pass++) {
      z = blur(z, true, rx);
      z = blur(z, false, ry);
    }
  }
  cache[ch] = z;
  pressureCache.push({ f, ch });
  while (pressureCache.length > 8) {
    const old = pressureCache.shift();
    if (old.f.pressureGrids) delete old.f.pressureGrids[old.ch];
  }
  return z;
}
function pressureBil(z, c) {
  const a = z[c[0] >> 2], b = z[c[1] >> 2], d = z[c[2] >> 2], e = z[c[3] >> 2];
  return a * c[4] + b * c[5] + d * c[6] + e * c[7];
}

function sampleEns(lat, lon, ch) {
  const c = cell(lat, lon); if (!c || !field.ens) return null;
  const z = pressureGrid(field, ch);
  return z ? pressureBil(z, c) : null;
}
function samplePres(lat, lon) {
  const c = cell(lat, lon); if (!c) return null;
  if (isEnsStats()) return sampleEns(lat, lon, ({ mslmin: 0, mslmean: 1, mslmax: 2 })[effShade()] || 0);
  const z = pressureGrid(field);
  return z ? pressureBil(z, c) : null;
}
function sampleAcc(lat, lon) { const c = cell(lat, lon); return c ? sq(bil(field.met, c, 2), field.st.aMax) : null; }
const PCH = { '1': [1, 'r1Max', 'rad'], '3': [0, 'r3Max', 'pcp'], '6': [1, 'r6Max', 'pcp'], '24': [2, 'r24Max', 'pcp'] };
function samplePcp(lat, lon, period) {
  if (period === 'total') return sampleAcc(lat, lon);
  if (!field) return null; const [ch, k, img] = PCH[period], mx = field.st[k], px = field[img]; if (mx == null || !px) return null;
  const c = cell(lat, lon); return c ? sq(bil(px, c, ch), mx) : null;
}
// composite reflectivity (dBZ); nearest point, null where no echo (< 5 dBZ)
function sampleRefl(lat, lon) {
  if (!field || !field.rad) return null; const c = cell(lat, lon); if (!c) return null;
  const px = field.rad, b0 = px[c[0]], b1 = px[c[1]], b2 = px[c[2]], b3 = px[c[3]];
  if (b0 && b1 && b2 && b3) return (b0 * c[4] + b1 * c[5] + b2 * c[6] + b3 * c[7]) / 2 - 32;   // echo all round: smooth
  const k = c[4] >= c[5] && c[4] >= c[6] && c[4] >= c[7] ? 0 : c[5] >= c[6] && c[5] >= c[7] ? 1 : c[6] >= c[7] ? 2 : 3;
  const b = px[c[k]]; return b ? b / 2 - 32 : null;                                               // edge of an echo: nearest
}
function pcpImg(p) { return PCH[p] ? PCH[p][2] : null; }
// precip period actually shown at this step (falls back when the chosen one isn't available)
function pcpAvail(p, st) { if (MODEL && !MODEL.pcp.includes(p)) return false; return p === 'total' ? st.hour > 0 : st[PCH[p][1]] != null; }
// colour layer actually shown: a layer the current model lacks (e.g. gust in AIFS) falls back to wind speed
// (the saved choice is kept, so switching back to a model that has it brings it back)
function hasGust() { return isEnsMember() || !MODEL || MODEL.gust; }
function hasRefl() { return !!(MODEL && MODEL.refl); }
function isEns() { return !!(MODEL && MODEL.ens); }
function ensMembers() { return (MODEL && MODEL.members) || null; }
function isEnsMember() { return isEns() && settings.ensView === 'member' && !!ensMembers(); }
function isEnsStats() { return isEns() && !isEnsMember(); }
function hasWind() { return isEnsMember() || !MODEL || MODEL.wind !== false; }
function memberNum() {
  const n = (ensMembers() && ensMembers().nMembers) || 50;
  return Math.min(n, Math.max(1, parseInt(settings.ensMember, 10) || 1));
}
function memberBase() {
  const m = ensMembers();
  const path = (m && m.path) || 'ens/members/';
  return (/^(https?:|data\/)/.test(path) ? path : DATA_BASE + path) + m.dir + '/';
}
function memberStep(st) {
  // meta.steps[i].m is [uMin,uMax,vMin,vMax,gMin,gMax] per member (0-based)
  const sc = st && st.m && st.m[memberNum() - 1];
  if (!sc) return st;
  return { hour: st.hour, valid: st.valid, gustPeriod: st.gustPeriod,
    uMin: sc[0], uMax: sc[1], vMin: sc[2], vMax: sc[3], gMin: sc[4], gMax: sc[5] };
}
const ENS_SHADES = ['mslmin', 'mslmean', 'mslmax'];
const MEMBER_SHADES = ['speed', 'gust', 'msl', 'off'];
function effShade() {
  if (isEnsMember()) return MEMBER_SHADES.includes(settings.shade) ? settings.shade : 'speed';
  if (isEnsStats()) return ENS_SHADES.includes(settings.shade) ? settings.shade : 'mslmin';
  if (ENS_SHADES.includes(settings.shade) || settings.shade === 'msl') return 'speed';
  if (settings.shade === 'gust' && !hasGust()) return 'speed';
  if (settings.shade === 'refl' && !hasRefl()) return 'precip';
  return settings.shade;
}
function isoOn() { return isEnsStats() ? settings.ensIso : settings.isobars; }
function effPeriod() {
  const st = meta && meta.steps[stepIdx]; if (!st) return settings.precipPeriod;
  const want = settings.precipPeriod;
  if (pcpAvail(want, st)) return want;
  for (const p of { '1': ['3', '6'], '3': ['1', '6'], '6': ['3'], '24': ['6', '3'] }[want] || []) if (pcpAvail(p, st)) return p;
  return null;
}
// screen geometry helpers: in Web Mercator, lon is linear in x and lat depends only on y
function viewGeom() {
  const s = map.getSize();
  const lonL = map.containerPointToLatLng([0, 0]).lng, lonR = map.containerPointToLatLng([s.x, 0]).lng;
  const rowLat = new Float32Array(s.y + 1);
  for (let y = 0; y <= s.y; y++) rowLat[y] = map.containerPointToLatLng([0, y]).lat;
  return { w: s.x, h: s.y, lonL, dLon: (lonR - lonL) / s.x, rowLat };
}

// ---------- colour scales ----------
function makeLut(scale, lo, hi) {   // linear-interpolated LUT for integer values lo..hi
  const n = hi - lo + 1, lut = new Uint8Array(n * 3);
  for (let k = 0; k < n; k++) {
    const v = lo + k; let j = 0; while (j < scale.length - 2 && v > scale[j + 1][0]) j++;
    const [k0, c0] = scale[j], [k1, c1] = scale[j + 1], t = Math.min(1, Math.max(0, (v - k0) / (k1 - k0)));
    for (let ch = 0; ch < 3; ch++) lut[k * 3 + ch] = Math.round(c0[ch] + (c1[ch] - c0[ch]) * t);
  }
  return lut;
}
const LUT = makeLut([[0,[98,113,183]],[5,[57,97,159]],[10,[74,148,169]],[15,[77,141,123]],[20,[83,165,83]],[25,[53,159,53]],
  [30,[167,157,81]],[35,[159,127,58]],[40,[161,108,92]],[50,[129,58,78]],[60,[175,80,136]],[70,[117,74,147]],[85,[109,97,163]],[100,[230,230,230]]], 0, 100);
// temperature in °F, -40..120
const TLUT = makeLut([[-40,[235,225,255]],[-20,[190,150,235]],[0,[130,80,200]],[10,[80,70,190]],[20,[50,110,220]],[32,[70,170,240]],
  [40,[80,200,200]],[50,[70,180,110]],[60,[150,205,80]],[70,[240,220,70]],[80,[245,160,50]],[90,[230,90,40]],[100,[190,30,40]],[110,[140,10,60]],[120,[100,0,80]]], -40, 120);
// radar-like precipitation colours; thresholds depend on unit and period
const PCOL = [[170,225,170],[110,200,110],[50,165,60],[25,125,45],[230,230,60],[245,195,50],[245,145,35],[230,80,30],[205,30,40],[170,20,90],[150,50,190],[200,140,240],[245,225,255]];
const PTHR = {
  in: { int: [0.01,0.02,0.05,0.1,0.15,0.25,0.5,0.75,1,1.5,2,3,4], total: [0.05,0.1,0.25,0.5,1,1.5,2,3,4,6,8,12,20] },
  mm: { int: [0.1,0.5,1,2,4,6,10,15,20,30,50,75,100], total: [1,2.5,5,10,20,30,50,75,100,150,200,300,500] }
};
// radar reflectivity colours (dBZ), NWS-like
const RTHR = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70];
const RCOL = [[4,233,231],[1,159,244],[3,0,244],[2,253,2],[1,197,1],[0,142,0],[253,248,2],[229,188,0],[253,149,0],[253,0,0],[212,0,0],[188,0,0],[248,0,253],[152,84,198]];
function rIndex(dbz) { let k = -1; while (k + 1 < RTHR.length && dbz >= RTHR[k + 1]) k++; return k; }
// MSLP (hPa): discrete 4 hPa bands whose edges coincide with the main isobars.
const MSL_LO = 940, MSL_HI = 1052;
// Classic Rainbow
const MSL_COLORS = [
  [241,192,237], // 940–944
  [227,157,221], // 944–948
  [213,122,211], // 948–952
  [191,85,189], // 952–956
  [173,44,174], // 956–960
  [132,49,175], // 960–964
  [95,40,188], // 964–968
  [79,72,218], // 968–972
  [2,89,191], // 972–976
  [31,112,229], // 976–980
  [19,142,219], // 980–984
  [18,169,212], // 984–988
  [24,188,183], // 988–992
  [18,157,134], // 992–996
  [7,179,110], // 996–1000
  [61,192,50], // 1000–1004
  [127,211,44], // 1004–1008
  [187,225,47], // 1008–1012
  [250,236,78], // 1012–1016
  [251,202,25], // 1016–1020
  [254,168,49], // 1020–1024
  [252,132,51], // 1024–1028
  [242,94,40], // 1028–1032
  [220,53,37], // 1032–1036
  [195,31,77], // 1036–1040
  [170,20,107], // 1040–1044
  [133,13,90], // 1044–1048
  [95,6,72] // 1048 and above
];
const MSL_TICKS = Array.from({ length: (MSL_HI - MSL_LO) / 8 + 1 }, (_, i) => MSL_LO + i * 8);
function mslBand(hpa) {
  const k = Math.floor((hpa - MSL_LO) / 4);
  return MSL_COLORS[Math.max(0, Math.min(MSL_COLORS.length - 1, k))];
}
function pThresholds(period) { return PTHR[settings.precipUnit][period === 'total' ? 'total' : 'int']; }
function pIndex(mm, thr) {  // -1 = transparent
  const v = settings.precipUnit === 'in' ? mm / 25.4 : mm; let k = -1;
  while (k + 1 < thr.length && v >= thr[k + 1]) k++; return k;
}

// while switching models the previous model's step is still on screen for a moment: don't
// mix it with the new model's layers (it is redrawn as soon as the new step has loaded)
function stale() { return !!(field && MODEL && !field.key.startsWith(MODEL.key + ':')); }
// ---------- colour shading ----------
function drawShade() {
  fitCanvas(shadeCv, 1);
  const ctx = shadeCv.getContext('2d'); ctx.clearRect(0, 0, shadeCv.width, shadeCv.height);
  const mode = effShade();
  if (!field || mode === 'off' || stale()) return;
  if (mode === 'gust' && field.st.gMax === undefined) return;
  let period = null, thr = null;
  if (mode === 'precip') {
    period = effPeriod(); if (!period) return;
    const img = pcpImg(period);
    if (img && !field[img]) { const f = field; (img === 'rad' ? loadRad(f) : loadPcp(f)).then(() => { if (f === field) { drawShade(); } }); return; }
    thr = pThresholds(period);
  }
  if (mode === 'refl' && !field.rad) { const f = field; loadRad(f).then(() => { if (f === field) drawShade(); }); return; }
  const g = viewGeom(), R = 3, sw = Math.ceil(g.w / R), sh = Math.ceil(g.h / R);
  const off = document.createElement('canvas'); off.width = sw; off.height = sh;
  const octx = off.getContext('2d'), im = octx.createImageData(sw, sh), d = im.data;
  for (let j = 0; j < sh; j++) {
    const lat = g.rowLat[Math.min(g.h, j * R + 1)];
    for (let i = 0; i < sw; i++) {
      const lon = g.lonL + (i * R + 1) * g.dLon, o = (j * sw + i) * 4;
      let r, gg, b, a;
      if (mode === 'speed' || mode === 'gust') {
        let ms;
        if (mode === 'gust') ms = sampleGust(lat, lon); else { const p = sample(lat, lon); ms = p && Math.hypot(p[0], p[1]); }
        if (ms === null) continue;
        const k = Math.min(100, Math.round(ms * MS2KT)) * 3; r = LUT[k]; gg = LUT[k + 1]; b = LUT[k + 2]; a = 150;
      } else if (mode === 'temp') {
        const c = sampleTemp(lat, lon); if (c === null) continue;
        const k = (Math.min(120, Math.max(-40, Math.round(c * 9 / 5 + 32))) + 40) * 3; r = TLUT[k]; gg = TLUT[k + 1]; b = TLUT[k + 2]; a = 165;
      } else if (mode === 'refl') {
        const z = sampleRefl(lat, lon); if (z === null) continue;
        const k = rIndex(z); if (k < 0) continue;
        [r, gg, b] = RCOL[k]; a = 200;
      } else if (mode === 'msl' || ENS_SHADES.includes(mode)) {
        const hpa = mode === 'msl' ? samplePres(lat, lon) : sampleEns(lat, lon, mode === 'mslmin' ? 0 : mode === 'mslmean' ? 1 : 2);
        if (hpa === null) continue;
        [r, gg, b] = mslBand(hpa); a = 212;
      } else {
        const mm = samplePcp(lat, lon, period); if (mm === null) continue;
        const k = pIndex(mm, thr); if (k < 0) continue;
        [r, gg, b] = PCOL[k]; a = 215;
      }
      d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = a;
    }
  }
  octx.putImageData(im, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, sw * R, sh * R);
}

// ---------- wind barbs ----------
// Meteorological convention: staff points toward where the wind comes FROM.
// Pennant = 50 kt, full barb = 10 kt, half barb = 5 kt. Feathers on the
// low-pressure side (left looking downwind) in the N. hemisphere, mirrored in the S.
function drawBarb(ctx, x, y, u, v, lat, size) {
  const kt = Math.hypot(u, v) * MS2KT;
  let r = Math.round(kt / 5) * 5;
  if (r < 5) { ctx.beginPath(); ctx.arc(x, y, size * 0.12, 0, 2 * Math.PI); ctx.stroke(); return; }
  const mag = Math.hypot(u, v);
  const dx = -u / mag, dy = v / mag;               // screen unit vector toward the source (y down)
  const side = lat >= 0 ? 1 : -1;
  const px = -dy * side, py = dx * side;            // perpendicular for feathers
  const L = size, ex = x + dx * L, ey = y + dy * L;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.stroke();
  const flen = L * 0.42, gap = L * 0.14;
  let pos = 0; // distance back from the tip
  ctx.beginPath();
  while (r >= 50) {             // pennants (filled triangles)
    const bx = ex - dx * pos, by = ey - dy * pos, cx2 = ex - dx * (pos + gap * 1.4), cy2 = ey - dy * (pos + gap * 1.4);
    ctx.moveTo(bx, by); ctx.lineTo(bx + px * flen, by + py * flen); ctx.lineTo(cx2, cy2); ctx.closePath();
    pos += gap * 1.4 + gap * 0.5; r -= 50;
  }
  ctx.fill();
  ctx.beginPath();
  const tilt = 0.35;
  if (pos === 0 && r === 5) pos = gap;  // a lone half barb sits a little in from the tip
  while (r >= 10) {
    const bx = ex - dx * pos, by = ey - dy * pos;
    ctx.moveTo(bx, by); ctx.lineTo(bx + px * flen + dx * flen * tilt, by + py * flen + dy * flen * tilt);
    pos += gap; r -= 10;
  }
  if (r >= 5) {
    const bx = ex - dx * pos, by = ey - dy * pos;
    ctx.moveTo(bx, by); ctx.lineTo(bx + px * flen * 0.5 + dx * flen * 0.5 * tilt, by + py * flen * 0.5 + dy * flen * 0.5 * tilt);
  }
  ctx.stroke();
}
function drawBarbs() {
  fitCanvas(barbCv, dpr);
  const ctx = barbCv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, barbCv.width, barbCv.height);
  if (!field || !settings.barbs || !hasWind() || stale()) return;
  const z = map.getZoom(), pxPerDeg = 256 * Math.pow(2, z) / 360;
  const spacingPx = 52;
  // thin barbs: take every n-th model grid point so they are ~spacingPx apart
  const n = Math.max(1, Math.ceil(spacingPx / (pxPerDeg * meta.dlon)));
  const stepDeg = n * meta.dlon;
  const b = map.getBounds().pad(0.05);
  const latMin = Math.max(-85, b.getSouth()), latMax = Math.min(85, b.getNorth());
  const size = 22;
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 1.3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  let lat = Math.ceil(latMax / stepDeg) * stepDeg;
  let count = 0;
  while (lat >= latMin && count < 6000) {
    for (let lon = Math.floor(b.getWest() / stepDeg) * stepDeg; lon <= b.getEast(); lon += stepDeg) {
      const polar = Math.abs(lat) >= 60 ? 1 / Math.max(0.08, Math.cos(lat * Math.PI / 180)) : 1;
      const every = Math.max(1, Math.round(polar));
      if (every > 1 && Math.round(lon / stepDeg) % every !== 0) continue;
      const p = sample(lat, lon); if (!p) continue;
      const pt = map.latLngToContainerPoint([lat, lon]);
      drawBarb(ctx, pt.x, pt.y, p[0], p[1], lat, size); count++;
    }
    // next row: keep the on-screen vertical spacing ~ the horizontal spacing (Mercator stretch)
    const k = Math.max(1, Math.round(n * Math.cos(lat * Math.PI / 180)));
    lat -= k * meta.dlat;
    lat = Math.round(lat / meta.dlat) * meta.dlat;
  }
}

// All contours and centre values come from the same decoded grid as shading and pins.
// Stored files only suggest where to look for H/L centres; this also fixes older runs.
function pressureIsobars(f) {
  const iso = f.iso;
  const g = f.grid || meta, W0 = f.w, H0 = f.h;
  // Trace only the visible area plus a margin, at the full resolution of the pressure grid.
  const view = map.getBounds();
  const regionFor = pad => {
    const dx = (view.getEast() - view.getWest()) * pad;
    const dy = (view.getNorth() - view.getSouth()) * pad;
    const west = view.getWest() - dx, east = view.getEast() + dx;
    const north = view.getNorth() + dy, south = view.getSouth() - dy;
    const y0 = Math.max(0, Math.floor((g.lat0 - north) / g.dlat) - 1);
    const y1 = Math.min(H0 - 2, Math.floor((g.lat0 - south) / g.dlat) + 1);
    let x0 = Math.floor((west - g.lon0) / g.dlon) - 1;
    let x1 = Math.floor((east - g.lon0) / g.dlon) + 1;
    let fullX = false;
    if (g.global === false) {
      x0 = Math.max(0, x0); x1 = Math.min(W0 - 2, x1);
    } else if (x1 - x0 + 1 >= W0) {
      fullX = true; x0 = 0; x1 = W0 - 1;
    } else {
      const shift = Math.floor(x0 / W0) * W0;
      x0 -= shift; x1 -= shift;
    }
    return { y0, y1, x0, x1, fullX };
  };
  const visibleRegion = regionFor(0);
  if (iso.pressureLines) {
    const c = iso.region, v = visibleRegion;
    if (v.y0 >= c.y0 && v.y1 <= c.y1) {
      if (c.fullX) return iso;
      if (!v.fullX) {
        for (const shift of [-W0, 0, W0]) {
          if (v.x0 + shift >= c.x0 && v.x1 + shift <= c.x1) return iso;
        }
      }
    }
  }
  const region = regionFor(0.2);

  let px, ch, lo, hi;
  if (f.ens) {
    px = f.ens;
    ch = f.isoAll && iso === f.isoAll.mean && iso !== f.isoAll.min ? 1 : f.isoAll && iso === f.isoAll.max && iso !== f.isoAll.min ? 2 : 0;
    lo = f.st.pLo != null ? f.st.pLo : 870; hi = f.st.pHi != null ? f.st.pHi : 1080;
  } else if (f.met) {
    px = f.met; ch = 1; lo = f.st.pMin; hi = f.st.pMax;
  } else if (f.wind && f.key.includes(':m')) {
    px = f.wind; ch = 3;
    lo = g.pLo != null ? g.pLo : 870; hi = g.pHi != null ? g.pHi : 1080;
  }
  if (!px || !Number.isFinite(lo) || !Number.isFinite(hi)) { iso.lines = []; iso.hl = []; return iso; }
  const regional = g.global === false, wrap = !regional;
  const sx = 1, sy = 1;
  const W = W0, H = H0;
  const z = pressureGrid(f, ch);
  if (queuePressureWorker(f, iso, ch)) return iso;

  const dlon = g.dlon * sx, dlat = g.dlat * sy;
  const groups = new Map();
  const cols = wrap ? W : W - 1;
  const ranges = [];
  if (region.x1 < W) ranges.push([region.x0, region.x1]);
  else {
    ranges.push([region.x0, W - 1]);
    ranges.push([0, region.x1 - W]);
  }
  // Edge ids: horizontal and vertical edges of the contour grid.
  function edgeId(i, j, vertical) {
    if (wrap && i === W) i = 0;
    return (j * W + i) * 2 + vertical;
  }
  for (let j = region.y0; j <= region.y1; j++) {
    const lat0 = g.lat0 - j * dlat, lat1 = lat0 - dlat;
    if (!regional && (lat0 < -85 || lat1 > 85)) continue;
   for (let ri = 0; ri < ranges.length; ri++) {
    const range = ranges[ri];
    for (let i = range[0]; i <= range[1]; i++) {
      const i1 = i + 1 === W && wrap ? 0 : i + 1;
      const k0 = j * W;
      const a = z[k0 + i], b = z[k0 + i1], c = z[k0 + W + i1], d = z[k0 + W + i];
      if (a !== a || b !== b || c !== c || d !== d) continue;
      const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      let lev = Math.floor(mn / 2) * 2 + 2;
      if (lev > mx) continue;
      for (; lev <= mx; lev += 2) {
        const code = (a >= lev ? 8 : 0) | (b >= lev ? 4 : 0) | (c >= lev ? 2 : 0) | (d >= lev ? 1 : 0);
        if (code === 0 || code === 15) continue;
        let gr = groups.get(lev);
        if (!gr) { gr = []; groups.set(lev, gr); }
        const pts = new Array(4);
        // 0 top, 1 right, 2 bottom, 3 left
        const point = e => {
          let x, y, id;
          if (e === 0 || e === 2) {
            const yy = e === 0 ? j : j + 1, v0 = e === 0 ? a : d, v1 = e === 0 ? b : c;
            x = i + (lev - v0) / (v1 - v0); y = yy;
            id = edgeId(i, yy, 0);
          } else {
            const xx = e === 3 ? i : i + 1, v0 = e === 3 ? a : b, v1 = e === 3 ? d : c;
            x = xx; y = j + (lev - v0) / (v1 - v0);
            id = edgeId(xx, j, 1);
          }
          // At an exact corner, adjacent edges of the same level can share a point.
          x = g.lon0 + x * dlon; y = g.lat0 - y * dlat;
          return { id, x, y };
        };
        const add = (e0, e1) => {
          const p = pts[e0] || (pts[e0] = point(e0)), q = pts[e1] || (pts[e1] = point(e1));
          gr.push(p.id, p.x, p.y, q.id, q.x, q.y);
        };
        const centerHigh = (a + b + c + d) / 4 >= lev;
        switch (code) {
          case 1: case 14: add(2, 3); break;
          case 2: case 13: add(1, 2); break;
          case 3: case 12: add(1, 3); break;
          case 4: case 11: add(0, 1); break;
          case 6: case 9: add(0, 2); break;
          case 7: case 8: add(0, 3); break;
          case 5:
            // b (4) and d (1) high
            if (centerHigh) { add(0, 3); add(1, 2); }
            else { add(0, 1); add(2, 3); }
            break;
          case 10:
            // a (8) and c (2) high
            if (centerHigh) { add(0, 1); add(2, 3); }
            else { add(0, 3); add(1, 2); }
            break;
        }
      }
    }
   }
  }

  const out = [];
  for (const [v, segs] of groups) {
    const n = segs.length / 6, used = new Uint8Array(n), adj = new Map();
    for (let k = 0; k < n; k++) {
      for (let e = 0; e < 2; e++) {
        // Include longitude at the dateline so adjoining wrapped cells remain separate polylines.
        const id = segs[k * 6 + e * 3];
        const old = adj.get(id);
        if (old === undefined) adj.set(id, k);
        else if (typeof old === 'number') adj.set(id, [old, k]);
        else old.push(k);
      }
    }
    const build = (start, startEnd) => {
      const pts = [];
      let k = start, end = startEnd;
      pts.push(segs[k * 6 + end * 3 + 1], segs[k * 6 + end * 3 + 2]);
      while (k !== -1 && !used[k]) {
        used[k] = 1;
        const other = 1 - end, off = k * 6 + other * 3;
        pts.push(segs[off + 1], segs[off + 2]);
        const list = adj.get(segs[off]);
        let next = -1, nextEnd = 0;
        const candidates = Array.isArray(list) ? list : [list];
        for (const c of candidates) {
          if (c === undefined || used[c]) continue;
          if (segs[c * 6] === segs[off]) { next = c; nextEnd = 0; break; }
          if (segs[c * 6 + 3] === segs[off]) { next = c; nextEnd = 1; break; }
        }
        if (next !== -1) {
          const no = next * 6 + nextEnd * 3;
          // The longitude wraps from +180 to -180 at the dateline.
          if (Math.abs(segs[no + 1] - segs[off + 1]) > 180) next = -1;
        }
        k = next; end = nextEnd;
      }
      if (pts.length < 4) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let q = 0; q < pts.length; q += 2) {
        if (pts[q] < x0) x0 = pts[q]; if (pts[q] > x1) x1 = pts[q];
        if (pts[q + 1] < y0) y0 = pts[q + 1]; if (pts[q + 1] > y1) y1 = pts[q + 1];
      }
      // Drop tiny closed specks caused by noise.
      out.push({ v, pts: new Float32Array(pts), bb: [x0, y0, x1, y1], minor: v % 4 !== 0 });
    };
    for (let k = 0; k < n; k++) {
      if (used[k]) continue;
      for (let e = 0; e < 2 && !used[k]; e++) {
        if (!Array.isArray(adj.get(segs[k * 6 + e * 3]))) build(k, e);
      }
    }
    for (let k = 0; k < n; k++) if (!used[k]) build(k, 0);
  }
  // Move each stored centre to the corresponding extremum of the displayed field.
  const hl = [], usedCentres = new Set();
  if (!iso.centreSeeds) iso.centreSeeds = iso.hl || [];
  for (const centre of iso.centreSeeds) {
    let i = Math.round((centre.lon - g.lon0) / g.dlon);
    let j = Math.round((g.lat0 - centre.lat) / g.dlat);
    if (wrap) i = (i % W + W) % W;
    if (i < 0 || i >= W || j < 0 || j >= H) continue;
    let k = j * W + i;
    if (!Number.isFinite(z[k])) {
      let best = Infinity;
      const radius = Math.max(2, Math.ceil(1 / Math.max(g.dlon, g.dlat)));
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        const y = j + dy; let x = i + dx;
        if (wrap) x = (x + W) % W;
        if (x < 0 || x >= W || y < 0 || y >= H) continue;
        const q = y * W + x, dist = dx * dx + dy * dy;
        if (Number.isFinite(z[q]) && dist < best) { best = dist; k = q; }
      }
      if (!Number.isFinite(z[k])) continue;
    }
    const sign = centre.t === 'L' ? -1 : 1;
    // Follow the pressure gradient; allow crossing small flat areas caused by 8-bit storage.
    const visited = new Set([k]);
    let queue = [k], head = 0;
    while (head < queue.length) {
      k = queue[head++];
      // Restarting on every improvement keeps the search linear along a slope.
      const y = Math.floor(k / W), x = k - y * W;
      let improved = -1, bestVal = sign * z[k];
      const flat = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        let xx = x + dx, yy = y + dy;
        if (wrap) xx = (xx + W) % W;
        if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
        const q = yy * W + xx;
        if (!Number.isFinite(z[q])) continue;
        const v = sign * z[q];
        if (v > bestVal) { bestVal = v; improved = q; }
        else if (v === bestVal && !visited.has(q)) flat.push(q);
      }
      if (improved >= 0) {
        visited.add(improved); queue = [improved]; head = 0;
      } else {
        for (const q of flat) if (!visited.has(q)) { visited.add(q); queue.push(q); }
        if (head >= queue.length || queue.length > 2000) break;
      }
    }
    if (usedCentres.has(k)) continue;
    usedCentres.add(k);
    const y = Math.floor(k / W), x = k - y * W;
    hl.push({ t: centre.t, v: Math.round(z[k]), lat: g.lat0 - y * g.dlat, lon: g.lon0 + x * g.dlon });
  }

  iso.lines = out;
  iso.hl = hl;
  iso.pressureLines = true;
  iso.region = region;
  return iso;
}

// Generate contours off the main thread so changing hours and moving the map stay responsive.
let pressureWorker = null, pressureWorkerFailed = false, pressureJobId = 0;
let activePressureJob = null, waitingPressureJob = null;

function pressureFallback(job) {
  if (!job) return;
  job.iso.pending = false;
  job.f.forceSync = true;
  try { pressureIsobars(job.f); } finally { job.f.forceSync = false; }
  if (field === job.f) drawIsobars();
}
function disablePressureWorker() {
  pressureWorkerFailed = true;
  if (pressureWorker) pressureWorker.terminate();
  pressureWorker = null;
  const jobs = [activePressureJob, waitingPressureJob];
  activePressureJob = waitingPressureJob = null;
  jobs.filter(Boolean).forEach(j => { j.iso.pending = false; });
  // Only recompute the visible field; other cached fields will generate when shown.
  const current = jobs.find(j => j && j.f === field && j.iso === field.iso);
  if (current) pressureFallback(current);
}
function sendPressureJob(job) {
  activePressureJob = job;
  const f = job.f, iso = job.iso, g = f.grid || meta, b = map.getBounds();
  const z = pressureGrid(f, job.ch);
  if (!z) {
    activePressureJob = null; iso.pending = false; return;
  }
  const copy = z.slice();
  const grid = { global: g.global, lon0: g.lon0, lat0: g.lat0, dlon: g.dlon, dlat: g.dlat };
  try {
    pressureWorker.postMessage({ id: job.id, w: f.w, h: f.h, grid, z: copy, seeds: iso.centreSeeds,
      bounds: [b.getWest(), b.getEast(), b.getNorth(), b.getSouth()] }, [copy.buffer]);
  } catch (e) { disablePressureWorker(); }
}
function queuePressureWorker(f, iso, ch) {
  if (pressureWorkerFailed || f.forceSync || typeof Worker === 'undefined') return false;
  if (!iso.centreSeeds) iso.centreSeeds = iso.hl || [];
  if (iso.pending) return true;
  try {
    if (!pressureWorker) {
      const source = [
        'let map, meta, currentZ;',
        'const pressureGrid = () => currentZ;',
        'const queuePressureWorker = () => false;',
        pressureIsobars.toString(),
        "self.onmessage = e => {",
        " const d = e.data, b = d.bounds;",
        " map = { getBounds: () => ({ getWest: () => b[0], getEast: () => b[1], getNorth: () => b[2], getSouth: () => b[3] }) };",
        " currentZ = d.z;",
        " try {",
        "   const f = { key: 'worker', w: d.w, h: d.h, grid: d.grid, st: { pMin: 0, pMax: 1 }, met: true, iso: { hl: d.seeds, centreSeeds: d.seeds } };",
        "   const out = pressureIsobars(f);",
        "   self.postMessage({ id: d.id, lines: out.lines, hl: out.hl, region: out.region }, out.lines.map(l => l.pts.buffer));",
        " } catch (err) { self.postMessage({ id: d.id, error: String(err) }); }",
        "};"
      ].join('\n');
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      pressureWorker = new Worker(url);
      URL.revokeObjectURL(url);
      pressureWorker.onmessage = e => {
        const d = e.data, job = activePressureJob;
        if (!job || job.id !== d.id) return;
        activePressureJob = null;
        job.iso.pending = false;
        if (d.error) { disablePressureWorker(); }
        else {
          job.iso.lines = d.lines; job.iso.hl = d.hl; job.iso.region = d.region;
          job.iso.pressureLines = true;
        }
        const next = waitingPressureJob; waitingPressureJob = null;
        if (next && pressureWorker) sendPressureJob(next);
        if (field && (field === job.f || (next && field === next.f))) drawIsobars();
      };
      pressureWorker.onerror = e => { e.preventDefault(); disablePressureWorker(); };
    }
  } catch (e) {
    disablePressureWorker();
    return false;
  }
  if (!iso.pressureLines) { iso.lines = []; iso.hl = []; }
  const job = { id: ++pressureJobId, f, iso, ch };
  iso.pending = true;
  if (!activePressureJob) sendPressureJob(job);
  else {
    if (waitingPressureJob) waitingPressureJob.iso.pending = false;
    waitingPressureJob = job;
  }
  return true;
}
function finishPressureIsobars() {
  if (!field || !field.iso || !isoOn() || stale()) return;
  const iso = field.iso;
  if (iso.pending || !iso.pressureLines) {
    // Make the saved image complete even if the background calculation is still running.
    field.forceSync = true;
    iso.pressureLines = false;
    try { pressureIsobars(field); } finally { field.forceSync = false; }
  }
}

// ---------- isobars (MSL pressure every 2 hPa) + H/L ----------
function drawIsobars() {
  fitCanvas(isoCv, dpr);
  const ctx = isoCv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, isoCv.width, isoCv.height);
  if (!field || !isoOn() || stale()) return;
  if (!field.iso) { const f = field; loadIso(f).then(() => { if (f === field) drawIsobars(); }); return; }
  const b = map.getBounds(), W = b.getWest(), E = b.getEast(), S = b.getSouth(), N = b.getNorth();
  const size = map.getSize();
  const offsets = []; for (let o = Math.floor((W + 180) / 360) * 360; o - 180 <= E; o += 360) offsets.push(o);
  const labels = [], placed = [];
  const free = (x, y, r) => placed.every(p => Math.abs(p[0] - x) > r || Math.abs(p[1] - y) > r * 0.6);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  // Batch lines by style: intermediate lines underneath, labelled 4 hPa lines above.
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  const origin = map.latLngToContainerPoint([0, 0]);
  const east = map.latLngToContainerPoint([0, 90]);
  const north = map.latLngToContainerPoint([45, 0]);
  const xScale = (east.x - origin.x) / 90;
  const yScale = (north.y - origin.y) / Math.asinh(Math.tan(Math.PI / 4));
  const render = l => {
    if (l.bb[1] > N || l.bb[3] < S) return;
    for (const off of offsets) {
      if (l.bb[0] + off > E || l.bb[2] + off < W) continue;
      const p = l.pts; let dist = 0, nextLab = 120, px = 0, py = 0;
      const cls = l.v % 4 !== 0 ? 0 : (l.v % 20 === 0 || l.v === 1012 ? 2 : 1);
      const path = paths[cls];
      for (let k = 0; k < p.length; k += 2) {
        const lat = Math.max(-85.05112878, Math.min(85.05112878, p[k + 1]));
        const x = origin.x + (p[k] + off) * xScale;
        const y = origin.y + Math.asinh(Math.tan(lat * Math.PI / 180)) * yScale;
        if (k === 0) path.moveTo(x, y);
        else {
          // Skip subpixel segments when zoomed out, retaining the final point.
          if (k < p.length - 2 && Math.abs(x - px) < 0.65 && Math.abs(y - py) < 0.65) continue;
          path.lineTo(x, y);
          if (cls !== 0) {
            dist += Math.hypot(x - px, y - py);
            if (dist > nextLab && x > 30 && y > 20 && x < size.x - 30 && y < size.y - 20) {
              if (free(x, y, 70)) { labels.push([x, y, l.v]); placed.push([x, y]); }
              nextLab = dist + 380;
            }
          }
        }
        px = x; py = y;
      }
    }
  };
  pressureIsobars(field);
  for (const l of field.iso.lines) render(l);
  const styles = [
    ['rgba(15,15,20,0.30)', 1.8, 'rgba(255,255,255,0.65)', 0.7],
    ['rgba(15,15,20,0.65)', 3.2, 'rgba(255,255,255,0.95)', 1.5],
    ['rgba(15,15,20,0.72)', 3.9, 'rgba(255,255,255,1)', 2.0]
  ];
  paths.forEach((path, k) => {
    const st = styles[k];
    ctx.strokeStyle = st[0]; ctx.lineWidth = st[1]; ctx.stroke(path);
    ctx.strokeStyle = st[2]; ctx.lineWidth = st[3]; ctx.stroke(path);
  });
  ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const [x, y, v] of labels) {
    const t = String(v), w = ctx.measureText(t).width + 6;
    ctx.fillStyle = 'rgba(20,22,28,0.85)'; ctx.fillRect(x - w / 2, y - 7, w, 14);
    ctx.fillStyle = '#fff'; ctx.fillText(t, x, y);
  }
  for (const c of field.iso.hl) {
    if (c.lat < S || c.lat > N) continue;
    for (const off of offsets) {
      if (c.lon + off < W || c.lon + off > E) continue;
      const pt = map.latLngToContainerPoint([c.lat, c.lon + off]);
      ctx.font = '800 22px system-ui, sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.fillStyle = c.t === 'H' ? '#5aa9ff' : '#ff5c5c';
      ctx.strokeText(c.t, pt.x, pt.y); ctx.fillText(c.t, pt.x, pt.y);
      ctx.font = '700 11px system-ui, sans-serif'; ctx.lineWidth = 2.5;
      ctx.strokeText(c.v, pt.x, pt.y + 16); ctx.fillStyle = '#fff'; ctx.fillText(c.v, pt.x, pt.y + 16);
    }
  }
}

// ---------- particles ----------
let parts = [], geom = null, moving = false, PART_AGE = 90, looping = false;
function partAge() { return Math.round(Math.min(400, 90 / Math.sqrt(Math.max(0.05, settings.speed)))); }
function resetParticles() {
  fitCanvas(partCv, 1);
  geom = viewGeom();
  PART_AGE = partAge();
  const nP = Math.round(Math.min(7000, geom.w * geom.h / 500) * settings.density);
  parts = [];
  for (let i = 0; i < nP; i++) parts.push(newParticle(Math.random() * PART_AGE | 0));
}
function newParticle(age) {
  // regional models: try a few spots so particles start inside the model domain
  let x, y;
  for (let k = 0; k < (meta && meta.global === false ? 6 : 1); k++) {
    x = Math.random() * geom.w; y = Math.random() * geom.h;
    if (k === 5 || !field || sample(geom.rowLat[Math.round(y)], geom.lonL + x * geom.dLon)) break;
  }
  return { x, y, age: age || 0 };
}
function stepParticles() {
  const ctx = partCv.getContext('2d');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = 'rgba(0,0,0,' + trailFade().toFixed(4) + ')'; ctx.fillRect(0, 0, partCv.width, partCv.height);
  ctx.globalCompositeOperation = 'source-over';
  if (!field || !settings.particles || !hasWind() || moving || stale()) return;
  const k = settings.speed * 0.11 * Math.pow(1.15, map.getZoom() - 2);   // pixels per frame per m/s
  ctx.lineWidth = settings.width; ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.beginPath();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.age++ > PART_AGE || p.x < 0 || p.y < 0 || p.x > geom.w || p.y > geom.h) { parts[i] = newParticle(); continue; }
    const lat = geom.rowLat[Math.max(0, Math.min(geom.h, Math.round(p.y)))];
    const uv = sample(lat, geom.lonL + p.x * geom.dLon);
    if (!uv) { p.age = PART_AGE + 1; continue; }
    const nx = p.x + uv[0] * k, ny = p.y - uv[1] * k;
    ctx.moveTo(p.x, p.y); ctx.lineTo(nx, ny); p.x = nx; p.y = ny;
  }
  ctx.stroke();
}
// steady ~60 fps even on 120/144 Hz screens; paused while the tab is hidden
let lastFrame = 0;
function loop(t) {
  requestAnimationFrame(loop);
  if (document.hidden) return;
  if (t - lastFrame < 15) return;   // 120 Hz displays: draw every other refresh
  lastFrame = t;
  stepParticles();
}

// ---------- time / run UI ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function parseT(iso) { return new Date(iso.replace('Z', ':00Z')); }
function fmtTime(iso) { return parseT(iso).toUTCString().replace(':00 GMT', ' UTC'); }
function runLabel(iso) { const d = parseT(iso); return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONS[d.getUTCMonth()] + ' ' + String(d.getUTCHours()).padStart(2, '0') + 'Z'; }
// Pacific time (PST/PDT, whichever applies on that date) for viewers who don't read Z time
const PT_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const PTZ_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'short' });
function ptZone(d) { const p = PTZ_FMT.formatToParts(d).find(x => x.type === 'timeZoneName'); return p ? p.value.replace('PDT', 'PDT').replace('PST', 'PST') : 'PT'; }
function fmtPacific(iso) { const d = parseT(iso); return PT_FMT.format(d).replace(',', '') + ' ' + ptZone(d); }
function fmtZ(iso) { const d = parseT(iso); return DAYS[d.getUTCDay()] + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + 'Z'; }
function redrawStatic() { drawShade(); drawIsobars(); drawBarbs(); }
let loadToken = 0, shownIdx = -1;
function setLoading(on, text) {
  const ld = $('loading');
  ld.style.display = on ? 'flex' : 'none';
  if (text) $('loadingText').textContent = text;
  $('loadBar').classList.toggle('on', !!on);
}
function updateTimeText(i) {
  const st = meta.steps[i];
  $('stepLabel').textContent = '+' + st.hour + 'h';
  $('stepLabel').title = 'Day ' + (st.hour / 24).toFixed(1);
  $('validtime').innerHTML = '<div class="vtMain">' + fmtPacific(st.valid) + '</div><div class="vtSub">Forecast hour <b>+' + st.hour + 'h</b></div>';
  updateRecCard();
}
async function setStep(i) {
  if (switchingRun || !meta || !meta.steps[i]) return;
  const prev = stepIdx;
  stepIdx = i;
  if (i !== prev) prefetchDir = i >= prev ? 1 : -1;
  const st = meta.steps[i];
  updateTimeText(i);
  const tok = ++loadToken;
  let cached = false;
  try { cached = cache.has(stepKey(i)); } catch (e) {}
  // show the loading indicator only if the frame isn't ready quickly; the previous frame stays on screen meanwhile
  const t = cached ? null : setTimeout(() => { if (tok === loadToken) setLoading(true, 'Loading +' + st.hour + 'h…'); }, 180);
  let f;
  fgLoads++;
  prefetchGen++;            // stop queueing background frames
  try { if (!cache.has(stepKey(i))) abortBackground(); } catch (e) {}
  try { f = await loadStep(i); }
  catch (e) {
    if (e && e.name === 'AbortError') { try { f = await loadStep(i); } catch (e2) { e = e2; } }
    if (!f) { if (t) clearTimeout(t); if (tok === loadToken) { setLoading(true, 'Could not load this hour. Check your connection.'); setTimeout(() => { if (tok === loadToken) setLoading(false); }, 3000); } return; }
  }
  finally { fgLoads--; if (t) clearTimeout(t); }
  if (tok !== loadToken) return;
  setLoading(false);
  field = f;
  shownIdx = i;
  redrawStatic(); updateNotes();
  prefetchAround(i);
}
function stepBy(d) {
  if (!meta) return;
  const n = Math.min(meta.steps.length - 1, Math.max(0, stepIdx + d));
  if (n === stepIdx) return;
  $('slider').value = n; setStep(n);
}
$('prevStep').onclick = () => stepBy(-1);
$('nextStep').onclick = () => stepBy(1);
// playback: each frame stays on screen for a fixed time AFTER it has loaded, so slow downloads never make it skip or stutter
let playTimer = null, playing = false;
const PLAY_MS = 1100;
function setPlaying(on) {
  playing = on;
  $('play').textContent = on ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  clearTimeout(playTimer);
  if (on) playTimer = setTimeout(playTick, PLAY_MS);
}
async function playTick() {
  if (!playing || !meta) return;
  const n = (stepIdx + 1) % meta.steps.length;
  $('slider').value = n;
  await setStep(n);
  if (playing) playTimer = setTimeout(playTick, PLAY_MS);
}
$('play').onclick = () => setPlaying(!playing);
$('slider').oninput = e => setStep(+e.target.value);

// precip period menu + notes
// menu entries the current model doesn't have are greyed out with a short reason
const PCP_LABELS = { '1': '1 h total', '3': '3 h total', '6': '6 h total', '24': '24 h total', total: 'Total since run start' };
function syncModelMenus() {
  const mi = minfo(), sh = $('shadeSel'), ps = $('pcpSel'), ens = isEns(), mem = isEnsMember();
  document.body.classList.toggle('ens-model', ens);
  document.body.classList.toggle('ens-member', mem);
  const labels = { speed: 'Wind speed', gust: 'Wind gust', temp: 'Temperature (2 m)', precip: 'Precipitation',
    refl: 'Radar (reflectivity)', msl: 'Sea-level pressure', mslmin: 'Ensemble min MSLP', mslmean: 'Ensemble mean MSLP', mslmax: 'Ensemble max MSLP', off: 'Off' };
  for (const o of sh.options) {
    const isEnsOpt = ENS_SHADES.includes(o.value);
    const isMemOpt = MEMBER_SHADES.includes(o.value);
    let ok;
    if (mem) ok = isMemOpt;
    else if (ens) ok = o.value === 'off' || isEnsOpt;
    else ok = o.value === 'off' || (!isEnsOpt && o.value !== 'msl' && (o.value !== 'gust' || hasGust()) && (o.value !== 'refl' || hasRefl()));
    o.disabled = !ok;
    o.hidden = mem ? !isMemOpt : (ens ? !(isEnsOpt || o.value === 'off') : (isEnsOpt || o.value === 'msl'));
    let t = labels[o.value] || o.value;
    if (!ok && o.value === 'gust') t = 'Wind gust (not in ' + mi.short + ')';
    if (!ok && o.value === 'refl') t = 'Radar (not in ' + mi.short + ')';
    o.textContent = t;
  }
  sh.value = effShade();
  const vr = $('ensViewRow'), mr = $('ensMemberRow');
  if (vr) vr.hidden = !ens;
  if (mr) mr.hidden = !mem;
  if (ens) {
    $('ensViewSel').value = mem ? 'member' : 'stats';
    const opt = $('ensViewSel').querySelector('option[value="member"]');
    if (opt) {
      opt.disabled = !ensMembers();
      opt.textContent = ensMembers() ? 'Individual member' : 'Individual member (still being prepared)';
    }
  }
  if (mem) {
    const n = ensMembers().nMembers || 50;
    $('ensMember').min = 1; $('ensMember').max = n; $('ensMember').value = memberNum();
    $('ensMemberOf').textContent = 'of ' + n;
  }
  for (const o of ps.options) {
    const has = !MODEL || MODEL.pcp.includes(o.value);
    o.textContent = PCP_LABELS[o.value] + (has ? '' : ' (not in ' + mi.short + ': ' + mi.stepTxt + ' data)');
    o.disabled = !has;
  }
  $('tParticles').parentElement.classList.toggle('windOnly', true);
  $('tBarbs').parentElement.classList.toggle('windOnly', true);
  $('tParticles').checked = hasWind() && settings.particles;
  $('tBarbs').checked = hasWind() && settings.barbs;
  $('tIsobars').checked = isoOn();
}
function updateNotes() {
  const st = meta && meta.steps[stepIdx], n = $('shadeNote'), sel = $('pcpSel');
  const shade = effShade(), mi = minfo();
  sel.parentElement.style.display = shade === 'precip' ? '' : 'none';
  if (shade === 'precip' && settings.shade === 'refl') { /* precip shown instead of radar */ }
  if (!st) { refreshPins(); return; }
  syncModelMenus();
  for (const o of sel.options) o.disabled = !pcpAvail(o.value, st);
  let txt = '';
  if (settings.shade === 'gust' && !hasGust()) txt = mi.short + ' has no gust data: showing wind speed';
  else if (settings.shade === 'refl' && !hasRefl()) txt = mi.short + ' has no radar data: showing precipitation';
  else if (ENS_SHADES.includes(shade) && !isEns()) txt = 'Ensemble MSLP is only in ENS: showing wind speed';
  else if (shade === 'gust') txt = st.gustPeriod ? 'max gust in previous ' + st.gustPeriod + ' h' : st.gustPeriod === 0 ? 'gust at the valid time' : 'no gust at +0h (starts +3h)';
  else if (shade === 'refl') txt = 'simulated composite radar reflectivity (dBZ)';
  else if (shade === 'msl') txt = 'sea-level pressure of ensemble member ' + memberNum();
  else if (shade === 'mslmin') txt = 'lowest sea-level pressure among the ' + ((st && st.nMembers) || 50) + ' ensemble members at each point';
  else if (shade === 'mslmean') txt = 'mean sea-level pressure of the ' + ((st && st.nMembers) || 50) + ' ensemble members';
  else if (shade === 'mslmax') txt = 'highest sea-level pressure among the ' + ((st && st.nMembers) || 50) + ' ensemble members at each point';
  else if (shade === 'precip') {
    const p = effPeriod(), want = settings.precipPeriod;
    // show the period actually used when the saved one doesn't exist in this model (saved choice is kept)
    sel.value = MODEL.pcp.includes(want) ? want : (p || MODEL.pcp[0]);
    if (!p) txt = st.hour === 0 ? 'no precipitation at +0h' : want + ' h totals not available at this step';
    else {
      txt = p === 'total' ? 'total since run start (' + st.hour + ' h)' : p + ' h total, ending at valid time';
      if (p !== want) txt += !MODEL.pcp.includes(want) ? ' (' + mi.short + ' has ' + mi.stepTxt + ' data: no ' + want + ' h totals)'
        : want === '3' && MODEL.global !== false ? ' (3 h only to +144h)' : ' (' + want + ' h starts at +' + want + 'h)';
    }
  }
  n.textContent = txt;
  drawLegend();
  refreshPins();
}
$('shadeSel').value = settings.shade; $('pcpSel').value = settings.precipPeriod;
$('shadeSel').onchange = e => { if (e.target.selectedOptions[0].disabled) { e.target.value = effShade(); return; } settings.shade = e.target.value; saveSettings(); if (field) pickIso(field); drawShade(); drawIsobars(); updateNotes(); };
$('pcpSel').onchange = e => { if (MODEL && !MODEL.pcp.includes(e.target.value)) { e.target.value = effPeriod() || settings.precipPeriod; return; } settings.precipPeriod = e.target.value; saveSettings(); drawShade(); updateNotes(); };
[['tParticles', 'particles'], ['tBarbs', 'barbs'], ['tIsobars', 'isobars']].forEach(([id, k]) => {
  $(id).checked = k === 'isobars' ? isoOn() : settings[k];
  $(id).onchange = e => {
    if (k === 'isobars' && isEnsStats()) settings.ensIso = e.target.checked;
    else settings[k] = e.target.checked;
    saveSettings();
    if (k === 'particles') partCv.getContext('2d').clearRect(0, 0, partCv.width, partCv.height);
    if (k === 'barbs') drawBarbs(); if (k === 'isobars') drawIsobars();
  };
});

map.on('movestart zoomstart', () => { moving = true; partCv.getContext('2d').clearRect(0, 0, partCv.width, partCv.height); });
map.on('moveend', () => { moving = false; resetParticles(); redrawStatic(); });
map.on('resize', () => { resetParticles(); redrawStatic(); });

// hover readout (one variable per line; contents chosen in "Additional Map Settings")
const tip = $('tooltip');
const COMPASS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
function fmtCoord(la, lo) {
  return Math.abs(la).toFixed(2) + '°' + (la >= 0 ? 'N' : 'S') + ', ' + Math.abs(lo).toFixed(2) + '°' + (lo >= 0 ? 'E' : 'W');
}
// variables implied by what is on screen (used when "Match current layer" is on)
function autoVars() {
  const a = new Set();
  if (!settings.hoverAuto) return a;
  if (isEnsStats()) { a.add('hvPres'); return a; }
  const sh = effShade();
  if (sh === 'speed' || sh === 'off') { a.add('hvSpeed'); a.add('hvDir'); }
  if (sh === 'gust') a.add('hvGust');
  if (sh === 'temp') a.add('hvTemp');
  if (sh === 'precip') a.add('hvPcp');
  if (sh === 'refl') a.add('hvRefl');
  if (sh === 'msl' || isoOn()) a.add('hvPres');
  return a;
}
// only variables the current model has (AIFS: no gust; ENS: pressure only)
function modelHas(k) {
  if (isEnsMember()) return k === 'hvSpeed' || k === 'hvDir' || k === 'hvGust' || k === 'hvPres' || k === 'hvCoord';
  if (isEnsStats()) return k === 'hvPres' || k === 'hvCoord';
  if (k === 'hvGust') return hasGust();
  if (k === 'hvRefl') return hasRefl();
  if (k === 'hvSpeed' || k === 'hvDir') return hasWind();
  return true;
}
function shown(k) { return modelHas(k) && (settings[k] || autoVars().has(k)); }
function readoutRows(la, lo) {
  if (!cell(la, lo)) return null;
  const p = hasWind() ? sample(la, lo) : null;
  const st = field.st, det = settings.hoverStyle === 'detailed', rows = [];
  const sub = t => det && t ? ` <span class="sub">${t}</span>` : '';
  const na = '<span class="sub">n/a at +0h</span>';
  const ms = p ? Math.hypot(p[0], p[1]) : 0, dir = p ? (Math.atan2(-p[0], -p[1]) * 180 / Math.PI + 360) % 360 : 0;
  const second = v => settings.units === 'ms' ? (v * MS2KT).toFixed(0) + ' kt' : v.toFixed(1) + ' m/s';
  if (shown('hvSpeed') && p) rows.push(['Wind', fmtSpeed(ms) + sub(second(ms))]);
  if (shown('hvDir') && p) rows.push(['Direction', 'from ' + COMPASS[Math.round(dir / 22.5) % 16] + sub(dir.toFixed(0) + '°')]);
  if (shown('hvGust')) {
    const gs = sampleGust(la, lo);
    rows.push(['Gust', gs === null ? na : fmtSpeed(gs) + sub(second(gs) + (st.gustPeriod ? ' · max, prev ' + st.gustPeriod + ' h' : ' · at valid time'))]);
  }
  if (shown('hvTemp')) {
    const c = sampleTemp(la, lo);
    rows.push(['Temp', fmtTemp(c) + sub(settings.tempUnit === 'F' ? c.toFixed(1) + '°C' : (c * 9 / 5 + 32).toFixed(0) + '°F')]);
  }
  if (shown('hvPres')) {
    if (isEnsStats()) {
      const nm = (field.st && field.st.nMembers) || 50;
      const lab = { mslmin: 'Min MSLP', mslmean: 'Mean MSLP', mslmax: 'Max MSLP' }[effShade()] || 'MSLP';
      const v = samplePres(la, lo);
      if (v !== null) rows.push([lab, v.toFixed(0) + ' hPa' + sub(nm + ' members · sea level')]);
      if (det) {
        const mn = sampleEns(la, lo, 0), me = sampleEns(la, lo, 1), mx = sampleEns(la, lo, 2);
        if (effShade() !== 'mslmin' && mn !== null) rows.push(['Min MSLP', mn.toFixed(0) + ' hPa']);
        if (effShade() !== 'mslmean' && me !== null) rows.push(['Mean MSLP', me.toFixed(0) + ' hPa']);
        if (effShade() !== 'mslmax' && mx !== null) rows.push(['Max MSLP', mx.toFixed(0) + ' hPa']);
      }
    } else {
      const v = samplePres(la, lo); if (v !== null) rows.push(['Pressure', v.toFixed(0) + ' hPa' + sub('sea level')]);
    }
  }
  const other = mm => settings.precipUnit === 'in' ? mm.toFixed(1) + ' mm' : (mm / 25.4).toFixed(2) + ' in';
  let totalShown = false;
  if (shown('hvPcp')) {
    const per = st.hour > 0 ? effPeriod() : null;
    if (st.hour === 0) rows.push(['Precip', na]);
    else if (per === 'total' || !per) { const v = sampleAcc(la, lo); rows.push(['Precip total', fmtPrecip(v) + sub(other(v) + ' · since run start')]); totalShown = true; }
    else if (!field[pcpImg(per)]) { (pcpImg(per) === 'rad' ? loadRad(field) : loadPcp(field)).catch(() => {}); const v = sampleAcc(la, lo); rows.push(['Precip total', fmtPrecip(v) + sub(other(v) + ' · since run start')]); totalShown = true; }
    else { const v = samplePcp(la, lo, per); rows.push(['Precip ' + per + ' h', fmtPrecip(v) + sub(other(v) + ' · ending at valid time')]); }
  }
  if (shown('hvPcpTot') && !totalShown && !(shown('hvPcp') && st.hour === 0)) {
    if (st.hour === 0) rows.push(['Precip total', na]);
    else { const v = sampleAcc(la, lo); rows.push(['Precip total', fmtPrecip(v) + sub(other(v) + ' · since run start')]); }
  }
  if (shown('hvRefl')) {
    if (!field.rad) { loadRad(field).catch(() => {}); rows.push(['Radar', '<span class="sub">loading…</span>']); }
    else { const z = sampleRefl(la, lo); rows.push(['Radar', z === null ? 'no echo' + sub('< 5 dBZ') : z.toFixed(0) + ' dBZ' + sub('composite')]); }
  }
  if (shown('hvCoord')) {
    const lon = ((lo + 180) % 360 + 360) % 360 - 180;
    rows.push(['Location', '<span class="sub2">' + fmtCoord(la, lon) + '</span>']);
  }
  return rows;
}
function showTip(e) {
  if (!settings.hoverOn || !field || stale()) { tip.style.display = 'none'; return; }
  const rows = readoutRows(e.latlng.lat, e.latlng.lng);
  if (!rows && MODEL && MODEL.region) {   // regional model: say why there is no value
    tip.innerHTML = `<span class="k">Outside</span><span class="v">${minfo().short} covers the ${MODEL.region.name} only</span>`;
  } else if (!rows || !rows.length) { tip.style.display = 'none'; return; }
  else tip.innerHTML = rows.map(([k, v]) => `<span class="k">${k}</span><span class="v">${v}</span>`).join('');
  tip.style.display = 'grid';
  const x = e.containerPoint.x + 14, y = e.containerPoint.y + 14, sz = map.getSize();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  const clampX = v => Math.max(4, Math.min(v, sz.x - tw - 6));
  const clampY = v => Math.max(4, Math.min(v, sz.y - th - 6));
  const cx = e.containerPoint.x, cy = e.containerPoint.y;
  const candidates = [[x, y], [cx - tw - 14, y], [x, cy - th - 14], [cx - tw - 14, cy - th - 14]];
  const obstacles = ['#panel', '#recCard', '#legend', '#amsBtn', '#amsBody', '#linesBody', '#drawBar', '#topbar', '.leaflet-control-attribution']
    .map(q => document.querySelector(q)).filter(Boolean).map(o => o.getBoundingClientRect()).filter(r => r.width && r.height);
  const free = ([tx, ty]) => {
    tx = clampX(tx); ty = clampY(ty);
    return obstacles.every(r => tx + tw <= r.left || tx >= r.right || ty + th <= r.top || ty >= r.bottom);
  };
  let chosen = candidates.find(free);
  if (!chosen) {
    for (const r of obstacles) {
      candidates.push([x, r.top - th - 6], [x, r.bottom + 6], [r.left - tw - 6, y], [r.right + 6, y]);
    }
    chosen = candidates.find(free) || candidates[0];
  }
  tip.style.left = clampX(chosen[0]) + 'px';
  tip.style.top = clampY(chosen[1]) + 'px';
}
map.on('mousemove', showTip);
map.on('mouseout', () => tip.style.display = 'none');

// ---------- dropped value pins (WeatherFront-style pills) ----------
// Toggle lives in Additional Map Settings. Positions are kept in localStorage
// (windPins). Values are recomputed live when the time, model, member, layer or
// units change. A pin click removes that pin; "Clear pins" removes all of them.
pinCtl = (function () {
  const STORE = 'windPins', MAX = 80;
  let list = [], seq = 0;

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE) || '[]');
      if (!Array.isArray(raw)) return;
      raw.forEach(p => {
        if (p && Number.isFinite(+p.lat) && Number.isFinite(+p.lon))
          list.push({ id: ++seq, lat: +p.lat, lon: +p.lon, marker: null });
      });
    } catch (e) {}
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(list.map(p => ({ lat: p.lat, lon: p.lon })))); } catch (e) {}
  }
  function rgba(c, a) { return c ? 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a == null ? 0.88 : a) + ')' : 'rgba(20,22,28,0.82)'; }
  function ink(c) { return !c || (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) > 165 ? (c ? '#111' : '#fff') : '#fff'; }
  function lutAt(lut, k) { k *= 3; return [lut[k], lut[k + 1], lut[k + 2]]; }
  function speedColor(ms) { return lutAt(LUT, Math.min(100, Math.max(0, Math.round(ms * MS2KT)))); }
  function tempColor(c) { return lutAt(TLUT, Math.min(120, Math.max(-40, Math.round(c * 9 / 5 + 32))) + 40); }
  function mslColor(hpa) { return mslBand(hpa); }
  function pcpColor(mm, period) {
    if (mm == null) return null;
    const k = pIndex(mm, pThresholds(period));
    return k < 0 ? [70, 78, 90] : PCOL[k];
  }
  function reflColor(z) {
    if (z == null) return [70, 78, 90];
    const k = rIndex(z);
    return k < 0 ? [70, 78, 90] : RCOL[k];
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

  function ensureLayerData() {
    if (!field || stale()) return;
    const mode = effShade();
    if (mode === 'precip') {
      const p = effPeriod(); if (!p) return;
      const img = p === 'total' ? null : pcpImg(p);
      if (img === 'rad' && !field.rad) loadRad(field).then(refresh).catch(() => {});
      else if (img === 'pcp' && !field.pcp) loadPcp(field).then(refresh).catch(() => {});
    } else if (mode === 'refl' && hasRefl() && !field.rad) {
      loadRad(field).then(refresh).catch(() => {});
    }
  }

  function valueAt(lat, lon) {
    if (!field || stale()) return { text: '—', color: null };
    const mode = effShade(), st = field.st;
    if (mode === 'off') return { text: '—', color: null };
    if (mode === 'speed') {
      const p = sample(lat, lon); if (!p) return { text: '—', color: null };
      const ms = Math.hypot(p[0], p[1]);
      return { text: fmtSpeed(ms), color: speedColor(ms) };
    }
    if (mode === 'gust') {
      // IFS/AIFS/ENS have no gust at +0 h (gustPeriod is null). NOAA may have a 0-hour "at valid time" gust.
      if (st.gMax === undefined || st.gustPeriod == null) return { text: '—', color: null };
      const gs = sampleGust(lat, lon); if (gs == null) return { text: '—', color: null };
      return { text: fmtSpeed(gs), color: speedColor(gs) };
    }
    if (mode === 'temp') {
      const t = sampleTemp(lat, lon); if (t == null) return { text: '—', color: null };
      return { text: fmtTemp(t), color: tempColor(t) };
    }
    if (mode === 'precip') {
      const p = effPeriod();
      if (!p || st.hour === 0) return { text: '—', color: null };
      const img = p === 'total' ? null : pcpImg(p);
      if ((img === 'rad' && !field.rad) || (img === 'pcp' && !field.pcp)) return { text: '—', color: null };
      const mm = p === 'total' ? sampleAcc(lat, lon) : samplePcp(lat, lon, p);
      if (mm == null) return { text: '—', color: null };
      return { text: fmtPrecip(mm), color: pcpColor(mm, p) };
    }
    if (mode === 'refl') {
      if (!hasRefl() || !field.rad) return { text: '—', color: null };
      const z = sampleRefl(lat, lon);
      if (z == null) return { text: '—', color: null };
      return { text: Math.round(z) + ' dBZ', color: reflColor(z) };
    }
    if (mode === 'msl' || mode === 'mslmin' || mode === 'mslmean' || mode === 'mslmax') {
      const h = samplePres(lat, lon); if (h == null) return { text: '—', color: null };
      return { text: Math.round(h) + ' hPa', color: mslColor(h) };
    }
    return { text: '—', color: null };
  }

  function htmlFor(v) {
    const dc = v.color ? 'background:' + rgba(v.color, 1) : '';
    return '<div class="vpin-inner"><div class="vpin-pill" style="background:' + rgba(v.color, 0.88) + ';color:' + ink(v.color) + '">' +
      esc(v.text) + '<span class="vpin-x">×</span></div><div class="vpin-dot" style="' + dc + '"></div></div>';
  }
  function iconFor(v) {
    return L.divIcon({ className: 'vpin', html: htmlFor(v), iconSize: [0, 0], iconAnchor: [0, 0] });
  }
  function makeMarker(p) {
    const m = L.marker([p.lat, p.lon], { pane: 'pins', interactive: true, keyboard: false, icon: iconFor(valueAt(p.lat, p.lon)) });
    m.on('click', e => { L.DomEvent.stop(e); remove(p.id); });
    m.on('mousedown dblclick contextmenu', e => L.DomEvent.stop(e));
    m.addTo(map);
    p.marker = m;
  }
  function restyle(p) {
    if (p.marker) p.marker.setIcon(iconFor(valueAt(p.lat, p.lon)));
  }
  function drawingToolOn() { return !!(window._drawDebug && window._drawDebug.tool); }
  function syncCursor() {
    map.getContainer().classList.toggle('drop-pins', !!settings.dropPins && !drawingToolOn());
  }
  function syncUI() {
    const on = $('pinOn'), clear = $('pinClear'), count = $('pinCount');
    if (on) on.checked = !!settings.dropPins;
    if (clear) clear.disabled = !list.length;
    if (count) count.textContent = list.length ? (list.length + (list.length === 1 ? ' pin' : ' pins')) : '';
    syncCursor();
  }
  function refresh() { ensureLayerData(); list.forEach(restyle); syncUI(); }
  function add(lat, lon) {
    while (list.length >= MAX) {
      const old = list.shift();
      if (old && old.marker) map.removeLayer(old.marker);
    }
    const p = { id: ++seq, lat: +lat, lon: +lon, marker: null };
    list.push(p);
    makeMarker(p);
    save();
    syncUI();
  }
  function remove(id) {
    const i = list.findIndex(p => p.id === id);
    if (i < 0) return;
    if (list[i].marker) map.removeLayer(list[i].marker);
    list.splice(i, 1);
    save();
    syncUI();
  }
  function clear() {
    list.forEach(p => { if (p.marker) map.removeLayer(p.marker); });
    list = [];
    save();
    syncUI();
  }
  function setEnabled(on) {
    settings.dropPins = !!on;
    saveSettings();
    syncUI();
  }
  function rrect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
  function drawToCanvas(ctx, MR) {
    if (!list.length) return;
    const box = map.getContainer().getBoundingClientRect();
    const ox = box.left - MR.left, oy = box.top - MR.top;
    ctx.save();
    ctx.font = '700 15px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of list) {
      const pt = map.latLngToContainerPoint([p.lat, p.lon]);
      const x = pt.x + ox, y = pt.y + oy;
      if (x < -60 || y < -60 || x > box.width + 60 || y > box.height + 60) continue;
      const v = valueAt(p.lat, p.lon);
      const tw = ctx.measureText(v.text).width;
      const pw = tw + 20, ph = 24;
      const px = x - pw / 2, py = y - ph - 12;
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = rgba(v.color, 0.88);
      rrect(ctx, px, py, pw, ph, ph / 2);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = ink(v.color);
      ctx.fillText(v.text, x, py + ph / 2);
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = v.color ? rgba(v.color, 1) : '#fff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.stroke();
    }
    ctx.restore();
  }
  function onMapClick(e) {
    if (!settings.dropPins) {
      if (L.Browser.touch) showTip(e);
      return;
    }
    if (drawingToolOn()) return;
    add(e.latlng.lat, e.latlng.lng);
  }
  function bind() {
    load();
    list.forEach(p => { if (!p.marker) makeMarker(p); });
    $('pinOn').checked = !!settings.dropPins;
    $('pinOn').onchange = e => setEnabled(e.target.checked);
    $('pinClear').onclick = clear;
    map.on('click', onMapClick);
    syncUI();
  }
  return { refresh, add, remove, clear, setEnabled, drawToCanvas, syncCursor, syncUI, bind,
    get list() { return list; } };
})();
pinCtl.bind();

// ---------- "Additional Map Settings" menu (bottom-left) ----------
const hoverUI = (function () {
  const btn = $('amsBtn'), body = $('amsBody');
  function setOpen(open) { body.hidden = !open; btn.setAttribute('aria-expanded', open); $('amsArrow').textContent = open ? '▾' : '▴'; }
  btn.onclick = () => {
    const lb = $('linesBody');
    if (lb && !lb.hidden) { lb.hidden = true; setOpen(false); return; }   // "Borders & lines" sub-menu open -> close everything
    const open = body.hidden; setOpen(open);
    if (open && !$('settings').hidden) $('settingsBtn').click();   // only one panel open at a time (they overlap on short screens)
  };
  $('settingsBtn').addEventListener('click', () => setTimeout(() => { if (!$('settings').hidden) { setOpen(false); const lb = $('linesBody'); if (lb) lb.hidden = true; } }, 0));
  const boxes = { hoverOn: 'hOn', hvSpeed: 'hSpeed', hvDir: 'hDir', hvGust: 'hGust', hvTemp: 'hTemp', hvPres: 'hPres', hvPcp: 'hPcp', hvPcpTot: 'hPcpTot', hvRefl: 'hRefl', hvCoord: 'hCoord' };
  function sync() {
    const auto = autoVars();
    for (const k in boxes) $(boxes[k]).checked = settings[k];
    $('hAuto').checked = settings.hoverAuto;
    $('hCompact').checked = settings.hoverStyle === 'compact'; $('hDetailed').checked = settings.hoverStyle === 'detailed';
    $('amsVars').classList.toggle('off', !settings.hoverOn);
    $('amsVars').querySelectorAll('input').forEach(i => i.disabled = !settings.hoverOn);
    // variables implied by the current layer: shown ticked + locked, tagged "auto"
    for (const k in boxes) {
      if (k === 'hoverOn') continue;
      const el = $(boxes[k]), lab = el.parentElement, on = auto.has(k);
      lab.classList.toggle('auto', on);
      if (on) { el.checked = true; el.disabled = true; }
      lab.hidden = !modelHas(k);   // e.g. no "Gust" row for AIFS
    }
    $('amsSubVars').textContent = settings.hoverAuto ? 'Also show these (items tagged auto are shown automatically for current layer)' : 'Show these values';
  }
  for (const k in boxes) $(boxes[k]).addEventListener('change', () => { settings[k] = $(boxes[k]).checked; saveSettings(); sync(); tip.style.display = 'none'; });
  $('hAuto').addEventListener('change', () => {
    const before = autoVars();                       // turning auto off: keep what was showing as the manual set
    settings.hoverAuto = $('hAuto').checked;
    if (!settings.hoverAuto) before.forEach(k => settings[k] = true);
    saveSettings(); sync(); tip.style.display = 'none';
  });
  ['shadeSel', 'tIsobars'].forEach(id => $(id).addEventListener('change', () => setTimeout(sync, 0)));
  ['hCompact', 'hDetailed'].forEach(id => $(id).addEventListener('change', () => { settings.hoverStyle = $(id).value; saveSettings(); sync(); }));
  $('hReset').onclick = () => { HOVER_KEYS.forEach(k => settings[k] = DEFAULTS[k]); saveSettings(); sync(); tip.style.display = 'none'; };
  sync();
  return { sync, setOpen };
})();

// ---------- legend ----------
function narrowLegend() { return window.innerWidth <= 760 && !document.body.classList.contains('recording'); }
function drawLegend() {
  const c = $('legendBar'), ctx = c.getContext('2d'), ticks = $('legendTicks'), W = c.width;
  ctx.clearRect(0, 0, W, c.height); ticks.innerHTML = '';
  const tick = (x, t) => { const s = document.createElement('span'); s.style.left = (x / W * 100).toFixed(2) + '%'; s.textContent = t; if (x <= W * 0.025) s.className = 'tickStart'; else if (x >= W * 0.975) s.className = 'tickEnd'; ticks.appendChild(s); };
  const mode = effShade();
  $('legend').classList.toggle('msl-legend', mode === 'msl' || ENS_SHADES.includes(mode));
  $('legend').style.display = mode === 'off' ? 'none' : '';
  const hint = $('legendHint');
  if (hint) hint.textContent = ({ speed: 'Colours show how strong the wind is', gust: 'Strongest gusts in the period', temp: 'Air temperature near the ground',
    precip: 'Darker / warmer colours = more rain or snow', refl: 'Simulated radar: green = light, red = heavy', msl: '',
    mslmin: 'Lowest pressure any ensemble member shows', mslmean: 'Average pressure of all members', mslmax: 'Highest pressure any ensemble member shows' })[mode] || '';
  if (mode === 'speed' || mode === 'gust') {
    for (let x = 0; x < W; x++) { const k = Math.round(x / (W - 1) * 100); ctx.fillStyle = `rgb(${LUT[k*3]},${LUT[k*3+1]},${LUT[k*3+2]})`; ctx.fillRect(x, 0, 1, c.height); }
    const u = UNITS[settings.units], maxVal = 100 / MS2KT * u.f;
    u.ticks.filter(t => t <= maxVal + 1e-6).forEach((t, k) => { if (narrowLegend() && k % 2 && t !== 100) return; tick(t / maxVal * W, t); });
    $('legendTitle').textContent = (mode === 'gust' ? 'Wind gust' : 'Wind speed') + ' (' + u.name + ')';
  } else if (mode === 'temp') {
    for (let x = 0; x < W; x++) { const k = Math.round(x / (W - 1) * 160); ctx.fillStyle = `rgb(${TLUT[k*3]},${TLUT[k*3+1]},${TLUT[k*3+2]})`; ctx.fillRect(x, 0, 1, c.height); }
    if (settings.tempUnit === 'F') [-40, -20, 0, 20, 40, 60, 80, 100, 120].forEach((t, k) => { if (narrowLegend() && k % 2) return; tick((t + 40) / 160 * W, t); });
    else [-40, -30, -20, -10, 0, 10, 20, 30, 40, 48].forEach(t => t !== 48 && tick((t * 9 / 5 + 32 + 40) / 160 * W, t));
    $('legendTitle').textContent = '2 m temperature (°' + settings.tempUnit + ')';
  } else if (mode === 'refl') {
    const bw = W / RTHR.length;
    RTHR.forEach((t, k) => { ctx.fillStyle = `rgb(${RCOL[k].join(',')})`; ctx.fillRect(k * bw, 0, bw - 1, c.height); if (k % 2 === 0) tick(k * bw + 2, t); });
    $('legendTitle').textContent = 'Radar reflectivity, composite (dBZ)';
  } else if (mode === 'msl' || ENS_SHADES.includes(mode)) {
    const lo = MSL_LO, hi = MSL_HI, bw = W / MSL_COLORS.length;
    MSL_COLORS.forEach((col, k) => {
      const x0 = Math.round(k * bw), x1 = Math.round((k + 1) * bw);
      ctx.fillStyle = 'rgb(' + col.join(',') + ')'; ctx.fillRect(x0, 0, x1 - x0, c.height);
    });
    MSL_TICKS.forEach((t, k) => {
      const x = (t - lo) / (hi - lo) * W;
      tick(x, t);
      ticks.lastElementChild.classList.add(k % 2 ? 'mslTickLower' : 'mslTickUpper');
    });
    if (mode === 'msl') $('legendTitle').textContent = 'Sea-level pressure (hPa, member ' + memberNum() + ')';
    else {
      const lab = { mslmin: 'Ensemble min MSLP', mslmean: 'Ensemble mean MSLP', mslmax: 'Ensemble max MSLP' }[mode];
      const nm = (meta && meta.steps[stepIdx] && meta.steps[stepIdx].nMembers) || 50;
      $('legendTitle').textContent = lab + ' (hPa, ' + nm + ' members)';
    }
  } else if (mode === 'precip') {
    const per = effPeriod() || settings.precipPeriod, thr = pThresholds(per), bw = W / thr.length;
    thr.forEach((t, k) => { ctx.fillStyle = `rgb(${PCOL[k].join(',')})`; ctx.fillRect(k * bw, 0, bw - 1, c.height); if (k % 2 === 0) tick(k * bw + 2, t); });
    $('legendTitle').textContent = 'Precipitation, ' + (per === 'total' ? 'total since run start' : per + ' h total') + ' (' + settings.precipUnit + ')';
  }
  if (window.fitLegendTicks) window.fitLegendTicks();
}
(function barbKey() {
  const b = $('barbKey'), bc = b.getContext('2d');
  // Crop the empty space above the symbols and draw at twice the resolution.
  b.width = 520; b.height = 56;
  bc.setTransform(2, 0, 0, 2, 0, -40);
  bc.strokeStyle = bc.fillStyle = '#fff'; bc.lineWidth = 1.3; bc.font = '10px sans-serif'; bc.textAlign = 'center';
  [[5, 'half 5'], [10, 'full 10'], [25, '25'], [50, 'pennant 50'], [65, '65']].forEach(([kt, lab], i) => {
    const x = 22 + i * 52, ms = kt / MS2KT;
    drawBarb(bc, x, 30, ms, 0, 45, 18); // westerly wind: staff points west
    bc.fillText(lab, x - 6, 44);
  });
})();

// ---------- settings panel ----------
(function settingsUI() {
  const btn = $('settingsBtn'), box = $('settings');
  btn.onclick = () => { const open = box.hidden; box.hidden = !open; btn.setAttribute('aria-expanded', open); btn.textContent = open ? '⚙ Settings ▴' : '⚙ Settings ▾'; };
  const els = { units: 'sUnits', tempUnit: 'sTemp', precipUnit: 'sPrecip', speed: 'sSpeed', width: 'sWidth', trail: 'sTrail', density: 'sDensity' };
  const strings = ['units', 'tempUnit', 'precipUnit'];
  const out = { speed: v => v.toFixed(2) + '×', width: v => v.toFixed(2) + ' px', trail: v => String(v), density: v => v.toFixed(2) + '×' };
  function sync() {
    $('sBarbKey').checked = settings.barbKey;
    $('barbBlock').hidden = !settings.barbKey;
    for (const k in els) { $(els[k]).value = settings[k]; if (out[k]) $('o' + els[k].slice(1)).textContent = out[k](settings[k]); }
  }
  function apply(k) {
    if (strings.includes(k)) { drawLegend(); tip.style.display = 'none'; if (k === 'precipUnit') drawShade(); refreshPins(); }
    if (k === 'density' || k === 'speed') { if (meta) resetParticles(); }
    if (k === 'width' || k === 'trail') { if (meta) partCv.getContext('2d').clearRect(0, 0, partCv.width, partCv.height); }
  }
  for (const k in els) {
    const el = $(els[k]);
    el.addEventListener(strings.includes(k) ? 'change' : 'input', () => {
      settings[k] = strings.includes(k) ? el.value : parseFloat(el.value);
      sync(); saveSettings(); apply(k);
    });
  }
  $('sBarbKey').onchange = e => {
    settings.barbKey = e.target.checked;
    sync(); saveSettings();
  };
  $('sReset').onclick = () => {
    Object.assign(settings, DEFAULTS); sync(); saveSettings(); hoverUI.sync(); refreshPins();
    $('shadeSel').value = effShade(); $('pcpSel').value = settings.precipPeriod;
    $('tParticles').checked = settings.particles; $('tBarbs').checked = settings.barbs; $('tIsobars').checked = settings.isobars;
    if (meta) { resetParticles(); redrawStatic(); updateNotes(); } else drawLegend();
  };
  sync();
})();

// ---------- models & runs ----------
let openRunToken = 0, switchingRun = false;
async function openRun(id, keepValid) {
  const request = ++openRunToken;
  switchingRun = true;
  ++loadToken; ++prefetchGen;
  abortBackground();
  field = null; tip.style.display = 'none';
  redrawStatic(); refreshPins();
  setLoading(true, 'Loading forecast…');
  if (isEnsMember()) { id = ensMembers().id; $('runSel').value = id; }
  const entry = MODEL.runs.find(r => r.id === id);
  const src = isEnsMember() ? (memberBase() + 'meta.json') : (modelBase() + runDir(id) + '/meta.json');
  let m;
  try { m = await fetch(src, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('failed to load ' + src); return r.json(); }); }
  catch (e) {
    if (request !== openRunToken) return;
    switchingRun = false;
    setLoading(true, 'Could not load this forecast. Check your connection.');
    setPlaying(false);
    return;
  }
  if (request !== openRunToken) return;
  meta = m; field = null;
  switchingRun = false;
  const latest = MODEL.runs[0].id === id;
  let info = 'Model run ' + runLabel(m.run) + (latest ? ' (latest)' : '') + ' · ' + (m.resLabel || m.res + '°') + ' grid';
  if (isEnsMember()) info += ' · member ' + memberNum() + ' of ' + (m.nMembers || 50);
  $('runinfo').textContent = info;
  const s = $('slider'); s.max = m.steps.length - 1;
  let idx = 0, note = '';
  if (keepValid) {
    const tv = parseT(keepValid).getTime();
    let best = 0, bd = Infinity;
    m.steps.forEach((st, k) => { const dd = Math.abs(parseT(st.valid).getTime() - tv); if (dd < bd) { bd = dd; best = k; } });
    idx = best;
    const t0 = parseT(m.steps[0].valid).getTime(), t1 = parseT(m.steps[m.steps.length - 1].valid).getTime();
    if (bd === 0) note = 'Same valid time, +' + m.steps[idx].hour + 'h in this run';
    else if (tv > t0 && tv < t1) note = 'No step at that exact time here (' + (isEnsMember() ? '6-hourly' : minfo().stepTxt) + '): showing nearest, +' + m.steps[idx].hour + 'h';
    else note = 'That valid time is outside this run (+0 to +' + (entry && entry.maxHour) + 'h): showing nearest step';
  }
  if (isEnsMember()) {
    const extra = 'Individual members are 0.5° and 6-hourly, and only available for this run.';
    note = note ? (note + ' · ' + extra) : extra;
  }
  $('runNote').textContent = note;
  s.value = idx;
  resetParticles();
  await setStep(idx);
}
$('runSel').onchange = e => {
  const keep = meta ? meta.steps[stepIdx].valid : null;
  if (isEnsMember() && ensMembers() && e.target.value !== ensMembers().id) {
    settings.ensView = 'stats'; saveSettings();
  }
  openRun(e.target.value, keep);
};
async function setEnsView(view, keepValid) {
  if (view === 'member' && !ensMembers()) view = 'stats';
  const keep = keepValid !== undefined ? keepValid : (meta ? meta.steps[stepIdx].valid : null);
  settings.ensView = view;
  if (view === 'member' && ENS_SHADES.includes(settings.shade)) settings.shade = 'msl';
  if (view === 'stats' && (MEMBER_SHADES.includes(settings.shade) && settings.shade !== 'off')) settings.shade = 'mslmin';
  saveSettings();
  syncModelMenus(); hoverUI.sync(); tip.style.display = 'none';
  const id = (view === 'member' && ensMembers()) ? ensMembers().id : ($('runSel').value || MODEL.runs[0].id);
  await openRun(id, keep);
}
async function setEnsMember(n) {
  const max = (ensMembers() && ensMembers().nMembers) || 50;
  settings.ensMember = Math.min(max, Math.max(1, parseInt(n, 10) || 1));
  saveSettings();
  if ($('ensMember')) $('ensMember').value = settings.ensMember;
  if (!isEnsMember() || !meta || switchingRun) return;
  field = null;
  const latest = MODEL.runs[0] && MODEL.runs[0].id === meta.id;
  $('runinfo').textContent = 'Model run ' + runLabel(meta.run) + (latest ? ' (latest)' : '') + ' · ' + (meta.resLabel || meta.res + '°') + ' grid · member ' + memberNum() + ' of ' + (meta.nMembers || 50);
  resetParticles();
  await setStep(stepIdx);
}
function fillRuns() {
  const sel = $('runSel'); sel.innerHTML = '';
  MODEL.runs.forEach((r, k) => {
    const o = document.createElement('option'); o.value = r.id;
    o.textContent = runLabel(r.run) + ' · to +' + r.maxHour + 'h' + (k === 0 ? ' (latest)' : '');
    sel.appendChild(o);
  });
}
// switch model; opens its newest run that covers the valid time on screen (else its newest run) at that valid time
// regional models: outline of the model domain on the map, and zoom there if the view is elsewhere
let coverage = null, creditNow = null;
function showCoverage(m) {
  if (coverage) { map.removeLayer(coverage); coverage = null; }
  if (creditNow) map.attributionControl.removeAttribution(creditNow);
  const mi = minfo(m); creditNow = 'Forecast: <a href="' + mi.link + '">' + mi.credit + '</a>';
  map.attributionControl.addAttribution(creditNow);
  if (!m.region) return;
  coverage = L.polyline(m.region.outline, { pane: 'coast', color: '#ffd54a', weight: 1.6, opacity: 0.85, dashArray: '6 5', interactive: false }).addTo(map);
  const b = L.latLngBounds(m.region.bounds), v = map.getBounds();
  // zoom to the domain when the view doesn't show it well (centre outside, or zoomed far out)
  if (!b.contains(map.getCenter()) || map.getZoom() < 3 || !v.intersects(b)) map.fitBounds(b, { padding: [10, 10], animate: false });
}
async function setModel(key, keepValid) {
  const m = INDEX.models.find(x => x.key === key && x.runs.length) || INDEX.models[0];
  MODEL = m; $('modelSel').value = m.key;
  showCoverage(m);
  try { localStorage.setItem('windModel', m.key); } catch (e) {}
  $('modelTitle').textContent = minfo().title;
  const mh = $('modelHelp'); if (mh) mh.textContent = MODEL_PLAIN[m.key] || '';
  fillRuns();
  const tv = keepValid ? parseT(keepValid).getTime() : null;
  const covers = r => { const t0 = parseT(r.run).getTime(); return tv >= t0 && tv <= t0 + r.maxHour * 3600e3; };
  const id = ((tv !== null && m.runs.find(covers)) || m.runs[0]).id;
  $('runSel').value = id;
  syncModelMenus(); hoverUI.sync(); tip.style.display = 'none';
  await openRun(id, keepValid);
}
$('modelSel').onchange = e => setModel(e.target.value, meta ? meta.steps[stepIdx].valid : null);


// ---------- recording mode, help popups, keyboard, mobile controls ----------
function layerName() {
  const mode = effShade();
  const names = { speed: 'Wind speed', gust: 'Wind gusts', temp: 'Temperature', precip: 'Precipitation', refl: 'Radar (simulated)',
    msl: 'Sea-level pressure', mslmin: 'Ensemble minimum pressure (MSLP)', mslmean: 'Ensemble mean pressure (MSLP)', mslmax: 'Ensemble maximum pressure (MSLP)', off: 'Wind flow' };
  let t = names[mode] || '';
  if (mode === 'precip') { const p = effPeriod(); t += p ? (p === 'total' ? ', total since run start' : ', ' + p + '-hour total') : ''; }
  if (mode === 'speed' || mode === 'gust') t += ' (' + UNITS[settings.units].name + ')';
  if (mode === 'temp') t += ' (°' + settings.tempUnit + ')';
  return t;
}
function updateRecCard() {
  const card = $('recCard'); if (!card || !meta) return;
  const st = meta.steps[stepIdx]; if (!st) return;
  const mi = minfo();
  $('rcModel').textContent = isEnsMember() ? 'ECMWF Ensemble · Member ' + memberNum() : mi.title.replace(/ forecast$/, '');
  $('rcLayer').textContent = layerName();
  $('rcTime').textContent = fmtPacific(st.valid);
  $('rcSub').textContent = 'Forecast hour +' + st.hour;
  const latest = MODEL && MODEL.runs[0] && MODEL.runs[0].id === meta.id;
  $('rcRun').textContent = 'Run ' + runLabel(meta.run) + (latest ? ' · latest' : '');
}
(function uiExtras() {
  const recBtn = $('recBtn');
  let toastT = null;
  function setRecording(on) {
    document.body.classList.toggle('recording', on);
    recBtn.setAttribute('aria-pressed', on);
    recBtn.querySelector('.recLbl').textContent = on ? 'Exit recording' : 'Recording mode';
    $('recCard').hidden = !on;
    if (on) {
      // close open menus so the view is clean
      if (!$('settings').hidden) $('settingsBtn').click();
      if (!$('amsBody').hidden || !$('linesBody').hidden) { $('linesBody').hidden = true; window._app.hoverUI.setOpen(false); }
      if (!$('drawBar').hidden) $('dbClose').click();
      updateRecCard();
      const t = $('recToast'); t.hidden = false; t.classList.remove('fade');
      clearTimeout(toastT); toastT = setTimeout(() => { t.classList.add('fade'); setTimeout(() => { t.hidden = true; }, 700); }, 2600);
    }
    try { localStorage.setItem('windRecording', on ? '1' : '0'); } catch (e) {}
    setTimeout(() => map.invalidateSize(), 30);
  }
  recBtn.onclick = () => setRecording(!document.body.classList.contains('recording'));
  const recExit = $('recExit');
  if (recExit) recExit.onclick = () => setRecording(false);

  // Keep the lower-left button above attribution wrapped across narrow screens.
  const attribution = document.querySelector('.leaflet-bottom.leaflet-right');
  const placeMobileMenu = () => {
    const ams = $('ams'), narrow = window.innerWidth <= 760;
    if (!attribution || !ams) return;
    const h = attribution.getBoundingClientRect().height;
    ams.classList.toggle('mobile-raised', narrow && h > 0);
    const bottom = Math.max(12, Math.ceil(h) + 8);
    ams.style.setProperty('--ams-bottom', bottom + 'px');
    const legend = $('legend'), menu = $('amsBtn');
    const legendBottom = Math.max(58, bottom + Math.ceil(menu.getBoundingClientRect().height || 34) + 8);
    legend.classList.toggle('mobile-raised', narrow && h > 0);
    legend.style.setProperty('--legend-bottom', legendBottom + 'px');
    const panel = $('panel');
    const legendH = legend.style.display === 'none' ? 0 : legend.offsetHeight;
    const top = panel.offsetTop || 58;
    const available = window.innerHeight - top - legendBottom - legendH - 10;
    panel.classList.toggle('mobile-raised', narrow && h > 0 && window.innerHeight >= 500);
    panel.style.setProperty('--panel-height', Math.max(160, Math.floor(available)) + 'px');
  };
  if (attribution && window.ResizeObserver) {
    const layoutObserver = new ResizeObserver(placeMobileMenu);
    layoutObserver.observe(attribution);
    layoutObserver.observe($('legend'));
  }
  window.addEventListener('resize', placeMobileMenu);
  placeMobileMenu();
  try { if (new URLSearchParams(location.search).get('record') === '1') setTimeout(() => setRecording(true), 0); } catch (e) {}

  const pt = $('panelToggle');
  pt.onclick = () => {
    const c = document.body.classList.toggle('panel-collapsed');
    pt.setAttribute('aria-expanded', !c);
    setTimeout(() => map.invalidateSize(), 30);
  };

  // plain-language help popups
  const HELP = {
    model: '<b>Forecast model</b><br>A model is a computer simulation of the atmosphere. <b>ECMWF IFS</b> and <b>AIFS</b> (AI) are global. <b>HRRR</b> and <b>RRFS</b> are very detailed models for the United States. <b>ENS</b> is the ECMWF ensemble: 50 versions of the forecast run together.',
    run: '<b>Model run</b><br>The time the forecast was started, in UTC (Z). For example, "12Z" is 4 AM Pacific in winter. Newer runs use newer observations. Older runs are kept so you can compare.',
    ens: '<b>Ensemble</b><br>50 forecasts, each started with slightly different conditions. <b>Min / mean / max</b> shows the lowest, average or highest sea-level pressure (MSLP) among them at each spot. <b>Individual member</b> lets you look at one of the 50 on its own.'
  };
  const pop = $('helpPop');
  document.querySelectorAll('.info').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    if (!pop.hidden && pop.dataset.for === b.dataset.help) { pop.hidden = true; return; }
    pop.innerHTML = HELP[b.dataset.help] || ''; pop.dataset.for = b.dataset.help; pop.hidden = false;
    const r = b.getBoundingClientRect();
    pop.style.left = Math.min(r.left, window.innerWidth - pop.offsetWidth - 8) + 'px';
    pop.style.top = (r.bottom + 6) + 'px';
  }));
  document.addEventListener('click', e => { if (!pop.hidden && !e.target.closest('.info') && !e.target.closest('#helpPop')) pop.hidden = true; });

  document.addEventListener('keydown', e => {
    const t = e.target, tag = t && t.tagName;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (tag === 'INPUT' && t.type !== 'checkbox') return;   // sliders and number boxes handle their own arrow keys
    if (tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    if (e.key === 'p' || e.key === 'P') { recBtn.click(); e.preventDefault(); }
    else if (e.key === 'Escape') { if (!pop.hidden) pop.hidden = true; else if (document.body.classList.contains('recording')) setRecording(false); }
    else if (e.key === 'ArrowRight') { stepBy(1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { stepBy(-1); e.preventDefault(); }
    else if (e.key === ' ' && tag !== 'BUTTON') { setPlaying(!playing); e.preventDefault(); }
  });
})();

// ---------- start ----------
fetch(DATA_BASE + 'index.json', { cache: 'no-cache' }).then(r => r.json()).then(async ix => {
  // older index.json (IFS only) had just "runs"
  if (!ix.models) ix.models = [{ key: 'ifs', name: 'ECMWF IFS', path: 'runs/', gust: true, pcp: ['3', '6', '24', 'total'], runs: ix.runs }];
  ix.models = ix.models.filter(m => m.runs && m.runs.length);
  INDEX = ix;
  const ms = $('modelSel');
  ix.models.forEach(m => { const o = document.createElement('option'); o.value = m.key; o.textContent = minfo(m).label; ms.appendChild(o); });
  ms.parentElement.style.display = ix.models.length > 1 ? '' : 'none';
  let want = 'ifs';
  try {
    const q = new URLSearchParams(location.search);
    want = q.get('model') || localStorage.getItem('windModel') || 'ifs';
    if (q.get('member')) { settings.ensView = 'member'; settings.ensMember = parseInt(q.get('member'), 10) || 1; }
  } catch (e) {}
  drawLegend();
  $('ensViewSel').onchange = e => setEnsView(e.target.value);
  $('ensMemberPrev').onclick = () => { const n = (ensMembers() && ensMembers().nMembers) || 50; setEnsMember(memberNum() <= 1 ? n : memberNum() - 1); };
  $('ensMemberNext').onclick = () => { const n = (ensMembers() && ensMembers().nMembers) || 50; setEnsMember(memberNum() >= n ? 1 : memberNum() + 1); };
  $('ensMember').onchange = e => setEnsMember(e.target.value);
  await setModel(want, null);
  loop();
});
window._app = { finishPressureIsobars, drawIsobars, map, settings, dark, hoverUI, pins: pinCtl,
  get basemapCredit() { return map.hasLayer(sat) ? 'Esri, Maxar, Earthstar Geographics' : 'Esri, HERE, Garmin, © OpenStreetMap contributors'; },
  get modelName() { return isEnsMember() ? 'ECMWF ENS · member ' + memberNum() : (MODEL ? MODEL.name : 'ECMWF'); },
  get modelKey() { return MODEL ? MODEL.key : 'ifs'; },
  get isoOn() { return isoOn(); },
  get dataCredit() { return minfo().credit; } };   // shared with draw.js

// ---------- responsive placement of map overlays ----------
(function overlayLayout() {
  const legend = $('legend'), panel = $('panel'), ams = $('ams'), draw = $('drawBar');
  const attr = document.querySelector('.leaflet-control-attribution');
  const ticks = $('legendTicks');
  let queued = false;
  const visible = e => {
    if (!e || e.hidden) return false;
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  const set = (e, name, value) => {
    const v = Math.ceil(value) + 'px';
    if (e.style.getPropertyValue(name) !== v) e.style.setProperty(name, v);
  };
  const horizontal = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > -6;

  window.fitLegendTicks = function () {
    if (!visible(legend)) return;
    const spans = [...ticks.children];
    const hidden = new Set();
    const boxes = spans.map((s, i) => {
      const range = document.createRange(); range.selectNodeContents(s);
      return { s, i, r: range.getBoundingClientRect() };
    });
    const keep = [];
    // Keep both ends of the scale, then as many evenly distributed labels as possible.
    const order = [];
    if (boxes.length) order.push(boxes[0]);
    if (boxes.length > 1) order.push(boxes[boxes.length - 1]);
    for (const b of boxes.slice(1, -1)) order.push(b);
    // Prefer dropping a neighbour of the final endpoint only if necessary.
    for (const b of order) {
      const clash = keep.some(a =>
        Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > -3 &&
        Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 2);
      if (clash) hidden.add(b.s);
      else keep.push(b);
    }
    spans.forEach(s => { const v = hidden.has(s) ? 'hidden' : ''; if (s.style.visibility !== v) s.style.visibility = v; });
  };

  function layout() {
    queued = false;
    const H = window.innerHeight, narrow = window.innerWidth <= 760;
    const recording = document.body.classList.contains('recording');
    const gap = 8;
    const ar = visible(attr) ? attr.getBoundingClientRect() : null;
    const base = Math.max(narrow ? 8 : 12, ar ? H - ar.top + 6 : 0);

    document.body.style.setProperty('--layout-bottom', Math.ceil(base) + 'px');
    // Reset the recording timeline before deciding whether it fits beside the legend.
    if (recording && !narrow) {
      panel.style.removeProperty('left');
      panel.style.removeProperty('transform');
      panel.style.removeProperty('width');
    } else {
      panel.style.removeProperty('left');
      panel.style.removeProperty('transform');
      panel.style.removeProperty('width');
    }

    let amsBottom = base;
    ams.classList.add('layout-positioned');
    set(ams, '--layout-ams-bottom', amsBottom);

    let lb = base;
    if (recording && visible(panel) && visible(legend)) {
      const pr = panel.getBoundingClientRect(), lr = legend.getBoundingClientRect();
      if (horizontal(pr, lr)) {
        const left = 12, right = lr.left - 12, available = right - left;
        if (!narrow && available >= 300) {
          const w = Math.min(pr.width, available);
          panel.style.left = Math.round(left + (available - w) / 2) + 'px';
          panel.style.transform = 'none';
          panel.style.width = Math.floor(w) + 'px';
        } else {
          lb = H - pr.top + gap;
        }
      }
    }
    if (!recording && visible(ams)) {
      const obstacles = [$('amsBtn'), $('amsBody'), $('linesBody')].filter(visible);
      if (visible(legend)) {
        const lr = legend.getBoundingClientRect();
        const lh = lr.height;
        // Stack the legend above any left-hand control that would collide with it.
        for (let pass = 0; pass < 3; pass++) {
          for (const o of obstacles) {
            const r = o.getBoundingClientRect();
            const top = H - lb - lh, bottom = H - lb;
            if (horizontal(lr, r) && Math.min(bottom, r.bottom) > Math.max(top, r.top) - gap) {
              lb = H - r.top + gap;
            }
          }
        }
      }
      const btn = $('amsBtn').getBoundingClientRect();
      draw.classList.add('layout-positioned');
      set(draw, '--layout-draw-bottom', H - btn.top + gap);
    }

    legend.classList.add('layout-positioned');
    set(legend, '--layout-legend-bottom', lb);

    if (!recording && visible(panel)) {
      const pr = panel.getBoundingClientRect();
      let limit = H - base;
      const obstacles = [legend, $('amsBtn'), $('amsBody'), $('linesBody'), draw, attr].filter(visible);
      for (const o of obstacles) {
        const r = o.getBoundingClientRect();
        if (horizontal(pr, r) && r.top > pr.top + 60) limit = Math.min(limit, r.top - gap);
      }
      if (!panel.classList.contains('layout-limited')) panel.classList.add('layout-limited');
      set(panel, '--layout-panel-height', Math.max(100, Math.floor(limit - pr.top)));
    } else {
      if (panel.classList.contains('layout-limited')) panel.classList.remove('layout-limited');
    }
    window.fitLegendTicks();
  }
  function schedule() {
    if (!queued) { queued = true; requestAnimationFrame(layout); }
  }
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(schedule);
    [legend, panel, ams, draw, attr, $('recCard')].filter(Boolean).forEach(e => ro.observe(e));
  }
  new MutationObserver(schedule).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class', 'hidden'], childList: false });
  // Observe legend visibility and redraws without reacting to animated map elements.
  new MutationObserver(schedule).observe(legend, { attributes: true, childList: true, subtree: true });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
  layout();
})();


window._windDebug = { map, sample, sampleGust, sampleTemp, samplePres, samplePcp, sampleRefl, settings, openRun, setEnsView, setEnsMember, pins: pinCtl,
  get stepIdx() { return stepIdx; }, get field() { return field; }, get meta() { return meta; }, get index() { return INDEX; }, get model() { return MODEL; }, setModel };
})();
