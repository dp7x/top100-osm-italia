"use strict";

const wgs = "EPSG:4326";
const laea = "+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs";
const transform = proj4(wgs, laea);
const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });
const dailyMs = 86400000;
const dateColors = ["#e8ebe4", "#d4e5db", "#a4d5c9", "#63b7aa", "#368694", "#314b80"];
const highwaySubfilters = new Set(["highway:roads", "highway:paths"]);
const map = L.map("map", { zoomControl: false, maxZoom: 17, minZoom: 5 }).setView([43.35, 13.16], 8);
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxNativeZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

let data, layer, grid, cells, snapshotDay, allBox, popup;
let mode = "density";
let active = null;
const categoryBoxes = [];
const status = $("status");
const period = $("period");
const periodGroup = $("period-group");
const tileCache = new Map();
let activeTiles = null;
let tileRequest = null;

function project(latlng) {
  return transform.forward([latlng.lng, latlng.lat]);
}

function unproject(x, y) {
  const [lon, lat] = transform.inverse([x, y]);
  return L.latLng(lat, lon);
}

function stats(groups) {
  let total = 0;
  let latest = 0;
  for (const [mask, count, day] of groups) {
    if (active === null || (mask & active) !== 0) {
      total += count;
      latest = Math.max(latest, day);
    }
  }
  return { total, latest };
}

function density(cell) {
  return cell.total / (grid.size / 1000) ** 2;
}

function visibleRange(grid) {
  const [x0, y0] = grid.origin;
  const bounds = map.getBounds();
  const latitudes = [bounds.getSouth(), bounds.getCenter().lat, bounds.getNorth()];
  const longitudes = [bounds.getWest(), bounds.getCenter().lng, bounds.getEast()];
  const projected = latitudes.flatMap(lat => longitudes.map(lng => project({ lat, lng })));
  const xs = projected.map(point => point[0]);
  const ys = projected.map(point => point[1]);
  return {
    minCol: Math.max(0, Math.floor((Math.min(...xs) - x0) / grid.size) - 3),
    maxCol: Math.min(grid.width - 1, Math.floor((Math.max(...xs) - x0) / grid.size) + 3),
    minRow: Math.max(0, Math.floor((Math.min(...ys) - y0) / grid.size) - 3),
    maxRow: Math.min(grid.height - 1, Math.floor((Math.max(...ys) - y0) / grid.size) + 3),
  };
}

function colorIndex(cell) {
  if (mode === "density") return densityBand(density(cell));
  if (!cell.latest) return 0;
  const age = Math.max(0, snapshotDay - cell.latest);
  const selectedPeriod = Number(period?.value ?? 0);
  if (selectedPeriod && age >= selectedPeriod) return 0;
  if (age < 7) return 5;
  if (age < 30) return 4;
  if (age < 90) return 3;
  if (age < 365) return 2;
  return 1;
}

