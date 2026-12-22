"use strict";

// Anchor the asynchronous landmark result to the exact frame that produced it.
// Between detections measure motion on each new camera frame, never on a timer.
function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }
function _regenerator() { /*! regenerator-runtime -- Copyright (c) 2014-present, Facebook, Inc. -- license (MIT): https://github.com/babel/babel/blob/main/packages/babel-helpers/LICENSE */ var e, t, r = "function" == typeof Symbol ? Symbol : {}, n = r.iterator || "@@iterator", o = r.toStringTag || "@@toStringTag"; function i(r, n, o, i) { var c = n && n.prototype instanceof Generator ? n : Generator, u = Object.create(c.prototype); return _regeneratorDefine2(u, "_invoke", function (r, n, o) { var i, c, u, f = 0, p = o || [], y = !1, G = { p: 0, n: 0, v: e, a: d, f: d.bind(e, 4), d: function d(t, r) { return i = t, c = 0, u = e, G.n = r, a; } }; function d(r, n) { for (c = r, u = n, t = 0; !y && f && !o && t < p.length; t++) { var o, i = p[t], d = G.p, l = i[2]; r > 3 ? (o = l === n) && (u = i[(c = i[4]) ? 5 : (c = 3, 3)], i[4] = i[5] = e) : i[0] <= d && ((o = r < 2 && d < i[1]) ? (c = 0, G.v = n, G.n = i[1]) : d < l && (o = r < 3 || i[0] > n || n > l) && (i[4] = r, i[5] = n, G.n = l, c = 0)); } if (o || r > 1) return a; throw y = !0, n; } return function (o, p, l) { if (f > 1) throw TypeError("Generator is already running"); for (y && 1 === p && d(p, l), c = p, u = l; (t = c < 2 ? e : u) || !y;) { i || (c ? c < 3 ? (c > 1 && (G.n = -1), d(c, u)) : G.n = u : G.v = u); try { if (f = 2, i) { if (c || (o = "next"), t = i[o]) { if (!(t = t.call(i, u))) throw TypeError("iterator result is not an object"); if (!t.done) return t; u = t.value, c < 2 && (c = 0); } else 1 === c && (t = i["return"]) && t.call(i), c < 2 && (u = TypeError("The iterator does not provide a '" + o + "' method"), c = 1); i = e; } else if ((t = (y = G.n < 0) ? u : r.call(n, G)) !== a) break; } catch (t) { i = e, c = 1, u = t; } finally { f = 1; } } return { value: t, done: y }; }; }(r, o, i), !0), u; } var a = {}; function Generator() {} function GeneratorFunction() {} function GeneratorFunctionPrototype() {} t = Object.getPrototypeOf; var c = [][n] ? t(t([][n]())) : (_regeneratorDefine2(t = {}, n, function () { return this; }), t), u = GeneratorFunctionPrototype.prototype = Generator.prototype = Object.create(c); function f(e) { return Object.setPrototypeOf ? Object.setPrototypeOf(e, GeneratorFunctionPrototype) : (e.__proto__ = GeneratorFunctionPrototype, _regeneratorDefine2(e, o, "GeneratorFunction")), e.prototype = Object.create(u), e; } return GeneratorFunction.prototype = GeneratorFunctionPrototype, _regeneratorDefine2(u, "constructor", GeneratorFunctionPrototype), _regeneratorDefine2(GeneratorFunctionPrototype, "constructor", GeneratorFunction), GeneratorFunction.displayName = "GeneratorFunction", _regeneratorDefine2(GeneratorFunctionPrototype, o, "GeneratorFunction"), _regeneratorDefine2(u), _regeneratorDefine2(u, o, "Generator"), _regeneratorDefine2(u, n, function () { return this; }), _regeneratorDefine2(u, "toString", function () { return "[object Generator]"; }), (_regenerator = function _regenerator() { return { w: i, m: f }; })(); }
function _regeneratorDefine2(e, r, n, t) { var i = Object.defineProperty; try { i({}, "", {}); } catch (e) { i = 0; } _regeneratorDefine2 = function _regeneratorDefine(e, r, n, t) { function o(r, n) { _regeneratorDefine2(e, r, function (e) { return this._invoke(r, n, e); }); } r ? i ? i(e, r, { value: n, enumerable: !t, configurable: !t, writable: !t }) : e[r] = n : (o("next", 0), o("throw", 1), o("return", 2)); }, _regeneratorDefine2(e, r, n, t); }
function asyncGeneratorStep(n, t, e, r, o, a, c) { try { var i = n[a](c), u = i.value; } catch (n) { return void e(n); } i.done ? t(u) : Promise.resolve(u).then(r, o); }
function _asyncToGenerator(n) { return function () { var t = this, e = arguments; return new Promise(function (r, o) { var a = n.apply(t, e); function _next(n) { asyncGeneratorStep(a, r, o, _next, _throw, "next", n); } function _throw(n) { asyncGeneratorStep(a, r, o, _next, _throw, "throw", n); } _next(void 0); }); }; }
function ownKeys(e, r) { var t = Object.keys(e); if (Object.getOwnPropertySymbols) { var o = Object.getOwnPropertySymbols(e); r && (o = o.filter(function (r) { return Object.getOwnPropertyDescriptor(e, r).enumerable; })), t.push.apply(t, o); } return t; }
function _objectSpread(e) { for (var r = 1; r < arguments.length; r++) { var t = null != arguments[r] ? arguments[r] : {}; r % 2 ? ownKeys(Object(t), !0).forEach(function (r) { _defineProperty(e, r, t[r]); }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys(Object(t)).forEach(function (r) { Object.defineProperty(e, r, Object.getOwnPropertyDescriptor(t, r)); }); } return e; }
function _defineProperty(e, r, t) { return (r = _toPropertyKey(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: !0, configurable: !0, writable: !0 }) : e[r] = t, e; }
function _toPropertyKey(t) { var i = _toPrimitive(t, "string"); return "symbol" == _typeof(i) ? i : i + ""; }
function _toPrimitive(t, r) { if ("object" != _typeof(t) || !t) return t; var e = t[Symbol.toPrimitive]; if (void 0 !== e) { var i = e.call(t, r || "default"); if ("object" != _typeof(i)) return i; throw new TypeError("@@toPrimitive must return a primitive value."); } return ("string" === r ? String : Number)(t); }
function _slicedToArray(r, e) { return _arrayWithHoles(r) || _iterableToArrayLimit(r, e) || _unsupportedIterableToArray(r, e) || _nonIterableRest(); }
function _nonIterableRest() { throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method."); }
function _unsupportedIterableToArray(r, a) { if (r) { if ("string" == typeof r) return _arrayLikeToArray(r, a); var t = {}.toString.call(r).slice(8, -1); return "Object" === t && r.constructor && (t = r.constructor.name), "Map" === t || "Set" === t ? Array.from(r) : "Arguments" === t || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t) ? _arrayLikeToArray(r, a) : void 0; } }
function _arrayLikeToArray(r, a) { (null == a || a > r.length) && (a = r.length); for (var e = 0, n = Array(a); e < a; e++) n[e] = r[e]; return n; }
function _iterableToArrayLimit(r, l) { var t = null == r ? null : "undefined" != typeof Symbol && r[Symbol.iterator] || r["@@iterator"]; if (null != t) { var e, n, i, u, a = [], f = !0, o = !1; try { if (i = (t = t.call(r)).next, 0 === l) { if (Object(t) !== t) return; f = !1; } else for (; !(f = (e = i.call(t)).done) && (a.push(e.value), a.length !== l); f = !0); } catch (r) { o = !0, n = r; } finally { try { if (!f && null != t["return"] && (u = t["return"](), Object(u) !== u)) return; } finally { if (o) throw n; } } return a; } }
function _arrayWithHoles(r) { if (Array.isArray(r)) return r; }
(function () {
  var probe = document.createElement('canvas');
  var probeCtx = probe.getContext('2d', {
    willReadFrequently: true
  });
  var sample = document.createElement('canvas');
  var sampleCtx = sample.getContext('2d', {
    willReadFrequently: true
  });
  var empty = function empty() {
    return {
      faces: [],
      detected: false,
      lastSeen: 0,
      error: ''
    };
  };
  var state = empty(),
    callback,
    running = false,
    paused = false;
  var generation = 0,
    timer = 0,
    controller,
    anchor,
    lastSample;
  var requestTime = -1,
    lastVideo = null;
  var stats = {
    requests: 0,
    detections: 0,
    motionFrames: 0,
    rejected: 0,
    latency: 0,
    age: 0
  };
  var now = function now() {
    return performance.now();
  };
  var maxAge = 215;
  var mediaTime = function mediaTime(v) {
    return v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames || v.currentTime : v.currentTime;
  };
  function luma(video, frame) {
    var w = video.videoWidth > 960 ? 144 : 112,
      h = Math.round(w * video.videoHeight / video.videoWidth);
    var time = mediaTime(video);
    // A decoded-frame counter can advance before the browser presents the
    // frame. Never substitute another bitmap when a specific image is given.
    if (!frame && lastSample && lastVideo === video && lastSample.time === time && lastSample.w === w && lastSample.h === h) return lastSample;
    if (probe.width !== w || probe.height !== h) {
      probe.width = w;
      probe.height = h;
      probeCtx.imageSmoothingQuality = 'medium';
    }
    probeCtx.drawImage(frame || video, 0, 0, w, h);
    var pixels = probeCtx.getImageData(0, 0, w, h).data;
    var data = new Uint8Array(w * h);
    for (var i = 0, j = 0; i < data.length; i++, j += 4) data[i] = 77 * pixels[j] + 150 * pixels[j + 1] + 29 * pixels[j + 2] >> 8;
    lastVideo = video;
    return lastSample = {
      w: w,
      h: h,
      time: time,
      data: data
    };
  }
  // Block matching in video pixels. A coarse search handles a quick turn,
  // then separate eye patches estimate the roll and apparent size change.
  function motion(a, b, cx, cy, rx, ry, range, step) {
    var priorX = arguments.length > 8 && arguments[8] !== undefined ? arguments[8] : 0;
    var priorY = arguments.length > 9 && arguments[9] !== undefined ? arguments[9] : 0;
    var w = a.w,
      h = a.h,
      src = a.data,
      dst = b.data;
    cx = Math.round(cx);
    cy = Math.round(cy);
    var x1 = Math.max(0, cx - rx),
      x2 = Math.min(w - 1, cx + rx);
    var y1 = Math.max(0, cy - ry),
      y2 = Math.min(h - 1, cy + ry);
    function cost(dx, dy) {
      if (x1 + dx < 0 || x2 + dx >= w || y1 + dy < 0 || y2 + dy >= h || x1 >= x2 || y1 >= y2) return 255;
      var sum = 0,
        n = 0,
        delta = dy * w + dx;
      for (var y = y1; y <= y2; y += step) for (var i = y * w + x1, end = y * w + x2; i <= end; i += step) {
        sum += Math.abs(src[i] - dst[i + delta]);
        n++;
      }
      return sum / n;
    }
    var dx = Math.round(priorX),
      dy = Math.round(priorY),
      err = cost(dx, dy);
    function check(x, y) {
      var e = cost(x, y);
      if (e < err) {
        dx = x;
        dy = y;
        err = e;
      }
    }
    if (err > 1.3) {
      var spread = range > 6 && rx >= 8 ? 2 : 1;
      var u = dx,
        v = dy,
        r = Math.ceil(range / spread) * spread;
      // Always include zero vertical motion. With a small face, skipping
      // the correct row by even one sample can jump from an eye to a brow.
      for (var x = u - r; x <= u + r; x++) check(x, v);
      for (var y = v - r; y <= v + r; y += spread) for (var _x = u - r; _x <= u + r; _x += spread) check(_x, y);
      var bx = dx,
        by = dy;
      for (var _y = by - 1; _y <= by + 1; _y++) for (var _x2 = bx - 1; _x2 <= bx + 1; _x2++) check(_x2, _y);
    }
    var sub = function sub(p, q) {
      return Math.max(-.5, Math.min(.5, (p - q) * .5 / Math.max(1, p + q - 2 * err)));
    };
    return err < 1 ? [dx, dy, err] : [dx + sub(cost(dx - 1, dy), cost(dx + 1, dy)), dy + sub(cost(dx, dy - 1), cost(dx, dy + 1)), err];
  }
  // If translation alone leaves a large residual, verify an in-plane turn
  // on the full facial patch. Compare pixel values with bilinear sampling.
  function refit(a, b, x, y, fw, fh, tx, ty) {
    var w = a.w,
      h = a.h,
      src = a.data,
      dst = b.data;
    var left = Math.round(x - fw * .31),
      right = Math.round(x + fw * .31);
    var top = Math.round(y - fh * .30),
      bottom = Math.round(y + fh * .30);
    if (left < 0 || top < 0 || right >= w || bottom >= h) return null;
    var step = Math.max(1, Math.round(fw / 14));
    function score(dx, dy, c, s) {
      var err = 0,
        n = 0;
      for (var j = top; j <= bottom; j += step) for (var i = left; i <= right; i += step) {
        var u = x + dx + c * (i - x) - s * (j - y),
          v = y + dy + s * (i - x) + c * (j - y);
        if (u < 0 || u >= w - 1 || v < 0 || v >= h - 1) return 255;
        var k = (v | 0) * w + (u | 0),
          fx = u - (u | 0),
          fy = v - (v | 0);
        var l = (1 - fx) * dst[k] + fx * dst[k + 1],
          r = (1 - fx) * dst[k + w] + fx * dst[k + w + 1];
        err += Math.abs(src[j * w + i] - l * (1 - fy) - r * fy);
        n++;
      }
      return err / n;
    }
    var baseline = score(tx, ty, 1, 0);
    if (baseline < 5) return null;
    var best = baseline,
      dx = tx,
      dy = ty,
      angle = 0,
      scale = 1;
    for (var _i = 0, _arr = [-.32, -.21, -.11, 0, .11, .21, .32]; _i < _arr.length; _i++) {
      var phi = _arr[_i];
      var c = Math.cos(phi),
        s = Math.sin(phi);
      for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) {
        var u = tx + i * .65,
          v = ty + j * .65,
          d = score(u, v, c, s);
        if (d < best) {
          best = d;
          dx = u;
          dy = v;
          angle = phi;
        }
      }
    }
    var theta = angle;
    for (var _i2 = 0, _arr2 = [theta - .045, theta, theta + .045]; _i2 < _arr2.length; _i2++) {
      var _phi = _arr2[_i2];
      for (var _i3 = 0, _arr3 = [.92, .96, 1, 1.04, 1.08]; _i3 < _arr3.length; _i3++) {
        var k = _arr3[_i3];
        var _d = score(dx, dy, Math.cos(_phi) * k, Math.sin(_phi) * k);
        if (_d < best) {
          best = _d;
          scale = k;
          angle = _phi;
        }
      }
    }
    if (best > 12 || best > baseline * .82) return null;
    return [dx, dy, Math.cos(angle) * scale, Math.sin(angle) * scale, best];
  }
  function track(face, a, b, age) {
    if (!face.bounds || !face.eyes || !face.jaw || !face.contour || face.contour.length < 12) return null;
    var w = a.w,
      h = a.h,
      c = face.bounds.center,
      size = face.bounds.size;
    var x = c[0] * w,
      y = c[1] * h,
      fw = size[0] * w,
      fh = size[1] * h;
    if (fw < 6 || fh < 6 || w !== b.w || h !== b.h || !Number.isFinite(x + y + fw + fh)) return null;
    var tx = 0,
      ty = 0,
      cos = 1,
      sin = 0,
      error = 0,
      eyesAgree = false,
      adjusted = false;
    if (a !== b) {
      var radius = Math.min(26, Math.max(17, Math.round(fw * 1.19)));
      var shift = motion(a, b, x, y, Math.min(11, Math.round(fw * .36)), Math.min(12, Math.round(fh * .34)), radius, 2);
      var _shift = _slicedToArray(shift, 3);
      tx = _shift[0];
      ty = _shift[1];
      error = _shift[2];
      if (error > 8 && error < 42) {
        var fit = refit(a, b, x, y, fw, fh, tx, ty);
        if (fit) {
          var _fit = _slicedToArray(fit, 5);
          tx = _fit[0];
          ty = _fit[1];
          cos = _fit[2];
          sin = _fit[3];
          error = _fit[4];
          adjusted = true;
          eyesAgree = error < 10;
        }
      }
      if (error >= 28 || error > 15 && Math.hypot(tx, ty) > fw * .55) return null;
      var left = face.eyes.left.center,
        right = face.eyes.right.center;
      var dx = (right[0] - left[0]) * w,
        dy = (right[1] - left[1]) * h,
        dist = dx * dx + dy * dy;
      if (!adjusted && dist > 55 && error > 2) {
        var r = Math.min(5, Math.max(2, Math.round(fw * .13)));
        var l = motion(a, b, left[0] * w, left[1] * h, r, r, 3, 1, tx, ty);
        var q = motion(a, b, right[0] * w, right[1] * h, r, r, 3, 1, tx, ty);
        var ex = q[0] - l[0],
          ey = q[1] - l[1];
        if (l[2] < 20 && q[2] < 20 && Math.hypot(ex, ey) < .16 * Math.sqrt(dist) && Math.hypot(l[0] - tx, l[1] - ty) < 3 && Math.hypot(q[0] - tx, q[1] - ty) < 3) {
          eyesAgree = l[2] < 13 && q[2] < 13 && Math.hypot(l[0] - tx, l[1] - ty) < 1.6 && Math.hypot(q[0] - tx, q[1] - ty) < 1.6;
          cos += .65 * (dx * ex + dy * ey) / dist;
          sin = .65 * (dx * ey - dy * ex) / dist;
          tx = tx * .5 + (l[0] + q[0]) * .25;
          ty = ty * .5 + (l[1] + q[1]) * .25;
        }
      }
    }
    var point = function point(p) {
      return [(x + tx + cos * (p[0] * w - x) - sin * (p[1] * h - y)) / w, (y + ty + sin * (p[0] * w - x) + cos * (p[1] * h - y)) / h];
    };
    var eye = function eye(e) {
      return _objectSpread(_objectSpread({}, e), {}, {
        center: point(e.center)
      });
    };
    // A good translation of a textured patch can bridge a slow detection.
    // Require current eye agreement for moving faces and fade geometry first.
    var travel = Math.hypot(tx, ty) / fw;
    var steady = error < 6 && travel < .09;
    var aligned = steady || error < 10 && eyesAgree && travel < 1.1;
    var expiry = aligned ? maxAge : 140;
    if (age >= expiry) return null;
    var reliability = Math.min(1, (expiry - age) / 40, Math.max(0, (28 - error) / 15));
    var fresh = steady && error < 2 ? 1 : Math.max(0, Math.min(1, (140 - age) / 55));
    return _objectSpread(_objectSpread({}, face), {}, {
      confidence: reliability,
      warpConfidence: adjusted ? 0 : reliability * fresh * Math.max(0, 1 - travel * 3),
      bounds: {
        center: point(c),
        size: [size[0] * Math.hypot(cos, sin), size[1] * Math.hypot(cos, sin)]
      },
      contour: face.contour.map(point),
      protect: (face.protect || []).map(function (poly) {
        return poly.map(point);
      }),
      eyes: {
        left: eye(face.eyes.left),
        right: eye(face.eyes.right)
      },
      jaw: {
        left: point(face.jaw.left),
        right: point(face.jaw.right),
        chin: point(face.jaw.chin)
      }
    });
  }
  function publish(faces) {
    var error = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : '';
    state = {
      detected: faces.length > 0,
      faces: faces,
      lastSeen: faces.length ? Date.now() : 0,
      error: error
    };
    if (callback) callback(state);
  }
  function detect(_x3) {
    return _detect.apply(this, arguments);
  }
  function _detect() {
    _detect = _asyncToGenerator(/*#__PURE__*/_regenerator().m(function _callee(token) {
      var delay, video, time, captured, scale, w, h, ref, ac, timeout, reply, _window$environment, api, r, faces, _t;
      return _regenerator().w(function (_context) {
        while (1) switch (_context.p = _context.n) {
          case 0:
            if (!(!running || paused || token !== generation)) {
              _context.n = 1;
              break;
            }
            return _context.a(2);
          case 1:
            delay = 4;
            _context.p = 2;
            video = document.getElementById('preview--video');
            if (!(!video || !video.videoWidth || video.readyState < 2)) {
              _context.n = 3;
              break;
            }
            delay = 55;
            return _context.a(2);
          case 3:
            time = mediaTime(video);
            if (!(requestTime === time && lastVideo === video)) {
              _context.n = 4;
              break;
            }
            delay = 6;
            return _context.a(2);
          case 4:
            requestTime = time;
            captured = now();
            scale = Math.min(1, 336 / Math.max(video.videoWidth, video.videoHeight));
            w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
            if (sample.width !== w || sample.height !== h) {
              sample.width = w;
              sample.height = h;
            }
            sampleCtx.drawImage(video, 0, 0, w, h);
            ref = luma(video, sample);
            ac = controller = new AbortController();
            timeout = setTimeout(function () {
              return ac.abort();
            }, 900);
            _context.p = 5;
            stats.requests++;
            api = (((_window$environment = window.environment) === null || _window$environment === void 0 || (_window$environment = _window$environment.publicFolders) === null || _window$environment === void 0 ? void 0 : _window$environment.api) || 'api').replace(/\/$/, '');
            _context.n = 6;
            return fetch(api + '/alignCheck.php', {
              method: 'POST',
              signal: ac.signal,
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                image: sample.toDataURL('image/jpeg', .79)
              }),
              cache: 'no-store'
            });
          case 6:
            r = _context.v;
            if (r.ok) {
              _context.n = 7;
              break;
            }
            throw Error('align');
          case 7:
            _context.n = 8;
            return r.json();
          case 8:
            reply = _context.v;
          case 9:
            _context.p = 9;
            clearTimeout(timeout);
            return _context.f(9);
          case 10:
            if (!(token !== generation)) {
              _context.n = 11;
              break;
            }
            return _context.a(2);
          case 11:
            stats.latency = now() - captured;
            faces = (reply.faces || []).filter(function (f) {
              var _f$bounds;
              return (_f$bounds = f.bounds) === null || _f$bounds === void 0 ? void 0 : _f$bounds.size;
            }).sort(function (l, r) {
              return r.bounds.size[0] - l.bounds.size[0];
            }).slice(0, 2);
            if (!faces.length || stats.latency > maxAge) {
              anchor = null;
              publish([], reply.reason || '');
              delay = reply.reason === 'service_unreachable' ? 350 : 12;
            } else {
              stats.detections++;
              anchor = {
                ref: ref,
                faces: faces,
                captured: captured
              };
              publish(faces);
              delay = Math.max(0, 14 - stats.latency);
            }
            _context.n = 13;
            break;
          case 12:
            _context.p = 12;
            _t = _context.v;
            if (token === generation) {
              anchor = null;
              publish([], 'service_unavailable');
              delay = 180;
            }
          case 13:
            _context.p = 13;
            if (token === generation && running && !paused) timer = setTimeout(function () {
              return detect(token);
            }, delay);
            return _context.f(13);
          case 14:
            return _context.a(2);
        }
      }, _callee, null, [[5,, 9, 10], [2, 12, 13, 14]]);
    }));
    return _detect.apply(this, arguments);
  }
  function clear() {
    var _controller;
    generation++;
    clearTimeout(timer);
    (_controller = controller) === null || _controller === void 0 || _controller.abort();
    controller = null;
    requestTime = -1;
    anchor = null;
    lastSample = null;
    lastVideo = null;
    state = empty();
  }
  function renderFaces(video, frame) {
    if (!anchor || paused || !running || !(video !== null && video !== void 0 && video.videoWidth) || video.readyState < 2) return [];
    var age = stats.age = now() - anchor.captured;
    if (age >= maxAge) return [];
    var sample = luma(video, frame);
    if (anchor.sample === sample) return anchor.output;
    stats.motionFrames++;
    var faces = anchor.faces.map(function (f) {
      return track(f, anchor.ref, sample, age);
    }).filter(Boolean);
    stats.rejected += anchor.faces.length - faces.length;
    anchor.sample = sample;
    anchor.output = faces;
    return faces;
  }
  window.faceBeautyTracker = {
    start: function start(cb) {
      clear();
      callback = cb;
      running = true;
      paused = false;
      detect(generation);
    },
    pause: function pause() {
      paused = true;
      clear();
    },
    resume: function resume() {
      if (running && paused) {
        paused = false;
        detect(generation);
      }
    },
    stop: function stop() {
      running = false;
      paused = false;
      clear();
      callback = null;
    },
    getRenderFace: function getRenderFace(v) {
      return renderFaces(v)[0] || null;
    },
    getRenderFaces: renderFaces,
    getState: function getState() {
      return state;
    },
    revision: function revision() {
      return anchor && now() - anchor.captured < maxAge ? 1 : 0;
    },
    stats: stats
  };
})();