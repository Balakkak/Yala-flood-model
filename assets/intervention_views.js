/* ============================================================================
 * intervention_views.js — UI/renderer ของเครื่องเปรียบเทียบ ก่อน–หลังสร้าง
 * ----------------------------------------------------------------------------
 * ทำงานคู่กับ IVCompare (engine) :
 *   - 2D : วาด depth grid ลง canvas → L.imageOverlay บนแผนที่ Leaflet (มี dried = เขียว)
 *   - 3D : MapLibre custom WebGL water (เติมใน mount3D — Stage 3)
 *   - swipe เดียวคุมทั้งสองมุมมอง (split 0..1) + ปุ่ม ก่อน/เทียบ/หลัง
 *   - คุมมาตรการ (toggle คันกั้นแต่ละจุด) + แสดงสถิติ ก่อน→หลัง + ลดลง
 * ========================================================================== */
window.IVViews = (function () {
  "use strict";
  var L, lmap, meta, NC, NR;
  var canvas, ctx, floodOverlay, canalLayer = null, canalOn = false;
  var mount3dFn = null, view = "2d";
  var suppressBulkFocus = false;   // ระหว่างกด "เลือกทั้งหมด" ไม่บินแผนที่ไปทีละจุด

  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Math.round(n).toLocaleString(); };
  var applyLevelFn = null;

  // ---- สีตามความลึก (0→3 ม.) : ฟ้าอ่อน → ฟ้า → กรมท่า ----
  function lerp(a, b, t) { return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)]; }
  var C0 = [186, 230, 253], C1 = [56, 189, 248], C2 = [12, 74, 110];
  function depthColor(d) {
    var t = Math.max(0, Math.min(1, d / 3));
    return t < 0.5 ? lerp(C0, C1, t / 0.5) : lerp(C1, C2, (t - 0.5) / 0.5);
  }

  // ================= 2D =================
  // วาดน้ำ "ผืนเดียวทั้งกริด" (โมเดล/สถิติคิดรวมทั้งเมือง ไม่แยกน้ำฉากบริบทนอกเขตอีก — น้ำไม่เลือกเขต)
  function draw2D() {
    if (!ctx) return;
    var A = IVCompare.arrivals(), base = A.base, after = A.after;
    var ar = IVCompare.arrays(), chan = ar.chanMask;
    var st = IVCompare.getStage(), split = IVCompare.getSplit(), splitCol = split * NC;
    var drain = IVCompare.getDrain();     // ความจุระบายจากมาตรการที่เปิด (แก้มลิง/คอขวด) → ฝั่ง "หลัง"
    var drain0 = IVCompare.getBaseDrain ? IVCompare.getBaseDrain() : null;   // ระบายเดิมของเมือง → ฝั่ง "ก่อน" (สอดคล้องสถิติ)
    var img = ctx.createImageData(NC, NR), d = img.data;
    for (var r = 0; r < NR; r++) for (var c = 0; c < NC; c++) {
      var i = r * NC + c, o = i * 4;
      if (chan[i]) { d[o + 3] = 0; continue; }
      // จางเข้าหาขอบกริด DEM (~18 เซลล์) — กันผืนน้ำถูกตัดเป็นเส้นตรงตามขอบข้อมูล
      var f = Math.min(1, Math.min(Math.min(r, NR - 1 - r), Math.min(c, NC - 1 - c)) / 18);
      if (f <= 0.04) { d[o + 3] = 0; continue; }
      var d0 = drain0 ? drain0[i] : 0;
      var useBefore = c < splitCol;
      var arr = useBefore ? base[i] : after[i];
      var dep = st - arr - (useBefore ? d0 : drain[i]);   // ทั้งสองฝั่งหักระบายเดิม · ฝั่งหลังหักของมาตรการเพิ่ม
      if (dep > 0.03) {
        var col = depthColor(dep);
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = Math.round(200 * f);
      } else if (!useBefore && st - base[i] - d0 > 0.03) {
        d[o] = 52; d[o + 1] = 211; d[o + 2] = 153; d[o + 3] = Math.round(150 * f);   // ท่วมตอน "ก่อน" แต่แห้งเพราะมาตรการ = เขียว
      } else { d[o + 3] = 0; }
    }
    ctx.putImageData(img, 0, 0);
    floodOverlay.setUrl(canvas.toDataURL());
  }

  // (เดิมมีโพลิกอน "โซนป้องกันได้" สีฟ้าเส้นประทับเมือง — เอาออก เพราะขอบเหลี่ยม ๆ ของ hull
  //  ทำให้ดูเหมือนน้ำถูกตัดด้วยโพลิกอน · แนวกำแพงจริง (เส้นเทา 2D / กำแพง 3D) + พื้นที่เขียว
  //  "แห้งลงหลังมีมาตรการ" สื่อผลป้องกันอยู่แล้ว)

  // ---- หลอดผลรวม (การ์ดใต้ "วิธีวิเคราะห์") — สเกล 100% ของปริมาตรน้ำท่วมก่อนมาตรการ:
  //      ฝั่งซ้ายแดง = % ที่ยังท่วมอยู่ · ฝั่งขวาเขียว = % ที่มาตรการที่เปิดรวมกันลดได้ ----
  // งบประมาณ (บาท) → ข้อความสั้น "~X,XXX ล้านบาท" (>1 พันล้านโชว์พันล้านในวงเล็บด้วย)
  function fmtBaht(thb) {
    var m = thb / 1e6;
    if (m >= 1) {
      if (m >= 1000) return "THB " + (Math.round(m / 100) / 10).toLocaleString("en-US") + " billion";
      return "THB " + Math.round(m).toLocaleString("en-US") + " million";
    }
    return "THB " + Math.round(thb).toLocaleString("en-US");
  }
  // งบรวมของมาตรการที่ติ๊กอยู่ = ผลบวก data-cost ของทุกแถวที่เลือก (ค่าสมมุติ screening)
  function selectedBudgetThb() {
    var sum = 0;
    allToggleCbs().forEach(function (c) { if (c.checked) sum += (+c.dataset.cost || 0); });
    return sum;
  }

  function updateTotalGauge(s, total) {
    var red = $("totRed"), green = $("totGreen"), cnt = $("totCount"), det = $("totDetail");
    if (!red || !s) return;
    var pct = Math.max(0, Math.min(100, s.reduced.volume_pct || 0));
    if (total === 0) pct = 0;
    var flooded = s.before.volume_m3 > 0;
    var remain = flooded ? Math.round((100 - pct) * 10) / 10 : 0;
    red.style.width = (flooded ? remain : 0) + "%";
    green.style.width = (flooded ? pct : 0) + "%";
    $("totLeft").textContent = remain + "%";
    $("totRight").textContent = pct + "%";
    cnt.textContent = total + (total === 1 ? " measure" : " measures");
    // งบประมาณรวมของมาตรการที่ติ๊กอยู่ (โชว์เมื่อเปิดอย่างน้อย 1 มาตรการ)
    var budgetLine = total > 0
      ? '<div class="tot-budget"><i class="ti ti-cash"></i> Budget for the selected measures ~<b>' + fmtBaht(selectedBudgetThb()) + '</b>'
        + ' <span style="color:var(--ink-500, #64748b);font-weight:400;">(rough screening costs for ranking — not real prices)</span></div>'
      : '';
    if (!flooded) det.innerHTML = 'No flooding at this water level — press <b>Simulate flood</b> to see results' + budgetLine;
    else if (total === 0) det.innerHTML = 'No measures selected — tick measures below to see the combined effect';
    else det.innerHTML = 'Flood water reduced by ~<b>' + fmt(Math.max(0, s.reduced.volume_m3)) + ' m³</b>' +
      ' · buildings kept dry ~<b>' + fmt(Math.max(0, s.reduced.buildings)) + '</b>' +
      ' · land kept dry ~<b>' + fmt(Math.max(0, s.reduced.area_rai) * 0.16) + ' ha</b>' +
      ' <span style="color:var(--ink-500, #64748b);">· counts all flooding on the map, not just inside the city boundary</span>' + budgetLine;
  }

  // ---- แถวมาตรการโชว์แค่ชื่อ — ปุ่มลูกศรมุมขวากางรายละเอียด (กันสับสนกับการติ๊ก) ----
  function decorateRow(el) {
    var btn = document.createElement("button");
    btn.type = "button"; btn.className = "tog-more"; btn.title = "Show details"; btn.setAttribute("aria-label", "Show details");
    btn.innerHTML = '<i class="ti ti-chevron-down"></i>';
    btn.addEventListener("click", function (e) {
      e.preventDefault(); e.stopPropagation();   // อย่าให้ label ติ๊ก checkbox
      el.classList.toggle("expanded");
    });
    el.appendChild(btn);
  }

  // ================= ผลของมาตรการ (ป้องกันได้เท่าไร เมื่อเทียบกับไม่มีโครงสร้าง) =================
  function updateStats() {
    var s = IVCompare.stats(); if (!s) return;
    var nLevee = IVCompare.enabledCount();
    var nInfo = IVCompare.infoEnabledCount ? IVCompare.infoEnabledCount() : 0;
    var ex = IVCompare.extras ? IVCompare.extras() : { pump: false, dredge: false };
    var nExtra = (ex.pump ? 1 : 0) + (ex.dredge ? 1 : 0);
    var canals = (canalOn && IVCompare.canals) ? IVCompare.canals() : [];
    var nCanal = canalOn ? 1 : 0;
    var res = $("protResult");
    res.style.display = "block";
    var total = nLevee + nInfo + nExtra + nCanal;
    updateTotalGauge(s, total);
    if (total === 0) {
      res.className = "prot-result none";
      res.innerHTML = '<i class="ti ti-info-circle"></i> No measures selected — the map shows flooding with today\'s defences';
      var pe0 = $("cmpPump"); if (pe0) pe0.style.display = "none";
      return;
    }
    res.className = "prot-result";
    // ทุกมาตรการวัดผลจากโมเดลเดียวกัน: คันกั้นตัดเส้นทางน้ำ (connectivity) · มาตรการระบาย/หน่วง
    // หักปริมาตรที่ดัก/ระบายได้ (mass-balance) ออกจากผืนน้ำท้ายน้ำที่จุดนั้นเชื่อมถึง
    var html = '<i class="ti ti-shield-check"></i> ' + total + (total === 1 ? ' measure' : ' measures') + ' on · buildings kept dry <b>~' +
      fmt(s.reduced.buildings) + '</b> · flood water reduced <b>~' + s.reduced.volume_pct + '%</b>' +
      (nLevee > 0
        ? ' <span style="color:#64748b;">(levees cut off the river\'s path into the city — connectivity model)</span>'
        : ' <span style="color:#64748b;">(stored/drained volume removed from the connected flood water downstream — volume-balance estimate, to be confirmed with SWMM)</span>');
    // insight: มาตรการกลุ่มระบาย/หน่วงเห็นผลตามระดับน้ำ — เหตุการณ์ใหญ่ต้องมีคันกั้นเป็นหลักร่วม
    if (nLevee === 0) {
      var stgNow = IVCompare.getStage(), rgS = IVCompare.stageRange();
      if (stgNow >= rgS.design - 1.0) {
        html += '<div style="margin-top:7px;padding-top:7px;border-top:1px dashed rgba(0,0,0,.12);font-size:12px;line-height:1.5;color:#334155;">' +
          '<i class="ti ti-bulb" style="color:#b45309;"></i> At a flood this big the river pours in water faster than drains and ponds can remove it (as in the real Nov 2025 flood). ' +
          'These measures help most in <b>small to moderate floods</b> (try lowering the river slider) · for the design flood, a <b>riverbank levee</b> must be the main defence.</div>';
      }
    }
    // Mass-balance ของแก้มลิง (ซื่อตรง): ปริมาตรกักเก็บ เทียบปริมาตรน้ำท่วมที่จำลอง
    var stor = IVCompare.retentionStorage ? IVCompare.retentionStorage() : 0;
    if (stor > 0) {
      var floodVol = s.before.volume_m3;
      var pctTxt = (floodVol > 0) ? ('≈ <b>' + (Math.round(stor / floodVol * 1000) / 10) + '%</b> of the simulated flood volume') : '';
      html += '<div style="margin-top:7px;padding-top:7px;border-top:1px dashed rgba(0,0,0,.12);font-size:12px;line-height:1.5;color:#334155;">' +
        '<i class="ti ti-calculator" style="color:#0d9488;"></i> Selected retention ponds hold <b>~' + fmt(stor) + ' m³</b> ' + pctTxt +
        ' <span style="color:#64748b;">· volume-balance estimate — real volumes and rates need EPA SWMM</span></div>';
    }
    // สรุปคลองระบายน้ำเส้นใหม่ที่เปิด
    if (canalOn && canals.length) {
      var km = canals.reduce(function (a, c) { return a + c.length_m; }, 0) / 1000;
      html += '<div style="margin-top:6px;font-size:12px;line-height:1.5;color:#334155;">' +
        '<i class="ti ti-route" style="color:#0891b2;"></i> New drainage canals: <b>' + canals.length + '</b>, ~' + km.toFixed(1) +
        ' km in total — carry local water to the river <span style="color:#64748b;">(real size and capacity need HEC-RAS/SWMM)</span></div>';
    }
    res.innerHTML = html;
    // หมายเหตุสถานีสูบเมื่อเปิดคันกั้นที่ต้องสูบร่วม
    var pumps = IVCompare.levees().filter(function (l) { return IVCompare.isEnabled(l.rank) && l.needs_pump; });
    var pe = $("cmpPump");
    if (pumps.length) { pe.style.display = "block"; pe.innerHTML = '<i class="ti ti-windmill"></i> ' + pumps.length + ' selected levee section' + (pumps.length === 1 ? '' : 's') + ' enclose an area — each always needs an <b>inside pump station</b>'; }
    else { pe.style.display = "none"; }
  }

  // ============ ผลรายมาตรการ: บรรทัด "มาตรการนี้กัก/ระบาย + ลดน้ำท่วมได้เท่าไร กี่ %" ใต้แต่ละแถวที่เปิด ============
  // ตัวเลขจาก IVCompare.marginalOf = ผลส่วนเพิ่มของมาตรการนี้ เทียบชุดมาตรการที่เปิดอยู่ลบตัวมันออก ณ ระดับน้ำปัจจุบัน
  var impactRows = [], impactTimer = null;
  function attachImpact(el, cb, kind, key, volNote) {
    var box = document.createElement("div");
    box.className = "impact-line";
    var body = el.querySelector("div");            // container ของ .t/.d
    (body || el).appendChild(box);
    impactRows.push({ cb: cb, box: box, kind: kind, key: key, volNote: volNote || "" });
  }
  function updateMeasureImpacts() {
    if (!IVCompare.marginalOf) return;
    var s = IVCompare.stats();
    impactRows.forEach(function (row) {
      if (!row.cb.checked) { row.box.style.display = "none"; return; }
      if (!s || s.before.volume_m3 <= 0) {
        row.box.innerHTML = '<i class="ti ti-droplet-off"></i> No flooding at this level — press <b>Simulate flood</b> to see this measure\'s effect';
        row.box.style.display = "block";
        return;
      }
      var m = IVCompare.marginalOf(row.kind, row.key);
      if (!m) { row.box.style.display = "none"; return; }
      var dv = Math.max(0, m.volume_m3), db = Math.max(0, m.buildings);
      var pct = Math.round(dv / s.before.volume_m3 * 1000) / 10;
      row.box.innerHTML = '<i class="ti ti-droplet-down"></i> ' + (row.volNote ? row.volNote + " · " : "") +
        'Reduces flooding by ~<b>' + fmt(dv) + ' m³</b> = <b>' + pct + '%</b> of all flood water' +
        (db > 0 ? ' · ~<b>' + fmt(db) + '</b> buildings kept dry' : '') +
        (dv <= 0 ? ' <span style="color:#64748b;">(no extra effect — the flood is too big for this measure, or another selected measure already covers this area · try lowering the river slider)</span>' : '');
      row.box.style.display = "block";
    });
  }
  function scheduleImpacts() { clearTimeout(impactTimer); impactTimer = setTimeout(updateMeasureImpacts, 200); }

  // toggle มาตรการเสริม (อัปเกรดสถานีสูบเดิม / ขุดลอกคลองเดิม) — จำลองผ่านความจุระบายของ engine
  function makeExtraToggle(kind, icon, color, title, desc, onChange, cost) {
    var el = document.createElement("label");
    el.className = "struct-tog";
    el.innerHTML = '<input type="checkbox" data-kind="' + kind + '" data-cost="' + (cost || 0) + '">' +
      '<div><div class="t"><i class="ti ' + icon + '" style="color:' + color + ';"></i> ' + title + '</div>' +
      '<div class="d">' + desc + '</div></div>';
    var cb = el.querySelector("input");
    attachImpact(el, cb, kind === "pumpup" ? "pump" : "dredge", 0);
    decorateRow(el);
    cb.addEventListener("change", function () {
      el.classList.toggle("on", cb.checked);
      if (IVViews.settle) IVViews.settle();
      onChange(cb.checked);

    });
    return el;
  }

  // ================= โครงสร้าง toggles =================
  function buildToggles() {
    var host = $("structToggles"); host.innerHTML = "";
    IVCompare.levees().forEach(function (lv) {
      var el = document.createElement("label");
      el.className = "struct-tog";
      el.innerHTML =
        '<input type="checkbox" data-rank="' + lv.rank + '" data-kind="levee" data-cost="' + (lv.cost_thb || 0) + '">' +
        '<div><div class="t"><i class="ti ti-shield-half" style="color:#78716c;"></i> ' + lv.label + '</div>' +
        '<div class="d">Protects ~' + lv.protected + ' buildings · ~THB ' + (lv.cost_thb / 1e6).toFixed(0) + ' million' +
        (lv.length_m ? ' · ~' + (lv.length_m / 1000).toFixed(1) + ' km long' : '') +
        (lv.needs_pump ? ' · needs a floodgate/pump' : '') +
        '<br><span style="color:#047857;">Runs along the city-side bank · avoids buildings (' + (lv.bld_under_wall || 0) + ' on the line)</span>' +
        (lv.gates != null ? '<br><span style="color:#6d28d9;"><i class="ti ti-door"></i> Needs ' + lv.gates + ' floodgate/pump point' + (lv.gates === 1 ? '' : 's') + ' (road crossings)</span>' : '') +
        (lv.newly_flooded != null ? '<br><span style="color:#b45309;"><i class="ti ti-scale"></i> No-adverse-impact check: ' + lv.newly_flooded + ' extra buildings affected — confirm with HEC-RAS 2D</span>' : '') +
        '</div></div>';
      var cb = el.querySelector("input");
      attachImpact(el, cb, "levee", lv.rank);
      decorateRow(el);
      cb.addEventListener("change", function () {
        el.classList.toggle("on", cb.checked);
        IVCompare.toggle(lv.rank, cb.checked);
        if (window.toggleLayerVisibility) {
          window.toggleLayerVisibility('levee', cb.checked);
        }

        if (view === "2d" && lmap) lmap.panInsideBounds && fitToActive();
      });
      catBody("levee").appendChild(el);
    });
    // มาตรการเสริมที่ใช้โครงสร้างเดิมของเทศบาล — จำลองผลได้ทันที ไม่ต้องจัดหาที่ดิน
    var pumpN = IVCompare.pumpCount ? IVCompare.pumpCount() : 0;
    if (pumpN > 0) catBody("extra").appendChild(makeExtraToggle(
      "pumpup", "ti-windmill", "#0284c7",
      "Upgrade the existing pump stations (" + pumpN + ")",
      "New and backup pumps plus backup power at the municipality's existing stations · helps around each station (about 240 m) · no land purchase needed (screening · real pump rates need SWMM)",
      function (on) { if (IVCompare.togglePumpUpgrade) IVCompare.togglePumpUpgrade(on); },
      pumpN * 5000000));   // สูบ 5 ล้าน฿/สถานี (ค่าสมมุติตาม cost_note)
    var dkm = IVCompare.dredgeKm ? IVCompare.dredgeKm() : 0;
    if (dkm > 0) catBody("extra").appendChild(makeExtraToggle(
      "dredge", "ti-backhoe", "#b45309",
      "Dredge existing canals and drains (~" + Math.round(dkm) + " km network)",
      "Adds capacity to the whole existing canal network — quick and cheap · water along canals and nearby areas gets shallower (screening · real cross-sections need HEC-RAS/SWMM)",
      function (on) { if (IVCompare.toggleDredge) IVCompare.toggleDredge(on); },
      Math.round(dkm * 500000)));      // ขุดลอก 0.5 ล้าน฿/กม. (ค่าสมมุติ screening)
    syncCats();
  }
  function fitToActive() { /* คงมุมมองเดิม — ไม่บังคับซูม */ }

  // โฟกัสไปจุดหนึ่ง (3D บินไป / 2D pan) — ใช้กับรายการมาตรการเชิงข้อมูล
  function focusPoint(lng, lat) {
    if (suppressBulkFocus) return;   // เลือกทั้งหมด: อย่าบินแผนที่ไปทีละมาตรการ
    if (view === "3d" && IV3D.flyTo) IV3D.flyTo(lng, lat);
    else if (lmap) lmap.flyTo([lat, lng], 15, { animate: true });
  }

  // ================= หมวดมาตรการ + เลือก/ล้างทั้งหมด =================
  // แบ่งมาตรการเป็นหมวด — หัวหมวดมีติ๊ก "เลือกทั้งหมวด" (checked/บางส่วน) + ปุ่มย่อ/ขยาย
  var CATS = [
    { key: "levee",      label: "Riverbank levees",           icon: "ti-shield-half", col: "#78716c" },
    { key: "retention",  label: "Retention ponds",       icon: "ti-droplet",     col: "#0d9488" },
    { key: "bottleneck", label: "Drainage bottlenecks",      icon: "ti-traffic-cone",col: "#ea580c" },
    { key: "floodgate",  label: "Floodgates / backflow valves",     icon: "ti-door",        col: "#7c3aed" },
    { key: "extra",      label: "Upgrade existing systems",  icon: "ti-tools",       col: "#0284c7" },
    { key: "canal",      label: "New drainage canals",        icon: "ti-route",       col: "#0891b2" }
  ];
  function catOrder(key) { for (var i = 0; i < CATS.length; i++) if (CATS[i].key === key) return i; return 99; }
  // ได้ body ของหมวด (สร้างหัวหมวดครั้งแรก + แทรกตามลำดับ CATS แม้โหลดแบบ async)
  function catBody(key) {
    var host = $("structToggles");
    var sec = host.querySelector('.cat-group[data-cat="' + key + '"]');
    if (sec) return sec.querySelector(".cat-body");
    var m = CATS[catOrder(key)] || { key: key, label: key, icon: "ti-circle", col: "#64748b" };
    sec = document.createElement("div");
    sec.className = "cat-group"; sec.dataset.cat = key;
    if (key !== "levee") sec.className += " collapsed";   // only the main defence open — the rest fold away to keep the list short
    sec.innerHTML =
      '<div class="cat-head">' +
        '<label class="cat-pick"><input type="checkbox" class="cat-all">' +
          '<span class="cat-name"><i class="ti ' + m.icon + '" style="color:' + m.col + ';"></i> ' + m.label + '</span>' +
          '<span class="cat-count"></span></label>' +
        '<button class="cat-collapse" type="button" title="Collapse / expand" aria-label="Collapse or expand"><i class="ti ti-chevron-up"></i></button>' +
      '</div><div class="cat-body"></div>';
    // แทรกให้อยู่ตามลำดับหมวด
    var groups = [].slice.call(host.querySelectorAll(".cat-group")), before = null;
    for (var i = 0; i < groups.length; i++) { if (catOrder(groups[i].dataset.cat) > catOrder(key)) { before = groups[i]; break; } }
    host.insertBefore(sec, before);
    var catCb = sec.querySelector(".cat-all");
    catCb.addEventListener("change", function () { setCategory(key, catCb.checked); });
    sec.querySelector(".cat-collapse").addEventListener("click", function () { sec.classList.toggle("collapsed"); });
    return sec.querySelector(".cat-body");
  }
  // มาตรการทั้งหมด (เฉพาะแถวมาตรการ .struct-tog — ไม่รวมติ๊กหัวหมวด)
  function allToggleCbs() {
    return [].slice.call(document.querySelectorAll("#structToggles .struct-tog input[type=checkbox]"));
  }
  function catToggleCbs(key) {
    var b = $("structToggles").querySelector('.cat-group[data-cat="' + key + '"] .cat-body');
    return b ? [].slice.call(b.querySelectorAll(".struct-tog input[type=checkbox]")) : [];
  }
  // อัปเดตติ๊กหัวหมวด (เต็ม/บางส่วน/ว่าง) + ตัวนับ
  function syncCats() {
    [].slice.call(document.querySelectorAll("#structToggles .cat-group")).forEach(function (sec) {
      var cbs = [].slice.call(sec.querySelectorAll(".cat-body .struct-tog input[type=checkbox]"));
      var on = cbs.filter(function (c) { return c.checked; }).length;
      var head = sec.querySelector(".cat-all");
      head.checked = on > 0 && on === cbs.length;
      head.indeterminate = on > 0 && on < cbs.length;
      sec.classList.toggle("cat-active", on > 0);
      var cnt = sec.querySelector(".cat-count"); if (cnt) cnt.textContent = on + "/" + cbs.length;
    });
  }
  function syncSelectAllBtn() {
    syncCats();
    var btn = $("btnSelectAll"); if (!btn) return;
    var cbs = allToggleCbs();
    var allOn = cbs.length > 0 && cbs.every(function (c) { return c.checked; });
    btn.classList.toggle("on", allOn);
    btn.innerHTML = allOn
      ? '<i class="ti ti-square-off"></i> Clear all'
      : '<i class="ti ti-checks"></i> Select all';
  }
  // เปิด/ปิดหมวดเดียว (ติ๊กหัวหมวด)
  function setCategory(key, on) {
    if (IVViews.settle) IVViews.settle();
    suppressBulkFocus = true;
    catToggleCbs(key).forEach(function (c) {
      if (c.checked !== on) { c.checked = on; c.dispatchEvent(new Event("change", { bubbles: true })); }
    });
    suppressBulkFocus = false;
    syncSelectAllBtn();
  }
  function setAllMeasures(on) {
    if (IVViews.settle) IVViews.settle();
    var btn = $("btnSelectAll");
    // เปิด/ปิดทุกมาตรการ = รันแบบจำลองซ้ำหลายรอบ (~1–2 วิ) → โชว์สถานะกำลังคำนวณก่อน แล้วค่อยทำงานหนัก
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader-2 spin"></i> Calculating…'; }
    var run = function () {
      suppressBulkFocus = true;                   // กดทีเดียว — ไม่บินแผนที่ต่อจุด
      allToggleCbs().forEach(function (c) {
        if (c.checked !== on) { c.checked = on; c.dispatchEvent(new Event("change", { bubbles: true })); }
      });
      suppressBulkFocus = false;
      if (btn) btn.disabled = false;
      syncSelectAllBtn();
    };
    // double-rAF ให้ป้าย "กำลังคำนวณ…" วาดก่อน แล้วจึงบล็อกเธรดทำงานหนัก
    requestAnimationFrame(function () { requestAnimationFrame(run); });
  }

  // ============ มาตรการกายภาพ (แก้มลิง/คอขวด/ประตู) — จำลองผลลดน้ำท่วมรายจุด (screening) ============
  function buildInfoMeasures() {
    fetch("data/intervention_candidates.geojson?t=" + Date.now()).then(function (r) { return r.json(); }).then(function (fc) {
      var pts = (fc.features || []).filter(function (f) {
        return f.geometry && f.geometry.type === "Point" && (f.properties.kind === "bottleneck" || f.properties.kind === "retention" || f.properties.kind === "floodgate");
      });
      if (!pts.length) return;
      // แก้มลิงก่อน แล้วคอขวด แล้วประตูระบาย
      pts.sort(function (a, b) {
        var ka = a.properties.kind, kb = b.properties.kind;
        var oa = ka === "retention" ? 1 : (ka === "bottleneck" ? 2 : 3);
        var ob = kb === "retention" ? 1 : (kb === "bottleneck" ? 2 : 3);
        return oa - ob;
      });
      pts.forEach(function (f) {
        var p = f.properties, kind = p.kind;
        var lng = f.geometry.coordinates[0], lat = f.geometry.coordinates[1];
        var icon, col;
        if (kind === "retention") { icon = "ti-droplet"; col = "#0d9488"; }
        else if (kind === "bottleneck") { icon = "ti-windmill"; col = "#ea580c"; }
        else { icon = "ti-door"; col = "#7c3aed"; }

        var detail;
        if (kind === "retention") {
          var land = (p.buildings_on_site === 0 && (p.road_on_site || 0) === 0) ? " · open land, no buildings or roads"
            : (p.buildings_on_site === 0 ? " · avoids buildings" + ((p.road_on_site || 0) > 0 ? " (a road crosses it)" : "")
            : (p.buildings_on_site != null ? " · ~" + p.buildings_on_site + " buildings on site" : ""));
          detail = "Pond ~" + (p.area_rai ? (p.area_rai * 0.16).toFixed(1) : "?") + " ha · holds ~" + ((p.storage_m3 || 0).toLocaleString("en-US")) + " m³" + land;
        } else if (kind === "bottleneck") {
          var spot = p.relocated ? " · moved to avoid buildings" : (p.on_road ? " · fits beside the road" : "");
          detail = "Current drain capacity " + (p.drain_cm != null ? p.drain_cm + " cm" : "low") + " · needs bigger pipes or a pump" + spot;
        } else {
          detail = "Fitted where canals/the river overflow, to stop water flowing back up the drains";
        }

        var el = document.createElement("label");
        el.className = "struct-tog";
        el.innerHTML =
          '<input type="checkbox">' +
          '<div><div class="t"><i class="ti ' + icon + '" style="color:' + col + ';"></i> ' + p.label + '</div>' +
          '<div class="d">' + esc(detail) + '</div></div>';
        
        // เซลล์ศูนย์กลางของมาตรการ (คำนวณสูตรเดียวกับ engine → key ตรงกัน)
        var mc = Math.floor((lng - meta.OLON) / meta.DLON), mr = Math.floor((meta.OLAT - lat) / meta.DLAT);
        var cell = mr * NC + mc;
        var cb = el.querySelector("input");
        cb.dataset.kind = kind;
        cb.dataset.lat = lat; cb.dataset.lng = lng;
        // งบ: แก้มลิง/คอขวดมี cost_thb ในข้อมูล · ประตูระบาย 3 ล้าน฿/จุด (ค่าสมมุติ screening)
        cb.dataset.cost = p.cost_thb || (kind === "floodgate" ? 3000000 : 0);
        // บรรทัดผลรายมาตรการ: แก้มลิงโชว์ความจุบ่อ (mass-balance) · คอขวดโชว์ปริมาตรที่สูบ/ระบายเพิ่ม (screening)
        if (kind === "retention") attachImpact(el, cb, "ret", cell, 'Stores ~<b>' + fmt(p.storage_m3 || 7200) + ' m³</b>');
        else if (kind === "bottleneck") attachImpact(el, cb, "btl", cell, 'Pumps/drains an extra ~<b>12,000 m³</b>');
        else attachImpact(el, cb, "gate", cell);
        decorateRow(el);
        cb.addEventListener("change", function () {
          el.classList.toggle("on", cb.checked);
          if (IVViews.settle) IVViews.settle();
          // สั่ง engine จำลองผลของมาตรการนี้จริง (ก่อนหน้านี้ checkbox ไม่เชื่อมกับ engine → บ่อไม่มีผล)
          if (kind === "retention") IVCompare.toggleRetention(cell, cb.checked);
          else if (kind === "bottleneck") IVCompare.toggleBottleneck(cell, cb.checked);
          else if (kind === "floodgate") IVCompare.toggleFloodgate(cell, cb.checked);
          if (window.toggleLayerVisibility) window.toggleLayerVisibility(kind, cb.checked);
          if (cb.checked) focusPoint(lng, lat);
        });
        catBody(kind).appendChild(el);
      });
      syncCats();
    }).catch(function (e) { console.warn("Extra measures failed to load", e); });
  }

  // ================= คลองระบายน้ำเส้นใหม่ (แนวขุดจากแอ่งแก้มลิง → แม่น้ำ) =================
  function buildCanals() {
    var routes = IVCompare.canals ? IVCompare.canals() : [];
    if (!routes.length) return;
    canalLayer = L.layerGroup();
    var totalKm = 0;
    routes.forEach(function (rt, i) {
      totalKm += rt.length_m / 1000;
      var latlng = rt.line.map(function (p) { return [p[1], p[0]]; });
      var popup = '<b>New drainage canal ' + (i + 1) + '</b><br>Length ~' + rt.length_m.toLocaleString('en-US') +
        ' m · drains the retention basin into the Pattani River<br>' +
        '<span style="color:#b45309;">Least-cost route (avoids high ground and buildings) — size, slope and capacity must be designed with HEC-RAS/SWMM</span>';
      L.polyline(latlng, { color: "#ffffff", weight: 7, opacity: 0.9, lineCap: "round", lineJoin: "round" }).addTo(canalLayer);      // casing ขาว
      L.polyline(latlng, { color: "#0891b2", weight: 3.5, opacity: 0.95, lineCap: "round", lineJoin: "round" }).bindPopup(popup).addTo(canalLayer);  // ตัวคลอง
    });
    // toggle ในแผงมาตรการ
    var el = document.createElement("label");
    el.className = "struct-tog";
    el.innerHTML =
      '<input type="checkbox">' +
      '<div><div class="t"><i class="ti ti-route" style="color:#0891b2;"></i> New drainage canals (' + routes.length + ')</div>' +
      '<div class="d">Dug from the retention basins → Pattani River · least-cost route avoiding buildings · ~' + totalKm.toFixed(1) + ' km in total' +
      '<br><span style="color:#b45309;">Carries rain and local water out of the city — real size and capacity need HEC-RAS/SWMM</span></div></div>';
    var cb = el.querySelector("input");
    cb.dataset.kind = "canal";
    var canalMeters = routes.reduce(function (a, rt) { return a + rt.length_m; }, 0);
    cb.dataset.cost = Math.round(canalMeters * 12000);   // คลองขุดใหม่ 12,000 ฿/ม. (ค่าสมมุติ screening)
    var canalCap = routes.reduce(function (a, rt) { return a + rt.length_m * 6; }, 0);   // หน้าตัด ~6 ตร.ม./ม. (screening)
    attachImpact(el, cb, "canal", 0, 'Carries away ~<b>' + fmt(canalCap) + ' m³</b>');
    decorateRow(el);
    cb.addEventListener("change", function () {
      el.classList.toggle("on", cb.checked);
      canalOn = cb.checked;
      if (IVViews.settle) IVViews.settle();
      if (cb.checked) { if (lmap && !lmap.hasLayer(canalLayer)) canalLayer.addTo(lmap); }
      else if (lmap) canalLayer.removeFrom(lmap);
      if (IV3D.toggleCanal) IV3D.toggleCanal(cb.checked);
      if (IVCompare.toggleCanalDrain) IVCompare.toggleCanalDrain(cb.checked);   // คลองมีผลระบายจริงตามแนว
      updateStats();                                     // นับรวมคลองในสรุปมาตรการ
      if (cb.checked && routes[0]) focusPoint(routes[0].from.lng, routes[0].from.lat);
    });
    catBody("canal").appendChild(el);
    syncCats();
  }

  // ================= mount =================
  function mount(leaflet_map, Lref) {
    L = Lref; lmap = leaflet_map; meta = IVCompare.meta(); NC = meta.NC; NR = meta.NR;
    $("sStage") && ($("sStage").textContent = meta.DESIGN_S);

    canvas = document.createElement("canvas"); canvas.width = NC; canvas.height = NR;
    ctx = canvas.getContext("2d");
    // custom pane z-index 450 เพื่อให้ flood canvas อยู่เหนือ vector layers (z-index 400) เสมอ
    lmap.createPane("floodPane"); lmap.getPane("floodPane").style.zIndex = 450;
    floodOverlay = L.imageOverlay("", IVCompare.boundsLatLng(),
      { opacity: 0.8, interactive: false, className: "iv-flood", pane: "floodPane" }).addTo(lmap);

    buildToggles();
    buildInfoMeasures();
    buildCanals();
    updateStats();
    draw2D();

    // ปุ่ม "เลือก/ล้างทั้งหมด" — ติ๊กมาตรการทุกตัวพร้อมกัน (รวมตัวที่โหลดแบบ async ด้วย เพราะอ่าน ณ เวลากด)
    var selBtn = $("btnSelectAll");
    if (selBtn) selBtn.addEventListener("click", function () {
      var cbs = allToggleCbs();
      var allOn = cbs.length > 0 && cbs.every(function (c) { return c.checked; });
      setAllMeasures(!allOn);
    });
    // อัปเดตป้ายปุ่มเมื่อผู้ใช้ติ๊ก/ปลดรายตัว (event delegation ครอบ toggle ที่เพิ่มภายหลัง)
    var stHost = $("structToggles");
    if (stHost) stHost.addEventListener("change", syncSelectAllBtn);

    // controls — โชว์สถานะ "มีโครงสร้าง" เสมอ (เอา UI เปรียบเทียบ ก่อน/หลัง ออก แต่เก็บโค้ดไว้)
    IVCompare.setSplit(0);
    $("vw2d").addEventListener("click", function () { switchView("2d"); });
    $("vw3d").addEventListener("click", function () { switchView("3d"); });

    // ---- ระดับน้ำ (ฝน/แม่น้ำ/เขื่อน) ----
    function applyLevel() {
      var rain = +$("sRain").value, riverLv = +$("sRiver").value;
      fillSlider($("sRain")); fillSlider($("sRiver"));
      $("vRain").textContent = rain; $("vRiver").textContent = riverLv.toFixed(2);
      var vf = $("vRiverFlow"); if (vf) vf.textContent = '≈ ' + Math.round(IVCompare.flowOf(riverLv));
      IVCompare.setStage(IVCompare.stageFromInputs(rain, riverLv));
      try { localStorage.setItem("yalaSim", JSON.stringify({ rain: rain, river: riverLv })); } catch (e) {}   // แชร์ระดับน้ำกับหน้าจำลอง
    }
    applyLevelFn = applyLevel;
    function updateLevelReadout() {
      var s = IVCompare.getStage(), rg = IVCompare.stageRange(), tag = $("lvlTag");
      $("lvlStage").textContent = s.toFixed(2);
      if (s >= rg.design - 0.05) { tag.textContent = "Design flood"; tag.className = "lvl-tag design"; }
      else if (s >= rg.onset) { tag.textContent = "Flooding"; tag.className = "lvl-tag onset"; }
      else { tag.textContent = "Normal"; tag.className = "lvl-tag calm"; }
    }

    IVCompare.subscribe(function (kind) {
      if (view === "2d") draw2D();
      if (mount3dFn && IV3D.onUpdate) IV3D.onUpdate(kind);
      if (kind === "after") { updateStats(); scheduleImpacts(); }
      if (kind === "stage") { updateStats(); updateLevelReadout(); scheduleImpacts(); }
    });

    // ---- อนิเมชัน "จำลองการท่วม": ไล่ระดับน้ำจากแห้ง → เป้าหมาย (น้ำแพร่ตามลำดับการท่วม) ----
    var playTimer = null;
    function stopPlay() {
      if (playTimer) { clearInterval(playTimer); playTimer = null; }
      var btn = $("btnPlayFlood");
      if (btn) { btn.classList.remove("playing"); btn.innerHTML = '<i class="ti ti-droplet-filled-2"></i> Simulate flood'; }
      var tlBtn = $("tlPlay"), tlIco = tlBtn ? tlBtn.querySelector("i") : null, tlTxt = $("tlPlayTxt");
      if (tlBtn) tlBtn.classList.remove("playing");
      if (tlIco) tlIco.className = "ti ti-player-play";
      if (tlTxt) tlTxt.textContent = "Play flood";
    }
    IVViews.stopPlay = stopPlay;
    // ticking a measure while the water is still rising: finish the rise first, so the measure's
    // numbers are for the flood that was chosen (the Stop button still stops where it is)
    IVViews.settle = function () {
      if (!playTimer) return;
      stopPlay();
      IVCompare.setStage(IVCompare.stageFromInputs(+$("sRain").value, +$("sRiver").value));
      var s = $("tlSld"), p = $("tlPct"); if (s) s.value = 100; if (p) p.textContent = "100%";
    };
    function playFlood() {
      if (playTimer) { stopPlay(); return; }
      var rng = IVCompare.stageRange();
      var base = rng.min, target = IVCompare.stageFromInputs(+$("sRain").value, +$("sRiver").value);
      var tlSld = $("tlSld"), tlPct = $("tlPct");
      var steps = 100, step = tlSld ? +tlSld.value : 0;
      if (step >= steps) step = 0;
      
      var btn = $("btnPlayFlood");
      if (btn) { btn.classList.add("playing"); btn.innerHTML = '<i class="ti ti-square-filled"></i> Stop'; }
      var tlBtn = $("tlPlay"), tlIco = tlBtn ? tlBtn.querySelector("i") : null, tlTxt = $("tlPlayTxt");
      if (tlBtn) tlBtn.classList.add("playing");
      if (tlIco) tlIco.className = "ti ti-player-pause";
      if (tlTxt) tlTxt.textContent = "Pause";
      
      if (step === 0) IVCompare.setStage(base);
      playTimer = setInterval(function () {
        step += 2; // Move 2% per tick (50 ticks * 100ms = 5s total)
        if (step > steps) step = steps;
        IVCompare.setStage(base + (target - base) * (step / steps));
        if (tlSld) tlSld.value = step;
        if (tlPct) tlPct.textContent = step + "%";
        if (step >= steps) stopPlay();
      }, 100);
    }

    ["sRain", "sRiver"].forEach(function (id) { $(id).addEventListener("input", function () { stopPlay(); applyLevel(); }); });
    $("btnDesignEvent").addEventListener("click", function () { stopPlay(); $("sRain").value = 40; $("sRiver").value = 18.6; applyLevel(); });
    $("btnPlayFlood").addEventListener("click", playFlood);
    
    var tlSld = $("tlSld"), tlPlay = $("tlPlay"), bReset2 = $("bReset2"), tlPct = $("tlPct");
    if (tlPlay) tlPlay.addEventListener("click", playFlood);
    if (tlSld) tlSld.addEventListener("input", function() {
      stopPlay();
      var rng = IVCompare.stageRange();
      var base = rng.min, target = IVCompare.stageFromInputs(+$("sRain").value, +$("sRiver").value);
      var step = +this.value;
      IVCompare.setStage(base + (target - base) * (step / 100));
      if (tlPct) tlPct.textContent = step + "%";
    });
    if (bReset2) bReset2.addEventListener("click", function() {
      stopPlay();
      if (tlSld) tlSld.value = 0;
      if (tlPct) tlPct.textContent = "0%";
      IVCompare.setStage(IVCompare.stageRange().min);
    });
    $("togFlow").addEventListener("change", function () { if (IV3D.setFlow) IV3D.setFlow(this.checked); });

    // ---- ดึงค่าจริง (เขื่อน/ฝน) เหมือนหน้า 3D ----
    var bLive = $("btnLive"), liveStatus = $("liveStatus");
    if (bLive) bLive.addEventListener("click", function () {
      bLive.disabled = true; bLive.innerHTML = '<i class="ti ti-loader"></i> Fetching…';
      Promise.resolve(window.YalaLive ? YalaLive.fetchLive() : { data: null }).then(function (rep) {
        var damRel = rep && rep.data ? rep.data.released : null, rain = rep && rep.data ? rep.data.rainfall : null;   // เขื่อนระบายจริง (m³/s) — ข้อมูลประกอบ
        if (rain != null) $("sRain").value = Math.min(500, Math.max(0, Math.round(rain)));
        stopPlay(); applyLevel();
        liveStatus.innerHTML = (damRel != null || rain != null)
          ? 'Live · rain ' + (rain != null ? rain.toFixed(1) + ' mm/hr' : '–') + ' · Bang Lang Dam release ' + (damRel != null ? damRel.toFixed(0) + ' m³/s' : '–') + ' → set the river level, then press "Simulate flood"'
          : 'Could not get live data — set the sliders by hand';
      }).catch(function () { liveStatus.textContent = 'Could not get live data — set the sliders by hand'; })
        .then(function () { bLive.disabled = false; bLive.innerHTML = '<i class="ti ti-rss"></i> Use today\'s live rainfall'; });
    });

    // ดึงระดับน้ำที่ "จำลองไว้ในหน้าจำลองน้ำท่วม" (yalaSim) มาตั้งเป็นค่าเริ่มต้น
    (function restoreFromSim() {
      var s = null; try { s = JSON.parse(localStorage.getItem("yalaSim") || "null"); } catch (e) {}
      if (!s) return;
      if (s.rain != null) { $("sRain").value = s.rain; $("vRain").textContent = s.rain; }
      if (s.river != null) { var rv = Math.min(19, Math.max(15, +s.river)); $("sRiver").value = rv; $("vRiver").textContent = rv.toFixed(2); var vf = $("vRiverFlow"); if (vf && IVCompare.flowOf) vf.textContent = '≈ ' + Math.round(IVCompare.flowOf(rv)); }
      var note = $("simNote"); if (note) note.style.display = "flex";
    })();
    fillSlider($("sRain")); fillSlider($("sRiver"));
    // start dry, then let the chosen flood rise by itself — the level readout then matches the sliders,
    // and measures ticked from here on are measured against that flood
    IVCompare.setStage(IVCompare.stageRange().min);
    updateLevelReadout();
    setTimeout(playFlood, 600);
    // มุมมองเริ่มต้นตาม ?v= (มาจากปุ่มหน้าต่างบนแถบนำทาง) — ค่าเริ่มต้น 3D
    var v0 = (new URLSearchParams(location.search).get("v") === "2d") ? "2d" : "3d";
    if (v0 === "3d") switchView("3d");
    else { $("vw2d").classList.add("active"); $("vw3d").classList.remove("active"); syncNav("2d"); }
  }

  // มุมมอง 2D/3D เลือกบนแผนที่ → จำไว้ใน yalaView + อัปเดตลิงก์หน้าต่างให้เปิดมุมมองเดิม
  function syncNav(v) {
    try { localStorage.setItem("yalaView", v); } catch (e) {}
    var nf = document.getElementById("navFlood"); if (nf) nf.href = (v === "2d" ? "dashboard.html" : "index.html");
    var ni = document.getElementById("navIv"); if (ni) ni.href = "interventions.html?v=" + v;
  }

  // นำสถานะ toggle (checkbox ที่ติ๊กไว้) ไปใช้กับเลเยอร์ 3D — กันกรณีติ๊กใน 2D ก่อน 3D จะ mount
  function sync3DLayers() {
    var boxes = document.querySelectorAll("#structToggles input[type=checkbox]");
    Array.prototype.forEach.call(boxes, function (cb) {
      if (!cb.checked) return;
      var kind = cb.dataset.kind;
      if (kind === "canal") { if (IV3D.toggleCanal) IV3D.toggleCanal(true); }
      else if (kind && IV3D.toggleKind) { IV3D.toggleKind(kind, true); }
    });
  }

  // ================= สลับมุมมอง 2D/3D =================
  var fellBack3d = false;
  function switchView(v) {
    if (v === view) return; view = v;
    $("vw2d").classList.toggle("active", v === "2d");
    $("vw3d").classList.toggle("active", v === "3d");
    syncNav(v);
    var d3 = $("map3d"), m2 = $("map");
    if (v === "3d") {
      d3.style.display = "block";
      if (m2) m2.style.visibility = "hidden";       // กัน Leaflet โผล่ทะลุ canvas 3D
      if (!mount3dFn) { mount3dFn = true; IV3D.mount(d3, meta, on3dUnavailable, sync3DLayers); }
      else { IV3D.show && IV3D.show(); sync3DLayers(); }
    } else {
      d3.style.display = "none";
      if (m2) m2.style.visibility = "visible";
      IV3D.hide && IV3D.hide();
      draw2D();
    }
  }
  // ถ้า 3D เรนเดอร์ไม่ได้ (ไม่มี WebGL2) → กลับมา 2D อัตโนมัติ
  function on3dUnavailable() {
    if (fellBack3d) return; fellBack3d = true;
    if (view === "3d") switchView("2d");
    var ls = $("liveStatus"); if (ls) { /* no-op */ }
    var b = $("vw3d"); if (b) b.title = "The 3D view needs WebGL2, which this browser lacks — showing 2D";
  }

  // filled track for the .sim-slider look (same as the flood pages)
  function fillSlider(s) {
    if (!s) return;
    var p = ((+s.value - +s.min) / (+s.max - +s.min) * 100).toFixed(1);
    s.style.backgroundImage = "linear-gradient(to right, #0284c7 " + p + "%, #e2e8f0 " + p + "%)";
  }

  return { mount: mount, redraw2D: draw2D, getView: function () { return view; },
    flyTo: function (lng, lat) { if (view === "3d" && IV3D.flyTo) IV3D.flyTo(lng, lat); else if (lmap) lmap.flyTo([lat, lng], 15.5, { animate: true }); } };
})();

// IV3D ถูกนิยามใน intervention_3d.js (Stage 3) — กันพังถ้ายังไม่โหลด
window.IV3D = window.IV3D || { mount: function (el, _meta, onFail) { if (onFail) setTimeout(onFail, 50); }, onUpdate: function () {}, setFlow: function () {}, flyTo: function () {}, show: function () {}, hide: function () {}, toggleCanal: function () {}, toggleKind: function () {} };
