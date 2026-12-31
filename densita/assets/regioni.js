"use strict";

const select = document.getElementById("regione");
const rasterMode = document.body.dataset.mappa === "png";
const detail = document.getElementById("region-detail");
const openRegion = document.getElementById("open-region");
const status = document.getElementById("status");
const legend = document.getElementById("legend");
const legendNote = document.getElementById("legend-note");
const number = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });
const missingColor = getComputedStyle(legend).getPropertyValue("--missing").trim();
const projection = proj4("EPSG:4326",
  "+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs");

// Calibrazione del PNG allegato, dopo il ritaglio di intestazione e legenda.
const legacyRasterBounds = L.latLngBounds([[-1862, 0], [0, 1517]]);
function toMapPoint(coordinates) {
  return projectedToMapPoint(projection.forward(coordinates));
}

function projectedToMapPoint([east, north]) {
  return L.latLng((north - 2667316.41) * 0.00140643282, (east - 4037631.00) * 0.00140671641);
}

function makeMap(useCarto) {
  const map = L.map("map", {
    crs: useCarto ? L.CRS.EPSG3857 : L.CRS.Simple,
    minZoom: useCarto ? 3 : -6,
    maxZoom: useCarto ? 12 : 1,
    scrollWheelZoom: false,
    zoomSnap: 0.125,
  });
  const selectedPane = map.createPane("selected-region");
  selectedPane.style.zIndex = "450";
  selectedPane.style.pointerEvents = "none";

  if (useCarto) {
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      noWrap: true,
    }).addTo(map);
    const densityPane = map.createPane("density-raster");
    densityPane.style.zIndex = "250";
    densityPane.style.pointerEvents = "none";
  }
  return map;
}

function addLegendItem(label, color) {
  const item = document.createElement("li");
  const swatch = document.createElement("i");
  swatch.style.backgroundColor = color;
  item.append(swatch, label);
  legend.append(item);
}

// Il primo colore è riservato allo zero. Le soglie positive usano il resto della palette.
const regionalThresholds = [400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700];
const regionalColors = [
  "#eef4ea", "#d3ead5", "#abd9c3", "#83c7b2", "#62b5a5", "#48a19a",
  "#3d9695", "#328b90", "#277686", "#256a80", "#245e79", "#29476d",
  "#303662", "#362657", "#542453", "#741d43",
];

function regionalBand(value) {
  if (value === 0) return 0;
  let index = 0;
  while (index < regionalThresholds.length && value >= regionalThresholds[index]) index++;
  return index + 1;
}

function snapshotDateLabel(metadata) {
  const interval = metadata?.snapshot_range;
  if (interval) {
    const start = Date.parse(interval.from);
    const end = Date.parse(interval.to);
    let label = "Snapshot regionali misti";
    if (Number.isFinite(start) && Number.isFinite(end)) {
      label += start === end ? ` del ${date.format(start)}` : ` dal ${date.format(start)} al ${date.format(end)}`;
    }
    if (interval.undated) label += " · alcune regioni senza data";
    return label;
  }

  const timestamp = Date.parse(metadata?.snapshot);
  return Number.isFinite(timestamp) ? `Dati del ${date.format(timestamp)}` : "";
}

function regionalSnapshotLabel(summary) {
  const regions = Object.values(summary);
  if (!regions.length) return "";

  const snapshots = regions.map(region => Date.parse(region.snapshot));
  const dated = snapshots.filter(Number.isFinite);
  if (!dated.length) return "Data degli snapshot regionali non disponibile";
  if (new Set(snapshots).size === 1) {
    return snapshotDateLabel({ snapshot: new Date(dated[0]).toISOString() });
  }

  return snapshotDateLabel({ snapshot_range: {
    from: new Date(Math.min(...dated)).toISOString().slice(0, 10),
    to: new Date(Math.max(...dated)).toISOString().slice(0, 10),
    undated: regions.length - dated.length,
  } });
}

function renderLegend(rasterMetadata) {
  if (rasterMode) {
    const dates = snapshotDateLabel(rasterMetadata ?? { snapshot: "2026-12-04" });
    const cellKm = number.format((rasterMetadata?.size ?? 1000) / 1000);
    legendNote.textContent = `Riquadri da ${cellKm} × ${cellKm} km.`;
    if (dates) legendNote.textContent += ` ${dates}.`;
    if (rasterMetadata) {
      rasterMetadata.labels.forEach((label, index) => addLegendItem(label, rasterMetadata.colors[index]));
    } else {
      densityLabels.forEach((label, index) => {
        const limit = densityLimits[index];
        if (limit <= 10000 && limit !== 7500) addLegendItem(label, densityColors[index]);
      });
    }
    return;
  }
  legendNote.textContent = "Nodi entro i confini divisi per la superficie regionale.";
  const labels = ["0", `<${regionalThresholds[0]}`, ...regionalThresholds.map(value => `${value}+`)];
  labels.forEach((label, index) => addLegendItem(label, regionalColors[index]));
  addLegendItem("In preparazione", missingColor);
}

