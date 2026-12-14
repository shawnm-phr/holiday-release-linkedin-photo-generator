/*
 * Green screen photo booth.
 * Everything runs in the browser: the photo never leaves the phone.
 *
 * Pipeline: load photo -> downscale -> estimate the green of the screen from the
 * photo's edges -> build an alpha matte from "how much greener than red/blue"
 * each pixel is -> remove green spill -> clean the matte (choke, drop stray
 * blobs, soften) -> place the person on the template -> export JPG.
 */
(function () {
  'use strict';

  var CFG = window.BOOTH_CONFIG;
  // Folder this script lives in, so helper files load from any page path.
  var JS_BASE = (document.currentScript && document.currentScript.src || 'js/app.js').replace(/[^\/]*$/, '');
  var MAX_SRC = 1600;   // longest side of the photo we key (keeps phones fast)
  var MAX_OUT = 2400;   // longest side of the finished photo
  var MIN_OUT_W = 1080; // small templates are scaled up so people stay sharp

  // ---------- DOM ----------
  var $ = function (id) { return document.getElementById(id); };
  var fileInput = $('fileInput');
  var stepUpload = $('stepUpload');
  var stepEdit = $('stepEdit');
  var stepCaption = $('stepCaption');
  var canvas = $('outCanvas');
  var ctx = canvas.getContext('2d');
  var busy = $('busy');
  var warn = $('warn');
  var sizeRange = $('sizeRange');
  var keyRange = $('keyRange');
  var shareBtn = $('shareBtn');
  var downloadBtn = $('downloadBtn');
  var captionText = $('captionText');
  var toastEl = $('toast');

  // ---------- state ----------
  var bg = null;        // background image or canvas
  var overlay = null;   // optional foreground image
  var srcData = null;   // ImageData of the uploaded photo (downscaled)
  var person = null;    // { canvas, bbox, touchesBottom }
  var place = { zoom: 1, ox: 0, oy: 0 };

  // ---------- helpers ----------
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-on');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.classList.remove('is-on'); }, 2200);
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = reject;
      img.src = src;
    });
  }

  function placeholderBackground() {
    var c = document.createElement('canvas');
    c.width = 1080; c.height = 1350;
    var g = c.getContext('2d');
    var grad = g.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, '#0d1b3e');
    grad.addColorStop(1, '#2563eb');
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.font = '600 46px Inter, system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('Event background goes here', 540, 120);
    g.font = '400 30px Inter, system-ui, sans-serif';
    g.fillText('assets/background.jpg', 540, 170);
    return c;
  }

  function bgSize() {
    var w = bg.naturalWidth || bg.width;
    var h = bg.naturalHeight || bg.height;
    var s = Math.max(1, MIN_OUT_W / w);
    s = Math.min(s, MAX_OUT / Math.max(w, h));
    return { w: Math.round(w * s), h: Math.round(h * s) };
  }

  // ---------- HEIC (iPhone) support ----------
  // Safari opens HEIC itself. Other browsers (Chrome, Android, Windows) can't,
  // so we convert with heic-to (libheif), loaded only when it is needed.
  var HEIF_BRANDS = /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|avci)$/;

  function isHeicFile(file) {
    if (/hei[cf]/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '')) {
      return Promise.resolve(true);
    }
    // Some browsers give HEIC files no type: check the file header.
    return file.slice(0, 12).arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf);
      if (b.length < 12) return false;
      var box = String.fromCharCode(b[4], b[5], b[6], b[7]);
      var brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
      return box === 'ftyp' && HEIF_BRANDS.test(brand);
    }, function () { return false; });
  }

  var heicLib = null;
  function loadHeicLib() {
    if (window.HeicTo) return Promise.resolve(window.HeicTo);
    if (heicLib) return heicLib;
    heicLib = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = JS_BASE + 'vendor/heic-to.js';
      s.onload = function () { window.HeicTo ? resolve(window.HeicTo) : reject(new Error('HeicTo missing')); };
      s.onerror = function () { heicLib = null; reject(new Error('HEIC converter failed to load')); };
      document.head.appendChild(s);
    });
    return heicLib;
  }

  function decodeNative(blob) {
    if (window.createImageBitmap) {
      return createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(function () {
        return decodeWithImg(blob);
      });
    }
    return decodeWithImg(blob);
  }

  function decodeWithImg(blob) {
    var url = URL.createObjectURL(blob);
    return loadImage(url).then(function (img) {
      URL.revokeObjectURL(url); return img;
    }, function (e) { URL.revokeObjectURL(url); throw e; });
  }

  function decodeFile(file) {
    return decodeNative(file).catch(function (nativeErr) {
      return isHeicFile(file).then(function (heic) {
        if (!heic) throw nativeErr;
        $('busyText').textContent = 'Converting your iPhone photo…';
        return loadHeicLib()
          .then(function (HeicTo) { return HeicTo({ blob: file, type: 'image/jpeg', quality: 0.95 }); })
          .then(decodeNative);
      });
    });
  }

  // Decode the file honouring rotation, then downscale.
  function fileToImageData(file) {
    return decodeFile(file).then(function (img) {
      var w = img.naturalWidth || img.width;
      var h = img.naturalHeight || img.height;
      var s = Math.min(1, MAX_SRC / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.round(w * s);
      c.height = Math.round(h * s);
      var g = c.getContext('2d');
      g.drawImage(img, 0, 0, c.width, c.height);
      if (img.close) img.close();
      return g.getImageData(0, 0, c.width, c.height);
    });
  }

  // ---------- keying ----------

  // How green the screen is, from the photo's top and side edges.
  function estimateKeyExcess(d, w, h) {
    var hist = new Uint32Array(256);
    var samples = 0, greens = 0;
    var bw = Math.max(2, Math.round(w * 0.04));
    var bh = Math.max(2, Math.round(h * 0.04));
    var yMax = Math.round(h * 0.85);
    function take(x, y) {
      var i = (y * w + x) * 4;
      var r = d[i], g = d[i + 1], b = d[i + 2];
      var e = g - (r > b ? r : b);
      samples++;
      if (e > 8) { hist[e]++; greens++; }
    }
    var x, y;
    for (y = 0; y < bh; y += 2) for (x = 0; x < w; x += 2) take(x, y);
    for (y = bh; y < yMax; y += 2) {
      for (x = 0; x < bw; x += 2) take(x, y);
      for (x = w - bw; x < w; x += 2) take(x, y);
    }
    if (greens < samples * 0.25) return { excess: 70, found: false };
    var half = greens / 2, acc = 0;
    for (var v = 0; v < 256; v++) { acc += hist[v]; if (acc >= half) return { excess: Math.max(v, 24), found: true }; }
    return { excess: 70, found: true };
  }

  // Separable 3x3 min / max / box filter on a Uint8 alpha array.
  function filter3(a, w, h, mode) {
    var tmp = new Uint8Array(a.length);
    var out = new Uint8Array(a.length);
    var x, y, i, l, c, r, v;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        l = a[x > 0 ? i - 1 : i]; c = a[i]; r = a[x < w - 1 ? i + 1 : i];
        if (mode === 'min') v = l < c ? (l < r ? l : r) : (c < r ? c : r);
        else if (mode === 'max') v = l > c ? (l > r ? l : r) : (c > r ? c : r);
        else v = (l + c + c + r) >> 2;
        tmp[i] = v;
      }
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        l = tmp[y > 0 ? i - w : i]; c = tmp[i]; r = tmp[y < h - 1 ? i + w : i];
        if (mode === 'min') v = l < c ? (l < r ? l : r) : (c < r ? c : r);
        else if (mode === 'max') v = l > c ? (l > r ? l : r) : (c > r ? c : r);
        else v = (l + c + c + r) >> 2;
        out[i] = v;
      }
    }
    return out;
  }

  // Feather the person's outline. edgeFeather 0..1 sets how many soft passes.
  function softenEdge(a, w, h) {
    var passes = 1 + Math.round((CFG.edgeFeather || 0) * 6);
    for (var i = 0; i < passes; i++) a = filter3(a, w, h, 'box');
    return a;
  }

  // Fade the person out where the original photo's frame cut them off
  // (sides and top), so arms or shoulders don't end in a hard straight line.
  function featherFrame(p) {
    if (p.feathered) return p.feathered;
    var f = CFG.edgeFeather || 0;
    var src = p.canvas;
    if (!f) return (p.feathered = src);
    var w = src.width, h = src.height;
    var d = Math.round(Math.min(w, h) * 0.2 * f);
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'destination-in';
    function edge(x0, y0, x1, y1) {
      var gr = g.createLinearGradient(x0, y0, x1, y1);
      gr.addColorStop(0, 'rgba(0,0,0,0)');
      gr.addColorStop(1, 'rgba(0,0,0,1)');
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    }
    edge(0, 0, d, 0);           // left
    edge(w, 0, w - d, 0);       // right
    edge(0, 0, 0, d);           // top
    // Bottom too: when someone shrinks themselves, the photo's bottom edge
    // comes into view and should fade rather than end in a hard line.
    // At full size it sits under the blue fade at the bottom anyway.
    edge(0, h, 0, h - d);       // bottom
    return (p.feathered = c);
  }

  // Keep the large solid shapes (people) and drop stray specks and blobs.
  function keepMainShapes(a, w, h) {
    var n = w * h;
    var labels = new Int32Array(n);
    var stack = new Int32Array(n);
    var areas = [0], boxes = [null];
    var id = 0;
    for (var s = 0; s < n; s++) {
      if (labels[s] || a[s] < 128) continue;
      id++;
      var sp = 0, area = 0;
      var minX = w, minY = h, maxX = 0, maxY = 0;
      stack[sp++] = s; labels[s] = id;
      while (sp) {
        var p = stack[--sp];
        var px = p % w, py = (p - px) / w;
        area++;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
        if (px > 0 && !labels[p - 1] && a[p - 1] >= 128) { labels[p - 1] = id; stack[sp++] = p - 1; }
        if (px < w - 1 && !labels[p + 1] && a[p + 1] >= 128) { labels[p + 1] = id; stack[sp++] = p + 1; }
        if (py > 0 && !labels[p - w] && a[p - w] >= 128) { labels[p - w] = id; stack[sp++] = p - w; }
        if (py < h - 1 && !labels[p + w] && a[p + w] >= 128) { labels[p + w] = id; stack[sp++] = p + w; }
      }
      areas.push(area);
      boxes.push([minX, minY, maxX, maxY]);
    }
    if (!id) return null;

    var largest = 0;
    for (var k = 1; k <= id; k++) if (areas[k] > largest) largest = areas[k];
    var minArea = Math.max(largest * 0.12, n * 0.002);
    var keep = new Uint8Array(id + 1);
    var bx0 = w, by0 = h, bx1 = 0, by1 = 0;
    for (k = 1; k <= id; k++) {
      if (areas[k] >= minArea) {
        keep[k] = 1;
        var b = boxes[k];
        if (b[0] < bx0) bx0 = b[0]; if (b[1] < by0) by0 = b[1];
        if (b[2] > bx1) bx1 = b[2]; if (b[3] > by1) by1 = b[3];
      }
    }
    var mask = new Uint8Array(n);
    for (var i = 0; i < n; i++) if (keep[labels[i]]) mask[i] = 255;
    // Grow the kept mask a little so the soft edges around a person survive.
    mask = filter3(filter3(mask, w, h, 'max'), w, h, 'max');
    for (i = 0; i < n; i++) if (!mask[i]) a[i] = 0;
    return { x: bx0, y: by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 };
  }

  // strength: 0..1, higher removes more green.
  function keyPhoto(imageData, strength) {
    var w = imageData.width, h = imageData.height;
    var d = imageData.data;
    var key = estimateKeyExcess(d, w, h);
    var hi = key.excess * (0.75 - 0.4 * strength);
    var lo = hi * 0.35;
    var span = hi - lo;

    var out = new ImageData(w, h);
    var o = out.data;
    var n = w * h;
    var a = new Uint8Array(n);
    for (var p = 0, i = 0; p < n; p++, i += 4) {
      var r = d[i], g = d[i + 1], b = d[i + 2];
      var m = r > b ? r : b;
      var e = g - m;
      a[p] = e <= lo ? 255 : e >= hi ? 0 : Math.round(255 * (hi - e) / span);
      o[i] = r;
      o[i + 1] = g > m ? m : g; // spill suppression: no pixel greener than its red/blue
      o[i + 2] = b;
    }

    a = filter3(a, w, h, 'min');       // choke 1px to cut the green fringe
    var bbox = keepMainShapes(a, w, h);
    a = softenEdge(a, w, h);           // feather the outline

    for (p = 0, i = 3; p < n; p++, i += 4) o[i] = a[p];

    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').putImageData(out, 0, 0);
    if (!bbox) bbox = { x: 0, y: 0, w: w, h: h };
    return {
      canvas: c,
      bbox: bbox,
      touchesBottom: bbox.y + bbox.h >= h * 0.95,
      greenFound: key.found
    };
  }

  // ---------- compositing ----------
  function anchorPoint(W, H) {
    var base = person.touchesBottom ? H : H * 0.97;
    return { x: W * CFG.personX + place.ox, y: base + place.oy };
  }

  function baseScale(W, H) {
    var b = person.bbox;
    var s = (H * CFG.personHeight) / b.h;
    if (b.w * s > W * 0.95) s = (W * 0.95) / b.w;
    return s;
  }

  // Parts of the background that must sit in front of the person (badges,
  // text), cut out of the background image itself. Built once per output size.
  var fgCache = null;
  function getForeground(W, H) {
    if (fgCache && fgCache.width === W && fgCache.height === H) return fgCache;
    var bw = bg.naturalWidth || bg.width, bh = bg.naturalHeight || bg.height;
    var src = document.createElement('canvas');
    src.width = bw; src.height = bh;
    var sg = src.getContext('2d');
    sg.drawImage(bg, 0, 0);

    var layer = document.createElement('canvas');
    layer.width = bw; layer.height = bh;
    var lg = layer.getContext('2d');

    CFG.foreground.forEach(function (f) {
      if (f.type === 'copy') {
        // A solid piece (e.g. the badge), with rounded corners.
        lg.save();
        lg.beginPath();
        if (lg.roundRect) lg.roundRect(f.x, f.y, f.w, f.h, f.radius || 0);
        else lg.rect(f.x, f.y, f.w, f.h);
        lg.clip();
        lg.drawImage(src, f.x, f.y, f.w, f.h, f.x, f.y, f.w, f.h);
        lg.restore();
      } else if (f.type === 'light') {
        // Light text on a dark background: keep only the bright pixels.
        var im = sg.getImageData(f.x, f.y, f.w, f.h);
        var d = im.data;
        for (var i = 0; i < d.length; i += 4) {
          var m = Math.min(d[i], d[i + 1], d[i + 2]);
          var a = (m - 70) / 150;
          a = a < 0 ? 0 : a > 1 ? 1 : a;
          d[i] = d[i + 1] = d[i + 2] = 255;
          d[i + 3] = Math.round(a * 255);
        }
        var t = document.createElement('canvas');
        t.width = f.w; t.height = f.h;
        t.getContext('2d').putImageData(im, 0, 0);
        lg.drawImage(t, f.x, f.y);
      }
    });

    // Same cover-fit as the background.
    fgCache = document.createElement('canvas');
    fgCache.width = W; fgCache.height = H;
    var cs = Math.max(W / bw, H / bh);
    var fg = fgCache.getContext('2d');
    fg.imageSmoothingQuality = 'high';
    fg.drawImage(layer, (W - bw * cs) / 2, (H - bh * cs) / 2, bw * cs, bh * cs);
    return fgCache;
  }

  // The template's own background, faded in over the bottom of the person so
  // the badge and text read clearly. Solid-ish at the bottom, clear at `start`.
  var fadeCache = null;
  function getFade(W, H) {
    if (fadeCache && fadeCache.width === W && fadeCache.height === H) return fadeCache;
    var f = CFG.bottomFade;
    fadeCache = document.createElement('canvas');
    fadeCache.width = W; fadeCache.height = H;
    var g = fadeCache.getContext('2d');
    var bw = bg.naturalWidth || bg.width, bh = bg.naturalHeight || bg.height;
    var cs = Math.max(W / bw, H / bh);
    g.drawImage(bg, (W - bw * cs) / 2, (H - bh * cs) / 2, bw * cs, bh * cs);
    g.globalCompositeOperation = 'destination-in';
    var grad = g.createLinearGradient(0, H * f.start, 0, H);
    var o = f.opacity;
    // Eased stops so the fade has no visible starting line.
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.3, 'rgba(0,0,0,' + (o * 0.45) + ')');
    grad.addColorStop(0.6, 'rgba(0,0,0,' + (o * 0.85) + ')');
    grad.addColorStop(1, 'rgba(0,0,0,' + o + ')');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    return fadeCache;
  }

  function render() {
    var size = bgSize();
    if (canvas.width !== size.w || canvas.height !== size.h) {
      canvas.width = size.w; canvas.height = size.h;
    }
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    // Background: cover-fit
    var bw = bg.naturalWidth || bg.width, bh = bg.naturalHeight || bg.height;
    var cs = Math.max(W / bw, H / bh);
    ctx.drawImage(bg, (W - bw * cs) / 2, (H - bh * cs) / 2, bw * cs, bh * cs);

    if (person) {
      var b = person.bbox;
      // Default placement (zoom 1) sits the person's bottom on the anchor.
      // Size changes then scale around the person's centre, not the bottom.
      var s0 = baseScale(W, H);
      var s = s0 * place.zoom;
      var anc = anchorPoint(W, H);
      var cx = anc.x;
      var cy = anc.y - (b.h / 2) * s0;
      var dx = cx - (b.x + b.w / 2) * s;
      var dy = cy - (b.y + b.h / 2) * s;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(featherFrame(person), dx, dy, person.canvas.width * s, person.canvas.height * s);
    }

    if (person && CFG.bottomFade) ctx.drawImage(getFade(W, H), 0, 0);
    if (overlay) ctx.drawImage(overlay, 0, 0, W, H);
    if (CFG.foreground && CFG.foreground.length) {
      // Soft dark glow keeps white text readable over light clothing.
      ctx.save();
      ctx.shadowColor = 'rgba(6, 14, 45, 0.75)';
      ctx.shadowBlur = W * 0.025;
      ctx.drawImage(getForeground(W, H), 0, 0);
      ctx.drawImage(getForeground(W, H), 0, 0);
      ctx.restore();
    }
  }

  // ---------- automatic cut-out (no green screen) ----------
  // MediaPipe person segmentation, run on the device. It only decides which
  // pixels belong to the person; the person's pixels are kept exactly as shot.
  var segmenterP = null;
  function getSegmenter() {
    if (segmenterP) return segmenterP;
    var base = JS_BASE + 'vendor/mediapipe/';
    segmenterP = import(base + 'vision_bundle.mjs').then(function (mp) {
      return mp.FilesetResolver.forVisionTasks(base + 'wasm').then(function (fileset) {
        function opts(delegate) {
          return {
            baseOptions: { modelAssetPath: base + 'selfie_multiclass_256x256.tflite', delegate: delegate },
            runningMode: 'IMAGE',
            outputConfidenceMasks: true,
            outputCategoryMask: false
          };
        }
        return mp.ImageSegmenter.createFromOptions(fileset, opts('GPU')).catch(function () {
          return mp.ImageSegmenter.createFromOptions(fileset, opts('CPU'));
        });
      });
    });
    segmenterP.catch(function () { segmenterP = null; });
    return segmenterP;
  }

  function aiCutout(imageData) {
    return getSegmenter().then(function (seg) {
      var w = imageData.width, h = imageData.height, n = w * h;
      var result = seg.segment(imageData);
      var mask = result.confidenceMasks[0]; // category 0 = background
      var bgConf = mask.getAsFloat32Array();
      var mw = mask.width, mh = mask.height;
      var a = new Uint8Array(n);
      for (var y = 0; y < h; y++) {
        var my = mh === h ? y : Math.min(mh - 1, Math.floor(y * mh / h));
        for (var x = 0; x < w; x++) {
          var mx = mw === w ? x : Math.min(mw - 1, Math.floor(x * mw / w));
          var fg = 1 - bgConf[my * mw + mx];
          var v = (fg - 0.3) / 0.4;
          a[y * w + x] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
        }
      }
      result.confidenceMasks.forEach(function (m) { m.close(); });

      var bbox = keepMainShapes(a, w, h);
      a = softenEdge(a, w, h);

      var out = new ImageData(new Uint8ClampedArray(imageData.data), w, h);
      for (var p = 0, i = 3; p < n; p++, i += 4) out.data[i] = a[p];
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').putImageData(out, 0, 0);
      if (!bbox) bbox = { x: 0, y: 0, w: w, h: h };
      return { canvas: c, bbox: bbox, touchesBottom: bbox.y + bbox.h >= h * 0.95, greenFound: false, ai: true };
    });
  }

  function setMode(ai) {
    keyRange.closest('.ctrl').hidden = ai;
    warn.hidden = !ai;
    warn.textContent = ai ? 'No green screen found, so we cut you out automatically. For the cleanest edges, use the photo taken at the green screen.' : '';
  }

  function rekey() {
    if (!srcData || (person && person.ai)) return;
    person = keyPhoto(srcData, keyRange.value / 100);
    render();
  }

  // ---------- steps ----------
  var STEP_TEXT = {
    1: ['Get your event photo', 'Upload the photo we took of you at the green screen. We will put you on the event background.'],
    2: ['Adjust your photo', 'Move and resize yourself, then download your photo.'],
    3: ['Share on LinkedIn', 'Pick a caption, see how your post will look, then copy it.']
  };

  function goStep(n) {
    stepUpload.hidden = n !== 1;
    stepEdit.hidden = n !== 2;
    stepCaption.hidden = n !== 3;
    Array.prototype.forEach.call($('steps').children, function (li) {
      var k = +li.getAttribute('data-step');
      li.classList.toggle('is-active', k === n);
      li.classList.toggle('is-done', k < n);
      if (k === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    $('stepTitle').textContent = STEP_TEXT[n][0];
    $('stepSub').textContent = STEP_TEXT[n][1];
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- download gate ----------
  // "Next" only unlocks once the current photo has been saved. Changing the
  // photo afterwards locks it again, so the posted photo matches the preview.
  var nextBtn = $('nextBtn');
  var nextHint = $('nextHint');
  var downloaded = false;
  var savedUrl = null;

  function setDownloaded(yes, changed) {
    downloaded = yes;
    nextBtn.disabled = !yes;
    nextBtn.classList.toggle('is-ready', yes);
    downloadBtn.classList.toggle('btn--primary', !yes);
    downloadBtn.classList.toggle('btn--done', yes);
    $('downloadLabel').textContent = yes ? 'Downloaded' : (changed ? 'Download again' : 'Download photo');
    nextHint.textContent = yes ? 'Photo saved. Tap Next to get your LinkedIn caption.' :
      (changed ? 'You changed your photo. Download it again to continue.' : 'Download your photo to continue.');
    nextHint.classList.toggle('is-ok', yes);
  }

  function photoChanged() {
    if (downloaded) setDownloaded(false, true);
  }

  // ---------- flow ----------
  function handleFile(file) {
    if (!file || !(/^image\//.test(file.type || 'image/') || /\.hei[cf]$/i.test(file.name || ''))) {
      toast('Please choose a photo'); return;
    }
    $('busyText').textContent = 'Replacing the background…';
    goStep(2);
    busy.hidden = false;
    place = { zoom: 1, ox: 0, oy: 0 };
    sizeRange.value = 100;
    setDownloaded(false, false);

    // Let the spinner paint before the heavy work.
    setTimeout(function () {
      Promise.all([fileToImageData(file), assetsReady]).then(function (res) {
        srcData = res[0];
        person = null;
        var keyed = keyPhoto(srcData, keyRange.value / 100);
        if (keyed.greenFound) {
          person = keyed;
          setMode(false);
          render();
          busy.hidden = true;
          return;
        }
        $('busyText').textContent = 'No green screen found. Cutting you out…';
        return aiCutout(srcData).then(function (cut) {
          person = cut;
          setMode(true);
          render();
          busy.hidden = true;
        }, function (err) {
          // Automatic cut-out unavailable: fall back to the green screen result.
          console.error(err);
          person = keyed;
          setMode(false);
          warn.hidden = false;
          warn.textContent = 'We could not find much green around the edges of this photo. Use the photo taken at the green screen for the best result.';
          render();
          busy.hidden = true;
        });
      }).catch(function (err) {
        console.error(err);
        busy.hidden = true;
        toast('Sorry, that photo could not be opened. Try another.');
        resetToUpload();
      });
    }, 60);
  }

  function resetToUpload() {
    srcData = null; person = null;
    fileInput.value = '';
    setMode(false);
    setDownloaded(false, false);
    goStep(1);
  }

  fileInput.addEventListener('change', function () { handleFile(fileInput.files[0]); });

  // Drag and drop (desktop)
  var drop = document.querySelector('.drop');
  ['dragenter', 'dragover'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('is-over'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('is-over'); });
  });
  drop.addEventListener('drop', function (e) { handleFile(e.dataTransfer.files[0]); });

  $('againBtn').addEventListener('click', function () { resetToUpload(); fileInput.click(); });
  $('resetBtn').addEventListener('click', function () {
    place = { zoom: 1, ox: 0, oy: 0 }; sizeRange.value = 100; render(); photoChanged();
  });

  sizeRange.addEventListener('input', function () {
    place.zoom = sizeRange.value / 100;
    if (person) { render(); photoChanged(); }
  });

  var keyTimer = null;
  keyRange.addEventListener('input', function () {
    clearTimeout(keyTimer);
    keyTimer = setTimeout(function () { rekey(); photoChanged(); }, 120);
  });

  // Drag to move
  var drag = null;
  canvas.addEventListener('pointerdown', function (e) {
    if (!person) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, ox: place.ox, oy: place.oy, moved: false };
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var k = canvas.width / canvas.getBoundingClientRect().width;
    place.ox = drag.ox + (e.clientX - drag.x) * k;
    place.oy = drag.oy + (e.clientY - drag.y) * k;
    drag.moved = true;
    render();
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    canvas.addEventListener(ev, function () {
      if (drag && drag.moved) photoChanged();
      drag = null;
    });
  });

  // ---------- export ----------
  function getBlob() {
    return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.92); });
  }

  function keepFinal(blob) {
    if (savedUrl) URL.revokeObjectURL(savedUrl);
    savedUrl = URL.createObjectURL(blob);
    $('finalImg').src = savedUrl;
  }

  downloadBtn.addEventListener('click', function () {
    if (!person) return;
    getBlob().then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = CFG.fileName;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      keepFinal(blob);
      setDownloaded(true);
      toast('Photo downloaded');
    });
  });

  // Native share sheet where it supports files (most phones): lets people
  // "Save Image" straight to Photos. A completed share also unlocks Next.
  try {
    var probe = new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [probe] })) shareBtn.hidden = false;
  } catch (e) { /* no file sharing */ }

  shareBtn.addEventListener('click', function () {
    if (!person) return;
    var held;
    getBlob().then(function (blob) {
      held = blob;
      return navigator.share({ files: [new File([blob], CFG.fileName, { type: 'image/jpeg' })] });
    }).then(function () {
      keepFinal(held);
      setDownloaded(true);
    }).catch(function (err) {
      if (err && err.name !== 'AbortError') toast('Sharing did not work. Use Download instead.');
    });
  });

  nextBtn.addEventListener('click', function () {
    if (!downloaded) return;
    goStep(3);
  });
  $('backBtn').addEventListener('click', function () { goStep(2); });

  // ---------- captions ----------
  function fillCaption(t) {
    return t.replace(/\{event\}/g, CFG.eventName).replace(/\{hashtags\}/g, CFG.hashtags);
  }

  var previewText = $('previewText');
  var previewMore = $('previewMore');

  function updatePreview() {
    previewText.textContent = captionText.value;
    previewText.classList.add('is-clamped');
    // Show "…more" only when the text is actually cut off, like LinkedIn.
    previewMore.hidden = previewText.scrollHeight <= previewText.clientHeight + 1;
  }
  previewMore.addEventListener('click', function () {
    previewText.classList.remove('is-clamped');
    previewMore.hidden = true;
  });
  captionText.addEventListener('input', updatePreview);

  var chips = $('captionChips');
  CFG.captions.forEach(function (c, idx) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.setAttribute('role', 'tab');
    b.textContent = c.label || ('Option ' + (idx + 1));
    b.addEventListener('click', function () { selectCaption(idx); });
    chips.appendChild(b);
  });

  function selectCaption(idx) {
    Array.prototype.forEach.call(chips.children, function (el, i) {
      el.classList.toggle('is-active', i === idx);
      el.setAttribute('aria-selected', i === idx ? 'true' : 'false');
    });
    captionText.value = fillCaption(CFG.captions[idx].text);
    updatePreview();
  }
  selectCaption(0);

  // The preview can only measure itself once it is visible.
  var obs = new MutationObserver(function () { if (!stepCaption.hidden) updatePreview(); });
  obs.observe(stepCaption, { attributes: true, attributeFilter: ['hidden'] });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', '');
      t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { document.execCommand('copy') ? resolve() : reject(); } catch (e) { reject(e); }
      t.remove();
    });
  }

  $('copyBtn').addEventListener('click', function () {
    copyText(captionText.value).then(function () {
      toast('Caption copied');
      $('copyLabel').textContent = 'Copied';
      setTimeout(function () { $('copyLabel').textContent = 'Copy caption'; }, 2000);
    }, function () { toast('Open Edit caption, then press and hold to copy'); });
  });

  // Copy first, then let the link open LinkedIn (kept as a real link so
  // phones hand it to the LinkedIn app and popup blockers leave it alone).
  $('linkedinBtn').addEventListener('click', function () {
    copyText(captionText.value).then(function () { toast('Caption copied. Paste it into your post.'); }, function () {});
  });

  // ---------- boot ----------
  var assetsReady = Promise.all([
    loadImage(CFG.background).then(function (img) { bg = img; }, function () { bg = placeholderBackground(); }),
    CFG.overlay ? loadImage(CFG.overlay).then(function (img) { overlay = img; }, function () {}) : null
  ]);

  // Exposed for testing.
  window.Booth = { keyPhoto: keyPhoto, handleFile: handleFile };
})();
