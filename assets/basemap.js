/* ============================================================================
 * basemap.js — shared basemap with English place names
 * ----------------------------------------------------------------------------
 * OpenStreetMap's standard tiles draw Thai labels, so the English UI uses
 * OpenFreeMap vector tiles (free, no API key) and rewrites every label to
 * name:en → name:latin → name. If OpenFreeMap or WebGL is unavailable, pages
 * fall back to the standard OpenStreetMap raster tiles automatically.
 *
 *   YalaBasemap.styleUrl            — vector style for MapLibre pages
 *   YalaBasemap.osmRasterStyle()    — fallback MapLibre style (OSM raster)
 *   YalaBasemap.englishLabels(map)  — patch symbol layers of a MapLibre map
 *   YalaBasemap.watchFallback(map)  — swap to OSM raster if the style fails
 *   YalaBasemap.leaflet(map)        — add the basemap to a Leaflet map, returns the layer
 * ========================================================================== */
(function () {
  "use strict";
  var STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
  var OSM_TILES = ["https://a.tile.openstreetmap.org/{z}/{x}/{y}.png", "https://b.tile.openstreetmap.org/{z}/{x}/{y}.png"];
  var LABEL = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];

  function osmRasterStyle() {
    return {
      version: 8,
      glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
      sources: { osm: { type: "raster", tiles: OSM_TILES, tileSize: 256, attribution: "© OpenStreetMap" } },
      layers: [{ id: "osm", type: "raster", source: "osm" }]
    };
  }

  function englishLabels(map) {
    var style = map.getStyle && map.getStyle();
    if (!style || !style.layers) return;
    style.layers.forEach(function (l) {
      // only place-name labels — road-number shields use {ref} and would turn into empty boxes
      if (l.type === "symbol" && l.layout && /name/.test(JSON.stringify(l.layout["text-field"] || ""))) {
        try { map.setLayoutProperty(l.id, "text-field", LABEL); } catch (e) {}
      }
    });
  }

  // Patch labels once the vector style has loaded; if it never loads, use OSM raster instead
  function watchFallback(map) {
    var done = false;
    map.once("style.load", function () { done = true; englishLabels(map); });
    map.on("error", function (e) {
      if (done) return;
      var msg = (e && e.error && e.error.message) || "";
      if (/style|openfreemap|Failed to fetch|NetworkError/i.test(msg)) { done = true; map.setStyle(osmRasterStyle()); }
    });
    setTimeout(function () { if (!done && !map.isStyleLoaded()) { done = true; map.setStyle(osmRasterStyle()); } }, 9000);
  }

  function webglOk() {
    try { var c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch (e) { return false; }
  }

  function leaflet(map) {
    var raster = function () {
      return L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" });
    };
    if (!(L.maplibreGL && window.maplibregl && webglOk())) return raster().addTo(map);
    var gl = L.maplibreGL({
      style: STYLE_URL, interactive: false,
      attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © OpenStreetMap contributors'
    }).addTo(map);
    var ml = gl.getMaplibreMap && gl.getMaplibreMap();
    if (ml) {
      var ok = false;
      ml.once("style.load", function () { ok = true; englishLabels(ml); });
      var toRaster = function () { if (ok) return; ok = true; map.removeLayer(gl); raster().addTo(map).bringToBack(); };
      ml.on("error", function () { if (!ml.isStyleLoaded()) toRaster(); });
      setTimeout(function () { if (!ml.isStyleLoaded()) toRaster(); }, 9000);
    }
    return gl;
  }

  window.YalaBasemap = { styleUrl: STYLE_URL, osmRasterStyle: osmRasterStyle, englishLabels: englishLabels, watchFallback: watchFallback, leaflet: leaflet };
})();