// Draw the visible portion of the metric grid into a single raster surface.
const GridRaster = L.Layer.extend({
  onAdd(leaflet) {
    this.canvas = L.DomUtil.create("canvas", "density-canvas leaflet-zoom-hide", leaflet.getPanes().overlayPane);
    this.canvas.setAttribute("aria-hidden", "true");
    this.context = this.canvas.getContext("2d");
    this.requestDraw();
  },

  onRemove() {
    cancelAnimationFrame(this.frame);
    this.frame = null;
    this.canvas.remove();
  },

  getEvents() {
    return { move: this.requestDraw, zoomend: this.requestDraw, resize: this.requestDraw };
  },

  requestDraw() {
    if (this.frame != null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.draw();
    });
  },

  draw() {
    const size = map.getSize();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(size.x * scale);
    const height = Math.round(size.y * scale);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.canvas.style.width = `${size.x}px`;
      this.canvas.style.height = `${size.y}px`;
    }
    const offset = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(this.canvas, offset);
    const ctx = this.context;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    const colors = mode === "density" ? densityColors : dateColors;
    const paths = colors.map(() => new Path2D());
    const [x0, y0] = grid.origin;
    const step = grid.size;
    const { minCol, maxCol, minRow, maxRow } = visibleRange(grid);
    const zoom = map.getZoom();
    if (this.projectionZoom !== zoom || this.projectionGrid !== grid || this.points.size > 80000) {
      this.points = new Map();
      this.projectionZoom = zoom;
      this.projectionGrid = grid;
    }
    const pixelOrigin = map.getPixelOrigin().add(offset);
    const point = (column, row) => {
      const key = row * (grid.width + 1) + column;
      let pixel = this.points.get(key);
      if (!pixel) {
        const latlng = unproject(x0 + column * step, y0 + row * step);
        pixel = map.project(latlng, zoom);
        this.points.set(key, pixel);
      }
      return pixel.subtract(pixelOrigin);
    };

    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const cell = cells.get(row * grid.width + col);
        if (!cell) continue;
        const path = paths[cell.color];
        const a = point(col, row);
        const b = point(col + 1, row);
        const c = point(col + 1, row + 1);
        const d = point(col, row + 1);
        path.moveTo(a.x, a.y);
        path.lineTo(b.x, b.y);
        path.lineTo(c.x, c.y);
        path.lineTo(d.x, d.y);
        path.closePath();
      }
    }
    ctx.globalAlpha = 0.79;
    paths.forEach((path, index) => {
      ctx.fillStyle = colors[index];
      ctx.fill(path);
    });
  },
});

function showLegend() {
  const isDensity = mode === "density";
  const labels = isDensity ? densityLabels :
    ["—", "≥1 a", "<1 a", "<90 g", "<30 g", "<7 g"];
  $("legend-title").textContent = isDensity ? "Nodi per km²" : "Età dell’ultima modifica dei nodi";
  $("legend-note").textContent = isDensity ? "Calcolata sulla superficie dell’intero riquadro." :
    "Le fasce sono relative alla data dell’estratto. — indica che nessuna data rientra nel filtro.";
  const legend = $("legend");
  legend.style.display = isDensity ? "grid" : "";
  legend.style.gridTemplateColumns = isDensity ? "repeat(7, minmax(0, 1fr))" : "";
  legend.style.rowGap = isDensity ? "4px" : "";
  legend.replaceChildren(...labels.map((label, index) => {
    const step = document.createElement("span");
    step.className = "legend-step";
    if (isDensity && index > 1) step.title = `Da ${number.format(densityLimits[index])} nodi/km²`;
    const swatch = document.createElement("i");
    swatch.style.backgroundColor = (isDensity ? densityColors : dateColors)[index];
    step.append(swatch, label);
    return step;
  }));
}

function update() {
  if (!cells) return;
  for (const cell of cells.values()) {
    Object.assign(cell, stats(cell.groups));
    cell.color = colorIndex(cell);
  }
  layer.requestDraw();
  showLegend();
  if (popup) showCell(popup.getLatLng());
}

function checkbox(container, title, subtitle, isTag = false) {
  const label = document.createElement("label");
  label.className = "choice";
  const input = document.createElement("input");
  input.type = "checkbox";
  const text = document.createElement("span");
  const heading = document.createElement(isTag ? "code" : "strong");
  heading.textContent = title;
  text.append(heading);
  if (subtitle) {
    const small = document.createElement("small");
    small.textContent = subtitle;
    text.append(small);
  }
  label.append(input, text);
  container.append(label);
  return input;
}

function initCategories() {
  const container = $("categories");
  if (!container) return;
  allBox = checkbox(container, "Tutto", "");
  allBox.checked = true;
  allBox.addEventListener("change", () => {
    if (allBox.checked) categoryBoxes.forEach(({ input }) => { input.checked = false; });
    changeSelection();
  });
  function addFilter(parent, title, subtitle, bit, isTag) {
    const input = checkbox(parent, title, subtitle, isTag);
    categoryBoxes.push({ input, bit });
    input.addEventListener("change", changeSelection);
  }

  const subfilters = data.categories.filter(([key]) => highwaySubfilters.has(key));
  for (const [key, subtitle, bit] of data.categories) {
    if (highwaySubfilters.has(key)) continue;
    addFilter(container, key, subtitle, bit, true);
    if (key === "highway" && subfilters.length) {
      const options = document.createElement("div");
      options.className = "highway-filters";
      options.setAttribute("role", "group");
      options.setAttribute("aria-label", "Tipi di highway");
      container.append(options);
      for (const [, title, groupBit] of subfilters) {
        addFilter(options, title, "", groupBit, false);
      }
    }
  }
}

