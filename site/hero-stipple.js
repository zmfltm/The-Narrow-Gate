// Homepage stipple hero: renders hero-phone-900.jpg as screen-space stipple
// dots on a canvas, climbs the trail from the traveler to the gate, then
// settles with the headline above the summit. Palette comes from tokens.css.
(function () {
  "use strict";

  var hero = document.getElementById("hero");
  var canvas = hero && hero.querySelector(".hero-canvas");
  var ctx = canvas && canvas.getContext && canvas.getContext("2d");
  if (!ctx) {
    if (hero) hero.setAttribute("data-intro", "settled");
    return;
  }

  // Art direction for hero-phone-900.jpg, in its own pixel space (900 x 1950).
  var ART = {
    src: "/assets/hero-phone-900.jpg",
    w: 900,
    h: 1950,
    gateX: 480,
    gateTop: 988,
    gateBase: 1048,
    door: [469, 996, 491, 1047],
    figureBox: [418, 1692, 462, 1802],
    gateBox: [452, 975, 508, 1052],
    ridge: [
      [0, 1249], [100, 1187], [200, 1135], [300, 1096], [350, 1075], [400, 1060],
      [440, 1050], [480, 1047], [520, 1044], [560, 1041], [600, 1032], [650, 1012],
      [700, 985], [750, 957], [800, 934], [850, 914], [899, 891]
    ],
    trail: [
      [440, 1752], [450, 1600], [468, 1540], [470, 1500], [440, 1460], [390, 1420],
      [350, 1380], [325, 1330], [335, 1300], [380, 1270], [450, 1240], [520, 1210],
      [565, 1180], [580, 1150], [565, 1125], [530, 1100], [495, 1070], [480, 1048]
    ],
    trailBelow: [[436, 1850], [432, 1950]]
  };
  var RES = 0.5; // tone map is sampled at half the art resolution
  var MW = Math.round(ART.w * RES);
  var MH = Math.round(ART.h * RES);
  var SLOPE_EXT = 0.62; // ridge fall-off per px beyond the painted edge
  var BAND = 240; // mirrored texture band used past the painted edges

  // Timeline (ms)
  var T_CLIMB = 450, D_CLIMB = 1650;
  var T_PULL = 1900, D_PULL = 1000;
  var T_REVEAL = 2350;
  var T_END = 3300;

  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  var tone = null; // Uint8Array MW*MH, 0 = sky
  var warm = null; // Uint8Array MW*MH, path light mask
  var ridgeS = new Float32Array(MW); // painted silhouette per tone-map column (art px)
  var trailPts = null, trailLen = null;
  var figurePts = []; // traveler silhouette samples (art px)

  var W = 0, H = 0, dpr = 1;
  var N = 0, P = null; // particle arrays
  var detail = null; // world-space gate particles
  var bins = [], binCount = null, binStart = null, order = null;
  var layout = null;
  var colors = null;

  var elapsed = reduced ? T_END : 0;
  var last = 0;
  var stage = "loading";
  var running = false, inView = true, rafId = 0, drewFirst = false;
  var parX = 0, parY = 0, parTX = 0, parTY = 0;

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function tri(d, b) { d = d % (2 * b); return d > b ? 2 * b - d : d; }

  function setStage(next) {
    if (stage === next) return;
    stage = next;
    hero.setAttribute("data-intro", next);
  }

  // ---------- Palette from tokens.css ----------
  function readColors() {
    var cs = getComputedStyle(document.documentElement);
    var probe = document.createElement("canvas");
    probe.width = probe.height = 1;
    var pc = probe.getContext("2d", { willReadFrequently: true });
    function tok(name) {
      var v = cs.getPropertyValue(name).trim();
      pc.clearRect(0, 0, 1, 1);
      pc.fillStyle = v;
      pc.fillRect(0, 0, 1, 1);
      var d = pc.getImageData(0, 0, 1, 1).data;
      return { css: v, r: d[0], g: d[1], b: d[2] };
    }
    return {
      sky: tok("--hero-stipple-sky"),
      shadow: tok("--hero-stipple-shadow"),
      mid: tok("--hero-stipple-mid"),
      stone: tok("--hero-stipple-stone"),
      gold: tok("--hero-stipple-gold"),
      cream: tok("--hero-stipple-cream"),
      glow: cs.getPropertyValue("--hero-gate-glow").trim(),
      glowSoft: cs.getPropertyValue("--hero-gate-glow-soft").trim(),
      glowFade: cs.getPropertyValue("--hero-gate-glow-fade").trim()
    };
  }

  function mix(a, b, t) {
    var r = Math.round(lerp(a.r, b.r, t)), g = Math.round(lerp(a.g, b.g, t)), bl = Math.round(lerp(a.b, b.b, t));
    return "#" + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1);
  }

  // Bins: [color, size in CSS px]. Index order matters for classify().
  function buildBins() {
    var c = colors;
    var defs = [
      [c.sky.css, 1.1],                 // 0 sky micro-grain
      [c.shadow.css, 1.7],              // 1 deep umber
      [mix(c.shadow, c.mid, 0.5), 1.9], // 2
      [c.mid.css, 2.0],                 // 3 stone
      [mix(c.mid, c.stone, 0.55), 2.1], // 4
      [c.stone.css, 2.2],               // 5 light stone
      [mix(c.mid, c.gold, 0.6), 2.1],   // 6 warm path edge
      [c.gold.css, 2.3],                // 7 sunlit path gold
      [mix(c.gold, c.cream, 0.55), 2.4], // 8
      [c.cream.css, 2.4],               // 9 cream highlight
      [c.cream.css, 2.8]                // 10 gate light
    ];
    bins = defs.map(function (d) { return { color: d[0], size: d[1] }; });
    binCount = new Int32Array(bins.length);
    binStart = new Int32Array(bins.length);
  }

  function classify(t, w) {
    if (t < 0.36) return t < 0.2 ? 1 : 2;
    if (w > 0.35) {
      if (t < 0.52) return 6;
      if (t < 0.8) return 7;
      return t < 0.93 ? 8 : 9;
    }
    if (t < 0.5) return 3;
    if (t < 0.64) return 4;
    if (t < 0.8) return 5;
    if (t < 0.95) return 9;
    return 10;
  }

  // ---------- Trail spline ----------
  function catmull(pts, steps) {
    var out = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      for (var s = 0; s < steps; s++) {
        var t = s / steps, t2 = t * t, t3 = t2 * t;
        out.push([
          0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
          0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
        ]);
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function buildTrail() {
    trailPts = catmull(ART.trail, 12);
    trailLen = new Float32Array(trailPts.length);
    for (var i = 1; i < trailPts.length; i++) {
      var dx = trailPts[i][0] - trailPts[i - 1][0], dy = trailPts[i][1] - trailPts[i - 1][1];
      trailLen[i] = trailLen[i - 1] + Math.sqrt(dx * dx + dy * dy);
    }
  }

  function trailAt(u) {
    var target = u * trailLen[trailLen.length - 1];
    var lo = 0, hi = trailLen.length - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (trailLen[mid] < target) lo = mid; else hi = mid;
    }
    var seg = trailLen[hi] - trailLen[lo] || 1;
    var f = (target - trailLen[lo]) / seg;
    return [lerp(trailPts[lo][0], trailPts[hi][0], f), lerp(trailPts[lo][1], trailPts[hi][1], f)];
  }

  // ---------- Tone map from the painting ----------
  function ridgeAt(x) {
    var r = ART.ridge;
    if (x <= r[0][0]) return r[0][1];
    for (var i = 1; i < r.length; i++) {
      if (x <= r[i][0]) {
        var f = (x - r[i - 1][0]) / (r[i][0] - r[i - 1][0]);
        return lerp(r[i - 1][1], r[i][1], f);
      }
    }
    return r[r.length - 1][1];
  }

  function buildToneMap(img) {
    var c = document.createElement("canvas");
    c.width = MW; c.height = MH;
    var g = c.getContext("2d", { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, MW, MH);
    var src = g.getImageData(0, 0, MW, MH).data;

    // Cheap wide blur: downsample 8x, upsample with smoothing.
    var sw = Math.ceil(MW / 8), sh = Math.ceil(MH / 8);
    var sc = document.createElement("canvas");
    sc.width = sw; sc.height = sh;
    sc.getContext("2d").drawImage(img, 0, 0, sw, sh);
    g.clearRect(0, 0, MW, MH);
    g.imageSmoothingEnabled = true;
    g.drawImage(sc, 0, 0, MW, MH);
    var blur = g.getImageData(0, 0, MW, MH).data;

    // Soft path mask: layered strokes along the trail.
    g.clearRect(0, 0, MW, MH);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = colors.cream.css;
    var path = catmull(ART.trailBelow.slice().reverse().concat(ART.trail), 10);
    var passes = [[30, 0.18], [20, 0.3], [12, 0.5], [7, 0.75]];
    for (var p = 0; p < passes.length; p++) {
      g.globalAlpha = passes[p][1];
      g.lineWidth = passes[p][0] * RES;
      g.beginPath();
      for (var k = 0; k < path.length; k++) {
        var px = path[k][0] * RES, py = path[k][1] * RES;
        if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
    var mask = g.getImageData(0, 0, MW, MH).data;

    tone = new Uint8Array(MW * MH);
    warm = new Uint8Array(MW * MH);
    var gb = ART.gateBox;
    for (var x = 0; x < MW; x++) ridgeS[x] = ridgeAt(x / RES);
    for (var y = 0; y < MH; y++) {
      var ay = y / RES;
      for (var x2 = 0; x2 < MW; x2++) {
        var i = y * MW + x2, j = i * 4;
        var ax = x2 / RES;
        var inGate = ax >= gb[0] && ax <= gb[2] && ay >= gb[1] && ay <= gb[3];
        if (ay < ridgeS[x2] - 2 && !inGate) continue; // sky
        var L = (src[j] + src[j + 1] + src[j + 2]) / 3;
        var B = (blur[j] + blur[j + 1] + blur[j + 2]) / 3;
        // Mix a global ramp with one normalised to the local average so the
        // darker foot of the slope still reads as rock texture.
        var global = Math.pow(clamp01((L - 4) / 30), 0.8);
        var local = clamp01((L - 3) / (B * 1.5 + 7));
        var base = global * 0.45 + local * 0.55;
        var det = (L - B) / (B + 8);
        var m = mask[j + 3] / 255;
        var t = base + det * 0.3;
        t += m * (0.1 + 0.6 * Math.max(0, det)) * clamp01(base / 0.3);
        if (inGate && L > 90) t = 1;
        t = clamp01(t);
        tone[i] = Math.max(2, Math.round(t * 255));
        warm[i] = Math.round(m * 255);
        var fb = ART.figureBox;
        if (ax >= fb[0] && ax <= fb[2] && ay >= fb[1] && ay <= fb[3] && L < 11 && L < B * 0.7) {
          figurePts.push(ax, ay);
        }
      }
    }
  }

  // World (art px, extended past the painting) -> tone map index, or -1 for sky.
  function sampleIndex(wx, wy) {
    var u, T, gx = ART.gateX;
    if (wx < 0) {
      T = ridgeS[0] + SLOPE_EXT * -wx;
      u = tri(-wx, BAND);
    } else if (wx <= gx) {
      u = wx;
      T = ridgeS[(wx * RES) | 0];
    } else {
      var m = 2 * gx - wx;
      T = m >= 0 ? ridgeS[(m * RES) | 0] : ridgeS[0] + SLOPE_EXT * -m;
      u = wx < ART.w - 1 ? wx : ART.w - 1 - tri(wx - ART.w + 1, BAND);
    }
    var ux = (u * RES) | 0;
    if (ux >= MW) ux = MW - 1;
    var v = wy - T + ridgeS[ux];
    var vy = (v * RES) | 0;
    if (vy < 0) return -1;
    if (vy >= MH) { vy = 2 * (MH - 1) - vy; if (vy < 0) vy = 0; }
    return vy * MW + ux;
  }

  // ---------- Layout & particles ----------
  function measure() {
    var r = hero.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    var phone = W < 700;
    var sF = phone ? W * 0.0018 : Math.max(0.85, Math.min(1.7, H * 0.00137));
    var gateH = (ART.gateBase - ART.gateTop) * sF;
    var block = hero.querySelector(".hero-block");
    var blockBottom = 0;
    if (block) {
      var br = block.getBoundingClientRect();
      blockBottom = br.bottom - r.top;
    }
    var need = blockBottom + Math.max(32, H * 0.05) + gateH;
    var ayF = Math.min(H - 24, Math.max(H * (phone ? 0.62 : 0.7), need));
    layout = {
      s0: sF * (phone ? 1.75 : 1.55),
      s1: sF * (phone ? 1.4 : 1.35),
      sF: sF,
      ayClimb: H * 0.56,
      ayF: ayF
    };

    var density = phone ? 40 : 66;
    N = Math.round(Math.min(phone ? 10000 : 22000, Math.max(phone ? 7000 : 9000, (W * H) / density)));
    var cell = Math.sqrt((W * H) / N);
    var cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
    N = cols * rows;
    P = {
      x: new Float32Array(N), y: new Float32Array(N), thr: new Float32Array(N),
      ph: new Float32Array(N), dx: new Float32Array(N), dy: new Float32Array(N),
      delay: new Float32Array(N), alt: new Uint8Array(N)
    };
    var cx = W / 2, cy = layout.ayClimb;
    var far = Math.sqrt(Math.max(cx, W - cx) * Math.max(cx, W - cx) + Math.max(cy, H - cy) * Math.max(cy, H - cy));
    var n = 0;
    for (var j = 0; j < rows; j++) {
      for (var i = 0; i < cols; i++) {
        var x = (i + Math.random()) * cell, y = (j + Math.random()) * cell;
        P.x[n] = x; P.y[n] = y;
        P.thr[n] = Math.random();
        P.ph[n] = Math.random() * Math.PI * 2;
        var a = Math.random() * Math.PI * 2, rad = 24 + Math.random() * 120;
        P.dx[n] = Math.cos(a) * rad; P.dy[n] = Math.sin(a) * rad - 30;
        var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / far;
        P.delay[n] = Math.pow(d, 0.85) * 820 + Math.random() * 150;
        P.alt[n] = Math.random() < 0.5 ? 1 : 0;
        n++;
      }
    }
    order = new Float32Array(N * 2 + 4000);

    // World-space detail around the gate: a dense lit doorway and a sparse halo.
    var dCount = phone ? 160 : 260, hCount = phone ? 90 : 150;
    var fCount = figurePts.length ? (phone ? 120 : 200) : 0;
    var total = dCount + hCount + fCount;
    detail = { x: new Float32Array(total), y: new Float32Array(total), bin: new Uint8Array(total), thr: new Float32Array(total) };
    var dr = ART.door;
    for (var k = 0; k < dCount; k++) {
      detail.x[k] = lerp(dr[0], dr[2], Math.random());
      detail.y[k] = lerp(dr[1], dr[3], Math.random());
      detail.bin[k] = Math.random() < 0.3 ? 8 : 9;
      detail.thr[k] = Math.random();
    }
    var gcx = ART.gateX, gcy = (ART.gateTop + ART.gateBase) / 2;
    for (var h = dCount; h < dCount + hCount; h++) {
      var ang = Math.random() * Math.PI * 2, rr = 28 + 70 * Math.pow(Math.random(), 1.6);
      detail.x[h] = gcx + Math.cos(ang) * rr * 1.1;
      detail.y[h] = gcy + Math.sin(ang) * rr * 0.75;
      detail.bin[h] = rr < 55 ? 7 : 6;
      detail.thr[h] = Math.random();
    }
    // The traveler: a lit pilgrim drawn from the painted silhouette.
    for (var f = dCount + hCount; f < total; f++) {
      var pick = (Math.random() * (figurePts.length / 2)) | 0;
      detail.x[f] = figurePts[pick * 2] + Math.random() * 2;
      detail.y[f] = figurePts[pick * 2 + 1] + Math.random() * 2;
      detail.bin[f] = Math.random() < 0.2 ? 8 : 9;
      detail.thr[f] = Math.random();
    }
  }

  function camera(t) {
    var cu = easeInOut(clamp01((t - T_CLIMB) / D_CLIMB));
    var pu = easeInOut(clamp01((t - T_PULL) / D_PULL));
    var pt = trailAt(cu);
    var start = ART.trail[0];
    var fx = lerp(pt[0], lerp(start[0], ART.gateX, cu), 0.5);
    var fy = pt[1];
    var s = lerp(lerp(layout.s0, layout.s1, cu), layout.sF, pu);
    var ay = lerp(layout.ayClimb, layout.ayF, pu);
    // Pull-back targets the gate base so the summit lands under the headline.
    fx = lerp(fx, ART.gateX, pu);
    fy = lerp(fy, ART.gateBase, pu);
    return { fx: fx, fy: fy, s: s, ax: W / 2 + parX, ay: ay + parY };
  }

  // ---------- Draw ----------
  function draw(now) {
    var t = elapsed;
    var settled = t >= T_END;
    var cam = camera(t);
    var inv = 1 / cam.s;
    var shimmer = settled && !reduced;
    var ts = now * 0.001;
    var nb = bins.length;
    var dotScale = W < 700 ? 0.85 : 1;
    var i, b;

    binCount.fill(0);
    var tmpBin = draw.tmp && draw.tmp.length >= N ? draw.tmp : (draw.tmp = new Int8Array(N));
    var tmpX = draw.tx && draw.tx.length >= N ? draw.tx : (draw.tx = new Float32Array(N));
    var tmpY = draw.ty && draw.ty.length >= N ? draw.ty : (draw.ty = new Float32Array(N));

    for (i = 0; i < N; i++) {
      var x = P.x[i], y = P.y[i];
      var c = 1;
      if (t < 1500) {
        c = clamp01((t - P.delay[i]) / 420);
        if (c <= P.thr[i] * 0.35) { tmpBin[i] = -1; continue; }
        var e = 1 - easeOut(c);
        x += P.dx[i] * e; y += P.dy[i] * e;
      }
      var thr = P.thr[i];
      if (shimmer) {
        thr += 0.035 * Math.sin(ts * 0.9 + P.ph[i]);
        x += 0.45 * Math.sin(ts * 0.7 + P.ph[i] * 1.7);
        y += 0.45 * Math.cos(ts * 0.6 + P.ph[i] * 1.3);
      }
      var wx = cam.fx + (P.x[i] - cam.ax) * inv;
      var wy = cam.fy + (P.y[i] - cam.ay) * inv;
      var idx = sampleIndex(wx, wy);
      var tv = idx < 0 ? 0 : tone[idx];
      if (tv === 0) {
        if (thr < 0.04) b = 0; else { tmpBin[i] = -1; continue; }
      } else {
        var tn = tv / 255;
        if (Math.pow(tn, 1.12) <= thr) { tmpBin[i] = -1; continue; }
        b = classify(tn, warm[idx] / 255);
      }
      tmpBin[i] = b; tmpX[i] = x; tmpY[i] = y;
      binCount[b]++;
    }

    // World-space gate detail
    var dN = detail.x.length;
    var detailOn = t > 500;
    var figStart = dN - (figurePts.length ? (W < 700 ? 120 : 200) : 0);
    var figOn = clamp01((t - 60) / 360);
    var dBins = draw.db && draw.db.length >= dN ? draw.db : (draw.db = new Int8Array(dN));
    var dX = draw.dx && draw.dx.length >= dN ? draw.dx : (draw.dx = new Float32Array(dN));
    var dY = draw.dy && draw.dy.length >= dN ? draw.dy : (draw.dy = new Float32Array(dN));
    for (i = 0; i < dN; i++) {
      dBins[i] = -1;
      if (i >= figStart ? detail.thr[i] > figOn : !detailOn) continue;
      var sx = cam.ax + (detail.x[i] - cam.fx) * cam.s;
      var sy = cam.ay + (detail.y[i] - cam.fy) * cam.s;
      if (sx < -4 || sy < -4 || sx > W + 4 || sy > H + 4) continue;
      if (shimmer && i < figStart && detail.bin[i] < 8 && detail.thr[i] < 0.14 + 0.12 * Math.sin(ts * 1.1 + i)) continue;
      dBins[i] = detail.bin[i]; dX[i] = sx; dY[i] = sy;
      binCount[detail.bin[i]]++;
    }

    var acc = 0;
    for (b = 0; b < nb; b++) { binStart[b] = acc; acc += binCount[b]; }
    if (order.length < acc * 2) order = new Float32Array(acc * 2 + 2000);
    var fill = binStart.slice();
    for (i = 0; i < N; i++) {
      b = tmpBin[i];
      if (b < 0) continue;
      var o = fill[b]++ * 2;
      order[o] = tmpX[i]; order[o + 1] = tmpY[i];
    }
    for (i = 0; i < dN; i++) {
      b = dBins[i];
      if (b < 0) continue;
      var o2 = fill[b]++ * 2;
      order[o2] = dX[i]; order[o2 + 1] = dY[i];
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Gate glow (behind the stipples)
    var gx = (cam.ax + (ART.gateX - cam.fx) * cam.s) * dpr;
    var gy = (cam.ay + ((ART.gateTop + ART.gateBase) / 2 - cam.fy) * cam.s) * dpr;
    var gr = 170 * cam.s * dpr;
    if (gx > -gr && gx < canvas.width + gr && gy > -gr && gy < canvas.height + gr && colors.glow) {
      var grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
      grad.addColorStop(0, colors.glow);
      grad.addColorStop(0.28, colors.glowSoft);
      grad.addColorStop(1, colors.glowFade);
      ctx.globalAlpha = clamp01((t - 600) / 900);
      ctx.fillStyle = grad;
      ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
      ctx.globalAlpha = 1;
    }

    for (b = 0; b < nb; b++) {
      var cnt = binCount[b];
      if (!cnt) continue;
      var sz = Math.max(1, Math.round(bins[b].size * dotScale * dpr));
      var half = sz / 2;
      ctx.fillStyle = bins[b].color;
      ctx.beginPath();
      var startIdx = binStart[b] * 2, endIdx = startIdx + cnt * 2;
      for (var q = startIdx; q < endIdx; q += 2) {
        ctx.rect(Math.round(order[q] * dpr - half), Math.round(order[q + 1] * dpr - half), sz, sz);
      }
      ctx.fill();
    }

    if (!drewFirst) {
      drewFirst = true;
      hero.classList.add("is-stippled");
    }
  }

  // ---------- Loop & control ----------
  function tick(now) {
    rafId = 0;
    if (!running) return;
    var dt = last ? Math.min(now - last, 50) : 16;
    last = now;
    if (elapsed < T_END) {
      elapsed += dt;
      if (elapsed >= T_REVEAL && stage === "playing") setStage("reveal");
      if (elapsed >= T_END) setStage("settled");
    }
    parX += (parTX - parX) * 0.06;
    parY += (parTY - parY) * 0.06;
    draw(now);
    rafId = requestAnimationFrame(tick);
  }

  function start() {
    if (reduced || running || !inView || document.hidden || !tone) return;
    running = true;
    last = 0;
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  var skipEvents = ["pointerdown", "wheel", "touchstart", "keydown"];
  function settle() {
    skipEvents.forEach(function (ev) { window.removeEventListener(ev, settle); });
    elapsed = T_END;
    setStage("settled");
    if (tone) {
      if (reduced) draw(performance.now());
      else if (!running) start();
    }
  }

  function onPointerMove(e) {
    if (elapsed < T_END) return;
    parTX = (e.clientX / window.innerWidth - 0.5) * -10;
    parTY = (e.clientY / window.innerHeight - 0.5) * -6;
  }

  function rebuild() {
    measure();
    if (reduced || !running) draw(performance.now());
  }

  function init(img) {
    colors = readColors();
    buildBins();
    buildTrail();
    buildToneMap(img);
    measure();
    if (stage === "loading") setStage(reduced ? "settled" : "playing");
    if (reduced) {
      draw(performance.now());
    } else {
      draw(performance.now());
      start();
    }

    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(rebuild, 140);
    });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        inView = entries[0].isIntersecting;
        if (inView) start(); else stop();
      }).observe(hero);
    }
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) stop(); else start();
    });
    if (finePointer && !reduced) window.addEventListener("pointermove", onPointerMove, { passive: true });
  }

  if (reduced) {
    setStage("settled");
  } else {
    setStage("loading");
    skipEvents.forEach(function (ev) { window.addEventListener(ev, settle, { passive: true }); });
  }

  // Slow network: show the settled headline over the raster rather than wait.
  var loadTimer = setTimeout(function () { if (!tone) settle(); }, 1400);

  var img = new Image();
  img.decoding = "async";
  img.onload = function () {
    clearTimeout(loadTimer);
    try {
      init(img);
    } catch (err) {
      settle();
      throw err;
    }
  };
  img.onerror = function () {
    clearTimeout(loadTimer);
    settle();
  };
  img.src = ART.src;
})();
