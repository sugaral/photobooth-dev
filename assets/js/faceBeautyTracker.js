"use strict";

/* eslint no-var: "off", curly: "off", no-unused-vars: "off", n/no-unsupported-features/node-builtins: "off" */

/**
 * Supplies smoothed face landmarks for the live beauty renderer.
 * Detection is intentionally throttled; rendering stays on the browser's
 * animation clock so a slow detector cannot block the camera preview.
 */
(function () {
  'use strict';

  var tracker = {
    running: false,
    paused: false,
    pending: false,
    timer: null,
    abortController: null,
    callback: null,
    canvas: null,
    context: null,
    state: {
      detected: false,
      faces: [],
      lastSeen: 0,
      error: ''
    }
  };

  // Keep detection high-frequency while the 60FPS optical offset tracker bridges
  // any in-flight HTTP or camera frame interval so whitening stays locked onto moving skin.
  var intervalMs = 25;
  var lostHoldMs = 450;
  var baseSmoothing = 0.72;
  var optState = {
    canvas: null,
    ctx: null,
    w: 72,
    h: 40,
    prevLuma: null,
    currLuma: null,
    capLuma: null,
    lastVideoTime: -1,
    dx: 0,
    dy: 0,
    lastFaceRef: null
  };
  function ensureOptSize(vw, vh) {
    var w = 72;
    var h = vw > 0 && vh > 0 ? Math.max(24, Math.min(72, Math.round(w * vh / vw))) : 40;
    if (!optState.canvas) {
      optState.canvas = document.createElement('canvas');
      optState.ctx = optState.canvas.getContext('2d', {
        willReadFrequently: true
      });
    }
    if (optState.w !== w || optState.h !== h || !optState.currLuma || optState.currLuma.length !== w * h) {
      optState.w = w;
      optState.h = h;
      optState.canvas.width = w;
      optState.canvas.height = h;
      optState.prevLuma = null;
      optState.capLuma = null;
      optState.currLuma = new Uint8Array(w * h);
      optState.dx = 0;
      optState.dy = 0;
    }
    return optState;
  }
  function sampleLuma(source, targetArr, w, h) {
    optState.ctx.drawImage(source, 0, 0, w, h);
    var data = optState.ctx.getImageData(0, 0, w, h).data;
    if (!targetArr || targetArr.length !== w * h) {
      targetArr = new Uint8Array(w * h);
    }
    for (var i = 0, p = 0; i < targetArr.length; i += 1, p += 4) {
      targetArr[i] = data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29 >> 8;
    }
    return targetArr;
  }
  function computePatchShift(srcLuma, dstLuma, w, h, cxNorm, cyNorm, fwNorm, fhNorm, searchR) {
    if (!srcLuma || !dstLuma || srcLuma.length !== w * h || dstLuma.length !== w * h) {
      return [0, 0];
    }
    var cx = Math.round(cxNorm * w);
    var cy = Math.round(cyNorm * h);
    var rx = Math.max(3, Math.min(10, Math.round((fwNorm || 0.25) * w * 0.36)));
    var ry = Math.max(3, Math.min(12, Math.round((fhNorm || 0.35) * h * 0.38)));
    var x0 = Math.max(searchR, cx - rx);
    var x1 = Math.min(w - 1 - searchR, cx + rx);
    var y0 = Math.max(searchR, cy - ry);
    var y1 = Math.min(h - 1 - searchR, cy + ry);
    if (x1 <= x0 + 2 || y1 <= y0 + 2) return [0, 0];

    var step = (x1 - x0) * (y1 - y0) > 120 ? 2 : 1;
    function evalSad(ox, oy) {
      var sad = 0;
      var count = 0;
      for (var y = y0; y <= y1; y += step) {
        var rowSrc = y * w;
        var rowDst = (y + oy) * w + ox;
        for (var x = x0; x <= x1; x += step) {
          var d = srcLuma[rowSrc + x] - dstLuma[rowDst + x];
          sad += d < 0 ? -d : d;
          count += 1;
        }
      }
      return { sad: sad, count: count };
    }

    var zeroRes = evalSad(0, 0);
    var count = Math.max(1, zeroRes.count);
    var zeroSad = zeroRes.sad;
    if (zeroSad / count < 1.2) return [0, 0];

    var bestSad = zeroSad;
    var bestDx = 0;
    var bestDy = 0;
    for (var dy = -searchR; dy <= searchR; dy += 1) {
      for (var dx = -searchR; dx <= searchR; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        var s = evalSad(dx, dy).sad;
        if (s < bestSad) {
          bestSad = s;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    // Reject noisy lighting jitter unless motion match clearly improves SAD over stationary
    if ((bestDx === 0 && bestDy === 0) || bestSad >= zeroSad * 0.90 - count * 0.35) {
      return [0, 0];
    }

    var subDx = bestDx;
    var subDy = bestDy;
    if (Math.abs(bestDx) < searchR) {
      var sL = evalSad(bestDx - 1, bestDy).sad;
      var sR = evalSad(bestDx + 1, bestDy).sad;
      var denomX = sL + sR - 2 * bestSad;
      if (denomX > 0) subDx += Math.max(-0.5, Math.min(0.5, 0.5 * (sL - sR) / denomX));
    }
    if (Math.abs(bestDy) < searchR) {
      var sU = evalSad(bestDx, bestDy - 1).sad;
      var sD = evalSad(bestDx, bestDy + 1).sad;
      var denomY = sU + sD - 2 * bestSad;
      if (denomY > 0) subDy += Math.max(-0.5, Math.min(0.5, 0.5 * (sU - sD) / denomY));
    }
    return [subDx / w, subDy / h];
  }
  function shiftFace(face, shiftX, shiftY) {
    if (!face || !face.bounds || !face.bounds.center) return face;
    if (Math.abs(shiftX) < 1e-5 && Math.abs(shiftY) < 1e-5) return face;
    return {
      bounds: {
        center: [face.bounds.center[0] + shiftX, face.bounds.center[1] + shiftY],
        size: face.bounds.size
      },
      eyes: face.eyes && face.eyes.left && face.eyes.right ? {
        left: {
          center: [face.eyes.left.center[0] + shiftX, face.eyes.left.center[1] + shiftY],
          width: face.eyes.left.width,
          height: face.eyes.left.height
        },
        right: {
          center: [face.eyes.right.center[0] + shiftX, face.eyes.right.center[1] + shiftY],
          width: face.eyes.right.width,
          height: face.eyes.right.height
        }
      } : face.eyes,
      jaw: face.jaw ? {
        left: [face.jaw.left[0] + shiftX, face.jaw.left[1] + shiftY],
        right: [face.jaw.right[0] + shiftX, face.jaw.right[1] + shiftY],
        chin: [face.jaw.chin[0] + shiftX, face.jaw.chin[1] + shiftY]
      } : face.jaw
    };
  }
  function getEndpoint() {
    var apiRoot = '';
    if (window.environment && window.environment.publicFolders && window.environment.publicFolders.api) {
      apiRoot = window.environment.publicFolders.api;
    }
    if (!apiRoot) apiRoot = 'api';
    return apiRoot.replace(/\/$/, '') + '/alignCheck.php';
  }
  function getVideo() {
    return document.getElementById('preview--video');
  }
  function ensureCanvas() {
    if (!tracker.canvas) {
      tracker.canvas = document.createElement('canvas');
      tracker.context = tracker.canvas.getContext('2d', {
        willReadFrequently: false
      });
    }
    return tracker.canvas;
  }
  function captureFrame() {
    var video = getVideo();
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;

    // 256px allows sub-20ms MediaPipe detection & tiny payload while preserving full normalized precision
    var maxDimension = 256;
    var scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    var width = Math.max(160, Math.round(video.videoWidth * scale));
    var height = Math.max(120, Math.round(video.videoHeight * scale));
    var canvas = ensureCanvas();
    canvas.width = width;
    canvas.height = height;
    try {
      tracker.context.drawImage(video, 0, 0, width, height);
      ensureOptSize(video.videoWidth, video.videoHeight);
      optState.capLuma = sampleLuma(canvas, optState.capLuma, optState.w, optState.h);
      return canvas.toDataURL('image/jpeg', 0.45);
    } catch (error) {
      tracker.state.error = 'capture_failed';
      return null;
    }
  }
  function blendPoint(previous, next, k) {
    if (!previous || !next) return next;
    var alpha = k !== undefined ? k : baseSmoothing;
    return [previous[0] + (next[0] - previous[0]) * alpha, previous[1] + (next[1] - previous[1]) * alpha];
  }
  function blendFace(previous, next) {
    if (!previous) {
      next._time = Date.now();
      next._vx = 0;
      next._vy = 0;
      return next;
    }
    var oldCenter = faceCenter(previous);
    var newCenter = faceCenter(next);
    var distance = Math.hypot(oldCenter[0] - newCenter[0], oldCenter[1] - newCenter[1]);
    
    // Dynamic adaptive alpha: when moving fast, snap quickly (up to 0.88); when static, stabilize at 0.55
    var alpha = Math.min(0.88, Math.max(0.55, distance * 6.0));
    var now = Date.now();
    var dt = Math.max(0.016, (now - (previous._time || now)) / 1000);
    
    var result = {
      contour: [],
      protect: next.protect || (previous ? previous.protect : []),
      eyes: next.eyes || previous.eyes,
      bounds: next.bounds || previous.bounds,
      jaw: next.jaw || (previous ? previous.jaw : null),
      _time: now,
      _vx: (newCenter[0] - oldCenter[0]) / dt,
      _vy: (newCenter[1] - oldCenter[1]) / dt
    };
    var oldContour = previous.contour || [];
    var newContour = next.contour || [];
    for (var i = 0; i < newContour.length; i += 1) {
      result.contour.push(blendPoint(oldContour[i], newContour[i], alpha));
    }
    if (next.eyes && previous.eyes) {
      result.eyes = {};
      ['left', 'right'].forEach(function (side) {
        if (!next.eyes[side] || !previous.eyes[side]) {
          result.eyes[side] = next.eyes[side] || previous.eyes[side];
          return;
        }
        result.eyes[side] = {
          center: blendPoint(previous.eyes[side].center, next.eyes[side].center, alpha),
          width: previous.eyes[side].width + (next.eyes[side].width - previous.eyes[side].width) * alpha,
          height: previous.eyes[side].height + (next.eyes[side].height - previous.eyes[side].height) * alpha
        };
      });
    }
    if (next.jaw && previous.jaw) {
      result.jaw = {
        left: blendPoint(previous.jaw.left, next.jaw.left, alpha),
        right: blendPoint(previous.jaw.right, next.jaw.right, alpha),
        chin: blendPoint(previous.jaw.chin, next.jaw.chin, alpha)
      };
    }
    return result;
  }
  function faceCenter(face) {
    if (face && face.bounds && face.bounds.center) return face.bounds.center;
    return [0.5, 0.5];
  }
  function smoothFaces(nextFaces) {
    var previousFaces = tracker.state.faces || [];
    return (nextFaces || []).map(function (face, index) {
      var previous = previousFaces[index];
      if (!previous) return face;
      var oldCenter = faceCenter(previous);
      var newCenter = faceCenter(face);
      var distance = Math.hypot(oldCenter[0] - newCenter[0], oldCenter[1] - newCenter[1]);
      return distance < 0.35 ? blendFace(previous, face) : face;
    });
  }
  function publish() {
    if (typeof tracker.callback === 'function') tracker.callback(tracker.state);
  }
  function schedule(delay) {
    clearTimeout(tracker.timer);
    if (tracker.running && !tracker.paused) tracker.timer = setTimeout(detect, delay || intervalMs);
  }
  function detect() {
    if (!tracker.running || tracker.paused || tracker.pending) return;
    var image = captureFrame();
    if (!image) {
      schedule(100);
      return;
    }
    tracker.pending = true;
    if (typeof AbortController !== 'undefined') {
      tracker.abortController = new AbortController();
    }
    fetch(getEndpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        image: image
      }),
      signal: tracker.abortController ? tracker.abortController.signal : undefined,
      cache: 'no-store'
    }).then(function (response) {
      if (!response.ok) throw new Error('face_align_http_' + response.status);
      return response.json();
    }).then(function (payload) {
      if (!tracker.running) return;
      var faces = Array.isArray(payload.faces) ? payload.faces : [];
      if (faces.length) {
        var smoothed = smoothFaces(faces);
        tracker.state.faces = smoothed;
        tracker.state.detected = true;
        tracker.state.lastSeen = Date.now();
        tracker.state.error = '';

        // Compensate immediately for head motion that occurred while /align was in flight
        var video = getVideo();
        var primary = smoothed[0];
        if (video && video.readyState >= 2 && video.videoWidth && video.videoHeight && primary && primary.bounds && primary.bounds.center && optState.capLuma) {
          ensureOptSize(video.videoWidth, video.videoHeight);
          if (optState.capLuma.length === optState.w * optState.h) {
            optState.currLuma = sampleLuma(video, optState.currLuma, optState.w, optState.h);
            var flight = computePatchShift(
              optState.capLuma,
              optState.currLuma,
              optState.w,
              optState.h,
              primary.bounds.center[0],
              primary.bounds.center[1],
              primary.bounds.size ? primary.bounds.size[0] : 0.25,
              primary.bounds.size ? primary.bounds.size[1] : 0.35,
              6
            );
            optState.dx = flight[0];
            optState.dy = flight[1];
            if (!optState.prevLuma || optState.prevLuma.length !== optState.currLuma.length) {
              optState.prevLuma = new Uint8Array(optState.currLuma.length);
            }
            optState.prevLuma.set(optState.currLuma);
            optState.lastVideoTime = video.currentTime || 0;
            optState.lastFaceRef = primary;
          }
        }
      } else if (Date.now() - tracker.state.lastSeen > lostHoldMs) {
        tracker.state.faces = [];
        tracker.state.detected = false;
        tracker.state.error = payload.reason || '';
        optState.dx = 0;
        optState.dy = 0;
        optState.lastFaceRef = null;
      }
      publish();
    })["catch"](function (error) {
      if (error && error.name === 'AbortError') return;
      if (Date.now() - tracker.state.lastSeen > lostHoldMs) {
        tracker.state.faces = [];
        tracker.state.detected = false;
      }
      tracker.state.error = 'service_unavailable';
      publish();
    })["finally"](function () {
      tracker.pending = false;
      tracker.abortController = null;
      var delay = tracker.state.error === 'service_unavailable' ? 1000 : intervalMs;
      schedule(delay);
    });
  }
  window.faceBeautyTracker = {
    start: function start(callback) {
      this.stop();
      tracker.callback = callback;
      tracker.running = true;
      tracker.paused = false;
      tracker.state = {
        detected: false,
        faces: [],
        lastSeen: 0,
        error: ''
      };
      detect();
    },
    pause: function pause() {
      tracker.paused = true;
      clearTimeout(tracker.timer);
      tracker.timer = null;
      if (tracker.abortController) tracker.abortController.abort();
      tracker.abortController = null;
      tracker.pending = false;
    },
    resume: function resume() {
      if (!tracker.running || !tracker.paused) return;
      tracker.paused = false;
      detect();
    },
    stop: function stop() {
      tracker.running = false;
      tracker.paused = false;
      clearTimeout(tracker.timer);
      tracker.timer = null;
      if (tracker.abortController) tracker.abortController.abort();
      tracker.abortController = null;
      tracker.pending = false;
      tracker.callback = null;
      optState.prevLuma = null;
      optState.capLuma = null;
      optState.lastVideoTime = -1;
      optState.dx = 0;
      optState.dy = 0;
      optState.lastFaceRef = null;
      tracker.state = {
        detected: false,
        faces: [],
        lastSeen: 0,
        error: ''
      };
    },
    getRenderFace: function getRenderFace(video) {
      var primary = tracker.state.faces && tracker.state.faces.length ? tracker.state.faces[0] : null;
      if (!primary || !primary.bounds || !primary.bounds.center) return primary;
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return primary;

      ensureOptSize(video.videoWidth, video.videoHeight);
      var vTime = video.currentTime || 0;
      if (optState.lastVideoTime !== vTime || !optState.prevLuma || optState.lastFaceRef !== primary) {
        optState.currLuma = sampleLuma(video, optState.currLuma, optState.w, optState.h);
        if (optState.prevLuma && optState.lastFaceRef === primary) {
          var fw = primary.bounds.size ? primary.bounds.size[0] : 0.25;
          var fh = primary.bounds.size ? primary.bounds.size[1] : 0.35;
          var step = computePatchShift(
            optState.prevLuma,
            optState.currLuma,
            optState.w,
            optState.h,
            primary.bounds.center[0] + optState.dx,
            primary.bounds.center[1] + optState.dy,
            fw,
            fh,
            4
          );
          var maxX = Math.max(0.10, fw * 0.75);
          var maxY = Math.max(0.10, fh * 0.75);
          optState.dx = Math.max(-maxX, Math.min(maxX, optState.dx + step[0]));
          optState.dy = Math.max(-maxY, Math.min(maxY, optState.dy + step[1]));
        } else if (optState.lastFaceRef !== primary) {
          optState.dx = 0;
          optState.dy = 0;
        }
        var tmp = optState.prevLuma;
        optState.prevLuma = optState.currLuma;
        optState.currLuma = tmp || new Uint8Array(optState.w * optState.h);
        optState.lastVideoTime = vTime;
        optState.lastFaceRef = primary;
      }
      return shiftFace(primary, optState.dx, optState.dy);
    },
    getState: function getState() {
      return tracker.state;
    }
  };
})();