function changeSelection() {
  const selected = categoryBoxes.filter(({ input }) => input.checked);
  active = selected.length ? selected.reduce((mask, { bit }) => mask | bit, 0) : null;
  allBox.checked = active === null;
  const selection = $("selection");
  if (selection) selection.textContent = active === null ? "Tutto" : `${selected.length} selezionate`;
  update();
}

function showCell(latlng) {
  const [x, y] = project(latlng);
  const col = Math.floor((x - grid.origin[0]) / grid.size);
  const row = Math.floor((y - grid.origin[1]) / grid.size);
  const cell = col >= 0 && row >= 0 && col < grid.width && row < grid.height ?
    cells.get(row * grid.width + col) : null;
  if (!cell) {
    map.closePopup();
    return;
  }
  const box = document.createElement("div");
  box.className = "cell-details";
  const title = document.createElement("strong");
  title.textContent = `${number.format(density(cell))} nodi/km²`;
  const lines = [
    cell.latest ? `Ultima modifica: ${date.format(cell.latest * dailyMs)}` : "Ultima modifica non disponibile",
  ];
  box.append(title);
  for (const line of lines) {
    const div = document.createElement("div");
    div.textContent = line;
    box.append(div);
  }
  if (!popup) popup = L.popup();
  popup.setLatLng(latlng).setContent(box).openOn(map);
}

function fitArea() {
  if (!data) return;
  const [w, s, e, n] = data.bounds;
  const wide = window.innerWidth > 830;
  map.fitBounds([[s, w], [n, e]], {
    paddingTopLeft: wide ? [350, 28] : [16, 20],
    paddingBottomRight: [26, 22],
  });
}

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => {
    mode = button.dataset.mode;
    for (const option of document.querySelectorAll("[data-mode]")) {
      option.setAttribute("aria-pressed", String(option === button));
    }
    if (periodGroup) periodGroup.hidden = mode !== "date";
    update();
  });
}
period?.addEventListener("change", update);
$("reset-view")?.addEventListener("click", fitArea);
map.on("click", ({ latlng }) => { if (grid) showCell(latlng); });
map.on("popupclose", () => { popup = null; });
showLegend();

function showStatus(message) {
  status.hidden = !message;
  status.textContent = message;
}

