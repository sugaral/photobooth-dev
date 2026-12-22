"use strict";

// Public name retained for the studio and workshop. All processing stays
// inside the camera canvas, including on kiosks without a WebGL driver.
function _createForOfIteratorHelper(r, e) { var t = "undefined" != typeof Symbol && r[Symbol.iterator] || r["@@iterator"]; if (!t) { if (Array.isArray(r) || (t = _unsupportedIterableToArray(r)) || e && r && "number" == typeof r.length) { t && (r = t); var _n = 0, F = function F() {}; return { s: F, n: function n() { return _n >= r.length ? { done: !0 } : { done: !1, value: r[_n++] }; }, e: function e(r) { throw r; }, f: F }; } throw new TypeError("Invalid attempt to iterate non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method."); } var o, a = !0, u = !1; return { s: function s() { t = t.call(r); }, n: function n() { var r = t.next(); return a = r.done, r; }, e: function e(r) { u = !0, o = r; }, f: function f() { try { a || null == t["return"] || t["return"](); } finally { if (u) throw o; } } }; }
function _slicedToArray(r, e) { return _arrayWithHoles(r) || _iterableToArrayLimit(r, e) || _unsupportedIterableToArray(r, e) || _nonIterableRest(); }
function _nonIterableRest() { throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method."); }
function _unsupportedIterableToArray(r, a) { if (r) { if ("string" == typeof r) return _arrayLikeToArray(r, a); var t = {}.toString.call(r).slice(8, -1); return "Object" === t && r.constructor && (t = r.constructor.name), "Map" === t || "Set" === t ? Array.from(r) : "Arguments" === t || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t) ? _arrayLikeToArray(r, a) : void 0; } }
function _arrayLikeToArray(r, a) { (null == a || a > r.length) && (a = r.length); for (var e = 0, n = Array(a); e < a; e++) n[e] = r[e]; return n; }
function _iterableToArrayLimit(r, l) { var t = null == r ? null : "undefined" != typeof Symbol && r[Symbol.iterator] || r["@@iterator"]; if (null != t) { var e, n, i, u, a = [], f = !0, o = !1; try { if (i = (t = t.call(r)).next, 0 === l) { if (Object(t) !== t) return; f = !1; } else for (; !(f = (e = i.call(t)).done) && (a.push(e.value), a.length !== l); f = !0); } catch (r) { o = !0, n = r; } finally { try { if (!f && null != t["return"] && (u = t["return"](), Object(u) !== u)) return; } finally { if (o) throw n; } } return a; } }
function _arrayWithHoles(r) { if (Array.isArray(r)) return r; }
(function () {
  var canvas,
    ctx,
    lastVideo,
    lastParams,
    lastRevision,
    liveParams,
    warpCopy = new Uint8ClampedArray(0);
  var shape = document.createElement('canvas'),
    matte = document.createElement('canvas');
  var path = shape.getContext('2d', {
    willReadFrequently: true
  });
  var blur = matte.getContext('2d', {
    willReadFrequently: true
  });
  var stats = {
    drawn: 0,
    unique: 0,
    faces: 0,
    ms: 0,
    meanMs: 0,
    lastFrame: null
  };
  var clamp = function clamp(x) {
    return Math.max(0, Math.min(1, x));
  };
  var s = function s(a, b, x) {
    var t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  // A small sensor-aligned mask keeps the work independent of capture resolution.
  // Use separate falloffs for the hairline/jaw and the much smaller facial features.
  var mw = 96,
    mh = 112;
  shape.width = matte.width = mw;
  shape.height = matte.height = mh;
  var weights = new Float32Array(mw * mh * 2),
    scan = new Float32Array(mw * 2);
  function feather(radius) {
    blur.clearRect(0, 0, mw, mh);
    blur.filter = 'blur(' + radius + 'px)';
    blur.drawImage(shape, 0, 0);
    return blur.getImageData(0, 0, mw, mh).data;
  }
  function mask(face, x, y, w, h, W, H, fw, fh, rosy) {
    var features = face.protect || [];
    // Eye corners stay fixed when the gaze changes. Rotate the blush with the face.
    function anchor(i, eye) {
      var corners = features[i];
      if (!(corners !== null && corners !== void 0 && corners[8])) return [eye.center[0] * W, eye.center[1] * H];
      return [(corners[0][0] + corners[8][0]) * .5 * W, (corners[0][1] + corners[8][1]) * .5 * H];
    }
    var _anchor = anchor(0, face.eyes.left),
      _anchor2 = _slicedToArray(_anchor, 2),
      lx = _anchor2[0],
      ly = _anchor2[1],
      _anchor3 = anchor(1, face.eyes.right),
      _anchor4 = _slicedToArray(_anchor3, 2),
      rx = _anchor4[0],
      ry = _anchor4[1];
    var span = Math.max(1, Math.hypot(rx - lx, ry - ly)),
      cos = (rx - lx) / span,
      sin = (ry - ly) / span;
    var mx = (lx + rx) * .5,
      my = (ly + ry) * .5;
    function polygon(points, forehead) {
      if (!(points !== null && points !== void 0 && points.length)) return;
      path.beginPath();
      var _iterator = _createForOfIteratorHelper(points),
        _step;
      try {
        for (_iterator.s(); !(_step = _iterator.n()).done;) {
          var point = _step.value;
          var u = point[0] * W,
            v = point[1] * H;
          if (forehead) {
            // The top landmark is on the forehead, below the hairline.
            var above = ((u - mx) * sin - (v - my) * cos) / fh;
            var extend = .085 * fh * s(.09, .34, above);
            u += sin * extend;
            v -= cos * extend;
          }
          path.lineTo((u - x) * mw / w, (v - y) * mh / h);
        }
      } catch (err) {
        _iterator.e(err);
      } finally {
        _iterator.f();
      }
      path.closePath();
      path.fill();
      if (!forehead) path.stroke();
    }
    path.clearRect(0, 0, mw, mh);
    polygon(face.contour, true);
    var outline = feather(4.4);
    path.clearRect(0, 0, mw, mh);
    path.lineJoin = 'round';
    path.lineWidth = 1.2;
    var _iterator2 = _createForOfIteratorHelper(features),
      _step2;
    try {
      for (_iterator2.s(); !(_step2 = _iterator2.n()).done;) {
        var feature = _step2.value;
        polygon(feature, false);
      }
    } catch (err) {
      _iterator2.e(err);
    } finally {
      _iterator2.f();
    }
    var protectedArea = feather(1.65);
    for (var j = 0, k = 0; j < mh; j++) {
      var dy = y + (j + .5) * h / mh - my;
      for (var i = 0; i < mw; i++, k++) {
        var alpha = outline[k * 4 + 3];
        var idx = k * 2;
        weights[idx] = weights[idx + 1] = 0;
        if (alpha < 109) continue;
        var dx = x + (i + .5) * w / mw - mx;
        var down = (dy * cos - dx * sin) / fh;
        // Let both sides of each transition run to zero slope. Clipping a
        // blurred mask to the original polygon reintroduces a hard step.
        var skin = s(108, 253, alpha) * (1 - s(3, 126, protectedArea[k * 4 + 3])) * s(-.49, -.20, down);
        weights[idx] = skin;
        if (rosy && skin && down > 0) {
          var across = Math.abs(dx * cos + dy * sin);
          var u = (across - span * .5 - .052 * fw) / (.315 * fw);
          var v = (down - .174) / .235;
          var cheek = Math.max(0, 1 - u * u - v * v);
          weights[idx + 1] = skin * cheek * cheek * s(.01, .118, down);
        }
      }
    }
  }
  var working = new Uint8ClampedArray(0);
  function retouch(f, p, W, H) {
    var _f$contour;
    var _f$bounds$center = _slicedToArray(f.bounds.center, 2),
      cx = _f$bounds$center[0],
      cy = _f$bounds$center[1],
      fw = f.bounds.size[0] * W,
      fh = f.bounds.size[1] * H;
    if (fw < 28 || fh < 28 || !f.confidence || !((_f$contour = f.contour) !== null && _f$contour !== void 0 && _f$contour.length)) return;
    var x = Math.max(0, Math.floor(cx * W - fw * .69)),
      y = Math.max(0, Math.floor(cy * H - fh * .63));
    var w = Math.min(W - x, Math.ceil(fw * 1.38)),
      h = Math.min(H - y, Math.ceil(fh * 1.26));
    if (w < 6 || h < 6) return;
    var a = ctx.getImageData(x, y, w, h),
      src = a.data;
    var norm = function norm(key) {
      return clamp((Number(p[key]) || 0) / 100);
    };
    var smooth = norm('smooth'),
      white = norm('white'),
      rosy = norm('rosy'),
      clarity = norm('clarity');
    if (smooth || clarity || white || rosy) mask(f, x, y, w, h, W, H, fw, fh, rosy);
    var eyes = [f.eyes.left, f.eyes.right];
    var eyeDist = Math.hypot((eyes[0].center[0] - eyes[1].center[0]) * W, (eyes[0].center[1] - eyes[1].center[1]) * H);
    var roll = Math.abs(eyes[0].center[1] - eyes[1].center[1]) * H / Math.max(eyeDist, 1);
    var turn = Math.min(eyes[0].width, eyes[1].width) / Math.max(eyes[0].width, eyes[1].width, .001);
    var safe = f.warpConfidence * s(.5, .85, turn) * s(.6, .28, roll) * s(.21, .33, eyeDist / fw);
    // Work in sensor pixels, not stretched screen coordinates. Even at 100%
    // eyelids move only a fraction of an eye width and cheeks by < 2.6% of face width.
    // The two eye and two cheek regions use the same unmodified pixels.
    if (warpCopy.length < src.length) warpCopy = new Uint8ClampedArray(src.length);
    var saved = false;
    function warp(point, r, amount, radial) {
      if (Math.abs(amount) < .001 || r < 3) return;
      var ax = point[0] * W - x,
        ay = point[1] * H - y;
      var x0 = Math.max(1, Math.floor(ax - r)),
        x1 = Math.min(w - 2, Math.ceil(ax + r));
      var y0 = Math.max(1, Math.floor(ay - r)),
        y1 = Math.min(h - 2, Math.ceil(ay + r));
      if (!saved) {
        warpCopy.set(src);
        saved = true;
      }
      var copy = warpCopy;
      for (var j = y0; j <= y1; j++) for (var i = x0; i <= x1; i++) {
        var u = i - ax,
          v = j - ay,
          t = 1 - (u * u + v * v) / (r * r);
        if (t <= 0) continue;
        var d = amount * t * t;
        var px = Math.max(0, Math.min(w - 1.001, i + (radial ? -u * d : d)));
        var py = Math.max(0, Math.min(h - 1.001, j - (radial ? v * d : 0)));
        var left = px | 0,
          top = py | 0,
          dx = px - left,
          dy = py - top,
          at = 4 * (top * w + left),
          row = w * 4;
        var out = 4 * (j * w + i);
        for (var c = 0; c < 3; c++) {
          var t0 = at + c;
          src[out + c] = (1 - dy) * ((1 - dx) * copy[t0] + dx * copy[t0 + 4]) + dy * ((1 - dx) * copy[t0 + row] + dx * copy[t0 + row + 4]);
        }
      }
    }
    for (var _i = 0, _eyes = eyes; _i < _eyes.length; _i++) {
      var eye = _eyes[_i];
      var open = s(.09, .25, eye.height * H / Math.max(1, eye.width * W));
      warp(eye.center, Math.min(eye.width * W * 1.01, eyeDist * .43), norm('eye') * .165 * safe * open, true);
    }
    var shrink = norm('slim') * fw * .025 * safe;
    warp(f.jaw.left, fw * .235, -shrink, false);
    warp(f.jaw.right, fw * .235, shrink, false);
    if (!smooth && !clarity && !white && !rosy) {
      ctx.putImageData(a, x, y);
      return;
    }
    var blend = smooth * .76 - clarity * .19;
    var stride = 4 * w,
      step = blend ? Math.max(1, Math.min(6, Math.round(fw * .009))) : 0;
    var sx = step * 4,
      sy = step * stride;
    // Only texture operations need an immutable neighborhood.
    if (blend) {
      if (working.length < src.length) working = new Uint8ClampedArray(src.length);
      working.set(src);
    }
    var input = blend ? working : src;
    for (var j = step; j < h - step; j++) {
      // Sample at pixel centres. Interpolate vertically once per scanline,
      // then horizontally so even a close-up has no grid-sized colour steps.
      var v = Math.max(0, Math.min(mh - 1.001, (j + .5) * mh / h - .5));
      var row = (v | 0) * mw * 2,
        ty = v - (v | 0);
      for (var q = 0; q < scan.length; q++) {
        var top = weights[row + q];
        scan[q] = top + ty * (weights[row + scan.length + q] - top);
      }
      for (var i = step; i < w - step; i++) {
        var u = Math.max(0, Math.min(mw - 1.001, (i + .5) * mw / w - .5));
        var m = (u | 0) * 2,
          tx = u - (u | 0);
        var coverage = scan[m] + tx * (scan[m + 2] - scan[m]);
        if (coverage < .002) continue;
        var k = j * stride + i * 4,
          r = input[k],
          g = input[k + 1],
          b = input[k + 2];
        var lum = .299 * r + .587 * g + .114 * b,
          red = (r - lum) * .713,
          blue = (b - lum) * .564;
        var skin = f.confidence * s(0, 10, red) * s(62, 38, red) * s(8, -5, blue) * s(-68, -45, blue) * s(17, 52, lum) * s(253, 226, lum);
        if (skin < .006) continue;
        if (blend) {
          var d1 = k - sx,
            d2 = k + sx,
            d3 = k - sy,
            d4 = k + sy;
          var g1 = g - input[d1 + 1],
            g2 = g - input[d2 + 1],
            g3 = g - input[d3 + 1],
            g4 = g - input[d4 + 1];
          var a1 = 1 / (1 + g1 * g1 * .004),
            a2 = 1 / (1 + g2 * g2 * .004),
            a3 = 1 / (1 + g3 * g3 * .004),
            a4 = 1 / (1 + g4 * g4 * .004);
          var gain = blend * skin * coverage / (a1 + a2 + a3 + a4 + 1);
          for (var ch = 0; ch < 3; ch++) {
            var old = input[k + ch];
            var delta = (input[d1 + ch] - old) * a1 + (input[d2 + ch] - old) * a2 + (input[d3 + ch] - old) * a3 + (input[d4 + ch] - old) * a4;
            src[k + ch] = old + delta * gain;
          }
        }
        if (!white && !rosy) continue;
        var mid = skin * 4 * (lum / 255) * (1 - lum / 255) * s(251, 206, Math.max(r, g, b));
        var light = white * mid * coverage;
        var yellow = clamp((g - b) / 32);
        // Reduce excess yellow without bleaching shadows. Limit pink on
        // already flushed skin and keep it off the forehead, nose and chin.
        var pink = rosy * mid * (scan[m + 1] + tx * (scan[m + 3] - scan[m + 1])) * s(48, 25, red);
        src[k] += light * (14 + (lum - r) * .06 + yellow) + pink * 11;
        src[k + 1] += light * (14 + (lum - g) * .06 - yellow) - pink * 2;
        src[k + 2] += light * (14 + (lum - b) * .06 + yellow * 5) + pink;
      }
    }
    ctx.putImageData(a, x, y);
  }
  function render(video, params, faces) {
    var _tracker$revision, _video$getVideoPlayba;
    var shutter = arguments.length > 3 && arguments[3] !== undefined ? arguments[3] : false;
    if (!ctx || !video.videoWidth || !video.videoHeight || video.readyState < 2) return false;
    // Bound live processing only. Sample a new sensor-resolution frame at shutter time.
    var t = performance.now(),
      k = shutter ? 1 : Math.min(1, 768 / Math.max(video.videoWidth, video.videoHeight));
    var w = Math.round(video.videoWidth * k),
      h = Math.round(video.videoHeight * k);
    liveParams = params;
    var tracker = window.faceBeautyTracker;
    var revision = faces === undefined ? (tracker === null || tracker === void 0 || (_tracker$revision = tracker.revision) === null || _tracker$revision === void 0 ? void 0 : _tracker$revision.call(tracker)) || 0 : null;
    var frame = ((_video$getVideoPlayba = video.getVideoPlaybackQuality) === null || _video$getVideoPlayba === void 0 ? void 0 : _video$getVideoPlayba.call(video).totalVideoFrames) || video.currentTime;
    var settings = [params.smooth, params.white, params.rosy, params.clarity, params.eye, params.slim].join('/');
    if (!shutter && frame === stats.lastFrame && video === lastVideo && lastParams === settings && revision !== null && revision === lastRevision && canvas.width === w && canvas.height === h) return true;
    lastVideo = video;
    lastParams = settings;
    lastRevision = revision;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    // Track directly on the exact unmodified bitmap that will be shown.
    // This also avoids decoding the same camera buffer twice for motion.
    if (faces === undefined) faces = (tracker === null || tracker === void 0 ? void 0 : tracker.getRenderFaces(video, canvas)) || [];
    var current = Array.isArray(faces) ? faces : faces ? [faces] : [];
    var seen = [];
    var _iterator3 = _createForOfIteratorHelper(current),
      _step3;
    try {
      var _loop = function _loop() {
        var f = _step3.value;
        if (seen.some(function (c) {
          return Math.hypot((f.bounds.center[0] - c[0]) * w, (f.bounds.center[1] - c[1]) * h) < f.bounds.size[0] * w * .52;
        })) return 1; // continue
        retouch(f, params, w, h);
        seen.push(f.bounds.center);
      };
      for (_iterator3.s(); !(_step3 = _iterator3.n()).done;) {
        if (_loop()) continue;
      }
    } catch (err) {
      _iterator3.e(err);
    } finally {
      _iterator3.f();
    }
    stats.drawn++;
    stats.faces = seen.length;
    var stamp = frame;
    if (stamp !== stats.lastFrame) {
      stats.lastFrame = stamp;
      stats.unique++;
    }
    stats.ms = performance.now() - t;
    stats.meanMs = stats.meanMs * .95 + stats.ms * .05;
    return true;
  }
  window.beautyGl = {
    init: function init(el) {
      stats.lastFrame = null;
      canvas = el;
      ctx = el.getContext('2d', {
        alpha: false,
        willReadFrequently: true
      });
      return !!ctx;
    },
    prepareCapture: function prepareCapture(video) {
      if (!liveParams || lastVideo !== video) return false;
      return render(video, liveParams, undefined, true);
    },
    render: render,
    stats: stats,
    isReady: function isReady() {
      return !!ctx;
    },
    isSupported: function isSupported() {
      return !!document.createElement('canvas').getContext('2d');
    },
    stop: function stop() {
      liveParams = null;
      lastVideo = null;
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      stats.lastFrame = null;
    }
  };
})();