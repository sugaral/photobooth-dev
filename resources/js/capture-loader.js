"use strict";

/* ===== 加载动画 v2：半调点阵肖像 → 扫描显影 → 抠图剥离 → 换脸变形（嵌入主流程版） ===== */
/* eslint-disable */
(function (root) {
  'use strict';

  var clamp = function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  };
  var ease = function ease(t) {
    return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  };
  var sm = function sm(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  /* 两个人物的参数（可相互渐变） */
  var PA = {
    hw: .58,
    hh: .80,
    hrw: .80,
    hrh: 1.0,
    hl: 1.05,
    ex: .24,
    ey: -.12,
    my: .42,
    mw: .17,
    br: .12
  };
  var PB = {
    hw: .65,
    hh: .74,
    hrw: .72,
    hrh: .84,
    hl: -.2,
    ex: .27,
    ey: -.08,
    my: .38,
    mw: .24,
    br: .15
  };
  var KEYS = Object.keys(PA),
    P = {};
  var out = {
    v: 0,
    s: 0
  };
  function sample(x, y, m) {
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      P[k] = PA[k] + (PB[k] - PA[k]) * m;
    }
    var v = 0,
      s = 0,
      t;
    // 肩
    var ds = Math.sqrt(Math.pow(x / 1.25, 2) + Math.pow((y - 1.6) / .8, 2));
    t = 1 - sm(.92, 1, ds);
    if (t > 0) {
      v = .62 * t + .12 * Math.sin(y * 18) * t;
      s = t;
    }
    // 颈
    t = (1 - sm(.17, .22, Math.abs(x))) * sm(.45, .6, y) * (1 - sm(.95, 1.1, y));
    if (t > 0) {
      v = Math.max(v, .38 * t);
      s = Math.max(s, t);
    }
    // 头发（后）
    var dh = Math.sqrt(Math.pow(x / P.hrw, 2) + Math.pow((y + .12) / P.hrh, 2));
    var hairIn = 1 - sm(.93, 1, dh);
    var hb = hairIn * (1 - sm(P.hl - .06, P.hl + .06, y));
    if (hb > 0) {
      v += (.9 - v) * hb;
      s = Math.max(s, hb);
    }
    // 脸
    var df = Math.sqrt(Math.pow(x / P.hw, 2) + Math.pow((y + .05) / P.hh, 2));
    var fi = 1 - sm(.94, 1, df);
    if (fi > 0) {
      var ink = .14 + .24 * sm(-.6, .7, x) + .1 * sm(.2, .9, y);
      var fringe = 1 - sm(-P.hh * .5 - .06 + .09 * Math.cos(x * 4), -P.hh * .5 + .06 + .09 * Math.cos(x * 4), y);
      fringe *= hairIn;
      var fv = ink + (.9 - ink) * fringe;
      // 五官
      for (var sg = -1; sg <= 1; sg += 2) {
        var de = Math.sqrt(Math.pow((x - sg * P.ex) / .12, 2) + Math.pow((y - P.ey) / .05, 2));
        fv = Math.max(fv, .95 * (1 - sm(.6, 1, de)));
        var yb = P.ey - P.br - .035 * Math.cos((x - sg * P.ex) * 7);
        var db = Math.sqrt(Math.pow((x - sg * P.ex) / .16, 2) + Math.pow((y - yb) / .022, 2));
        fv = Math.max(fv, .85 * (1 - sm(.6, 1, db)));
      }
      var dn = Math.sqrt(Math.pow((x - .03) / .028, 2) + Math.pow((y - (P.ey + .17)) / .13, 2));
      fv = Math.max(fv, .5 * (1 - sm(.5, 1, dn)));
      var dm = Math.sqrt(Math.pow(x / P.mw, 2) + Math.pow((y - P.my) / .04, 2));
      fv = Math.max(fv, .8 * (1 - sm(.55, 1, dm)));
      v += (fv - v) * fi;
      s = Math.max(s, fi);
    }
    out.v = v;
    out.s = s;
    return out;
  }
  var STAGES = [[0, '检测人脸'], [.2, '扫描显影'], [.45, '智能抠图'], [.72, '人像融合'], [.97, '渲染完成']];
  function PhotoboothCaptureLoader(rootEl) {
    this.el = rootEl || document.getElementById('pbCaptureLoader') || document.getElementById('loader');
    this.cv = this.el ? this.el.querySelector('canvas') : null;
    this.ctx = this.cv ? this.cv.getContext('2d') : null;
    this.elNum = this.el ? this.el.querySelector('.ld-num') : null;
    this.elBar = this.el ? this.el.querySelector('.ld-bar i') : null;
    this.elStage = this.el ? this.el.querySelector('.ld-stage') : null;
    this.elNo = this.el ? this.el.querySelector('.ld-stage-no') : null;
    this.elSub = this.el ? this.el.querySelector('.sub') : null;
    this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    this.W = 0;
    this.H = 0;
    this.S = 160;
    this.cx = 0;
    this.cy = 0;
    this.g = 10;
    this.maxD = 400;
    this.dots = [];
    this.specks = [];
    this.running = false;
    this.rafId = null;
    this.T0 = 0;
    this.lastNow = 0;
    this.MIN = 3600;
    this.loaded = false;
    this.realFloor = 0;
    this.shown = 0;
    this.doneAt = 0;
    this.finishTimer = null;
    this.exitCallback = null;
    this.exiting = false;
    this._onResize = this.init.bind(this);
    this._frame = this.frame.bind(this);
  }
  PhotoboothCaptureLoader.prototype.init = function () {
    if (!this.el || !this.cv || !this.ctx) return;
    this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    var W = this.el.clientWidth || window.innerWidth;
    var H = this.el.clientHeight || window.innerHeight;
    if (W < 60 || H < 60) {
      W = window.innerWidth;
      H = window.innerHeight;
    }
    this.W = W;
    this.H = H;
    this.cv.width = W * this.DPR;
    this.cv.height = H * this.DPR;
    this.ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    this.S = Math.min(W, H) * .34;
    this.cx = W / 2;
    this.cy = H * .42;
    this.g = clamp(Math.round(Math.min(W, H) / 68), 8, 14);
    this.maxD = Math.hypot(W, H) / 2;
    this.dots = [];
    this.bgDots = [];
    var rowH = this.g * .866,
      r = 0;
    for (var y = rowH / 2; y < H + this.g; y += rowH, r++) {
      for (var x = r % 2 ? this.g / 2 : 0; x < W + this.g; x += this.g) {
        var ux = (x - this.cx) / this.S;
        var uy = (y - this.cy) / this.S;
        var dd = Math.hypot(x - this.cx, y - this.cy);
        var rn = Math.random();
        var inBox = Math.abs(ux) < 1.38 && uy > -1.25 && uy < 2.38;
        if (inBox) {
          var o0 = sample(ux, uy, 0);
          var o1 = sample(ux, uy, 1);
          if (o0.s > 0.08 || o1.s > 0.08) {
            // Compute anatomical build threshold so silhouette forms first, then facial features, then torso fill
            var dfHead = Math.sqrt(Math.pow(ux / 0.62, 2) + Math.pow((uy + 0.05) / 0.78, 2));
            var nearEyeL = Math.hypot(ux + 0.25, (uy + 0.10) * 1.4);
            var nearEyeR = Math.hypot(ux - 0.25, (uy + 0.10) * 1.4);
            var nearMouth = Math.hypot(ux, (uy - 0.40) * 1.8);
            var isFeature = nearEyeL < 0.22 || nearEyeR < 0.22 || nearMouth < 0.22 || Math.abs(ux) < 0.07 && uy > -0.15 && uy < 0.22;
            var isContour = Math.abs(dfHead - 0.92) < 0.16 && uy < 0.85;
            var buildStart;
            if (isContour) {
              buildStart = 0.02 + rn * 0.18;
            } else if (isFeature) {
              buildStart = 0.14 + rn * 0.22;
            } else if (uy < 0.65) {
              buildStart = 0.18 + clamp((uy + 1.0) / 1.8, 0, 1) * 0.34 + rn * 0.14;
            } else {
              buildStart = 0.36 + clamp((uy - 0.65) / 1.6, 0, 1) * 0.32 + rn * 0.14;
            }
            var ang = Math.atan2(uy, ux) + (rn - 0.5) * 1.35;
            var distOut = this.S * (0.42 + rn * 0.92);
            this.dots.push({
              x: x,
              y: y,
              ux: ux,
              uy: uy,
              d: dd,
              rn: rn,
              phase: rn * 6.2832,
              spinDir: rn > 0.5 ? 1 : -1,
              sx: x + Math.cos(ang) * distOut,
              sy: y + Math.sin(ang) * distOut * 0.85 - this.S * 0.12,
              buildStart: clamp(buildStart, 0.02, 0.76)
            });
            continue;
          }
        }
        if (rn < 0.16 && dd < this.S * 2.15) {
          this.bgDots.push({
            x: x,
            y: y,
            ux: ux,
            uy: uy,
            d: dd,
            rn: rn
          });
        }
      }
    }
    this.specks = [];
    for (var i = 0; i < 80; i++) {
      this.specks.push({
        x: Math.random() * W,
        y: Math.random() * H,
        vy: -(Math.random() * .45 + .12),
        r: Math.random() * 1.7 + .5,
        ph: Math.random() * 7
      });
    }
  };
  PhotoboothCaptureLoader.prototype.start = function (opts) {
    opts = opts || {};
    if (!this.el) return;
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.el.classList.remove('is-exiting');
    this.el.classList.remove('is-prompting');
    this.hidePrompt();
    this.init();

    // Pace animation naturally to reflect expected operation duration while awaiting real completion
    this.MIN = opts.mode === 'ai_swap' ? 6800 : 1200;
    this.T0 = performance.now();
    this.lastNow = this.T0;
    this.loaded = false;
    this.realFloor = clamp((opts.initialProgress || 0) / 100, 0, 0.92);
    this.shown = Math.max(0.12, this.realFloor);
    this.doneAt = 0;
    this.exitCallback = null;
    this.exiting = false;
    if (this.elSub) {
      this.elSub.textContent = opts.subText || 'AI 抠图 · 换脸引擎初始化';
    }
    if (this.elNum) this.elNum.textContent = String(Math.round(this.shown * 100));
    if (this.elBar) this.elBar.style.width = this.shown * 100 + '%';
    if (this.elStage) this.elStage.textContent = STAGES[0][1];
    if (this.elNo) this.elNo.textContent = '01';
    window.removeEventListener('resize', this._onResize);
    window.addEventListener('resize', this._onResize);

    // Paint frame 0 synchronously before showing the overlay to eliminate initial blank flash
    this.running = true;
    this.frame(this.T0);
    this.el.style.display = 'block';
  };

  // Update floor progress from actual HTTP pipeline milestones without changing visual animation style
  PhotoboothCaptureLoader.prototype.setProgress = function (pct, subText) {
    var v = clamp((pct || 0) / 100, 0, 0.93);
    if (v > this.realFloor) this.realFloor = v;
    if (subText && this.elSub) this.elSub.textContent = subText;
  };
  PhotoboothCaptureLoader.prototype.hidePrompt = function () {
    if (!this.el) return;
    var promptEl = this.el.querySelector('#pbLoaderPrompt');
    if (promptEl) promptEl.style.display = 'none';
    this.el.classList.remove('is-prompting');
  };
  PhotoboothCaptureLoader.prototype.showPrompt = function (opts) {
    opts = opts || {};
    if (!this.el) return;
    this.running = false;
    this.hidePrompt();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    this.el.classList.remove('is-exiting');
    this.el.classList.add('is-prompting');
    this.el.style.display = 'block';
    var promptEl = this.el.querySelector('#pbLoaderPrompt');
    var iconEl = this.el.querySelector('.pb-loader-prompt-icon i');
    var titleEl = this.el.querySelector('#pbLoaderPromptTitle');
    var subEl = this.el.querySelector('#pbLoaderPromptSub');
    var retryBtn = this.el.querySelector('#pbLoaderRetryBtn');
    var homeBtn = this.el.querySelector('#pbLoaderHomeBtn');
    if (iconEl) iconEl.className = 'fa ' + (opts.icon || 'fa-glasses');
    if (titleEl) titleEl.textContent = opts.title || '请取下眼镜，重新开始拍摄';
    if (subEl) subEl.textContent = opts.sub || '为保证拍照与 AI 换脸效果，请先摘下眼镜再重新拍摄';
    if (this.elStage) this.elStage.textContent = opts.stageLabel || '请取下眼镜 · REMOVE GLASSES';
    if (this.elSub) this.elSub.textContent = opts.title || '请取下眼镜，重新开始拍摄';
    var self = this;
    if (retryBtn) {
      retryBtn.innerHTML = '<i class="fa fa-camera"></i> ' + (opts.retryText || '重新开始拍摄');
      retryBtn.onclick = function () {
        self.stop(false);
        if (typeof opts.onRetry === 'function') opts.onRetry();
      };
    }
    if (homeBtn) {
      homeBtn.onclick = function () {
        self.stop(false);
        if (typeof opts.onHome === 'function') opts.onHome();
      };
    }
    if (promptEl) promptEl.style.display = 'flex';
  };
  PhotoboothCaptureLoader.prototype.finish = function (onHidden) {
    if (!this.el || !this.running) {
      if (typeof onHidden === 'function') onHidden();
      return;
    }
    this.loaded = true;
    this.exitCallback = typeof onHidden === 'function' ? onHidden : null;
  };
  PhotoboothCaptureLoader.prototype.stop = function (withFade, onHidden) {
    this.running = false;
    this.hidePrompt();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    window.removeEventListener('resize', this._onResize);
    if (!this.el) {
      if (typeof onHidden === 'function') onHidden();
      return;
    }
    if (withFade) {
      var el = this.el;
      el.classList.add('is-exiting');
      this.finishTimer = setTimeout(function () {
        el.style.display = 'none';
        el.classList.remove('is-exiting');
        if (typeof onHidden === 'function') onHidden();
      }, 380);
    } else {
      this.el.classList.remove('is-exiting');
      this.el.style.display = 'none';
      if (typeof onHidden === 'function') onHidden();
    }
  };
  PhotoboothCaptureLoader.prototype.frame = function (now) {
    if (!this.running || !this.ctx) return;
    var el = now - this.T0;
    var dt = clamp((now - this.lastNow) / 1000, 0.008, 0.05);
    this.lastNow = now;
    var t = el / 1000;

    // Pacing driven smoothly by actual loading state:
    // - Before completion: progresses linearly to ~72%, then eases slowly toward 93% (never freezes abruptly).
    // - After backend finishes (loaded === true): accelerates smoothly to 100% and emits completion ripple.
    var target;
    if (!this.loaded) {
      var u = el / this.MIN;
      var timeTarget = u <= 0.72 ? u : 0.72 + 0.21 * (1 - Math.exp(-(u - 0.72) * 1.45));
      target = clamp(Math.max(timeTarget, this.realFloor), 0, 0.93);
      this.shown += (target - this.shown) * (1 - Math.exp(-dt * 6.5));
    } else {
      target = 1.0;
      this.shown += (target - this.shown) * (1 - Math.exp(-dt * 12.5));
      if (this.shown > 0.994) this.shown = 1.0;
    }
    var p = this.shown;
    if (this.elNum) this.elNum.textContent = Math.round(p * 100);
    if (this.elBar) this.elBar.style.width = p * 100 + '%';
    var si = 0;
    for (var s = STAGES.length - 1; s >= 0; s--) {
      if (p >= STAGES[s][0]) {
        si = s;
        break;
      }
    }
    if (this.elStage && this.elStage.textContent !== STAGES[si][1]) {
      this.elStage.textContent = STAGES[si][1];
      if (this.elNo) this.elNo.textContent = '0' + (si + 1);
    }
    var W = this.W,
      H = this.H,
      S = this.S,
      cx = this.cx,
      cy = this.cy,
      g = this.g,
      maxD = this.maxD;
    var ctx = this.ctx,
      dots = this.dots,
      bgDots = this.bgDots || [],
      specks = this.specks;
    var introP = clamp(p / .22, 0, 1);
    var scanP = clamp((p - .16) / .32, 0, 1);
    var matteP = clamp((p - .46) / .26, 0, 1);
    var swapP = clamp((p - .72) / .24, 0, 1);
    var scanY = -60 + scanP * (H + 120);
    var gm = ease(swapP);
    ctx.clearRect(0, 0, W, H);

    /* 飘浮微粒 */
    for (var q = 0; q < specks.length; q++) {
      var sp = specks[q];
      sp.y += sp.vy;
      sp.x += Math.sin(t + sp.ph) * .15;
      if (sp.y < -4) {
        sp.y = H + 4;
        sp.x = Math.random() * W;
      }
      ctx.fillStyle = 'rgba(109,249,220,' + (.2 + .18 * Math.sin(t * 2 + sp.ph)) + ')';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.r, 0, 7);
      ctx.fill();
    }

    /* 底部流线 */
    var wv = clamp(p * 3, 0, 1);
    ctx.lineWidth = 1;
    for (var w = 0; w < 5; w++) {
      ctx.strokeStyle = 'hsla(' + (225 + w * 22) + ',80%,62%,' + .22 * wv + ')';
      ctx.beginPath();
      for (var xx = 0; xx <= W; xx += 12) {
        var yy = H * .8 + Math.sin(xx / W * 6 + t * (.8 + w * .15) + w) * 22 * (1 + w * .25) + w * 6;
        xx ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy);
      }
      ctx.stroke();
    }

    /* 外围辅助环境粒子（随人物凝聚淡出） */
    var bgFade = 1 - ease(clamp(matteP * 1.4, 0, 1));
    if (bgFade > 0.02) {
      for (var bi = 0; bi < bgDots.length; bi++) {
        var bd = bgDots[bi];
        var bvis = clamp(introP * 1.6 - bd.d / maxD * 0.8, 0, 1) * bgFade;
        if (bvis <= 0.02) continue;
        var br = g * 0.19 * bvis;
        var bang = Math.atan2(bd.y - cy, bd.x - cx);
        var bpush = (1 - bgFade) * (24 + bd.rn * 45);
        ctx.fillStyle = 'rgba(148,197,255,' + 0.28 * bvis + ')';
        ctx.beginPath();
        ctx.arc(bd.x + Math.cos(bang) * bpush, bd.y + Math.sin(bang) * bpush, br, 0, 6.2832);
        ctx.fill();
      }
    }

    /* 渐进凝聚人物粒子点阵（随进度条从离散游离向五官/轮廓/肩颈逐步完善锁定） */
    var yaw = Math.sin(t * .9) * .018;
    var wave = (swapP * 1.7 - .35) * 2 - 1;
    for (var n = 0; n < dots.length; n++) {
      var d = dots[n];
      var m = ease(clamp((wave - d.ux) * 1.2 + .5 + (swapP > 0 ? 0 : -1), 0, 1));
      if (swapP <= 0) m = 0;
      if (swapP >= 1) m = 1;
      var o = sample(d.ux, d.uy + yaw * d.ux, m);
      if (o.s <= 0.05) continue;

      // Per-particle progressive arrival synchronized cleanly with progress p (0 -> 1)
      var rawProg = clamp((p - d.buildStart) / 0.24, 0, 1);
      var kArrive = 1 - Math.pow(1 - rawProg, 3); // easeOutCubic

      // Ambient drift before locking into target portrait coordinate
      var driftAmp = (1 - kArrive) * (10 + d.rn * 12);
      var driftX = Math.sin(t * 1.7 + d.phase) * driftAmp;
      var driftY = Math.cos(t * 1.4 + d.phase * 1.3) * driftAmp;
      // Gentle orbital arc during convergence
      var arcLift = Math.sin(kArrive * Math.PI) * S * 0.08 * d.spinDir;
      var dx = d.x - d.sx;
      var dy = d.y - d.sy;
      var dLen = Math.hypot(dx, dy) || 1;
      var px = d.sx + dx * kArrive + -dy / dLen * arcLift + driftX;
      var py = d.sy + dy * kArrive + dx / dLen * arcLift + driftY;
      var targetR = g * 0.54 * Math.sqrt(clamp(o.v * o.s, 0, 1));
      var r = (1.15 + (targetR - 1.15) * kArrive) * clamp(p * 6.0 + 0.15, 0.25, 1.0);
      if (r < 0.35) continue;
      var justLocked = rawProg > 0.15 && rawProg < 0.92;
      var nearScan = scanP > 0 && scanP < 1 && Math.abs(py - scanY) < 24;
      var alpha = clamp(0.18 + 0.82 * kArrive, 0.18, 1.0) * clamp(o.s * 1.4, 0.35, 1.0);
      var sat = justLocked ? 82 : 28 + 56 * Math.max(matteP, kArrive * 0.7);
      var hue = 202 - 36 * m + d.ux * 10 - (justLocked ? 12 : 0);
      var lig = justLocked ? 74 : 58 + 20 * o.s + (1 - kArrive) * 14;
      if (nearScan) {
        sat = 95;
        lig = 78;
        hue = 172;
        r *= 1.24;
      }
      ctx.fillStyle = 'hsla(' + hue + ',' + sat + '%,' + lig + '%,' + alpha + ')';
      ctx.beginPath();
      ctx.arc(px, py, r, 0, 6.2832);
      ctx.fill();
    }

    /* 扫描线 */
    if (scanP > 0 && scanP < 1) {
      var gr = ctx.createLinearGradient(0, scanY - 90, 0, scanY);
      gr.addColorStop(0, 'rgba(90,110,255,0)');
      gr.addColorStop(1, 'rgba(16,185,129,.14)');
      ctx.fillStyle = gr;
      ctx.fillRect(0, scanY - 90, W, 90);
      var lg = ctx.createLinearGradient(0, 0, W, 0);
      lg.addColorStop(0, 'rgba(58,107,255,0)');
      lg.addColorStop(.5, 'rgba(16,185,129,1)');
      lg.addColorStop(1, 'rgba(16,185,129,0)');
      ctx.fillStyle = lg;
      ctx.fillRect(0, scanY - 1, W, 2);
    }

    /* 抠图轮廓线 + 取景框 */
    if (matteP > 0) {
      var prm = {},
        k2;
      for (var i2 = 0; i2 < KEYS.length; i2++) {
        k2 = KEYS[i2];
        prm[k2] = PA[k2] + (PB[k2] - PA[k2]) * gm;
      }
      var hue2 = 224 - 72 * gm;
      ctx.save();
      ctx.shadowBlur = 16;
      ctx.shadowColor = 'hsla(' + hue2 + ',85%,52%,.65)';
      ctx.strokeStyle = 'hsla(' + hue2 + ',90%,55%,' + matteP + ')';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(cx, cy + -.12 * S, prm.hrw * S, prm.hrh * S, 0, Math.PI * 1.05, Math.PI * 1.95);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1.6 * S, 1.25 * S, .8 * S, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.translate(cx, cy + .1 * S);
      ctx.rotate(t * .5);
      ctx.setLineDash([3, 11]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(166,206,238,' + .36 * matteP + ')';
      ctx.beginPath();
      ctx.arc(0, 0, S * 1.15, 0, Math.PI * 2);
      ctx.stroke();
      ctx.rotate(-t * 1.1);
      ctx.setLineDash([24, 16]);
      ctx.strokeStyle = 'hsla(' + hue2 + ',80%,55%,' + .45 * matteP + ')';
      ctx.beginPath();
      ctx.arc(0, 0, S * 1.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      var bw = S * 1.0,
        bh = S * 1.45,
        bx = cx,
        by = cy + .35 * S,
        cl = 22;
      ctx.strokeStyle = 'rgba(109,249,220,' + .85 * matteP + ')';
      ctx.lineWidth = 2;
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (c) {
        var X = bx + c[0] * bw * 1.3,
          Y = by + c[1] * bh * 1.3;
        ctx.beginPath();
        ctx.moveTo(X - c[0] * cl, Y);
        ctx.lineTo(X, Y);
        ctx.lineTo(X, Y - c[1] * cl);
        ctx.stroke();
      });
    }

    /* 换脸波前 */
    if (swapP > 0 && swapP < 1) {
      var wx = cx + wave * S;
      var g2 = ctx.createLinearGradient(wx - 90, 0, wx, 0);
      g2.addColorStop(0, 'rgba(16,185,129,0)');
      g2.addColorStop(1, 'rgba(16,185,129,.22)');
      ctx.fillStyle = g2;
      ctx.fillRect(wx - 90, 0, 90, H);
      ctx.fillStyle = 'rgba(16,185,129,.92)';
      ctx.fillRect(wx, 0, 1.5, H);
    }

    /* 完成扩散环并淡出揭示成片 */
    if (p >= 1) {
      if (!this.doneAt) this.doneAt = now;
      var kk = clamp((now - this.doneAt) / 380, 0, 1);
      ctx.strokeStyle = 'rgba(16,185,129,' + (1 - kk) * .85 + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, S * (1.15 + kk * 1.55), 0, Math.PI * 2);
      ctx.stroke();
      if (kk >= 1 && !this.exiting) {
        this.exiting = true;
        this.stop(true, this.exitCallback);
        return;
      }
    }
    this.rafId = requestAnimationFrame(this._frame);
  };
  var singleton = null;
  function getInstance() {
    if (!singleton) {
      singleton = new PhotoboothCaptureLoader(document.getElementById('pbCaptureLoader') || document.getElementById('loader'));
    }
    return singleton;
  }
  root.PhotoboothCaptureLoader = {
    getInstance: getInstance,
    start: function start(opts) {
      getInstance().start(opts);
    },
    setProgress: function setProgress(pct, subText) {
      getInstance().setProgress(pct, subText);
    },
    showPrompt: function showPrompt(opts) {
      getInstance().showPrompt(opts);
    },
    hidePrompt: function hidePrompt() {
      getInstance().hidePrompt();
    },
    updateLandmarks: function updateLandmarks() {},
    finish: function finish(cb) {
      getInstance().finish(cb);
    },
    stop: function stop(withFade, cb) {
      getInstance().stop(withFade, cb);
    }
  };
})(window);