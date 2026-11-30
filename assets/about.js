/* ============================================================================
 * about.js — "How reliable is this?" dialog (shared by every page)
 * ----------------------------------------------------------------------------
 * Any element with [data-open-about] opens it. Numbers come from the latest
 * `npm test` run (data/validation_result.json) and the ICESat-2 terrain check
 * (data/dem_validation_icesat2.json), so the dialog never drifts from the test.
 * ========================================================================== */
(function () {
  "use strict";
  var modal = null;

  function pct(x) { return x == null ? "–" : Math.round(x * 100) + "%"; }

  function build() {
    modal = document.createElement("div");
    modal.className = "about-modal";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "aboutTitle");
    modal.innerHTML =
      '<div class="about-card">' +
        '<button class="panel-close" type="button" data-about-close aria-label="Close">✕</button>' +
        '<h2 id="aboutTitle">How reliable is this?</h2>' +
        '<p class="lead">This is a <b>screening tool</b>: it shows which parts of Yala flood first, where the water comes from, and how defences compare. It is not a forecast of exact flood edges or depths.</p>' +
        '<h3><i class="ti ti-circle-check" style="color:#16a34a"></i> Good at</h3>' +
        '<ul><li>The order in which areas flood as the Pattani River rises</li>' +
        '<li>Where water enters the city and which way it drains</li>' +
        '<li>Comparing defence options against each other</li></ul>' +
        '<h3><i class="ti ti-alert-triangle" style="color:#d97706"></i> Not good at</h3>' +
        '<ul><li>Exact flood edges and depths — the terrain data is only accurate to about <b id="abDem">±5</b> m vertically</li>' +
        '<li>Flooding from rain alone, far from rivers</li>' +
        '<li>Sizing real structures — that needs LiDAR terrain, HEC-RAS 2D and SWMM</li></ul>' +
        '<h3><i class="ti ti-satellite" style="color:#0284c7"></i> Checked against satellite flood maps (GISTDA)</h3>' +
        '<div class="about-metrics">' +
          '<div><b id="abPod">–</b><span>of the flooding seen by satellite is predicted</span></div>' +
          '<div><b id="abFar">–</b><span>of predicted flooding was not seen by satellite</span></div>' +
          '<div><b id="abAuc">–</b><span>ranking score (0.5 = random, 1 = perfect)</span></div>' +
        '</div>' +
        '<p class="fine" id="abFine">Scores come from a held-out test: the water level is calibrated on half of the city and scored on the other half. Satellite maps miss some flooding under buildings and trees, so part of the "not seen" share may still be real flooding.</p>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener("click", function (e) { if (e.target === modal || e.target.closest("[data-about-close]")) close(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && modal && !modal.hidden) close(); });
    fill();
  }

  function fill() {
    var t = "?t=" + Date.now();
    fetch("data/validation_result.json" + t).then(function (r) { return r.json(); }).then(function (v) {
      var h = v.heldout_extent || {};
      setText("abPod", pct(h.pod));
      setText("abFar", pct(h.far));
      setText("abAuc", v.auc_any != null ? v.auc_any.toFixed(2) : "–");
      if (v.auc_elevation_only != null) {
        var f = document.getElementById("abFine");
        if (f) f.textContent += " For comparison, ranking by ground height alone scores " + v.auc_elevation_only.toFixed(2) + ".";
      }
    }).catch(function () {});
    fetch("data/dem_validation_icesat2.json" + t).then(function (r) { return r.json(); }).then(function (d) {
      if (d.vertical_accuracy_std_m != null) setText("abDem", "±" + d.vertical_accuracy_std_m.toFixed(1));
    }).catch(function () {});
  }

  function setText(id, s) { var e = document.getElementById(id); if (e) e.textContent = s; }
  function open() { if (!modal) build(); modal.hidden = false; var c = modal.querySelector("[data-about-close]"); if (c) c.focus(); }
  function close() { if (modal) modal.hidden = true; }

  document.addEventListener("click", function (e) {
    var t = e.target.closest && e.target.closest("[data-open-about]");
    if (t) { e.preventDefault(); open(); }
  });
  window.YalaAbout = { open: open, close: close };
})();
