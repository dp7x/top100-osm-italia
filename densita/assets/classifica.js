"use strict";

const number = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });

function densityRanking(features, summary) {
  const regions = [];
  for (const [slug, feature] of features) {
    const stats = summary[slug];
    if (!stats || !Number.isFinite(stats.nodes) || stats.nodes < 0 ||
        !Number.isFinite(stats.areaKm2) || stats.areaKm2 <= 0) continue;
    regions.push({
      slug,
      name: feature.properties.name,
      snapshot: stats.snapshot,
      nodes: stats.nodes,
      areaKm2: stats.areaKm2,
      density: stats.nodes / stats.areaKm2,
    });
  }
  return regions.sort((a, b) => b.density - a.density || a.name.localeCompare(b.name, "it"));
}

function rankingCsv(ranking) {
  const decimal = value => String(value).replace(".", ",");
  const field = value => '"' + String(value ?? "").replaceAll('"', '""') + '"';
  const lines = ["posizione;regione;slug_regione;nodi_per_km2;numero_nodi;superficie_km2;snapshot"];
  for (const [index, region] of ranking.entries()) {
    lines.push([
      index + 1, field(region.name), field(region.slug), decimal(region.density.toFixed(6)),
      region.nodes, decimal(region.areaKm2), field(region.snapshot),
    ].join(";"));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function renderRanking(features, summary) {
  const ranking = densityRanking(features, summary);
  if (!ranking.length) {
    document.getElementById("regional-ranking-status").textContent = "Classifica non disponibile.";
    return;
  }
  const rows = document.getElementById("regional-ranking-rows");
  rows.replaceChildren();
  for (const [index, region] of ranking.entries()) {
    const row = rows.insertRow();
    const snapshot = Date.parse(region.snapshot);
    const values = [index + 1, region.name, number.format(region.density),
      Number.isFinite(snapshot) ? date.format(snapshot) : "—"];
    for (const value of values) row.insertCell().textContent = value;
    row.cells[2].className = "ranking-number";
  }

  const csv = new Blob([rankingCsv(ranking)], { type: "text/csv;charset=utf-8" });
  document.getElementById("download-regional-csv").href = URL.createObjectURL(csv);
}

async function readJson(path) {
  const result = await fetch(path, { cache: "no-cache" });
  if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
  return result.json();
}

async function loadRanking() {
  const [shapes, summary] = await Promise.all([
    readJson("assets/regioni.geojson"),
    readJson("regioni-dati.json"),
  ]);
  const features = new Map(shapes.features.map(feature => [feature.properties.slug, feature]));
  renderRanking(features, summary);
}

loadRanking().catch(error => {
  document.getElementById("regional-ranking-status").textContent = "Classifica non disponibile.";
  console.error(error);
});
