(function () {
  "use strict";

  var MIN_YEAR = 1900, MAX_YEAR = 2026;
  var metric = "seats";
  var year = MIN_YEAR;
  var playing = false;
  var timer = null;
  var TT = [];           // theaters on the timeline (have an opening year)
  var ALL = [];          // every placeable theater (for search)
  var pts = [];          // drawn screen positions for hit-testing
  var map, glow, ctx, canvas, dpr = 1;
  var TOK = (function () {
    var cs = getComputedStyle(document.documentElement);
    function g(n, d) { return (cs.getPropertyValue(n) || "").trim() || d; }
    return { sun: g("--sun", "#ffd23f"), fg: g("--fg", "#f2f3ef"), fg2: g("--fg2", "#a2a8a1"), line: g("--line", "#3a3f3a") };
  })();
  function hexA(h, a) { var n = parseInt(h.slice(1), 16); return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")"; }
  var trendCanvas, trendCtx, series = null, tdpr = 1;

  var el = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return (n || 0).toLocaleString("en-US"); };

  var LINKS = { films: {}, sets: {} };   // from nyc-on-screen/scripts/build_links.py
  var SCREEN_URL = "https://joshgreenman1973.github.io/nyc-on-screen/";

  Promise.all([
    fetch("data/theaters.json").then(function (r) { return r.json(); }),
    fetch("data/links.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
  ]).then(function (res) { if (res[1]) LINKS = res[1]; init(res[0]); });

  function screenLink(title) {
    return '<a href="' + SCREEN_URL + "#q=" + encodeURIComponent(title) + '" target="_blank" rel="noopener">' + escapeHtml(title) + "</a>";
  }

  function init(payload) {
    var theaters = payload.theaters || [];
    ALL = theaters;
    TT = theaters.filter(function (t) { return t.timeline; });

    MIN_YEAR = TT.reduce(function (m, t) { return Math.min(m, t.opened); }, 9999);
    year = MIN_YEAR;
    var scrub = el("scrub");
    scrub.min = MIN_YEAR; scrub.max = MAX_YEAR; scrub.value = MIN_YEAR;

    setupMap();
    setupTrend();
    buildRails();
    wireControls(payload);
    setupSearch();
    render(MIN_YEAR);
    readHash();
  }

  // #year=1977 sets the timeline; #t=306 opens a theater (links from the sibling maps)
  function readHash() {
    var h = {};
    location.hash.slice(1).split("&").forEach(function (kv) {
      var i = kv.indexOf("="); if (i > 0) h[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
    });
    var y = parseInt(h.year, 10);
    if (y >= MIN_YEAR && y <= MAX_YEAR) { stop(); render(y); }
    if (h.t) {
      var t = ALL.filter(function (x) { return x.id === h.t; })[0];
      if (t) { if (!(y >= MIN_YEAR)) pickSearch(t); else flyTo(t); }
    }
  }

  function setupMap() {
    map = L.map("map", {
      zoomControl: false, minZoom: 10, maxZoom: 17, zoomSnap: 0.25,
      attributionControl: false
    }).setView([40.715, -73.94], 11);
    L.control.zoom({ position: "bottomright" }).addTo(map);

    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png?key=cb1_2r82_1_ae4e70b6166057bc41b89638", {
      subdomains: "abcd", maxZoom: 19
    }).addTo(map);

    var box = document.querySelector(".mapbox");
    canvas = document.createElement("canvas");
    canvas.className = "glow-canvas";
    box.appendChild(canvas);
    ctx = canvas.getContext("2d");
    sizeCanvas();

    map.on("move zoom moveend zoomend resize viewreset zoomanim", function () { redraw(); });
    map.on("mousemove", onHover);
    map.on("click", onClick);
    window.addEventListener("resize", function () { sizeCanvas(); redraw(); });
  }

  function sizeCanvas() {
    var box = document.querySelector(".mapbox");
    dpr = window.devicePixelRatio || 1;
    canvas.width = box.clientWidth * dpr;
    canvas.height = box.clientHeight * dpr;
    canvas.style.width = box.clientWidth + "px";
    canvas.style.height = box.clientHeight + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function radiusFor(t, zoom) {
    var norm, val;
    if (metric === "screens") { val = t.screens || 1; norm = Math.sqrt(val / 20); }
    else { val = t.seats || 300; norm = Math.sqrt(val / 6000); }
    if (norm > 1.25) norm = 1.25;
    var base = 3 + norm * 15;
    var zs = 1 + (zoom - 11) * 0.42;
    zs = Math.max(0.55, Math.min(3.2, zs));
    return base * zs;
  }

  function redraw() {
    if (!ctx) return;
    var w = canvas.width / dpr, h = canvas.height / dpr;
    ctx.clearRect(0, 0, w, h);
    var zoom = map.getZoom();
    pts = [];
    var embers = [], lights = [];
    for (var i = 0; i < TT.length; i++) {
      var t = TT[i];
      if (t.opened > year) continue;
      var dead = t.gone != null && t.gone <= year;
      var p = map.latLngToContainerPoint([t.lat, t.lng]);
      if (p.x < -40 || p.y < -40 || p.x > w + 40 || p.y > h + 40) continue;
      var r = radiusFor(t, zoom);
      pts.push({ t: t, x: p.x, y: p.y, r: Math.max(r, 6), dead: dead });
      if (dead) embers.push({ x: p.x, y: p.y, r: r }); else lights.push({ x: p.x, y: p.y, r: r });
    }
    // closed theaters: thin grey rings where a theater stood
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = TOK.fg2; ctx.globalAlpha = 0.45; ctx.lineWidth = 1;
    for (var e = 0; e < embers.length; e++) {
      var em = embers[e], er = Math.max(1.8, em.r * 0.22);
      ctx.beginPath(); ctx.arc(em.x, em.y, er, 0, 6.2832); ctx.stroke();
    }
    // theaters showing films: solid sun dots, screen-blended where they overlap
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = TOK.sun; ctx.globalAlpha = 0.6;
    for (var l = 0; l < lights.length; l++) {
      var li = lights[l], lr = Math.max(2, li.r * 0.34);
      ctx.beginPath(); ctx.arc(li.x, li.y, lr, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  function setupTrend() {
    trendCanvas = el("trendCanvas");
    trendCtx = trendCanvas.getContext("2d");
    rebuildSeries();
    sizeTrend();
    window.addEventListener("resize", function () { sizeTrend(); drawChart(year); });
  }

  function rebuildSeries() {
    var years = [], vals = [], max = 0;
    for (var y = MIN_YEAR; y <= MAX_YEAR; y++) {
      var s = 0;
      for (var i = 0; i < TT.length; i++) {
        var t = TT[i];
        if (t.opened <= y && (t.gone == null || t.gone > y)) s += metricVal(t);
      }
      years.push(y); vals.push(s); if (s > max) max = s;
    }
    series = { years: years, vals: vals, max: max || 1 };
    el("trendPeak").textContent = "peak " + fmt(max);
    el("trendLabel").textContent = (metric === "screens" ? "Screens" : "Seats") + " in theaters showing films";
  }

  function sizeTrend() {
    tdpr = window.devicePixelRatio || 1;
    var w = trendCanvas.clientWidth, h = trendCanvas.clientHeight;
    trendCanvas.width = w * tdpr; trendCanvas.height = h * tdpr;
    trendCtx.setTransform(tdpr, 0, 0, tdpr, 0, 0);
  }

  function drawChart(y) {
    if (!series || !trendCtx) return;
    var w = trendCanvas.width / tdpr, h = trendCanvas.height / tdpr;
    trendCtx.clearRect(0, 0, w, h);
    var padL = 6, padR = 8, padT = 8, padB = 15, plotW = w - padL - padR, plotH = h - padT - padB;
    var n = series.years.length;
    function X(i) { return padL + (i / (n - 1)) * plotW; }
    function Y(v) { return padT + plotH - (v / series.max) * plotH; }
    trendCtx.strokeStyle = TOK.line; trendCtx.lineWidth = 1;
    trendCtx.beginPath(); trendCtx.moveTo(padL, padT + plotH); trendCtx.lineTo(padL + plotW, padT + plotH); trendCtx.stroke();
    var cur = Math.max(0, Math.min(n - 1, y - MIN_YEAR)), i, x, yv;
    trendCtx.beginPath(); trendCtx.moveTo(X(0), padT + plotH);
    for (i = 0; i <= cur; i++) trendCtx.lineTo(X(i), Y(series.vals[i]));
    trendCtx.lineTo(X(cur), padT + plotH); trendCtx.closePath();
    trendCtx.fillStyle = hexA(TOK.sun, 0.12); trendCtx.fill();
    trendCtx.beginPath();
    for (i = 0; i <= cur; i++) { x = X(i); yv = Y(series.vals[i]); if (i === 0) trendCtx.moveTo(x, yv); else trendCtx.lineTo(x, yv); }
    trendCtx.strokeStyle = TOK.sun; trendCtx.lineWidth = 2; trendCtx.lineJoin = "round"; trendCtx.lineCap = "round"; trendCtx.stroke();
    trendCtx.beginPath(); trendCtx.arc(X(cur), Y(series.vals[cur]), 3, 0, 6.2832); trendCtx.fillStyle = TOK.fg; trendCtx.fill();
    trendCtx.fillStyle = TOK.fg2; trendCtx.font = "11px 'Helvetica Neue', Helvetica, Arial, sans-serif";
    [1905, 1940, 1980, 2026].forEach(function (yr) {
      if (yr < MIN_YEAR || yr > MAX_YEAR) return;
      var tx = X(yr - MIN_YEAR) - 11;
      if (yr === MIN_YEAR || yr === 1905) tx = padL;
      if (yr === 2026) tx = padL + plotW - 26;
      trendCtx.fillText(yr, tx, h - 3);
    });
  }

  function buildRails() {
    var live = TT.slice().sort(function (a, b) { return a.opened - b.opened || a.name.localeCompare(b.name); });
    var dead = TT.filter(function (t) { return t.gone != null; })
      .sort(function (a, b) { return a.gone - b.gone || a.name.localeCompare(b.name); });

    var lr = el("liveRail"), dr = el("deadRail");
    var lf = document.createDocumentFragment(), df = document.createDocumentFragment();
    live.forEach(function (t) {
      var d = railItem(t, t.opened);
      t._liveNode = d; d.style.display = "none"; lf.appendChild(d);
    });
    dead.forEach(function (t) {
      var d = railItem(t, t.gone);
      t._deadNode = d; d.style.display = "none"; df.appendChild(d);
    });
    lr.appendChild(lf); dr.appendChild(df);
  }

  function railItem(t, yr) {
    var d = document.createElement("div");
    d.className = "ritem";
    d.innerHTML = '<span class="ry">' + yr + "</span>" + escapeHtml(t.name);
    d.title = t.name + (t.seats ? " · " + fmt(t.seats) + " seats" : "");
    d.addEventListener("click", function () { flyTo(t); });
    return d;
  }

  function render(y) {
    year = y;
    el("yrOut").textContent = y;
    el("scrub").value = y;

    var liveCount = 0, deadCount = 0, sum = 0;
    for (var i = 0; i < TT.length; i++) {
      var t = TT[i];
      var appeared = t.opened <= y;
      var dead = t.gone != null && t.gone <= y;
      var alive = appeared && !dead;
      if (alive) { liveCount++; sum += metricVal(t); }
      if (dead) deadCount++;

      var liveShow = alive;
      if (t._liveNode && t._liveShown !== liveShow) {
        t._liveNode.style.display = liveShow ? "" : "none"; t._liveShown = liveShow;
      }
      if (t._deadNode && t._deadShown !== dead) {
        t._deadNode.style.display = dead ? "" : "none"; t._deadShown = dead;
      }
    }
    el("liveCount").textContent = fmt(liveCount);
    el("deadCount").textContent = fmt(deadCount);
    el("metricOut").textContent = fmt(sum);
    var films = LINKS.films[String(y)] || [];
    el("filmsOut").innerHTML = films.length
      ? '<span class="of-lbl">Shot in New York City and released in ' + y + "</span>" +
        films.slice(0, 4).map(function (f) { return screenLink(f.t); }).join(", ") +
        (films.length > 4 ? " and " + (films.length - 4) + " more" : "")
      : "";
    redraw();
    drawChart(y);
    if (playing) {
      var ds = el("deadRail"); ds.scrollTop = ds.scrollHeight;
    }
  }

  function metricVal(t) {
    if (metric === "screens") return t.screens || 0;
    return t.seats || 0;
  }

  function wireControls(payload) {
    el("play").addEventListener("click", togglePlay);
    el("scrub").addEventListener("input", function () {
      stop(); render(parseInt(this.value, 10));
    });
    el("metricSeg").addEventListener("click", function (ev) {
      var b = ev.target.closest("button"); if (!b) return;
      metric = b.getAttribute("data-m");
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.classList.remove("on"); });
      b.classList.add("on");
      el("metricLbl").textContent = metric === "screens" ? "screens in theaters showing films" : "seats in theaters showing films";
      rebuildSeries();
      render(year);
    });
    el("aiBtn").addEventListener("click", function () { el("aiPop").classList.toggle("open"); });
    el("detailX").addEventListener("click", function () { el("detail").classList.remove("open"); });

    var st = payload.stats || {};
    (function () {
      function lit(y) { var n = 0; for (var i = 0; i < TT.length; i++) { var t = TT[i]; if (t.opened <= y && !(t.gone != null && t.gone <= y)) n++; } return n; }
      var peakY = MIN_YEAR, peak = 0;
      for (var y = MIN_YEAR; y <= MAX_YEAR; y++) { var n = lit(y); if (n > peak) { peak = n; peakY = y; } }
      el("finding").textContent = "In " + peakY + ", " + fmt(peak) + " movie theaters were showing films in New York City. In " +
        MAX_YEAR + ", " + fmt(lit(MAX_YEAR)) + " are.";
    })();
    if (st.undated) {
      el("footnote").innerHTML += " &middot; " + fmt(st.undated) +
        " theaters have no reliable opening year and are omitted from the animation.";
    }
    if (payload.generated_provisional) {
      el("footnote").innerHTML = "<b>Provisional preview.</b> Years have not been added yet. " + el("footnote").innerHTML;
    }
  }

  function filmBurst() {}


  function togglePlay() {
    if (playing) { stop(); return; }
    if (year >= MAX_YEAR) { year = MIN_YEAR; render(MIN_YEAR); }
    playing = true; el("play").innerHTML = "&#10073;&#10073;";
    filmBurst(1100);
    step();
  }
  function stop() {
    playing = false; el("play").innerHTML = "&#9654;";
    if (timer) { clearTimeout(timer); timer = null; }
  }
  function step() {
    if (!playing) return;
    render(year + 1);
    if (year >= MAX_YEAR) { stop(); filmBurst(1400); return; }
    var sp = parseInt(el("speed").value, 10);
    var ms = 280 - sp * 24;
    timer = setTimeout(step, ms);
  }

  function nearest(cp) {
    // When several theaters share a spot (an active cinema in a former theater's
    // building), prefer the living one the user is actually looking at.
    var bestLive = null, bdLive = 1e9, bestDead = null, bdDead = 1e9;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var d = (p.x - cp.x) * (p.x - cp.x) + (p.y - cp.y) * (p.y - cp.y);
      var rr = Math.max(14, p.r); rr = rr * rr;
      if (d >= rr) continue;
      if (p.dead) { if (d < bdDead) { bdDead = d; bestDead = p; } }
      else { if (d < bdLive) { bdLive = d; bestLive = p; } }
    }
    return bestLive || bestDead;
  }

  function onHover(e) {
    var hit = nearest(e.containerPoint);
    var tip = el("tip");
    if (!hit) { tip.style.display = "none"; canvas.style.cursor = ""; return; }
    var t = hit.t;
    var span = t.opened + (t.gone ? "&ndash;" + t.gone : t.open_now ? "&ndash;now" : "");
    tip.innerHTML = "<b>" + escapeHtml(t.name) + "</b> &middot; " + span +
      (t.seats ? " &middot; " + fmt(t.seats) + " seats" : "");
    tip.style.left = hit.x + "px"; tip.style.top = hit.y + "px"; tip.style.display = "block";
  }

  function onClick(e) {
    var hit = nearest(e.containerPoint);
    if (!hit) { el("detail").classList.remove("open"); return; }
    showDetail(hit.t);
  }

  function showDetail(t) {
    el("detailName").textContent = t.name;
    var life = t.opened + (t.gone ? " to " + t.gone : t.open_now ? " to now" : ", closing year unknown");
    var bits = [];
    bits.push(boroughName(t.borough) + " &middot; " + life);
    if (t.predates_movie_era && t.building_opened) {
      bits.push("<span class='early'>Building opened " + t.building_opened +
        ", before the movie-theater era; shown from " + t.opened + ".</span>");
    }
    var sc = [];
    if (t.seats) sc.push(fmt(t.seats) + " seats");
    if (t.screens) sc.push(t.screens + (t.screens === 1 ? " screen" : " screens"));
    if (sc.length) bits.push(sc.join(" &middot; "));
    bits.push("Status: " + t.status + (t.confidence ? " &middot; year confidence: " + t.confidence : ""));
    if (t.address) bits.push(escapeHtml(t.address));
    bits.push('<a href="' + t.url + '" target="_blank" rel="noopener">Cinema Treasures &nearr;</a>');
    (LINKS.sets[t.id] || []).forEach(function (f) {
      bits.push('<div class="onscreen">' + screenLink(f.t) + " (" + f.year + ") filmed here. " + escapeHtml(f.scene) + "</div>");
    });
    el("detailMeta").innerHTML = bits.join("<br>");
    el("detail").classList.add("open");
  }

  function setupSearch() {
    var input = el("searchInput"), box = el("searchResults");
    if (!input) return;
    function show(hits) {
      if (!hits.length) {
        box.innerHTML = '<div class="sr-empty">No theater found</div>';
        box.classList.add("open"); return;
      }
      box.innerHTML = "";
      hits.forEach(function (t) {
        var meta = t.open_now
          ? '<span class="sr-meta sr-active">active</span>'
          : t.gone ? '<span class="sr-meta sr-dead">closed ' + t.gone + "</span>"
          : '<span class="sr-meta sr-dead">date unknown</span>';
        var yrs = t.opened ? (t.opened + (t.gone ? "&ndash;" + t.gone : t.open_now ? "&ndash;now" : "")) : "";
        var d = document.createElement("div");
        d.className = "sr-item";
        d.innerHTML = '<span class="sr-name">' + escapeHtml(t.name) +
          (yrs ? ' <span class="sr-yrs">' + yrs + "</span>" : "") + "</span>" + meta;
        d.addEventListener("mousedown", function (e) { e.preventDefault(); pickSearch(t); });
        box.appendChild(d);
      });
      box.classList.add("open");
    }
    input.addEventListener("input", function () {
      var q = this.value.trim().toLowerCase();
      if (q.length < 2) { box.classList.remove("open"); box.innerHTML = ""; return; }
      var terms = q.split(/\s+/);
      var hits = ALL.filter(function (t) {
        var n = t.name.toLowerCase();
        return terms.every(function (w) { return n.indexOf(w) >= 0; });
      });
      hits.sort(function (a, b) {
        var aa = a.open_now ? 0 : 1, bb = b.open_now ? 0 : 1;
        if (aa !== bb) return aa - bb;
        return a.name.localeCompare(b.name);
      });
      show(hits.slice(0, 10));
    });
    input.addEventListener("focus", function () { if (box.innerHTML) box.classList.add("open"); });
    input.addEventListener("blur", function () { setTimeout(function () { box.classList.remove("open"); }, 150); });
  }

  function pickSearch(t) {
    el("searchResults").classList.remove("open");
    el("searchInput").value = t.name;
    if (t.timeline && t.opened != null) {
      var y = t.open_now ? MAX_YEAR : t.opened;
      stop(); year = y; el("scrub").value = y; render(y);
    }
    flyTo(t);
  }

  function flyTo(t) {
    map.flyTo([t.lat, t.lng], Math.max(map.getZoom(), 15), { duration: 0.7 });
    if (t.opened > year || (t.gone && t.gone < year)) { /* keep year as-is */ }
    showDetail(t);
  }

  function boroughName(b) {
    var m = { M: "Manhattan", B: "Brooklyn", X: "Bronx", Q: "Queens", S: "Staten Island" };
    return m[b] || b || "New York City";
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
})();