async function readGridJson(path, options) {
  const response = await fetch(path, options).catch(() => {
    throw new Error(`${path}: richiesta non riuscita`);
  });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${path}: risposta non valida come JSON`);
  }
}

async function loadGridData() {
  if (document.body.dataset.grid === "national") {
    const index = await readGridJson("griglia/indice.json", { cache: "no-cache" });
    if (index?.version !== 1 || !Array.isArray(index.overview?.cells) ||
        !Array.isArray(index.tileKeys) || !index.tileset || !(index.tileSize > 0) ||
        !Array.isArray(index.categories) || !Array.isArray(index.origin) || !Array.isArray(index.bounds)) {
      throw new Error("griglia/indice.json: indice incompleto o versione non supportata");
    }
    return { data: index, tiled: true };
  }

  const gridData = await readGridJson("griglia.json");
  if (!Array.isArray(gridData?.cells) || !Array.isArray(gridData.categories) ||
      !Array.isArray(gridData.origin) || !Array.isArray(gridData.bounds)) {
    throw new Error("griglia.json: formato della griglia non riconosciuto");
  }
  return { data: gridData, tiled: false };
}

function selectGrid(next, records) {
  if (grid !== next) map.closePopup();
  grid = next;
  cells = new Map(records.map(([index, groups]) => [index, { groups }]));
  const snapshot = Date.parse(data.snapshot || "");
  const detail = `Griglia da ${number.format(grid.size / 1000)} km`;
  $("snapshot").textContent = Number.isFinite(snapshot) ?
    `Dati del ${date.format(snapshot)} · ${detail}` : detail;
  if (layer) update();
}

async function fetchTile(key, signal) {
  if (tileCache.has(key)) {
    const records = tileCache.get(key);
    tileCache.delete(key);
    tileCache.set(key, records);
    return records;
  }
  const path = `griglia/${data.tileset}/${key}.json`;
  const records = await readGridJson(path, { signal });
  if (!Array.isArray(records)) throw new Error(`${path}: formato della tessera non riconosciuto`);
  tileCache.set(key, records);
  if (tileCache.size > 32) tileCache.delete(tileCache.keys().next().value);
  return records;
}

async function loadVisibleTiles() {
  const { minCol, maxCol, minRow, maxRow } = visibleRange(data);
  const viewportCells = (maxCol - minCol + 1) * (maxRow - minRow + 1);
  const keys = [];
  if (map.getZoom() >= 9 && minCol <= maxCol && minRow <= maxRow && viewportCells <= 40000) {
    for (let row = Math.floor(minRow / data.tileSize); row <= Math.floor(maxRow / data.tileSize); row++) {
      for (let col = Math.floor(minCol / data.tileSize); col <= Math.floor(maxCol / data.tileSize); col++) {
        const key = `${col}-${row}`;
        if (data.availableTiles.has(key)) keys.push(key);
      }
    }
  }
  const view = keys.join(",");
  if (tileRequest?.view === view) return;
  tileRequest?.controller.abort();
  tileRequest = null;

  if (!view) {
    if (grid !== data.overview) selectGrid(data.overview, data.overview.cells);
    activeTiles = null;
    showStatus("Ingrandisci per i riquadri da 1 km.");
    return;
  }
  if (view === activeTiles) {
    showStatus("");
    return;
  }

  const controller = new AbortController();
  tileRequest = { view, controller };
  showStatus("Caricamento dei riquadri da 1 km…");
  try {
    const records = await Promise.all(keys.map(key => fetchTile(key, controller.signal)));
    if (controller.signal.aborted) return;
    activeTiles = view;
    selectGrid(data, records.flat());
    showStatus("");
  } catch (error) {
    if (controller.signal.aborted) return;
    console.error(error);
    activeTiles = null;
    if (grid !== data.overview) selectGrid(data.overview, data.overview.cells);
    showStatus(`Dettaglio non disponibile. ${error.message}`);
  } finally {
    if (tileRequest?.controller === controller) tileRequest = null;
  }
}

async function load() {
  try {
    if (location.protocol === "file:") {
      showStatus("Apri la pagina dal server locale (http://127.0.0.1:8000/).");
      return;
    }
    const loaded = await loadGridData();
    const { tiled } = loaded;
    data = loaded.data;
    const areaLabel = tiled ? `${data.name} · Vista d’insieme` : data.name;
    $("area").textContent = areaLabel;
    document.title = `Densità OSM · ${areaLabel}`;
    const snapshot = Date.parse(data.snapshot || "");
    snapshotDay = Number.isFinite(snapshot) ? Math.floor(snapshot / dailyMs) : Math.floor(Date.now() / dailyMs);
    if (tiled) {
      data.overview.origin = data.origin;
      data.availableTiles = new Set(data.tileKeys);
      selectGrid(data.overview, data.overview.cells);
    } else {
      selectGrid(data, data.cells.map(([index, , groups]) => [index, groups]));
    }
    initCategories();
    fitArea();
    layer = new GridRaster().addTo(map);
    update();
    if (tiled) {
      map.on("moveend resize", loadVisibleTiles);
      await loadVisibleTiles();
    } else {
      showStatus("");
    }
  } catch (error) {
    console.error(error);
    showStatus(`Griglia non disponibile. ${error.message}`);
  }
}
load();
