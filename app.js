/* Lampioni: lampioni, altre luci e strade illuminate di OpenStreetMap in Italia.
   Plain JS + MapLibre, nessun passaggio di build. L'interfaccia comune è in ui.js.
   Le regole che scelgono il simbolo di ogni luce vengono da OSMStreetLight di sb12 (MIT). */
(function () {
  "use strict";

  const { esc } = UI;
  const cfg = window.LIGHTS_CONFIG;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || cfg.apiUrl).replace(/\/+$/, "");
  const DATE_FMT = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" });
  function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (err) { return null; } }

  const DECEMBER = new Date().getMonth() === 11; // alberi di Natale solo a dicembre
  const DETAIL_ZOOM = 14; // da qui le singole luci, prima la panoramica
  const COUNT_MAX = 10;   // luci disegnate al massimo per ogni palo

  // ---------------------------------------------------------------- livelli e legenda
  // [chiave, simbolo, etichetta, descrizione, attivo all'inizio]
  const glow = (c) => `<span class="glow" style="--c:${c}"></span>`;
  const line = (c, style) => `<span class="line" style="border-color:${c};border-top-style:${style || "solid"}"></span>`;
  const LAYERS = [
    ["lamps", glow("#ffe27a"), "Lampioni E Fari", "Lampioni, fari e altre luci", true],
    ["aviation", glow("#6fa8ff"), "Luci Di Aviazione", "Luci di piste e aeroporti, segnalazione di ostacoli", true],
    ...(DECEMBER ? [["xmas", glow("#4ade80"), "Alberi Di Natale", "Alberi di Natale, solo a dicembre", true]] : []),
    ["lit", line("#ffd97a"), "Strade Illuminate", "Strade con lit=yes; a tratti se accese solo in certi orari o in automatico", false],
    ["unlit", line("#e0565b"), "Strade Non Illuminate", "Strade con lit=no o con luci in disuso", false],
  ];
  const DEFAULTS = LAYERS.filter((l) => l[4]).map(([k]) => k);
  const on = new Set(readJSON("lt-layers") || DEFAULTS);
  // Vecchi indirizzi con ?streets_lit e ?streets_unlit.
  if (params.has("streets_lit")) on.add("lit");
  if (params.has("streets_unlit")) on.add("unlit");
  const legendEl = document.getElementById("legend");
  const items = {};
  legendEl.innerHTML = '<h2 class="lg-title">Luci E Strade <span class="lg-scope">nella vista</span></h2>';
  for (const [k, symbol, name, desc] of LAYERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "lg-item";
    b.setAttribute("aria-pressed", String(on.has(k)));
    b.innerHTML = `${symbol}<span class="name">${name}</span><span class="lg-n"></span><span class="tip">${desc}</span>`;
    b.addEventListener("click", () => {
      setLayer(k, !on.has(k));
      localStorage.setItem("lt-layers", JSON.stringify([...on]));
      update();
    });
    items[k] = b;
    legendEl.append(b);
  }
  legendEl.insertAdjacentHTML("beforeend", `<h2 class="lg-title">Colore Della Luce</h2><div class="colours">${[
    ["#ffff55", "Non Indicato"], ["#cceeff", "LED"], ["#ffb000", "Sodio"], ["#ffe0bb", "Fluorescente"], ["#aaffdd", "Mercurio"], ["#ff5e00", "Gas"], ["#ffffff", "Bianca"],
  ].map(([c, n]) => `<span style="--c:${c}"><i></i>${n}</span>`).join("")}</div>`);

  // ---------------------------------------------------------------- lettura dei tag
  const first = (tags, ...keys) => { for (const k of keys) if (tags[k]) return tags[k]; return ""; };
  function readLight(tags) {
    const nav = tags.navigationaid || (tags.aeroway === "navigationaid" ? "unknown" : "");
    const source = tags["xmas:feature"] ? "xmas" : tags.light_source || (tags["tower:type"] === "lighting" ? "floodlight"
      : tags.highway === "street_lamp" ? "lantern" : tags.aeroway === "navigationaid" ? "aviation" : "");
    const character = tags["light:character"];
    return {
      source, nav,
      method: first(tags, "light:method", "lamp_type"),
      mount: first(tags, "light:mount", "lamp_mount", "support"),
      colour: tags["light:colour"] || "",
      flash: (tags["light:flash"] && tags["light:flash"] !== "no") || (!!character && character !== "fixed"),
      shape: tags["light:shape"] || "",
      directions: first(tags, "light:direction", "direction").split(";").map((s) => s.trim()).filter(Boolean),
      height: parseFloat(first(tags, "light:height", "height")) || 0,
      count: Math.max(1, Math.min(COUNT_MAX, parseInt(tags["light:count"], 10) || 1)),
      refs: first(tags, "lamp_ref", "ref").split(";"),
      layer: source === "xmas" ? "xmas" : source === "aviation" || source === "warning" ? "aviation" : "lamps",
    };
  }

  const COLOURS = ["white", "orange", "blue", "red", "green", "yellow"];
  const NAV_COLOUR = { txe: "blue", txc: "green", rwe: "white", rwc: "white", tdz: "white", rgl: "yellow", vasi: "redwhite", papi: "redwhite" };
  function colourOf(l) {
    if (l.nav === "beacon") return "white";
    let c = COLOURS.includes(l.colour) ? l.colour : "";
    const kelvin = l.colour.match(/^(\d+)\s*K$/);
    if (kelvin) {
      const k = +kelvin[1];
      c = k <= 2000 ? "gas" : k <= 2600 ? "orange" : k <= 3000 ? "fluorescent" : k <= 4000 ? "led" : k > 5600 ? "mercury" : "white";
    }
    const m = l.method.toLowerCase();
    if (m === "led") return !c || c === "white" ? "led" : c;
    if (m === "fluorescent") return !c || c === "white" ? "fluorescent" : c;
    if (m === "gas" || m === "gaslight") return !c || c === "orange" || c === "red" ? "gas" : c;
    if (c) return c;
    if (/^metal[-_]halide$/.test(m) || m === "incandescent") return "white";
    if (/sodium/.test(m) || ["hpsv", "son", "sox"].includes(m)) return "orange";
    if (m === "mercury") return "mercury";
    if (l.source === "warning") return "red";
    return NAV_COLOUR[l.nav] || "";
  }
  function iconOf(l, direction) {
    if (l.source === "xmas") return "xmastree";
    if (l.nav === "beacon") return "beacon_white";
    const colour = colourOf(l), directed = Number.isFinite(direction);
    let shape = l.flash ? "electric_flashing" : "electric";
    if (l.source === "floodlight") shape = directed ? "floodlight_directed" : "floodlight";
    else if ((l.source === "lantern" || l.source === "aviation") && l.shape === "directed" && directed) shape = l.flash ? "electric_directed_flashing" : "electric_directed";
    if (colour === "redwhite" && shape !== "electric_directed") return shape; // disegnato solo così
    return colour ? `${shape}_${colour}` : shape;
  }
  // Grandezza: ogni unità è un livello di zoom in più o in meno.
  const SMALL_NAV = ["als", "papi", "vasi", "rwe", "rwc", "tdz", "rgl"];
  function sizeOf(l) {
    if (l.nav === "beacon") return 3;
    if (SMALL_NAV.includes(l.nav) || l.source === "warning") return -2;
    if (l.nav) return -2.5;
    return l.height >= 10 ? 2 : l.height >= 7 ? 1 : l.height > 0 && l.height <= 2 ? -2 : l.height > 0 && l.height <= 4 ? -1 : 0;
  }
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  function degrees(value) { // to_street e to_crossing non hanno un angolo
    const i = COMPASS.indexOf(String(value ?? "").toUpperCase());
    return i >= 0 ? i * 22.5 : parseFloat(value);
  }
  function move([lon, lat], bearing, metres) {
    const a = (bearing * Math.PI) / 180, k = 111320;
    return [lon + (Math.sin(a) * metres) / (k * Math.cos((lat * Math.PI) / 180)), lat + (Math.cos(a) * metres) / k];
  }
  // Un palo con più luci diventa più punti vicini: affiancati se hanno una sola
  // direzione, altrimenti a raggiera nella propria direzione.
  function spread(l, at) {
    const given = l.directions.map(degrees), out = [];
    let angle = 0;
    for (let i = 0; i < l.count; i++) {
      const direction = given[Math.min(i, given.length - 1)];
      let pos = at;
      if (l.count > 1 && given.length === 1 && Number.isFinite(given[0])) pos = move(at, given[0] + 90, 1.5 * (i - (l.count - 1) / 2));
      else if (l.count > 1) {
        angle = Number.isFinite(given[i]) ? given[i] : i ? angle + 360 / l.count : 0;
        pos = move(at, angle, 1.5);
      }
      out.push({ pos, direction, ref: l.refs[i] || "" });
    }
    return out;
  }

  // ---------------------------------------------------------------- mappa
  // Meno tile fuori vista tenute in memoria: sui telefoni è quella che manca.
  const map = UI.createMap(cfg, { maxTileCacheZoomLevels: 2 });
  const empty = { type: "FeatureCollection", features: [] };
  const fc = (features) => ({ type: "FeatureCollection", features });
  const brightness = document.getElementById("brightness");
  brightness.value = readJSON("lt-brightness") ?? 35;
  const dim = () => 1 - brightness.value / 100;
  brightness.addEventListener("input", () => {
    localStorage.setItem("lt-brightness", brightness.value);
    if (map.getLayer("dim")) map.setPaintProperty("dim", "background-opacity", dim());
  });

  // Simboli: gli SVG di img/, 16 unità di lato, disegnati a 128 px.
  const ICON = 128;
  const icons = new Map(); // nome -> Promise
  function loadIcon(name) {
    if (!icons.has(name)) {
      icons.set(name, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement("canvas");
          c.width = c.height = ICON;
          const g = c.getContext("2d");
          g.drawImage(img, 0, 0, ICON, ICON);
          resolve(g.getImageData(0, 0, ICON, ICON));
        };
        img.onerror = () => resolve(name === "electric" ? null : loadIcon("electric"));
        // I simboli lampeggianti sono animati (partono spenti): si usa la versione
        // fissa e il lampeggio lo fa il livello "blink".
        img.src = `img/${name.replace("_flashing", "")}.svg`;
      }));
    }
    return icons.get(name);
  }
  map.on("styleimagemissing", (e) => { // già caricati da render(); qui solo se lo stile cambia
    if (e.id.startsWith("light|")) loadIcon(e.id.slice(6)).then((d) => d && !map.hasImage(e.id) && map.addImage(e.id, d));
  });

  map.on("style.load", () => { // anche dopo il passaggio alla mappa di base di riserva
    if (map.getSource("lights")) return;
    for (const id of ["streets", "lights"]) map.addSource(id, { type: "geojson", data: empty });
    map.addLayer({ id: "dim", type: "background", paint: { "background-color": "#04060c", "background-opacity": dim() } });
    // I nomi della mappa di base restano sopra il velo scuro, chiari su fondo scuro.
    for (const l of map.getStyle().layers.filter((x) => x.type === "symbol")) {
      map.moveLayer(l.id);
      map.setPaintProperty(l.id, "text-color", "#c3ccda");
      map.setPaintProperty(l.id, "text-halo-color", "#0b0f18");
      map.setPaintProperty(l.id, "icon-opacity", 0.45);
    }
    const isArea = ["==", ["geometry-type"], "Polygon"], colour = ["case", ["get", "lit"], "#ffd97a", "#e0565b"];
    const width = ["interpolate", ["linear"], ["zoom"], 14, 2, 18, 5];
    map.addLayer({ id: "areas", type: "fill", source: "streets", filter: isArea, paint: { "fill-color": colour, "fill-opacity": 0.3 } });
    // Tratteggio: solo per orari limitati e accensione automatica.
    for (const [id, dash] of [["solid", null], ["dashed", [3, 2]], ["dotted", [0.6, 1.4]]]) {
      map.addLayer({ id: "streets-" + id, type: "line", source: "streets", filter: ["all", ["!", isArea], ["==", ["get", "dash"], id]],
        layout: { "line-cap": dash ? "butt" : "round" },
        paint: { "line-color": colour, "line-opacity": 0.75, "line-width": width, ...(dash ? { "line-dasharray": dash } : {}) } });
    }
    addGlow();
    // 32 px a zoom 14, 12 px in più per ogni livello; il faro direzionale ha la luce in un angolo.
    const px = (z) => ["/", ["max", 9, ["+", 32 + 12 * (z - DETAIL_ZOOM), ["*", 12, ["get", "size"]]]], ICON];
    const symbol = { "icon-image": ["concat", "light|", ["get", "icon"]], "icon-allow-overlap": true, "icon-ignore-placement": true,
      "icon-size": ["interpolate", ["linear"], ["zoom"], 12, px(12), 14, px(14), 22, px(22)], "icon-rotate": ["get", "rot"], "icon-rotation-alignment": "map",
      "icon-anchor": ["case", ["get", "corner"], "top-left", "center"],
      // nel faro direzionale la lampada è a 1/16 dal bordo: si riporta sul punto
      "icon-offset": ["case", ["get", "corner"], ["literal", [-ICON / 16, -ICON / 16]], ["literal", [0, 0]]] };
    map.addLayer({ id: "lights", type: "symbol", source: "lights", filter: ["!", ["get", "flash"]], layout: symbol });
    map.addLayer({ id: "blink", type: "symbol", source: "lights", filter: ["get", "flash"], layout: symbol });
    map.addLayer({ id: "refs", type: "symbol", source: "lights", minzoom: 16.5, filter: ["!=", ["get", "ref"], ""],
      layout: { "text-field": ["get", "ref"], "text-size": 12, "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true,
                "text-font": textFont() },
      paint: { "text-color": "#fff", "text-halo-color": "#04060c", "text-halo-width": 1.5 } });
    render();
  });
  function addGlow() {
    map.addSource("glow", { type: "raster", tiles: ["glow://{z}/{x}/{y}"], tileSize: TILE, maxzoom: DETAIL_ZOOM, bounds: [6.5, 35.2, 18.7, 47.2] }); // Italia
    const below = map.getStyle().layers.find((l) => l.type === "symbol" || l.source === "lights"); // sotto i nomi dei luoghi
    map.addLayer({ id: "glow", type: "raster", source: "glow", paint: { "raster-fade-duration": 150 } }, below?.id);
  }
  // Il font deve esistere nello stile in uso: si prende quello di un'etichetta della mappa.
  function textFont() {
    for (const l of map.getStyle().layers) {
      const f = l.layout?.["text-font"];
      if (Array.isArray(f) && f.every((x) => typeof x === "string") && f[0] !== "literal") return f;
    }
    return ["Noto Sans Regular"];
  }
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    let lit = true;
    setInterval(() => {
      if (!map.getLayer("blink") || !blinking) return;
      lit = !lit;
      map.setPaintProperty("blink", "icon-opacity", lit ? 1 : 0.1);
    }, 700);
  }

  for (const layer of ["lights", "blink", "streets-solid", "streets-dashed", "streets-dotted", "areas"]) {
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
  // La luce più vicina al clic: gli aloni si sovrappongono.
  map.on("click", (e) => {
    const q = (layers) => map.queryRenderedFeatures(e.point, { layers: layers.filter((l) => map.getLayer(l)) });
    const dist = (f) => { const p = map.project(f.geometry.coordinates); return Math.hypot(p.x - e.point.x, p.y - e.point.y); };
    const light = q(["lights", "blink"]).sort((a, b) => dist(a) - dist(b))[0];
    if (light) return openLight(light.properties.id, UI.pointOf(light));
    const street = q(["streets-solid", "streets-dashed", "streets-dotted", "areas"])[0];
    if (street) openStreet(street.properties.id, e.lngLat);
  });

  // ---------------------------------------------------------------- dati
  // Ogni oggetto è preparato per la mappa una volta sola, quando arriva la sua tile.
  const prepare = (prefix, extra) => (data) => ({ truncated: data.truncated, features: data.features.map((f) => {
    const o = { id: prefix + f.properties.id, geometry: f.geometry, tags: f.properties.tags, num: f.properties.id };
    return Object.assign(o, extra(o));
  }) });
  const onChange = () => scheduleRender();
  const lights = UI.tileLoader({ zoom: 15, onChange,
    load: (bbox) => UI.getJSON(`${API}/v1/lights?bbox=${bbox}${DECEMBER ? "&xmas=1" : ""}`).then(prepare("n", lightPoints)) });
  const streets = UI.tileLoader({ zoom: 14, onChange,
    load: (bbox) => UI.getJSON(`${API}/v1/streets?bbox=${bbox}`).then(prepare("w", streetLine)) });

  // Panoramica: tile di immagini disegnate qui con i lampioni raggruppati per pixel.
  // Spostando la mappa si caricano solo le tile nuove, e il costo per la scheda
  // grafica non dipende da quanti lampioni ci sono.
  const TILE = 512, SCALE = window.devicePixelRatio > 1 ? 2 : 1, MARGIN = 14; // px oltre il bordo: gli aloni passano da una tile all'altra
  let glowError = null;
  maplibregl.addProtocol("glow", async ({ url }, abort) => {
    const [z, x, y] = url.slice(7).split("/").map(Number);
    const n = 2 ** z, m = MARGIN / TILE;
    const lon = (v) => (v / n) * 360 - 180;
    const lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
    const bbox = [lon(x - m), lat(y + 1 + m), lon(x + 1 + m), lat(y - m)].map((v) => v.toFixed(6)).join(",");
    try {
      // L'API conta in tile da 256 px, queste sono da 512: stesso dettaglio con uno zoom in più.
      const res = await fetch(`${API}/v1/density?bbox=${bbox}&zoom=${z + 1}`, { signal: abort.signal });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const { cells } = await res.json();
      if (glowError) { glowError = null; scheduleRender(); }
      const data = await createImageBitmap(drawGlow(cells, z, x, y));
      UI.drawn();
      return { data };
    } catch (err) {
      if (err.name !== "AbortError") { glowError = err; scheduleRender(); }
      throw err;
    }
  });
  // Un lampione è un punto netto con un alone tenue. Le luci si sommano, e dove sono
  // fitte il colore va dall'ambra al bianco: le città risaltano senza una macchia uniforme.
  const KERNEL = (() => {
    const r = MARGIN * SCALE, size = 2 * r + 1, k = new Float32Array(size * size);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const d = Math.hypot(i - r, j - r) / SCALE;
      if (d < MARGIN) k[j * size + i] = Math.exp(-(d * d) / 1.9) + 0.06 * Math.exp(-(d * d) / 32);
    }
    return { r, size, k };
  })();
  const RAMP = (() => { // luce sommata (0..4) -> rgba
    const stops = [[0, 255, 172, 70], [0.7, 255, 208, 104], [2, 255, 230, 156], [4, 255, 250, 228]], out = new Uint8ClampedArray(1024 * 4);
    for (let i = 0; i < 1024; i++) {
      const v = i / 256, j = Math.max(1, stops.findIndex((s) => s[0] >= v)), a = stops[j - 1], b = stops[j], t = (v - a[0]) / (b[0] - a[0]);
      for (let c = 1; c < 4; c++) out[i * 4 + c - 1] = a[c] + (b[c] - a[c]) * t;
      out[i * 4 + 3] = 255 * (1 - Math.exp(-2.2 * v));
    }
    return out;
  })();
  function drawGlow(cells, z, x, y) {
    if (!cells.length) return new ImageData(1, 1);
    const side = TILE * SCALE, world = side * 2 ** z, sum = new Float32Array(side * side), { r, size, k } = KERNEL;
    const exposure = Math.min(1, 0.4 + 0.12 * Math.max(0, z - 5)); // da lontano le luci sono più fitte
    for (const [lon, lat, count] of cells) {
      const sin = Math.sin((lat * Math.PI) / 180);
      const left = Math.floor(((lon + 180) / 360) * world - x * side) - r;
      const top = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world - y * side) - r;
      const w = exposure * (0.55 + 0.2 * Math.log2(count));
      const i0 = Math.max(0, -left), i1 = Math.min(size, side - left), j1 = Math.min(size, side - top);
      for (let j = Math.max(0, -top); j < j1; j++) {
        const to = (top + j) * side + left, from = j * size;
        for (let i = i0; i < i1; i++) sum[to + i] += w * k[from + i];
      }
    }
    const img = new ImageData(side, side), px = new Uint32Array(img.data.buffer), ramp = new Uint32Array(RAMP.buffer);
    for (let i = 0; i < sum.length; i++) if (sum[i] > 0.004) px[i] = ramp[Math.min(1023, (sum[i] * 256) | 0)];
    return img;
  }

  // Quanti lampioni ci sono nella vista: a zoom 0 l'API risponde con il solo totale.
  let total = { key: "", n: null }, request = null;
  async function loadTotal() {
    const b = map.getBounds();
    const key = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(4)).join(",");
    if (key === total.key) return;
    request?.abort();
    request = new AbortController();
    try {
      const res = await fetch(`${API}/v1/density?bbox=${key}&zoom=0`, { signal: request.signal });
      total = { key, n: res.ok ? (await res.json()).total : null };
    } catch (err) {
      if (err.name === "AbortError") return;
      total = { key: "", n: null }; // l'errore lo mostrano già le tile
    }
    scheduleRender();
  }

  function update() {
    if (map.getZoom() >= DETAIL_ZOOM) {
      if (on.has("lamps") || on.has("aviation") || on.has("xmas") || linked?.[0] === "n") lights.update();
      if (on.has("lit") || on.has("unlit") || linked?.[0] === "w") streets.update();
      asked = true;
    } else {
      if (on.has("lamps")) loadTotal();
      if (linked && !located) locateLinked();
    }
    scheduleRender();
  }
  function retry() {
    if (glowError && map.getSource("glow")) { // MapLibre non richiede di nuovo le tile fallite
      glowError = null;
      map.removeLayer("glow");
      map.removeSource("glow");
      addGlow();
    }
    update();
  }
  map.on("moveend", update);

  const isLit = (v) => v !== "no" && v !== "disused";
  const dashOf = (v) => (v === "limited" || v === "interval" ? "dashed" : v === "automatic" ? "dotted" : "solid");
  function lightPoints(f) {
    const l = readLight(f.tags);
    const points = spread(l, f.geometry.coordinates).map((s) => {
      const icon = iconOf(l, s.direction), corner = icon.startsWith("floodlight_directed");
      return { type: "Feature", geometry: { type: "Point", coordinates: s.pos },
        properties: { id: f.id, lon: s.pos[0], lat: s.pos[1], icon, corner, size: sizeOf(l), ref: s.ref, flash: l.flash,
          rot: Number.isFinite(s.direction) && l.source !== "xmas" ? s.direction - (corner ? 135 : 0) : 0 } };
    });
    return { light: l, points };
  }
  function streetLine(f) {
    const lit = isLit(f.tags.lit);
    const points = f.geometry.type === "Polygon" ? f.geometry.coordinates[0] : f.geometry.coordinates;
    const lons = points.map((p) => p[0]), lats = points.map((p) => p[1]);
    const box = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    return { box, kind: lit ? "lit" : "unlit", line: { type: "Feature", geometry: f.geometry, properties: { id: f.id, lit, dash: dashOf(f.tags.lit) } } };
  }
  const inView = ([w, s, e, n], b) => w <= b.getEast() && e >= b.getWest() && s <= b.getNorth() && n >= b.getSouth();
  // Passa i dati alla mappa solo se sono cambiati: farlo a ogni tile o movimento blocca la pagina.
  const sent = {};
  function setData(id, features) {
    const source = map.getSource(id), old = sent[id];
    if (!source || (old?.source === source && old.features.length === features.length && old.features.every((f, i) => f === features[i]))) return false;
    sent[id] = { source, features };
    source.setData(fc(features));
    return true;
  }
  // Più richieste ravvicinate (una per ogni tile che arriva) diventano un solo disegno.
  let timer = null;
  function scheduleRender() {
    timer ??= setTimeout(() => { timer = null; render(); }, 120);
  }

  // Nel passaggio tra panoramica e singole luci le une restano finché le altre non sono
  // disegnate ("idle"), così la mappa non resta mai vuota.
  let phase = null, holding = null;
  function hold() {
    const mine = (holding = {});
    map.once("idle", () => { if (holding === mine) { holding = null; scheduleRender(); } });
    map.triggerRepaint();
  }

  // Indirizzo con un oggetto aperto (?r=n123 o ?r=w123): si apre appena arriva la sua tile,
  // anche se il suo livello è spento. Se la vista non lo comprende, la posizione la dà l'API di OSM.
  let linked = /^[nw]\d+$/.test(UI.linkedId || "") ? UI.linkedId : null, asked = false, located = false;
  async function locateLinked() {
    if (located) return (linked = null); // già cercato: non c'è più
    located = true;
    const num = linked.slice(1);
    try {
      const { elements } = await UI.getJSON(`https://api.openstreetmap.org/api/0.6/${linked[0] === "n" ? `node/${num}` : `way/${num}/full`}.json`);
      const nodes = elements.filter((e) => e.type === "node"), at = nodes[nodes.length >> 1];
      asked = false; // la nuova vista va ancora chiesta
      map.jumpTo({ center: [at.lon, at.lat], zoom: 17 });
    } catch (err) {
      console.error(err);
      linked = null;
    }
  }
  function openLinked() {
    const tiles = linked[0] === "n" ? lights : streets, f = tiles.features().find((x) => x.id === linked);
    if (!f) {
      const st = tiles.state();
      if (asked && !st.loading && !st.failed) locateLinked();
      return;
    }
    linked = null;
    setLayer(f.light ? f.light.layer : f.kind, true);
    shown.set(f.id, f);
    if (f.light) openLight(f.id, f.points[0].geometry.coordinates);
    else {
      const line = f.geometry.type === "Polygon" ? f.geometry.coordinates[0] : f.geometry.coordinates;
      const [lng, lat] = line[line.length >> 1];
      openStreet(f.id, { lng, lat });
    }
    update();
  }

  let shown = new Map(), blinking = false;
  async function render() {
    if (!map.getSource("lights")) return;
    const detail = map.getZoom() >= DETAIL_ZOOM, b = map.getBounds(), counts = {};
    const wantLights = on.has("lamps") || on.has("aviation") || on.has("xmas");
    if (phase !== detail) { phase = detail; hold(); }
    const showGlow = on.has("lamps") && (!detail || !!holding || lights.state().loading);
    if (map.getLayer("glow")) map.setLayoutProperty("glow", "visibility", showGlow ? "visible" : "none");
    for (const [k] of LAYERS) items[k].querySelector(".lg-n").textContent = "";
    if (!detail && on.has("lamps") && total.n != null) items.lamps.querySelector(".lg-n").textContent = UI.num(total.n);
    notices(detail);
    if (!detail && on.has("lamps") && holding) return UI.refreshObjects();
    shown = new Map();
    const points = [], ways = [], needed = new Set();
    blinking = false;
    if (detail) {
      if (wantLights) for (const f of lights.features()) {
        const l = f.light;
        if (b.contains(f.geometry.coordinates)) counts[l.layer] = (counts[l.layer] || 0) + 1;
        if (!on.has(l.layer)) continue;
        shown.set(f.id, f);
        blinking = blinking || l.flash;
        for (const p of f.points) { needed.add(p.properties.icon); points.push(p); }
      }
      if (on.has("lit") || on.has("unlit")) for (const f of streets.features()) {
        if (inView(f.box, b)) counts[f.kind] = (counts[f.kind] || 0) + 1;
        if (!on.has(f.kind)) continue;
        shown.set(f.id, f);
        ways.push(f.line);
      }
      for (const [k] of LAYERS) if (counts[k] != null) items[k].querySelector(".lg-n").textContent = UI.num(counts[k]);
    }
    setData("streets", ways);
    const turn = (render.turn = (render.turn || 0) + 1);
    await Promise.all([...needed].filter((n) => !map.hasImage("light|" + n)).map(async (n) => {
      const data = await loadIcon(n);
      if (data && !map.hasImage("light|" + n)) map.addImage("light|" + n, data);
    }));
    if (detail && points.length + ways.length) UI.drawn();
    UI.refreshObjects();
    if (turn === render.turn && setData("lights", points) && detail && showGlow) hold();
    if (linked && detail) openLinked();
  }
  function setLayer(k, active) {
    active ? on.add(k) : on.delete(k);
    items[k]?.setAttribute("aria-pressed", String(active));
  }
  function showAll() {
    for (const k of DEFAULTS) setLayer(k, true);
    localStorage.setItem("lt-layers", JSON.stringify([...on]));
    update();
  }
  function notices(detail) {
    // state() elenca le tile da 1 km della vista: da lontano sono milioni e bloccano la pagina.
    const st = detail ? [lights.state(), streets.state()] : [];
    const failed = detail ? st[0].failed || st[1].failed : on.has("lamps") && glowError;
    const none = !LAYERS.some(([k]) => on.has(k));
    UI.setFiltered(DEFAULTS.some((k) => !on.has(k)), showAll); // i livelli spenti all'inizio non sono un filtro
    if (failed) UI.dataError(failed, retry);
    else if (none) UI.notice("");
    else if (detail && st.some((s) => s.truncated)) UI.notice("Troppi oggetti in questa zona: ne vedi solo una parte");
    else if (!detail && (on.has("lit") || on.has("unlit") || !on.has("lamps")))
      UI.notice("Avvicinati per vedere le strade e le altre luci", "Ingrandisci", () => map.easeTo({ zoom: DETAIL_ZOOM + 0.5 }));
    else UI.notice("");
  }

  // ---------------------------------------------------------------- dettagli
  const SODIUM_HP = "Sodio ad alta pressione", SODIUM_LP = "Sodio a bassa pressione";
  const METHOD = { high_pressure_sodium: SODIUM_HP, hpsv: SODIUM_HP, son: SODIUM_HP, low_pressure_sodium: SODIUM_LP, sox: SODIUM_LP,
    sodium: "Sodio", sodium_vapor: "Sodio", led: "LED", metal_halide: "Ioduri metallici", fluorescent: "Fluorescente", incandescent: "Incandescenza",
    mercury: "Mercurio", electric: "Elettrica", electrical: "Elettrica", gas: "Gas", gaslight: "Gas" };
  const MOUNT = { straight_mast: "Palo dritto", bent_mast: "Palo ricurvo", cast_steel_mast: "Palo in ghisa o acciaio fuso", mast: "Palo", pole: "Palo",
    power_pole: "Palo elettrico", wall_mounted: "Muro", wall: "Muro", suspended: "Sospeso", wire: "Sospeso", ceiling: "Soffitto", ground: "Terreno" };
  const LIT = { "dusk-dawn": "Dal tramonto all'alba", "sunset-sunrise": "Dal tramonto all'alba", demand: "Su richiesta", yes: "Sì", no: "No",
    "24/7": "Sempre", automatic: "Accensione automatica", limited: "Solo in certi orari", interval: "Solo in certi orari", disused: "Luci in disuso" };
  const NAV = { als: "Sistema luminoso di avvicinamento (ALS)", papi: "Indicatore di planata (PAPI)", vasi: "Indicatore di planata (VASI)",
    txe: "Bordo della via di rullaggio", txc: "Asse della via di rullaggio", rwe: "Bordo della pista", rwc: "Asse della pista",
    tdz: "Zona di contatto della pista", rgl: "Luce di guardia della pista", beacon: "Faro dell'aeroporto" };
  const SOURCE = { lantern: "Lampione", floodlight: "Faro", warning: "Luce di segnalazione ostacoli", aviation: "Luce di aviazione", xmas: "Albero di Natale" };
  const word = (map, v) => (v ? map[v.toLowerCase().replace(/[- ]/g, "_")] || map[v] || v : "");
  const metres = (v) => (v ? (/^[\d.,]+$/.test(v) ? `${v.replace(".", ",")} m` : v) : "");
  const table = (rows) => { const r = rows.filter(([, v]) => v); return r.length ? `<table>${r.map(([k, v]) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`).join("")}</table>` : ""; };
  const CHANGESET = { comment: "Illuminazione stradale", hashtags: "#lampioni" };
  const footer = (type, f, at) => `<div class="links"><a href="https://www.openstreetmap.org/${type}/${f.num}" target="_blank" rel="noopener">OSM ${type}/${f.num}</a></div>
      ${UI.editButtons(type, f.num, at, CHANGESET, { plain: true })}${UI.tagsTable(f.tags)}</div>`;

  const lightTitle = (f) => {
    const l = f.light, ref = first(f.tags, "lamp_ref", "ref");
    return `${l.source === "aviation" && NAV[l.nav] ? NAV[l.nav] : SOURCE[l.source] || "Sorgente luminosa"}${ref ? ` ${ref}` : ""}`;
  };
  const WAY = { footway: "Percorso pedonale", pedestrian: "Area pedonale", steps: "Scale", cycleway: "Pista ciclabile", path: "Sentiero", service: "Strada di servizio" };
  const streetTitle = (f) => f.tags.name || (WAY[f.tags.highway] ? `${WAY[f.tags.highway]} senza nome` : "Strada senza nome");

  // Righe dell'elenco da cui gli oggetti nella vista si aprono senza mouse; ui.js le ordina
  // per distanza dal centro, che per lampioni senza nome è l'unico modo di distinguerli.
  const LAMP = { led: "#cceeff", orange: "#ffb000", fluorescent: "#ffe0bb", mercury: "#aaffdd", gas: "#ff5e00", white: "#ffffff",
    blue: "#6fa8ff", red: "#ff5a5a", green: "#4ade80", redwhite: "#ff9a9a" };
  function objectsInView() {
    if (map.getZoom() < DETAIL_ZOOM) return "Avvicinati per vedere le singole luci e strade";
    const b = map.getBounds(), c = map.getCenter(), rows = [];
    for (const f of shown.values()) {
      if (f.light) {
        const at = f.geometry.coordinates, l = f.light;
        if (b.contains(at)) rows.push({ id: f.id, title: lightTitle(f), sub: word(METHOD, l.method), at,
          color: l.source === "xmas" ? "#4ade80" : LAMP[colourOf(l)] || "#ffff55" });
      } else if (inView(f.box, b)) {
        rows.push({ id: f.id, title: streetTitle(f), sub: f.kind === "lit" ? "Illuminata" : "Non illuminata", at: nearestTo(f.geometry, [c.lng, c.lat]),
          color: f.kind === "lit" ? "#ffd97a" : "#e0565b" });
      }
    }
    return rows;
  }
  UI.setObjects({ title: "Luci e strade nella vista", rows: objectsInView,
    open: ({ id, at }) => (id[0] === "n" ? openLight(id, at) : openStreet(id, { lng: at[0], lat: at[1] })) });
  // Il punto di una strada più vicino a un altro, che è quasi sempre dentro la vista.
  function nearestTo(geometry, [lng, lat]) {
    const k = Math.cos((lat * Math.PI) / 180); // un grado di longitudine è più corto
    const line = (geometry.type === "Polygon" ? geometry.coordinates[0] : geometry.coordinates).map((p) => [(p[0] - lng) * k, p[1] - lat]);
    let best = line[0];
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay, len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0, p = [ax + t * dx, ay + t * dy];
      if (Math.hypot(...p) < Math.hypot(...best)) best = p;
    }
    return [lng + best[0] / k, lat + best[1]];
  }

  function openLight(id, centre) { // centre: la luce cliccata, su un palo che ne ha più di una
    const f = shown.get(id);
    if (!f) return;
    const t = f.tags, l = f.light, at = f.geometry.coordinates;
    UI.openDetails(centre, null, id).setHTML(`<div class="popup">
      <h2>${esc(lightTitle(f))}</h2>
      ${table([["Operatore", first(t, "lamp_operator", "operator") || "Non indicato"], ["Tipo di lampada", word(METHOD, l.method)], ["Colore", l.colour],
        ["Supporto", word(MOUNT, l.mount)], ["Altezza", metres(t.height)], ["Altezza della luce", metres(t["light:height"])], ["Larghezza", metres(t.width)],
        ["Direzione", l.directions.join(", ")], ["Sorgenti luminose", +t["light:count"] > 1 ? t["light:count"] : ""],
        ["Orari", LIT[t["light:lit"]] || t["light:lit"]], ["Marca", t.manufacturer], ["Modello", first(t, "lamp_model", "lamp_model:de", "model")],
        ["Data di inizio", t.start_date]])}
      ${footer("node", f, at)}`);
  }
  function openStreet(id, at) {
    const f = shown.get(id);
    if (!f) return;
    const t = f.tags;
    UI.openDetails(at, null, id).setHTML(`<div class="popup"><h2>${esc(streetTitle(f))}</h2>
      ${table([["Illuminata", LIT[t.lit] || t.lit]])}
      ${footer("way", f, [at.lng, at.lat])}`);
  }

  // ---------------------------------------------------------------- stato dei dati
  async function loadStatus() {
    try {
      const s = await UI.getJSON(`${API}/v1/status`);
      const at = s.osm?.data_timestamp ? new Date(s.osm.data_timestamp) : null;
      const ready = s.feed?.status === "ready";
      const fresh = ready && at && Date.now() - at < 60 * 60 * 1000;
      UI.setStatus(fresh ? "ok" : "updating", fresh ? "Dati aggiornati" : ready ? "Aggiornamento dei dati OSM in corso" : "Importazione dei dati OSM in corso",
        `<div>Dati OSM aggiornati al: ${at ? DATE_FMT.format(at) : "n/d"}</div>`);
    } catch (err) {
      UI.setStatus("bad", "API non raggiungibile", `<div>${esc(API)}</div>`);
    }
  }
  update(); // subito, senza aspettare la mappa di base
  loadStatus();
  setInterval(loadStatus, 5 * 60 * 1000);
})();
