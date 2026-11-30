/* ============================================================================
 * validate_model.js — accuracy check for the flood model (Priority-Flood)
 * against independent ground truth from satellite/official records (GISTDA)
 * ----------------------------------------------------------------------------
 * ★ No dependencies — uses data/dem_grid.json (the same 30 m grid the 3D and
 *   planning pages use) and the seed rule in data/flood_response.json → engine,
 *   so it tests the same arrival model as the 3D page (the 2D map and the
 *   response curve are not yet aligned — see engine._doc). Run: `npm test`
 *
 * Idea: the model gives each cell an "arrival level" (low = floods first).
 *   If the model is good, low-arrival cells should match areas GISTDA saw flooded.
 * Metrics:
 *   - ROC-AUC   : how well arrival separates flooded from dry cells (0.5 = random, 1 = perfect)
 *   - Spearman ρ: rank correlation of arrival vs number of sources confirming a flood (expect negative)
 *   - Held-out CSI/POD/FAR: the water level is calibrated on half of the city
 *     (1 km checkerboard) and scored on the other half, so the score is not
 *     inflated by fitting and testing on the same cells
 *   - baseline  : ranking by ground height alone — shows what connectivity adds
 *
 * Ground truth = 3 independent GISTDA layers stacked → recur 0–3
 *   (1) yala_flood_gistda_kmz        satellite flood polygons
 *   (2) yala_riverbank_flood         riverbank flood points
 *   (3) yala_overflow_flood_official official overflow lines
 * ========================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");
const D = (p) => path.join(__dirname, "..", "data", p);
const J = (p) => JSON.parse(fs.readFileSync(D(p), "utf8"));

// ---------- 1) DEM grid + shared engine settings ----------
const G = J("dem_grid.json");
const FR = J("flood_response.json");
const ENGINE = FR.engine || { seed: "channel" };
const NC = G.ncols, NR = G.nrows, N = NC * NR;
const ground = Float32Array.from(G.ground_m);
const valid = new Uint8Array(N);
for (let i = 0; i < N; i++) valid[i] = (ground[i] > 0 && ground[i] < 9000 && isFinite(ground[i])) ? 1 : 0;
const lonOf = (c) => G.origin_lon + (c + 0.5) * G.dlon;
const latOf = (r) => G.origin_lat - (r + 0.5) * G.dlat;       // origin_lat = north edge
const colOf = (lon) => Math.floor((lon - G.origin_lon) / G.dlon);
const rowOf = (lat) => Math.floor((G.origin_lat - lat) / G.dlat);

// ---------- 2) Priority-Flood seeded from real waterway cells (engine.seed) ----------
const arrival = new Float32Array(N).fill(Infinity);
const k = [], v = [];
const sw = (a, b) => { const x = k[a]; k[a] = k[b]; k[b] = x; const y = v[a]; v[a] = v[b]; v[b] = y; };
const pu = (K, V) => { let i = k.length; k.push(K); v.push(V); while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; sw(p, i); i = p; } };
const po = () => { const tk = k[0], tv = v[0], n = k.length - 1; k[0] = k[n]; v[0] = v[n]; k.pop(); v.pop(); let i = 0; while (1) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < k.length && k[l] < k[s]) s = l; if (r < k.length && k[r] < k[s]) s = r; if (s === i) break; sw(s, i); i = s; } return [tk, tv]; };
if (ENGINE.seed !== "channel") throw new Error(`unknown engine.seed "${ENGINE.seed}" in flood_response.json`);
const channel = new Uint8Array(N);
let seeds = 0;
if (Array.isArray(G.channel)) for (const i of G.channel) if (valid[i]) { channel[i] = 1; arrival[i] = ground[i]; pu(ground[i], i); seeds++; }
const NB = [-1, 1, -NC, NC, -NC - 1, -NC + 1, NC - 1, NC + 1];
while (k.length) {
  const [L, c] = po(); if (L > arrival[c]) continue; const cx = c % NC;
  for (let d = 0; d < 8; d++) { const nb = c + NB[d]; if (nb < 0 || nb >= N || !valid[nb]) continue; if (Math.abs(nb % NC - cx) > 1) continue; const nl = Math.max(L, ground[nb]); if (nl < arrival[nb]) { arrival[nb] = nl; pu(nl, nb); } }
}

// ---------- 3) study mask = city boundary (yala_boundary) ----------
const SB = J("yala_boundary.geojson").features[0].geometry.coordinates[0];
const pin = (lo, la, ring) => { let s = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]; if (((yi > la) !== (yj > la)) && (lo < (xj - xi) * (la - yi) / (yj - yi) + xi)) s = !s; } return s; };
const inStudy = new Uint8Array(N); let sc = 0;
for (let r = 0; r < NR; r++) for (let c = 0; c < NC; c++) { const i = r * NC + c; if (valid[i] && pin(lonOf(c), latOf(r), SB)) { inStudy[i] = 1; sc++; } }

// ---------- 4) ground truth: stack 3 GISTDA layers → recur 0–3 ----------
const hitPoly = new Uint8Array(N), hitPt = new Uint8Array(N), hitLine = new Uint8Array(N), waterPoly = new Uint8Array(N);
const eachPoly = (geom, cb) => {
  if (!geom) return;
  const t = geom.type;
  if (t === "Polygon") cb(geom.coordinates);
  else if (t === "MultiPolygon") geom.coordinates.forEach(cb);
  else if (t === "GeometryCollection") geom.geometries.forEach((g) => eachPoly(g, cb));
};
const fillRing = (ring, out) => {
  let mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
  for (const p of ring) { if (p[0] < mnx) mnx = p[0]; if (p[0] > mxx) mxx = p[0]; if (p[1] < mny) mny = p[1]; if (p[1] > mxy) mxy = p[1]; }
  const c0 = Math.max(0, colOf(mnx)), c1 = Math.min(NC - 1, colOf(mxx));
  const r0 = Math.max(0, rowOf(mxy)), r1 = Math.min(NR - 1, rowOf(mny));
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const i = r * NC + c; if (out[i]) continue; if (pin(lonOf(c), latOf(r), ring)) out[i] = 1; }
};
// (1) polygons
for (const f of J("yala_flood_gistda_kmz.geojson").features) eachPoly(f.geometry, (poly) => fillRing(poly[0], hitPoly));
// (2) points
const markPt = (lo, la) => { const c = colOf(lo), r = rowOf(la); if (c >= 0 && c < NC && r >= 0 && r < NR) hitPt[r * NC + c] = 1; };
for (const f of J("yala_riverbank_flood.geojson").features) { const g = f.geometry; if (g && g.type === "Point") markPt(g.coordinates[0], g.coordinates[1]); }
// (3) lines (walk the cells)
const eachLine = (geom, cb) => { if (!geom) return; const t = geom.type; if (t === "LineString") cb(geom.coordinates); else if (t === "MultiLineString") geom.coordinates.forEach(cb); else if (t === "GeometryCollection") geom.geometries.forEach((g) => eachLine(g, cb)); };
const markLine = (co) => { for (let s = 0; s < co.length - 1; s++) { const a = co[s], b = co[s + 1]; const x1 = (a[0] - G.origin_lon) / G.dlon, y1 = (G.origin_lat - a[1]) / G.dlat, x2 = (b[0] - G.origin_lon) / G.dlon, y2 = (G.origin_lat - b[1]) / G.dlat; const st = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1))); for (let t = 0; t <= st; t++) { const f = t / st, cc = Math.floor(x1 + (x2 - x1) * f), rr = Math.floor(y1 + (y2 - y1) * f); if (cc >= 0 && cc < NC && rr >= 0 && rr < NR) hitLine[rr * NC + cc] = 1; } } };
for (const f of J("yala_overflow_flood_official.geojson").features) eachLine(f.geometry, markLine);
// permanent water (lakes/ponds) — not "flooding", excluded from the held-out extent score
for (const f of J("yala_waterways_osm.geojson").features) if (f.geometry && f.geometry.type === "Polygon") fillRing(f.geometry.coordinates[0], waterPoly);

const recur = new Int8Array(N);
for (let i = 0; i < N; i++) recur[i] = hitPoly[i] + hitPt[i] + hitLine[i];

// ---------- 5) (arrival, recur) pairs for reachable city cells ----------
const A = [], R = [], E = [];
for (let i = 0; i < N; i++) if (inStudy[i] && isFinite(arrival[i])) { A.push(arrival[i]); R.push(recur[i]); E.push(ground[i]); }
const M = A.length;
const covered = R.filter((x) => x > 0).length;
console.log(`DEM grid ${NC}×${NR} · ${seeds} waterway seed cells · ${M} city cells checked (GISTDA covers ${covered} = ${(M ? covered / M * 100 : 0).toFixed(1)}%)`);

// ---------- metrics ----------
function auc(scores, labels) {
  const idx = scores.map((s, i) => i).sort((a, b) => scores[a] - scores[b]);
  const rank = new Float64Array(scores.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j < idx.length && scores[idx[j]] === scores[idx[i]]) j++; const avg = (i + j + 1) / 2; for (let t = i; t < j; t++) rank[idx[t]] = avg; i = j; }
  let np = 0, nn = 0, sr = 0;
  for (let i = 0; i < labels.length; i++) { if (labels[i]) { np++; sr += rank[i]; } else nn++; }
  if (!np || !nn) return NaN;
  return (sr - np * (np + 1) / 2) / (np * nn);
}
function spearman(x, y) {
  const rk = (arr) => { const idx = arr.map((_, i) => i).sort((a, b) => arr[a] - arr[b]); const rank = new Float64Array(arr.length); for (let i = 0; i < idx.length;) { let j = i; while (j < idx.length && arr[idx[j]] === arr[idx[i]]) j++; const avg = (i + j + 1) / 2; for (let t = i; t < j; t++) rank[idx[t]] = avg; i = j; } return rank; };
  const rx = rk(x), ry = rk(y); const n = x.length; let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += rx[i]; my += ry[i]; } mx /= n; my /= n;
  let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < n; i++) { const dx = rx[i] - mx, dy = ry[i] - my; sxy += dx * dy; sx += dx * dx; sy += dy * dy; }
  return sxy / Math.sqrt(sx * sy);
}
const negArr = A.map((a) => -a), negElev = E.map((e) => -e);

console.log("\n=== ROC-AUC: separating 'flooded before' from 'never flooded' (vs ground-height-only baseline) ===");
for (const thr of [1, 2, 3]) {
  const lab = R.map((x) => x >= thr ? 1 : 0); const np = lab.filter(Boolean).length;
  if (!np) { console.log(`  confirmed by ≥${thr} sources: (no cells)`); continue; }
  const aM = auc(negArr, lab), aE = auc(negElev, lab);
  console.log(`  confirmed by ≥${thr} sources (${np} cells): model AUC ${aM.toFixed(3)} | baseline ${aE.toFixed(3)} | difference ${(aM - aE >= 0 ? "+" : "")}${(aM - aE).toFixed(3)}`);
}
console.log("\n=== Spearman ρ: arrival rank vs number of confirming sources (negative = floods easily ↔ well confirmed) ===");
console.log(`  ρ(arrival, recurrence) = ${spearman(A, R).toFixed(3)}`);

// ---------- 6) held-out extent score vs satellite polygons (1 km checkerboard, 2-fold) ----------
const KM_X = G.dlon * 111320 * Math.cos(latOf(NR / 2) * Math.PI / 180) / 1000, KM_Y = G.dlat * 110574 / 1000;
const fold = (i) => (Math.floor((i % NC) * KM_X) + Math.floor(((i / NC) | 0) * KM_Y)) % 2;
const scoreMask = (i) => inStudy[i] && !channel[i] && !waterPoly[i];
function contingency(S, f) {
  let h = 0, m = 0, fa = 0;
  for (let i = 0; i < N; i++) {
    if (!scoreMask(i) || (f >= 0 && fold(i) !== f)) continue;
    const pred = arrival[i] <= S && ground[i] < S, obs = hitPoly[i] === 1;
    if (pred && obs) h++; else if (obs) m++; else if (pred) fa++;
  }
  return { csi: h / (h + m + fa || 1), pod: h / (h + m || 1), far: fa / (h + fa || 1), bias: (h + fa) / (h + m || 1) };
}
const stages = []; for (let S = 14; S <= 22.001; S += 0.25) stages.push(+S.toFixed(2));
const bestOn = (f) => stages.reduce((b, S) => { const c = contingency(S, f); return c.csi > b.c.csi ? { S, c } : b; }, { S: stages[0], c: contingency(stages[0], f) });
const fit0 = bestOn(0), fit1 = bestOn(1);
const test1 = contingency(fit0.S, 1), test0 = contingency(fit1.S, 0);
const held = ["csi", "pod", "far", "bias"].reduce((o, key) => (o[key] = +((test0[key] + test1[key]) / 2).toFixed(3), o), {});
const design = contingency(FR.event_stage_m, -1);
console.log("\n=== Held-out flood extent (calibrate water level on half the city, score on the other half) ===");
console.log(`  fold A → best level ${fit0.S} m, scored on fold B: CSI ${test1.csi.toFixed(3)}`);
console.log(`  fold B → best level ${fit1.S} m, scored on fold A: CSI ${test0.csi.toFixed(3)}`);
console.log(`  held-out: CSI ${held.csi} · detects ${(held.pod * 100).toFixed(0)}% of observed flooding · ${(held.far * 100).toFixed(0)}% of predicted flooding not observed · predicts ${held.bias.toFixed(2)}× the observed area`);
console.log(`  at the design level ${FR.event_stage_m} m (all city): CSI ${design.csi.toFixed(3)} · POD ${(design.pod * 100).toFixed(0)}% · FAR ${(design.far * 100).toFixed(0)}% · ${design.bias.toFixed(2)}× area`);

// ---------- write summary (deterministic: no timestamp, so `npm test` leaves git clean) ----------
const auc1 = auc(negArr, R.map((x) => x >= 1 ? 1 : 0));
const auc2 = auc(negArr, R.map((x) => x >= 2 ? 1 : 0));
const aBase = auc(negElev, R.map((x) => x >= 1 ? 1 : 0));
const rho = spearman(A, R);
const out = {
  ground_truth: "GISTDA flood layers (satellite polygons + riverbank points + official overflow lines), 0–3 agreement",
  method: "Priority-Flood (minimax connectivity) on dem_grid.json (FABDEM 30m), seeded from real waterway cells (flood_response.json → engine)",
  city_cells: M,
  gistda_coverage_pct: +(M ? covered / M * 100 : 0).toFixed(1),
  auc_any: +auc1.toFixed(3),
  auc_agree2: +auc2.toFixed(3),
  auc_elevation_only: +aBase.toFixed(3),
  spearman: +rho.toFixed(3),
  heldout_extent: { csi: held.csi, pod: held.pod, far: held.far, area_ratio: held.bias, folds: "1 km checkerboard, 2-fold" },
  design_stage_extent: { stage_m: FR.event_stage_m, csi: +design.csi.toFixed(3), pod: +design.pod.toFixed(3), far: +design.far.toFixed(3), area_ratio: +design.bias.toFixed(2) },
};
const outPath = D("validation_result.json");
const text = JSON.stringify(out, null, 2) + "\n";
if (!fs.existsSync(outPath) || fs.readFileSync(outPath, "utf8") !== text) { fs.writeFileSync(outPath, text); console.log("\n✅ updated data/validation_result.json"); }
else console.log("\n✓ data/validation_result.json unchanged");

// ---------- sanity gate (fail npm test if the model is no better than random) ----------
if (!isFinite(auc1) || auc1 < 0.5) { console.error(`\n❌ FAIL: AUC ${auc1} is no better than random (0.5)`); process.exit(1); }
console.log(`\n✓ PASS: model AUC ${auc1.toFixed(3)} (ground-height baseline ${isFinite(aBase) ? aBase.toFixed(3) : "n/a"}) — better than random`);