function regionDetail(stats) {
  if (!stats) return "Dati in preparazione";
  const density = `${number.format(stats.nodes / stats.areaKm2)} nodi/km²`;
  const timestamp = Date.parse(stats.snapshot);
  return Number.isFinite(timestamp) ? `${density} · Dati del ${date.format(timestamp)}` : density;
}

async function readJson(path) {
  const result = await fetch(path, { cache: "no-cache" });
  if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
  return result.json();
}

async function loadRegions() {
  const [shapes, summary, rasterMetadata] = await Promise.all([
    readJson("assets/regioni.geojson"),
    readJson("regioni-dati.json").catch(error => {
      status.textContent = "Riepilogo delle densità non disponibile.";
      console.error(error);
      return {};
    }),
    rasterMode ? readJson("assets/densita-png.json").catch(() => null) : null,
  ]);

  renderLegend(rasterMetadata);
  const snapshot = document.getElementById("regional-snapshot");
  if (snapshot) {
    const label = regionalSnapshotLabel(summary);
    snapshot.hidden = !label;
    if (label) snapshot.textContent = `${label}.`;
  }

  const cartoBounds = rasterMetadata?.carto?.bounds;
  const useCarto = !rasterMode || Array.isArray(cartoBounds);
  const map = makeMap(useCarto);
  const coordsToLatLng = useCarto ? L.GeoJSON.coordsToLatLng : toMapPoint;

  const features = new Map(shapes.features.map(feature => [feature.properties.slug, feature]));
  const selection = L.geoJSON(null, {
    coordsToLatLng,
    pane: "selected-region",
    interactive: false,
    style: { color: "#ac350c", weight: 3, fill: false },
  }).addTo(map);

  function showRegion(slug) {
    const feature = features.get(slug);
    const stats = summary[slug];
    select.value = slug;
    selection.clearLayers();
    if (feature) selection.addData(feature);
    detail.textContent = feature ? `${feature.properties.name} · ${regionDetail(stats)}` : "";
    openRegion.hidden = !stats;
    if (stats) openRegion.href = `${slug}/${slug}.html`;
    else openRegion.removeAttribute("href");
  }

  for (const { properties: { slug, name } } of [...features.values()]
    .sort((a, b) => a.properties.name.localeCompare(b.properties.name, "it"))) {
    const label = summary[slug] ? name : `${name} (in preparazione)`;
    select.add(new Option(label, slug));
  }
  select.disabled = false;
  select.addEventListener("change", () => showRegion(select.value));


  const regions = L.geoJSON(shapes, {
    coordsToLatLng,
    style({ properties: { slug } }) {
      const stats = summary[slug];
      const fillColor = stats ? regionalColors[regionalBand(stats.nodes / stats.areaKm2)] : missingColor;
      return { fillColor, fillOpacity: rasterMode ? 0 : 0.58, color: "#536c69", weight: 1, className: "region-shape" };
    },
    onEachFeature({ properties: { slug, name } }, layer) {
      const tooltip = document.createElement("span");
      tooltip.textContent = `${name} · ${regionDetail(summary[slug])}`;
      layer.bindTooltip(tooltip, { sticky: true });
      layer.on("click", () => showRegion(slug));
    },
  }).addTo(map);

  if (rasterMode) {
    let url, bounds;
    if (useCarto) {
      url = "assets/densita-quadratini-carto.png";
      const [west, south, east, north] = cartoBounds;
      const crs = L.CRS.EPSG3857;
      bounds = L.latLngBounds(crs.unproject(L.point(west, south)), crs.unproject(L.point(east, north)));
    } else {
      url = rasterMetadata ? "assets/densita-quadratini.png" : "assets/densita-italia.png";
      bounds = rasterMetadata
        ? L.latLngBounds(projectedToMapPoint(rasterMetadata.bounds.slice(0, 2)), projectedToMapPoint(rasterMetadata.bounds.slice(2)))
        : legacyRasterBounds;
    }
    const raster = L.imageOverlay(url, bounds, {
      pane: useCarto ? "density-raster" : "tilePane",
      opacity: useCarto ? 0.62 : 1,
    });
    raster.on("error", () => {
      status.hidden = false;
      status.textContent = "Sfondo PNG non disponibile.";
    });
    raster.addTo(map);
  }
  const fit = () => map.fitBounds(regions.getBounds(), { padding: [14, 14] });
  fit();
  map.on("resize", fit);
}

loadRegions().then(() => {
  if (status.textContent === "Caricamento delle regioni…") status.hidden = true;
}).catch(error => {
  status.textContent = "Mappa delle regioni non disponibile.";
  console.error(error);
});
