/* ============================================================================
 * sim_panel.js — the floating "Flood scenario" panel shared by the 2D and 3D
 * flood pages
 * ----------------------------------------------------------------------------
 *   - open by default on wide screens; the button brings it back after closing
 *   - quick scenarios set both sliders and press Run; the matching scenario
 *     stays highlighted while the sliders match it
 *   - on phones the panel folds away after a quick scenario or an explicit Run
 *     so the flood is visible (auto-runs from releasing a slider don't fold it)
 *   - while closed, the button shows the current verdict
 *
 *   YalaSimPanel.init({ panel, cta, closeBtn, rain, river, run, verdict, bodyClass })
 * ========================================================================== */
(function () {
  "use strict";
  var PHONE = 760;

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // "Flooding (moderate) — typical depth 0.8 m at peak" → "Flooding (moderate)"
  // "No flooding (0.63 m below the threshold)"          → "No flooding"
  function shortVerdict(el) {
    var s = (el.textContent || "").replace(/\s+/g, " ").trim();
    return s.split(" — ")[0].replace(/\s*\([^)]*\d[^)]*\)/g, "").trim();
  }

  function init(o) {
    var panel = o.panel, cta = o.cta;
    if (!panel || !cta) return null;

    function open() { panel.classList.remove("is-hidden"); cta.classList.add("is-hidden"); if (o.bodyClass) document.body.classList.add(o.bodyClass); }
    function close() { panel.classList.add("is-hidden"); cta.classList.remove("is-hidden"); if (o.bodyClass) document.body.classList.remove(o.bodyClass); }
    cta.onclick = open;
    if (o.closeBtn) o.closeBtn.onclick = close;
    if (window.innerWidth > PHONE) open(); else close();

    // Run pressed (by hand or by a quick scenario) → on phones, fold the panel to show the map
    if (o.run) o.run.addEventListener("click", function () { if (window.innerWidth <= PHONE) setTimeout(close, 300); });

    // Closed panel button mirrors the verdict: "● Flooding (moderate) · Change scenario"
    cta.innerHTML = '<span class="cta-dot" aria-hidden="true"></span><span class="cta-text"><b>Flood scenario</b></span>';
    function syncCta() {
      if (!o.verdict) return;
      var s = shortVerdict(o.verdict), m = (o.verdict.className || "").match(/v-(flood|watch|safe)/);
      cta.querySelector(".cta-text").innerHTML = s
        ? "<b>" + esc(s) + "</b><span class=\"cta-sub\">Change scenario</span>"
        : "<b>Flood scenario</b>";
      cta.dataset.state = m ? m[1] : "";
      cta.setAttribute("aria-label", (s ? s + ". " : "") + "Open the flood scenario panel");
    }
    if (o.verdict) {
      new MutationObserver(syncCta).observe(o.verdict, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
      syncCta();
    }

    // Quick scenarios
    var presets = [].slice.call(document.querySelectorAll("#presetRow .preset-chip"));
    var setting = false;
    function mark(btn) { presets.forEach(function (b) { b.classList.toggle("active", b === btn); b.setAttribute("aria-pressed", b === btn ? "true" : "false"); }); }
    function matchFromSliders() {
      if (!o.rain || !o.river) return;
      var r = +o.rain.value, v = +o.river.value, hit = null;
      presets.forEach(function (b) { if (Math.abs(+b.dataset.rain - r) < 0.5 && Math.abs(+b.dataset.river - v) < 0.026) hit = b; });
      mark(hit);
    }
    presets.forEach(function (btn) {
      btn.addEventListener("click", function () {
        setting = true;
        o.rain.value = btn.dataset.rain; o.rain.dispatchEvent(new Event("input", { bubbles: true }));
        o.river.value = btn.dataset.river; o.river.dispatchEvent(new Event("input", { bubbles: true }));
        setting = false;
        mark(btn);
        if (o.run) o.run.click();
      });
    });
    [o.rain, o.river].forEach(function (s) { if (s) s.addEventListener("input", function () { if (!setting) matchFromSliders(); }); });
    matchFromSliders();

    return { open: open, close: close, matchFromSliders: matchFromSliders };
  }

  window.YalaSimPanel = { init: init };
})();
