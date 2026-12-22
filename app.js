/* Lampioni: lampioni, altre luci e strade illuminate di OpenStreetMap in Italia.
   Plain JS + MapLibre, nessun passaggio di build. L'interfaccia comune è in ui.js.
   Le regole che scelgono il simbolo di ogni luce vengono da OSMStreetLight di sb12 (MIT). */
(function () {
  "use strict";

  const { esc } = UI;
  const cfg = window.LIGHTS_CONFIG;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || cfg.apiUrl).replace(/\/+$/, "");
  const NUM = new Intl.NumberFormat("it-IT");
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
    ["lamps", glow("#ffe27a"), "Lampioni e fari", "Lampioni, fari e altre luci", true],
    ["aviation", glow("#6fa8ff"), "Luci di aviazione", "Luci di piste e aeroporti, segnalazione di ostacoli", true],
    ...(DECEMBER ? [["xmas", glow("#4ade80"), "Alberi di Natale", "Alberi di Natale, solo a dicembre", true]] : []),
    ["lit", line("#ffd97a"), "Strade illuminate", "Strade con lit=yes; a tratti se accese solo in certi orari o in automatico", false],
    ["unlit", line("#e0565b"), "Strade non illuminate", "Strade con lit=no o con luci in disuso", false],
  ];
  const DEFAULTS = LAYERS.filter((l) => l[4]).map(([k]) => k);
  const on = new Set(readJSON("lt-layers") || DEFAULTS);
  // Vecchi indirizzi con ?streets_lit e ?streets_unlit.
  if (params.has("streets_lit")) on.add("lit");
  if (params.has("streets_unlit")) on.add("unlit");
  const legendEl = document.getElementById("legend");
  const items = {};
  legendEl.innerHTML = '<div class="lg-title">Cosa mostrare</div>';
  for (const [k, symbol, name, desc] of LAYERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "lg-item";
    b.setAttribute("aria-pressed", String(on.has(k)));
    b.innerHTML = `${symbol}<span class="name">${name}</span><span class="lg-n"></span><span class="tip">${desc}</span>`;
    b.addEventListener("click", () => {
      on.has(k) ? on.delete(k) : on.add(k);
      b.setAttribute("aria-pressed", String(on.has(k)));
      localStorage.setItem("lt-layers", JSON.stringify([...on]));
      update();
    });
    items[k] = b;
    legendEl.append(b);
  }
  legendEl.insertAdjacentHTML("beforeend", `<div class="lg-title">Colore della luce</div><div class="colours">${[
    ["#ffff55", "Non indicato"], ["#cceeff", "LED"], ["#ffb000", "Sodio"], ["#ffe0bb", "Fluorescente"], ["#aaffdd", "Mercurio"], ["#ff5e00", "Gas"], ["#ffffff", "Bianca"],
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
  const map = UI.createMap(cfg);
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
    for (const id of ["streets", "density", "lights"]) map.addSource(id, { type: "geojson", data: empty });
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
    map.addLayer({ id: "density", type: "circle", source: "density",
      paint: { "circle-color": "#ffe08a", "circle-blur": 0.7,
               "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 1.6, 10, 2.2, 14, 4],
               "circle-opacity": ["interpolate", ["linear"], ["get", "n"], 1, 0.55, 8, 1] } });
    // 32 px a zoom 14, 12 px in più per ogni livello; il faro direzionale ha la luce in un angolo.
    const px = (z) => ["/", ["max", 9, ["+", 32 + 12 * (z - DETAIL_ZOOM), ["*", 12, ["get", "size"]]]], ICON];
    const symbol = { "icon-image": ["concat", "light|", ["get", "icon"]], "icon-allow-overlap": true, "icon-ignore-placement": true,
      "icon-size": ["interpolate", ["linear"], ["zoom"], 14, px(14), 22, px(22)], "icon-rotate": ["get", "rot"], "icon-rotation-alignment": "map",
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
  const withId = (prefix) => (data) => ({ truncated: data.truncated, features: data.features.map((f) => ({ id: prefix + f.properties.id, geometry: f.geometry, tags: f.properties.tags, num: f.properties.id })) });
  const onChange = () => render();
  const lights = UI.tileLoader({ zoom: 15, onChange,
    load: (bbox) => UI.getJSON(`${API}/v1/lights?bbox=${bbox}${DECEMBER ? "&xmas=1" : ""}`).then(withId("n")) });
  const streets = UI.tileLoader({ zoom: 14, onChange,
    load: (bbox) => UI.getJSON(`${API}/v1/streets?bbox=${bbox}`).then(withId("w")) });

  // Panoramica: i lampioni raggruppati per pixel dello schermo. L'API conta in tile
  // da 256 px, la mappa in tile da 512: stesso dettaglio con uno zoom in più.
  let density = { key: "", cells: [], total: null }, request = null, densityError = null;
  async function loadDensity() {
    const b = map.getBounds(), zoom = Math.floor(map.getZoom()) + 1, step = 360 / 2 ** (zoom + 1);
    const snap = (v, round) => (round(v / step) * step).toFixed(5); // così la cache del browser serve
    const key = `bbox=${snap(b.getWest(), Math.floor)},${snap(b.getSouth(), Math.floor)},${snap(b.getEast(), Math.ceil)},${snap(b.getNorth(), Math.ceil)}&zoom=${zoom}`;
    if (key === density.key) return;
    request?.abort();
    const mine = (request = new AbortController());
    document.getElementById("loading").hidden = false;
    try {
      const res = await fetch(`${API}/v1/density?${key}`, { signal: mine.signal });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const d = await res.json();
      density = { key, cells: d.cells, total: d.total };
      densityError = null;
    } catch (err) {
      if (err.name === "AbortError") return;
      console.error(err);
      densityError = err;
    }
    if (request === mine) { request = null; document.getElementById("loading").hidden = true; }
    render();
  }

  function update() {
    if (map.getZoom() >= DETAIL_ZOOM) {
      if (on.has("lamps") || on.has("aviation") || on.has("xmas")) lights.update();
      if (on.has("lit") || on.has("unlit")) streets.update();
    } else if (on.has("lamps")) loadDensity();
    render();
  }
  map.on("moveend", update);
  map.on("load", update);
  // Durante lo zoom la panoramica resta finché non ci sono le singole luci.
  map.on("zoomend", () => render());

  const isLit = (v) => v !== "no" && v !== "disused";
  const dashOf = (v) => (v === "limited" || v === "interval" ? "dashed" : v === "automatic" ? "dotted" : "solid");
  let shown = new Map(), blinking = false;
  async function render() {
    if (!map.getSource("lights")) return;
    const detail = map.getZoom() >= DETAIL_ZOOM, b = map.getBounds(), counts = {};
    shown = new Map();
    const points = [], ways = [], needed = new Set();
    blinking = false;
    if (detail) {
      for (const f of lights.features()) {
        const l = readLight(f.tags), at = f.geometry.coordinates;
        if (b.contains(at)) counts[l.layer] = (counts[l.layer] || 0) + 1;
        if (!on.has(l.layer)) continue;
        shown.set(f.id, { ...f, light: l });
        for (const s of spread(l, at)) {
          const icon = iconOf(l, s.direction), corner = icon.startsWith("floodlight_directed");
          needed.add(icon);
          blinking = blinking || l.flash;
          points.push({ type: "Feature", geometry: { type: "Point", coordinates: s.pos },
            properties: { id: f.id, lon: s.pos[0], lat: s.pos[1], icon, corner, size: sizeOf(l), ref: s.ref, flash: l.flash,
              rot: Number.isFinite(s.direction) && l.source !== "xmas" ? s.direction - (corner ? 135 : 0) : 0 } });
        }
      }
      if (on.has("lit") || on.has("unlit")) {
        for (const f of streets.features()) {
          const lit = isLit(f.tags.lit), k = lit ? "lit" : "unlit";
          counts[k] = (counts[k] || 0) + 1;
          if (!on.has(k)) continue;
          shown.set(f.id, f);
          ways.push({ type: "Feature", geometry: f.geometry, properties: { id: f.id, lit, dash: dashOf(f.tags.lit) } });
        }
      }
    }
    for (const [k] of LAYERS) items[k].querySelector(".lg-n").textContent = detail && counts[k] != null ? NUM.format(counts[k]) : "";
    if (!detail && on.has("lamps") && density.total != null) items.lamps.querySelector(".lg-n").textContent = NUM.format(density.total);
    notices(detail);
    map.getSource("density").setData(!detail && on.has("lamps")
      ? fc(density.cells.map(([lon, lat, n]) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { n } }))) : empty);
    map.getSource("streets").setData(fc(ways));
    const turn = (render.turn = (render.turn || 0) + 1);
    await Promise.all([...needed].filter((n) => !map.hasImage("light|" + n)).map(async (n) => {
      const data = await loadIcon(n);
      if (data && !map.hasImage("light|" + n)) map.addImage("light|" + n, data);
    }));
    if (turn === render.turn) map.getSource("lights")?.setData(fc(points));
  }
  function notices(detail) {
    const st = [lights.state(), streets.state()];
    const failed = detail ? st[0].failed || st[1].failed : densityError;
    if (failed) UI.notice(UI.errorText(failed), "Riprova", update);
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
      ${UI.editButtons(type, f.num, at, CHANGESET)}${UI.tagsTable(f.tags)}</div>`;

  function openLight(id, centre) { // centre: la luce cliccata, su un palo che ne ha più di una
    const f = shown.get(id);
    if (!f) return;
    const t = f.tags, l = f.light, at = f.geometry.coordinates;
    const ref = first(t, "lamp_ref", "ref");
    UI.openDetails(centre).setHTML(`<div class="popup">
      <h3>${esc(l.source === "aviation" && NAV[l.nav] ? NAV[l.nav] : SOURCE[l.source] || "Sorgente luminosa")}${ref ? ` ${esc(ref)}` : ""}</h3>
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
    UI.openDetails(at).setHTML(`<div class="popup"><h3>${esc(t.name || "Strada senza nome")}</h3>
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
  loadStatus();
  setInterval(loadStatus, 5 * 60 * 1000);
})();
