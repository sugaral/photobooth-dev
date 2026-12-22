"use strict";

/* Photobooth AI Cutout, 60FPS Contour Flow, Click-to-Composite & Custom Template Resizer */
/* globals photoboothTools */
(function ($) {
  'use strict';

  var mattingHudRaf = null;
  var mattingHudTimer = null;
  var cachedHudPreviewImg = null;
  var cachedHudPreviewUrl = '';
  var MATTING_STEP_COPY = [{
    title: '人像主体语义定位',
    sub: 'Subject & Pose Segmentation'
  }, {
    title: '发丝级 Alpha 透明通道提取',
    sub: 'Sub-pixel Hairline Alpha Matte'
  }, {
    title: '边缘去溢色与色彩净化',
    sub: 'Foreground Edge Decontamination'
  }, {
    title: '场景光影匹配与自然合层',
    sub: 'Optical Ambient Harmonization'
  }];
  var RELIGHT_STEP_COPY = [{
    title: '背景主光与色温采样',
    sub: 'Ambient Light & Color Temperature'
  }, {
    title: '三维受光场与立体阴影建模',
    sub: '3D Irradiance & Shadow Field'
  }, {
    title: '发丝轮廓光与边缘融合',
    sub: 'Rim Lighting & Edge Harmonization'
  }, {
    title: '融合光影与人像细节',
    sub: 'Neural Relight Render'
  }];
  function normalizeEngine(engine) {
    var key = String(engine || '').toLowerCase().trim();
    if (key === 'rmbg-1.4' || key === 'rmbg_14' || key === 'bria-rmbg' || key === 'bria_rmbg' || key === 'cpu_fast') return 'rmbg14';
    if (key === 'rmbg-2.0' || key === 'rmbg_2' || key === 'bria-rmbg-2.0' || key === 'feynobg') return 'rmbg2';
    if (key === 'birefnet-portrait' || key === 'birefnet_portrait' || key === 'rembg') return 'birefnet';
    if (key === 'birefnet' || key === 'rmbg2' || key === 'rmbg14') return key;
    return 'rmbg14';
  }
  function getEngineLabel(engine) {
    var key = normalizeEngine(engine);
    if (key === 'rmbg14') return 'BRIA RMBG-1.4 (CPU 极速)';
    if (key === 'rmbg2') return 'RMBG-2.0';
    return 'BiRefNet';
  }
  function describeEngineResult(res, requested) {
    var used = res && res.matting && res.matting.used_engine ? normalizeEngine(res.matting.used_engine) : normalizeEngine(requested);
    var wanted = normalizeEngine(requested);
    if (used !== wanted) {
      return '请求 ' + getEngineLabel(wanted) + '，实际回退为 ' + getEngineLabel(used);
    }
    return '已切换至 ' + getEngineLabel(used) + ' 抠图引擎';
  }
  function stopMattingHudAnim() {
    if (mattingHudRaf) {
      cancelAnimationFrame(mattingHudRaf);
      mattingHudRaf = null;
    }
    if (mattingHudTimer) {
      clearInterval(mattingHudTimer);
      mattingHudTimer = null;
    }
  }
  function resolveStagePreviewUrl(stageEl) {
    if (!stageEl) return '';
    var candidates = [stageEl.getAttribute('data-img'), stageEl.getAttribute('data-matted-composite'), stageEl.getAttribute('data-original-img'), stageEl.getAttribute('data-camera-img')];
    var imgFolder = window.environment && window.environment.publicFolders && window.environment.publicFolders.images ? window.environment.publicFolders.images : '/data/images';
    for (var i = 0; i < candidates.length; i++) {
      var rawAttr = candidates[i] ? String(candidates[i]).trim() : '';
      if (!rawAttr) continue;
      if (rawAttr.indexOf('/') !== -1 || rawAttr.startsWith('http') || rawAttr.startsWith('data:')) {
        return rawAttr;
      }
      return imgFolder.replace(/\/+$/, '') + '/' + rawAttr;
    }
    var inlineVar = stageEl.style ? stageEl.style.getPropertyValue('--stage-background-image') : '';
    var bgCss = inlineVar || getComputedStyle(stageEl).getPropertyValue('--stage-background-image') || getComputedStyle(stageEl).backgroundImage || '';
    var m = String(bgCss).match(/url\(["']?([^"')]+)["']?\)/);
    return m && m[1] ? m[1] : '';
  }
  function drawRoundRectPath(ctx, x, y, w, h, r) {
    var radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
  /* Single source of truth for cutout layer geometry.
     Mirrors bin/matting_core.py::composite_natural_portrait exactly: every rect is
     expressed in "canvas space" (the natural pixel size of the cutout photo), so the
     interactive preview and the backend composite place person and background identically.
     Offsets are ratios of the canvas width/height, matching the backend's
     offset_x_ratio / person_offset_x parameters. */
  function computeCutoutLayout(p) {
    var cw = Math.max(1, p.canvasW);
    var ch = Math.max(1, p.canvasH);
    var background = null;
    if (p.bgW > 0 && p.bgH > 0) {
      var cover = Math.max(cw / p.bgW, ch / p.bgH);
      var bw = p.bgW * cover * p.templateScale;
      var bh = p.bgH * cover * p.templateScale;
      background = {
        x: (cw - bw) * 0.5 + p.templateOffsetX * cw,
        y: (ch - bh) * 0.5 + p.templateOffsetY * ch,
        w: bw,
        h: bh
      };
    }
    var pw = cw * p.personScale;
    var ph = ch * p.personScale;
    return {
      canvasW: cw,
      canvasH: ch,
      background: background,
      person: {
        x: (cw - pw) * 0.5 + p.personOffsetX * cw,
        y: (ch - ph) * 0.5 + p.personOffsetY * ch,
        w: pw,
        h: ph
      }
    };
  }
  window.__rembgComputeCutoutLayout = computeCutoutLayout;
  function drawTransparentChecker(ctx, width, height) {
    var cell = Math.max(8, Math.round(Math.max(width, height) / 40));
    ctx.save();
    ctx.fillStyle = '#0d1e36';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#162d4d';
    for (var y = 0; y < height; y += cell) {
      for (var x = 0; x < width; x += cell) {
        if ((x / cell + y / cell) % 2 === 0) ctx.fillRect(x, y, cell, cell);
      }
    }
    ctx.restore();
  }
  function drawLiveCompositeIntoRect(ctx, comp, dx, dy, dw, dh) {
    if (!comp) return false;
    var isTransparent = !comp.currentTemplate || comp.currentTemplate === 'transparent' || comp.currentTemplate === 'none';
    var hasBg = !isTransparent && comp.activeBgImg && comp.activeBgImg.complete && comp.activeBgImg.naturalWidth > 0;
    var pEl = comp.personImg;
    var hasPerson = pEl && pEl.complete && pEl.naturalWidth > 0;
    if (!hasBg && !hasPerson) return false;
    var refW = Math.max(1, comp.frameW || dw);
    var refH = Math.max(1, comp.frameH || dh);
    var cw = hasPerson ? pEl.naturalWidth : dw;
    var ch = hasPerson ? pEl.naturalHeight : dh;
    var layout = computeCutoutLayout({
      canvasW: cw,
      canvasH: ch,
      bgW: hasBg ? comp.activeBgImg.naturalWidth : 0,
      bgH: hasBg ? comp.activeBgImg.naturalHeight : 0,
      templateScale: comp.customScale || 1,
      templateOffsetX: (comp.customOffsetX || 0) / refW,
      templateOffsetY: (comp.customOffsetY || 0) / refH,
      personScale: comp.personScale || 1,
      personOffsetX: (comp.personOffsetX || 0) / refW,
      personOffsetY: (comp.personOffsetY || 0) / refH
    });
    ctx.save();
    ctx.beginPath();
    ctx.rect(dx, dy, dw, dh);
    ctx.clip();
    ctx.translate(dx, dy);
    ctx.scale(dw / layout.canvasW, dh / layout.canvasH);
    if (layout.background) {
      ctx.drawImage(comp.activeBgImg, layout.background.x, layout.background.y, layout.background.w, layout.background.h);
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(0, 0, layout.canvasW, layout.canvasH);
    }
    if (hasPerson) {
      ctx.drawImage(pEl, layout.person.x, layout.person.y, layout.person.w, layout.person.h);
    }
    ctx.restore();
    return true;
  }
  function getRuntimeDeviceBadgeInfo() {
    var cfg = window.config && window.config.rembg ? window.config.rembg : {};
    var gpuMode = String(cfg.gpu_mode || 'auto').toLowerCase();
    var liveDevice = String(cfg.live_device || '').toLowerCase();
    var threads = parseInt(cfg.cpu_threads, 10) || 8;
    var cpuPct = parseInt(cfg.cpu_usage_percent, 10) || 0;
    var isCpu = gpuMode === 'cpu' || gpuMode === 'auto' && liveDevice === 'cpu';
    var tag = 'GPU PORTRAIT';
    if (isCpu) {
      tag = cpuPct > 0 ? 'CPU ' + cpuPct + '% (' + threads + 'T) · PORTRAIT' : 'CPU ' + threads + 'T · PORTRAIT';
    } else if (gpuMode === 'cuda' || liveDevice === 'cuda') {
      tag = 'CUDA GPU · PORTRAIT';
    } else if (gpuMode === 'directml' || liveDevice === 'directml') {
      tag = 'DirectML GPU · PORTRAIT';
    }
    return {
      isCpu: isCpu,
      threads: threads,
      cpuPct: cpuPct,
      tag: tag,
      gpuMode: gpuMode
    };
  }
  function startMattingHudAnim(hudOpts) {
    stopMattingHudAnim();
    hudOpts = hudOpts || {};
    var isRelight = !!hudOpts.isRelight;
    var relightModel = String(hudOpts.relightModel || '').toLowerCase();
    var activeEngine = normalizeEngine(hudOpts.engine || selectedEngine || 'rmbg14');
    var deviceInfo = getRuntimeDeviceBadgeInfo();
    var canvas = document.getElementById('stageMattingCanvas');
    var pctEl = document.getElementById('stageMattingPct');
    var elapsedEl = document.getElementById('stageMattingElapsed');
    var fillEl = document.getElementById('stageMattingProgressFill');
    var hintEl = document.getElementById('stageMattingEngineHint');
    var stageTagEl = document.getElementById('stageMattingStageTag');
    var gpuTagEl = document.getElementById('stageMattingGpuTag');
    var badgeTextEl = document.getElementById('stageMattingBadgeText');
    var titleEl = document.getElementById('stageMattingTitle');
    var stepEls = Array.prototype.slice.call(document.querySelectorAll('#stageMattingSteps .matting-step'));
    var activeStepCopy = isRelight ? RELIGHT_STEP_COPY : MATTING_STEP_COPY;
    stepEls.forEach(function (el, idx) {
      var copy = activeStepCopy[idx];
      if (!copy) return;
      var strongEl = el.querySelector('.matting-step-copy strong');
      var spanEl = el.querySelector('.matting-step-copy span');
      if (strongEl) strongEl.textContent = copy.title;
      if (spanEl) spanEl.textContent = copy.sub;
    });
    if (isRelight) {
      var relightLabels = {
        ic_light: 'IC-LIGHT · NEURAL RELIGHT',
        lbm_relighting: 'LBM · BRIDGE RELIGHT',
        dpr_lightweight: 'DPR · FAST RELIGHT'
      };
      if (stageTagEl) stageTagEl.textContent = relightLabels[relightModel] || 'NEURAL RELIGHT STUDIO';
      if (gpuTagEl) {
        gpuTagEl.textContent = relightModel === 'dpr_lightweight' ? deviceInfo.isCpu ? 'CPU ' + deviceInfo.threads + 'C · FAST RELIGHT' : 'FAST HARMONIZE · 60FPS' : deviceInfo.isCpu ? 'CPU ' + deviceInfo.threads + 'C · DIFFUSION' : 'DIFFUSION LIGHTING · 60FPS';
      }
      if (badgeTextEl) badgeTextEl.textContent = 'NEURAL RELIGHT STUDIO · 智能光影重建';
      if (titleEl) titleEl.textContent = '正在重建背景匹配人物光影';
    } else {
      if (stageTagEl) stageTagEl.textContent = getEngineLabel(activeEngine).toUpperCase() + (activeEngine === 'rmbg2' ? ' · PRECISION MATTE' : activeEngine === 'rmbg14' ? ' · CPU FAST' : ' · HAIRLINE ALPHA');
      if (gpuTagEl) gpuTagEl.textContent = deviceInfo.tag;
      if (badgeTextEl) badgeTextEl.textContent = deviceInfo.isCpu ? 'AI MATTING STUDIO · CPU 多核精修' : 'AI MATTING STUDIO · 实时图层分离';
      if (titleEl) titleEl.textContent = '正在精修发丝级人像图层';
    }
    var engineDisplay = getEngineLabel(activeEngine);
    var stepHints = ['正在定位画面人像主体与关节轮廓…', engineDisplay + (deviceInfo.isCpu ? ' CPU 多核引擎' : ' 神经网络') + '正在精细提取发丝级透明通道…', '正在消除边缘背景残余溢色与杂边…', hudOpts.customHint || '正在匹配环境色温、地面投影与自然合层…'];
    var relightPhaseHints = ['正在采样新背景主光方位、冷暖色温与高光反差…', '正在构建人物三维受光场与立体明暗光影关系…', '正在沿人物发丝与轮廓注入自然环境轮廓光…', '正在进行 4K 无损质感融合与最终合层输出…'];
    var startPct = typeof hudOpts.startPct === 'number' ? hudOpts.startPct : isRelight ? 8 : 12;
    var maxPct = typeof hudOpts.maxPct === 'number' ? hudOpts.maxPct : 98;
    var defaultMattingMs = deviceInfo.isCpu ? activeEngine === 'rmbg2' ? 24000 : activeEngine === 'rmbg14' ? 5000 : 16000 : 4500;
    var expectedMs = typeof hudOpts.expectedMs === 'number' ? hudOpts.expectedMs : isRelight ? relightModel === 'dpr_lightweight' ? deviceInfo.isCpu ? 6500 : 3200 : 22000 : defaultMattingMs;
    var pct = startPct;
    var startedAt = Date.now();
    var formatElapsed = function formatElapsed(ms) {
      var totalSec = Math.max(0, Math.floor(ms / 1000));
      var mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
      var secs = String(totalSec % 60).padStart(2, '0');
      return mins + ':' + secs;
    };
    var syncSteps = function syncSteps(val, elapsedMs) {
      if (pctEl) pctEl.textContent = Math.round(val) + '%';
      if (fillEl) fillEl.style.width = val.toFixed(2) + '%';
      if (elapsedEl) elapsedEl.textContent = formatElapsed(elapsedMs);
      var activeIdx = val < 34 ? 0 : val < 62 ? 1 : val < 84 ? 2 : 3;
      stepEls.forEach(function (el, idx) {
        el.classList.toggle('is-done', idx < activeIdx);
        el.classList.toggle('is-active', idx === activeIdx);
      });
      if (hintEl) {
        if (isRelight) {
          var phaseIdx = Math.min(relightPhaseHints.length - 1, Math.floor(elapsedMs / 1800));
          hintEl.textContent = relightPhaseHints[phaseIdx];
        } else if (deviceInfo.isCpu && elapsedMs > expectedMs * 0.9) {
          hintEl.textContent = 'CPU 多核精修即将完成，正在写入高清透明通道…';
        } else {
          hintEl.textContent = stepHints[activeIdx];
        }
      }
    };
    syncSteps(pct, 0);
    mattingHudTimer = setInterval(function () {
      var elapsedMs = Date.now() - startedAt;
      // Two-stage smooth pacing: reaches ~86% around expectedMs, then eases gently to 98%
      // so CPU inference never rockets to 99% in a few seconds and stalls there.
      var tNorm = elapsedMs / Math.max(1500, expectedMs);
      var progressRatio;
      if (tNorm <= 1.0) {
        progressRatio = 0.86 * (1.0 - Math.exp(-tNorm * 2.1)) / (1.0 - Math.exp(-2.1));
      } else {
        var tail = 1.0 - Math.exp(-(tNorm - 1.0) * 0.55);
        progressRatio = 0.86 + 0.14 * tail;
      }
      pct = Math.min(maxPct, startPct + (maxPct - startPct) * progressRatio);
      syncSteps(pct, elapsedMs);
    }, 120);
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Grab live preview synchronously when possible so image never vanishes inside loader
    var stageEl = document.querySelector('.stage[data-stage="result"]');
    var resolvedSrcUrl = resolveStagePreviewUrl(stageEl);
    var previewSrc = cachedHudPreviewImg && cachedHudPreviewImg.complete && cachedHudPreviewImg.naturalWidth > 0 && cachedHudPreviewUrl === resolvedSrcUrl ? cachedHudPreviewImg : null;
    if (!previewSrc && resolvedSrcUrl) {
      var tmpImg = new Image();
      tmpImg.onload = function () {
        previewSrc = tmpImg;
        cachedHudPreviewImg = tmpImg;
        cachedHudPreviewUrl = resolvedSrcUrl;
      };
      tmpImg.src = resolvedSrcUrl;
      if (tmpImg.complete && tmpImg.naturalWidth > 0) {
        previewSrc = tmpImg;
        cachedHudPreviewImg = tmpImg;
        cachedHudPreviewUrl = resolvedSrcUrl;
      }
    }

    // Constellation nodes (used by both matting & relight)
    var nodes = [];
    for (var i = 0; i < 42; i++) {
      var ang = i / 42 * Math.PI * 2;
      var rad = 0.22 + i % 6 * 0.044;
      nodes.push({
        ang: ang,
        rad: rad,
        speed: 0.36 + i % 5 * 0.12,
        size: 1.8 + i % 3 * 1.15,
        phase: i * 0.72
      });
    }

    // Rich multi-layer photon stream + ambient bokeh particles for Relight showcase
    var streamParticles = [];
    for (var _i = 0; _i < 72; _i++) {
      streamParticles.push({
        progress: _i / 72,
        speed: 0.22 + _i % 7 * 0.045,
        lane: _i % 2,
        // 0 = warm key light, 1 = cool rim light
        spread: _i * 37 % 100 / 100 - 0.5,
        size: 1.6 + _i % 4 * 0.85,
        phase: _i * 0.53
      });
    }
    var ambientMotes = [];
    for (var _i2 = 0; _i2 < 54; _i2++) {
      ambientMotes.push({
        x: _i2 * 73 % 100 / 100,
        y: _i2 * 41 % 100 / 100,
        vx: (_i2 * 19 % 21 - 10) * 0.0025,
        vy: -(0.025 + _i2 % 6 * 0.009),
        size: 1.2 + _i2 % 5 * 0.85,
        phase: _i2 * 0.61,
        tint: _i2 % 3
      });
    }
    var t0 = performance.now();
    var lastHudPaint = -100;
    var interval = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 250 : 1000 / 24;
    var _drawHud = function drawHud(now) {
      // Leave CPU time for the segmentation model while the visitor chooses a scene.
      if (now - lastHudPaint < interval) {
        mattingHudRaf = requestAnimationFrame(_drawHud);
        return;
      }
      lastHudPaint = now;
      var rect = canvas.getBoundingClientRect();
      var dpr = Math.min(1.25, window.devicePixelRatio || 1);
      var cw = Math.max(320, Math.round(rect.width * dpr));
      var ch = Math.max(240, Math.round(rect.height * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var w = cw / dpr;
      var h = ch / dpr;
      var t = (now - t0) / 1000;
      var cx = w * 0.5;
      var cy = h * 0.5;
      var scale = Math.min(w, h);
      var comp = typeof window.__rembgGetHudComposition === 'function' ? window.__rembgGetHudComposition() : null;
      ctx.clearRect(0, 0, w, h);
      if (isRelight) {
        // ========================================================
        // Bright White-Theme Relight Showcase Frame: Luminous Box,
        // Flowing Energy Ribbons, Volumetric Cones & Rich Particles
        // ========================================================
        var bgGrad = ctx.createRadialGradient(cx, cy * 0.92, scale * 0.08, cx, cy, Math.max(w, h) * 0.80);
        bgGrad.addColorStop(0, '#0d2038');
        bgGrad.addColorStop(0.58, '#091729');
        bgGrad.addColorStop(1, '#071422');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, w, h);

        // Smooth scrolling studio perspective grid (refined dark slate)
        ctx.save();
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.09)';
        ctx.lineWidth = 1;
        var _gridStep = 30;
        var _gxOff = t * 18 % _gridStep;
        var gyOff = t * 10 % _gridStep;
        for (var gx = _gxOff; gx < w; gx += _gridStep) {
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, h);
          ctx.stroke();
        }
        for (var gy = gyOff; gy < h; gy += _gridStep) {
          ctx.beginPath();
          ctx.moveTo(0, gy);
          ctx.lineTo(w, gy);
          ctx.stroke();
        }
        ctx.restore();

        // Orbiting virtual studio key light (warm amber) & rim light (azure-emerald)
        var keyX = cx + Math.cos(t * 0.85) * (w * 0.36);
        var keyY = cy * 0.72 + Math.sin(t * 1.15) * (h * 0.24);
        var rimX = cx + Math.cos(t * 0.85 + Math.PI) * (w * 0.36);
        var rimY = cy * 1.18 + Math.sin(t * 0.95 + 1.2) * (h * 0.22);

        // Soft atmospheric light cones across the bright white studio canvas
        ctx.save();
        var keyAura = ctx.createRadialGradient(keyX, keyY, 6, keyX, keyY, scale * 0.65);
        keyAura.addColorStop(0, 'rgba(251, 191, 36, 0.22)');
        keyAura.addColorStop(0.38, 'rgba(251, 146, 60, 0.09)');
        keyAura.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = keyAura;
        ctx.fillRect(0, 0, w, h);
        var rimAura = ctx.createRadialGradient(rimX, rimY, 6, rimX, rimY, scale * 0.62);
        rimAura.addColorStop(0, 'rgba(56, 189, 248, 0.20)');
        rimAura.addColorStop(0.42, 'rgba(16, 185, 129, 0.08)');
        rimAura.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = rimAura;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        // Flowing harmonic Bezier energy lines weaving across the white studio frame
        ctx.save();
        for (var r = 0; r < 6; r++) {
          var yBase = h * (0.14 + r * 0.145);
          var amp = 18 + r % 3 * 12;
          var freq = 0.011 + r * 0.0022;
          var spd = (r % 2 === 0 ? 1 : -1) * (1.4 + r * 0.22);
          var isWarm = r % 2 === 0;
          ctx.beginPath();
          for (var x = 0; x <= w; x += 10) {
            var yy = yBase + Math.sin(x * freq + t * spd + r) * amp + Math.cos(x * freq * 0.55 - t * spd * 0.7) * (amp * 0.45);
            if (x === 0) ctx.moveTo(x, yy);else ctx.lineTo(x, yy);
          }
          var ribGrad = ctx.createLinearGradient(0, 0, w, 0);
          if (isWarm) {
            ribGrad.addColorStop(0, 'rgba(245, 158, 11, 0.05)');
            ribGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.44)');
            ribGrad.addColorStop(1, 'rgba(249, 115, 22, 0.05)');
          } else {
            ribGrad.addColorStop(0, 'rgba(14, 165, 233, 0.05)');
            ribGrad.addColorStop(0.5, 'rgba(16, 185, 129, 0.42)');
            ribGrad.addColorStop(1, 'rgba(37, 99, 235, 0.05)');
          }
          ctx.strokeStyle = ribGrad;
          ctx.lineWidth = 1.5 + r % 2 * 0.6;
          ctx.stroke();

          // Traveling luminous pulse dot along each ribbon
          var px = (t * (110 + r * 28) + r * 140) % (w + 40) - 20;
          var py = yBase + Math.sin(px * freq + t * spd + r) * amp + Math.cos(px * freq * 0.55 - t * spd * 0.7) * (amp * 0.45);
          ctx.fillStyle = isWarm ? 'rgba(217, 119, 6, 0.92)' : 'rgba(2, 132, 199, 0.92)';
          ctx.shadowColor = isWarm ? 'rgba(245, 158, 11, 0.65)' : 'rgba(14, 165, 233, 0.65)';
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.arc(px, py, 2.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
        }
        ctx.restore();

        // Compute centered portrait showcase box inside the large frame
        var boxW = w * 0.62;
        var boxH = h * 0.78;
        var refAspect = comp && comp.frameW && comp.frameH ? comp.frameW / comp.frameH : previewSrc && previewSrc.naturalWidth && previewSrc.naturalHeight ? previewSrc.naturalWidth / previewSrc.naturalHeight : 1.33;
        if (boxW / Math.max(1, boxH) > refAspect) {
          boxW = boxH * refAspect;
        } else {
          boxH = boxW / Math.max(0.25, refAspect);
        }
        boxW = Math.max(180, Math.min(w * 0.76, boxW));
        boxH = Math.max(160, Math.min(h * 0.82, boxH));
        var boxX = (w - boxW) * 0.5;
        var boxY = (h - boxH) * 0.5;

        // Soft studio elevation shadow + luminous border halo behind showcase frame
        ctx.save();
        drawRoundRectPath(ctx, boxX - 4, boxY - 4, boxW + 8, boxH + 8, 18);
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.24)';
        ctx.lineWidth = 1.6;
        ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
        ctx.shadowBlur = 24;
        ctx.stroke();
        ctx.restore();

        // Draw actual live composite inside the crisp showcase frame
        ctx.save();
        drawRoundRectPath(ctx, boxX, boxY, boxW, boxH, 14);
        ctx.clip();
        var drewLive = false;
        if (comp && (comp.isCutoutExtracted || comp.isPersonActive)) {
          drewLive = drawLiveCompositeIntoRect(ctx, comp, boxX, boxY, boxW, boxH);
        }
        if (!drewLive && previewSrc) {
          var sc = Math.max(boxW / previewSrc.naturalWidth, boxH / previewSrc.naturalHeight);
          var dw = previewSrc.naturalWidth * sc;
          var dh = previewSrc.naturalHeight * sc;
          ctx.drawImage(previewSrc, boxX + (boxW - dw) * 0.5, boxY + (boxH - dh) * 0.5, dw, dh);
          drewLive = true;
        }
        if (!drewLive) {
          ctx.fillStyle = '#0e2038';
          ctx.fillRect(boxX, boxY, boxW, boxH);
        }

        // Smooth sweeping light-field relighting pass inside the portrait box
        var sweepY = boxY + (Math.sin(t * 1.85 - Math.PI / 2) + 1) * 0.5 * boxH;
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        var relightCone = ctx.createRadialGradient(boxX + boxW * (0.5 + 0.34 * Math.cos(t * 1.1)), boxY + boxH * (0.38 + 0.24 * Math.sin(t * 1.3)), 8, cx, cy, Math.max(boxW, boxH) * 0.82);
        relightCone.addColorStop(0, 'rgba(253, 224, 71, 0.24)');
        relightCone.addColorStop(0.45, 'rgba(56, 189, 248, 0.14)');
        relightCone.addColorStop(1, 'rgba(16, 185, 129, 0)');
        ctx.fillStyle = relightCone;
        ctx.fillRect(boxX, boxY, boxW, boxH);
        var scanBand = ctx.createLinearGradient(0, sweepY - 56, 0, sweepY + 12);
        scanBand.addColorStop(0, 'rgba(56, 189, 248, 0)');
        scanBand.addColorStop(0.75, 'rgba(251, 191, 36, 0.22)');
        scanBand.addColorStop(1, 'rgba(52, 211, 153, 0)');
        ctx.fillStyle = scanBand;
        ctx.fillRect(boxX, sweepY - 56, boxW, 68);
        ctx.restore();

        // Precision laser scan line inside showcase box
        var _beam = ctx.createLinearGradient(boxX, 0, boxX + boxW, 0);
        _beam.addColorStop(0, 'rgba(37, 99, 235, 0.25)');
        _beam.addColorStop(0.5, 'rgba(245, 158, 11, 0.98)');
        _beam.addColorStop(1, 'rgba(16, 185, 129, 0.25)');
        ctx.fillStyle = _beam;
        ctx.fillRect(boxX, sweepY - 1.5, boxW, 3);
        ctx.restore();

        // Crisp inner border + rotating optical targeting rings around showcase
        ctx.save();
        drawRoundRectPath(ctx, boxX, boxY, boxW, boxH, 14);
        var borderGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY + boxH);
        borderGrad.addColorStop(0, 'rgba(245, 158, 11, 0.72)');
        borderGrad.addColorStop(0.5, 'rgba(37, 99, 235, 0.65)');
        borderGrad.addColorStop(1, 'rgba(16, 185, 129, 0.72)');
        ctx.strokeStyle = borderGrad;
        ctx.lineWidth = 2.0;
        ctx.stroke();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.35);
        ctx.setLineDash([16, 12]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.42)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, scale * 0.44, 0, Math.PI * 2);
        ctx.stroke();
        ctx.rotate(-t * 0.78);
        ctx.setLineDash([34, 22]);
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.42)';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(0, 0, scale * 0.39, 0, Math.PI * 1.55);
        ctx.stroke();
        ctx.restore();

        // Flowing Bezier photon stream particles from virtual lights onto portrait
        ctx.save();
        streamParticles.forEach(function (sp) {
          var p = (sp.progress + t * sp.speed) % 1.0;
          var sx = sp.lane === 0 ? keyX : rimX;
          var sy = sp.lane === 0 ? keyY : rimY;
          var ex = cx + sp.spread * boxW * 0.75;
          var ey = cy + Math.sin(sp.phase + t * 1.6) * boxH * 0.36;
          var ctrlX = (sx + ex) * 0.5 + Math.cos(sp.phase + t) * 70;
          var ctrlY = (sy + ey) * 0.5 + sp.spread * 95;
          var inv = 1 - p;
          var px = inv * inv * sx + 2 * inv * p * ctrlX + p * p * ex;
          var py = inv * inv * sy + 2 * inv * p * ctrlY + p * p * ey;
          var alpha = Math.sin(p * Math.PI) * 0.88;
          var color = sp.lane === 0 ? 'rgba(217, 119, 6, ' + alpha.toFixed(3) + ')' : 'rgba(2, 132, 199, ' + alpha.toFixed(3) + ')';
          ctx.fillStyle = color;
          ctx.shadowColor = sp.lane === 0 ? 'rgba(245, 158, 11, 0.55)' : 'rgba(14, 165, 233, 0.55)';
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.arc(px, py, sp.size * (0.65 + 0.55 * Math.sin(p * Math.PI)), 0, Math.PI * 2);
          ctx.fill();
        });

        // Ambient floating energy bokeh motes across the white studio frame
        ambientMotes.forEach(function (m) {
          var mx = (m.x + t * m.vx + 10) % 1.0 * w;
          var my = (m.y + t * m.vy + 10) % 1.0 * h;
          var pulse = 0.45 + 0.55 * Math.sin(t * 2.8 + m.phase);
          var palette = ['rgba(245, 158, 11, ', 'rgba(37, 99, 235, ', 'rgba(16, 185, 129, '][m.tint];
          ctx.fillStyle = palette + (0.58 * pulse).toFixed(3) + ')';
          ctx.shadowBlur = 6;
          ctx.shadowColor = m.tint === 0 ? 'rgba(245, 158, 11, 0.45)' : m.tint === 1 ? 'rgba(37, 99, 235, 0.45)' : 'rgba(16, 185, 129, 0.45)';
          ctx.beginPath();
          ctx.arc(mx, my, m.size * (0.8 + 0.35 * pulse), 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();

        // Connected neural constellation mesh around frame perimeter
        var _pts = [];
        nodes.forEach(function (n) {
          var a = n.ang + t * n.speed * 0.48;
          var rx = w * (0.31 + (n.rad - 0.22) * 0.95 + 0.025 * Math.sin(t * 2.1 + n.phase));
          var ry = h * (0.33 + (n.rad - 0.22) * 0.95 + 0.025 * Math.cos(t * 1.9 + n.phase));
          var px = cx + Math.cos(a) * rx;
          var py = cy + Math.sin(a) * ry;
          var active = Math.abs(py - sweepY) < 90;
          _pts.push({
            x: px,
            y: py,
            active: active,
            size: n.size
          });
        });
        ctx.save();
        ctx.lineWidth = 1.05;
        for (var _i3 = 0; _i3 < _pts.length; _i3++) {
          for (var j = _i3 + 1; j < _pts.length; j++) {
            var d = Math.hypot(_pts[_i3].x - _pts[j].x, _pts[_i3].y - _pts[j].y);
            if (d < 105) {
              var boost = _pts[_i3].active || _pts[j].active ? 0.45 : 0.18;
              ctx.strokeStyle = 'rgba(37, 99, 235, ' + ((1 - d / 105) * boost).toFixed(3) + ')';
              ctx.beginPath();
              ctx.moveTo(_pts[_i3].x, _pts[_i3].y);
              ctx.lineTo(_pts[j].x, _pts[j].y);
              ctx.stroke();
            }
          }
        }
        _pts.forEach(function (p) {
          ctx.fillStyle = p.active ? 'rgba(217, 119, 6, 0.95)' : 'rgba(37, 99, 235, 0.65)';
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.active ? p.size * 1.55 : p.size, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();

        // Bright virtual studio light orbs (Key + Rim)
        [{
          x: keyX,
          y: keyY,
          c: '#f59e0b',
          inner: '#fef08a',
          g: 'rgba(245, 158, 11, 0.65)'
        }, {
          x: rimX,
          y: rimY,
          c: '#0284c7',
          inner: '#e0f2fe',
          g: 'rgba(14, 165, 233, 0.65)'
        }].forEach(function (orb) {
          ctx.save();
          ctx.fillStyle = orb.c;
          ctx.shadowColor = orb.g;
          ctx.shadowBlur = 14;
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, 5.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = orb.inner;
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });
        mattingHudRaf = requestAnimationFrame(_drawHud);
        return;
      }

      // ========================================================
      // Standard AI Matting Scanner Canvas
      // ========================================================
      var scanY = (Math.sin(t * 2.1 - Math.PI / 2) + 1) * 0.5 * h;

      // Soft animated studio grid backdrop
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
      ctx.lineWidth = 1;
      var gridStep = 28;
      var gxOff = t * 14 % gridStep;
      for (var _gx = gxOff; _gx < w; _gx += gridStep) {
        ctx.beginPath();
        ctx.moveTo(_gx, 0);
        ctx.lineTo(_gx, h);
        ctx.stroke();
      }
      for (var _gy = 0; _gy < h; _gy += gridStep) {
        ctx.beginPath();
        ctx.moveTo(0, _gy);
        ctx.lineTo(w, _gy);
        ctx.stroke();
      }
      ctx.restore();
      if (previewSrc) {
        var _sc = Math.min(w * 0.86 / previewSrc.naturalWidth, h * 0.86 / previewSrc.naturalHeight);
        var _dw = previewSrc.naturalWidth * _sc;
        var _dh = previewSrc.naturalHeight * _sc;
        var dx = (w - _dw) / 2;
        var dy = (h - _dh) / 2;
        ctx.save();
        ctx.shadowColor = 'rgba(16, 185, 129, 0.32)';
        ctx.shadowBlur = 22;
        ctx.globalAlpha = 0.55;
        ctx.drawImage(previewSrc, dx, dy, _dw, _dh);
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, w, scanY);
        ctx.clip();
        ctx.globalAlpha = 0.98;
        ctx.drawImage(previewSrc, dx, dy, _dw, _dh);
        ctx.restore();
      } else {
        var cx0 = w * 0.5;
        var cy0 = h * 0.46;
        var R0 = Math.min(w, h) * 0.22;
        ctx.save();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.78)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx0, cy0 - R0 * 0.45, R0 * 0.52, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(cx0, cy0 + R0 * 0.85, R0 * 1.05, R0 * 0.72, 0, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      var pulseR = t * 0.45 % 1.0 * scale * 0.46;
      var pulseAlpha = (1.0 - t * 0.45 % 1.0) * 0.55;
      ctx.save();
      ctx.strokeStyle = 'rgba(16, 185, 129, ' + pulseAlpha.toFixed(3) + ')';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(8, pulseR), 0, Math.PI * 2);
      ctx.stroke();
      ctx.translate(cx, cy);
      ctx.rotate(t * 0.45);
      ctx.setLineDash([12, 10]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, scale * 0.38, 0, Math.PI * 2);
      ctx.stroke();
      ctx.rotate(-t * 0.95);
      ctx.setLineDash([28, 18]);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, scale * 0.29, 0, Math.PI * 1.45);
      ctx.stroke();
      ctx.restore();
      var pts = [];
      nodes.forEach(function (n) {
        var a = n.ang + t * n.speed * 0.45;
        var px = cx + Math.cos(a) * scale * (n.rad + 0.03 * Math.sin(t * 2.4 + n.phase));
        var py = cy + Math.sin(a) * scale * (n.rad * 1.12);
        var active = Math.abs(py - scanY) < 58;
        pts.push({
          x: px,
          y: py,
          active: active,
          size: n.size
        });
      });
      ctx.save();
      ctx.lineWidth = 1;
      for (var _i4 = 0; _i4 < pts.length; _i4++) {
        if (!pts[_i4].active) continue;
        for (var _j = _i4 + 1; _j < pts.length; _j++) {
          if (!pts[_j].active) continue;
          var _d = Math.hypot(pts[_i4].x - pts[_j].x, pts[_i4].y - pts[_j].y);
          if (_d < 85) {
            ctx.strokeStyle = 'rgba(52, 211, 153, ' + ((1 - _d / 85) * 0.42).toFixed(3) + ')';
            ctx.beginPath();
            ctx.moveTo(pts[_i4].x, pts[_i4].y);
            ctx.lineTo(pts[_j].x, pts[_j].y);
            ctx.stroke();
          }
        }
      }
      pts.forEach(function (p) {
        ctx.fillStyle = p.active ? 'rgba(52, 211, 153, 0.96)' : 'rgba(96, 165, 250, 0.58)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.active ? p.size * 1.55 : p.size, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
      var trail = ctx.createLinearGradient(0, scanY - 82, 0, scanY);
      trail.addColorStop(0, 'rgba(56, 189, 248, 0)');
      trail.addColorStop(0.65, 'rgba(56, 189, 248, 0.18)');
      trail.addColorStop(1, 'rgba(16, 185, 129, 0.34)');
      ctx.fillStyle = trail;
      ctx.fillRect(0, scanY - 82, w, 82);
      var beam = ctx.createLinearGradient(0, 0, w, 0);
      beam.addColorStop(0, 'rgba(56, 189, 248, 0.15)');
      beam.addColorStop(0.5, 'rgba(52, 211, 153, 1)');
      beam.addColorStop(1, 'rgba(56, 189, 248, 0.15)');
      ctx.fillStyle = beam;
      ctx.fillRect(0, scanY - 2, w, 4);
      mattingHudRaf = requestAnimationFrame(_drawHud);
    };
    mattingHudRaf = requestAnimationFrame(_drawHud);
  }
  function setMattingLoadingState(isLoading, engineName, hudOpts) {
    var stageResult = $('.stage[data-stage="result"]');
    var sidebarButtons = $('#resultSidebar .button, .result-sidebar .button');
    var rembgBtn = $('.rembgbtn, [data-command="rembgbtn"]');
    var loader = $('#stageMattingLoader');
    if (isLoading) {
      var isRelight = Boolean(hudOpts && hudOpts.isRelight);
      stageResult.addClass('stage-matting-locked');
      $('body').addClass('stage-matting-locked');
      rembgBtn.addClass('is-matting-loading');
      sidebarButtons.not('.rembgbtn, [data-command="rembgbtn"]').prop('disabled', true);
      loader.toggleClass('is-relight-mode', isRelight).addClass('is-active').show();
      $('#stageMattingCancelWrap').toggle(isRelight);
      var mergedHudOpts = Object.assign({
        engine: engineName || selectedEngine
      }, hudOpts || {});
      startMattingHudAnim(mergedHudOpts);
    } else {
      stopMattingHudAnim();
      loader.removeClass('with-scene-choice').find('.scene-choices').remove();
      $('#stageMattingCancelWrap').hide();
      stageResult.removeClass('stage-matting-locked');
      $('body').removeClass('stage-matting-locked');
      rembgBtn.removeClass('is-matting-loading');
      sidebarButtons.prop('disabled', false);
      loader.removeClass('is-active is-relight-mode').hide();
    }
  }
  window.rembgReset = function () {
    setMattingLoadingState(false);
    $('#rembgModal').removeClass('active sidenav--open').hide();
    $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
    $('#stageCutoutViewport').hide();
    $('#stagePersonTransformBox, #stagePersonResizerBar, #stageTransformBox, #stageBgResizerBar').hide();
    $('.stage[data-stage="result"]').removeClass('cutout-mode-active').removeAttr('data-original-img');
    isCutoutExtracted = false;
    cutoutPngUrl = '';
    baseOriginalName = '';
    currentTemplate = '';
    cutoutState = 'idle';
    latestCompositeFile = '';
    isProcessingTemplate = false;
    isCustomTemplateActive = false;
    isPersonActive = false;
    customScale = 1.0;
    customOffsetX = 0;
    customOffsetY = 0;
    personScale = 1.0;
    personOffsetX = 0;
    personOffsetY = 0;
    if (recompositeTimer) {
      clearTimeout(recompositeTimer);
      recompositeTimer = null;
    }
    if (personRecompositeTimer) {
      clearTimeout(personRecompositeTimer);
      personRecompositeTimer = null;
    }
    $('#stageCutoutPerson').removeClass('is-switching');
    if (typeof window.__clearCutoutCompositeCanvas === 'function') {
      window.__clearCutoutCompositeCanvas();
    }
  };
  function getCleanOriginalName(rawName) {
    if (!rawName) return '';
    var name = String(rawName).trim();
    if (name.indexOf('/') !== -1 || name.indexOf('\\') !== -1) {
      name = name.split('/').pop().split('\\').pop();
    }
    if (name.indexOf('?') !== -1) {
      name = name.split('?')[0];
    }
    if (name.indexOf('_rembg_') !== -1) {
      name = name.split('_rembg_')[0] + '.jpg';
    }
    return name;
  }
  var currentTemplate = '';
  var baseOriginalName = '';
  var latestCompositeFile = '';
  var isCutoutExtracted = false;
  var cutoutPngUrl = '';
  var cutoutRequestId = 0;
  var cutoutState = 'idle';
  var isProcessingTemplate = false;
  var compositeRequestId = 0;
  var compositeRequest = null;
  var finalizeRequestId = 0;
  var activeRelightRequest = null;
  var activeFinalizePromise = null;
  var resolveActiveFinalize = null;
  function isRelightDisabledByPolicy() {
    var rembgCfg = window.config && window.config.rembg || typeof config !== 'undefined' && config && config.rembg || {};
    var domMode = $('#settingInferenceDevice').length ? String($('#settingInferenceDevice').val() || '').toLowerCase() : '';
    var mode = String(domMode || rembgCfg.gpu_mode || rembgCfg.live_device || 'auto').toLowerCase();
    var isCpuMode = mode === 'cpu' || rembgCfg.live_device === 'cpu' && !rembgCfg.is_gpu_active;
    var domDisabled = $('#settingCpuDisableRelight').length ? $('#settingCpuDisableRelight').is(':checked') : undefined;
    var cpuDisableRelight = domDisabled !== undefined ? domDisabled : Boolean(rembgCfg.cpu_disable_relight);
    return Boolean(isCpuMode && cpuDisableRelight);
  }
  function syncRelightCheckboxPolicy() {
    var disabled = isRelightDisabledByPolicy();
    var checkboxes = $('.js-relight-confirm-checkbox');
    if (disabled) {
      checkboxes.prop('checked', false).prop('disabled', true);
    } else {
      checkboxes.prop('disabled', false);
    }
    checkboxes.closest('.resizer-relight-toggle').toggleClass('is-disabled', disabled).attr('title', disabled ? '已在设置中勾选“CPU模式下禁用光影重建”' : '开启后在确认合层时重新匹配背景光照');
    return disabled;
  }
  window.syncRelightCheckboxPolicy = syncRelightCheckboxPolicy;
  var compositeDirty = false;
  var finalizeRequested = false;
  var configuredMattingEngine = window.config && window.config.rembg ? window.config.rembg.engine : 'rmbg14';
  var selectedEngine = normalizeEngine(configuredMattingEngine);
  window.addEventListener('photobooth:matting-engine-changed', function (event) {
    var nextEngine = normalizeEngine(event && event.detail ? event.detail.engine : selectedEngine);
    configuredMattingEngine = selectedEngine = nextEngine;
    $('#mattingQuality input').each(function () {
      if (this.value !== 'rmbg14' && nextEngine !== 'rmbg14') this.value = nextEngine;
      this.defaultChecked = this.checked = this.value === nextEngine;
    });
    $('.rembg-engine-btn').removeClass('active');
    $('.rembg-engine-btn[data-engine="' + nextEngine + '"]').addClass('active');
  });

  // Custom template transform parameters
  var customScale = 1.0;
  var customOffsetX = 0;
  var customOffsetY = 0;
  var isCustomTemplateActive = false;
  var recompositeTimer = null;

  // Cutout person transform parameters
  var personScale = 1.0;
  var personOffsetX = 0;
  var personOffsetY = 0;
  var isPersonActive = false;
  var personRecompositeTimer = null;
  var currentDofMode = 'off';
  var currentDetailMode = 'auto';
  function notifyRembg(type, message) {
    if (window.photoboothTools && window.photoboothTools.showNotification) {
      window.photoboothTools.showNotification(type, message);
    }
  }
  function initRembg() {
    var modal = $('#rembgModal');
    var grid = $('#rembgTemplateGrid');
    var selectedNameEl = $('#rembgSelectedName');
    var uploadInput = $('#rembgTemplateUpload');
    var dofSelect = $('#rembgDofMode');
    var detailSelect = $('#rembgDetailMode');
    var rembgConfig = window.config && window.config.rembg ? window.config.rembg : {};
    currentDofMode = ['off', 'natural', 'strong'].indexOf(rembgConfig.dof_mode) !== -1 ? rembgConfig.dof_mode : 'off';
    currentDetailMode = ['off', 'soft', 'auto', 'crisp'].indexOf(rembgConfig.detail_mode) !== -1 ? rembgConfig.detail_mode : 'auto';
    dofSelect.val(currentDofMode);
    detailSelect.val(currentDetailMode);
    var revertBtn = $('#btnRembgRevert');
    var closeBtn = $('#btnRembgClose');
    var cutoutViewport = $('#stageCutoutViewport');
    var cutoutFrame = $('#stageCutoutCanvasFrame');
    var cutoutBg = $('#stageCutoutBg');
    var cutoutPerson = $('#stageCutoutPerson');
    var personImg = $('#stagePersonImg');
    var compositeCanvas = $('#stageCutoutCompositeCanvas');
    var contourCanvas = $('#stageContourCanvas');
    var cutoutFrameOriginLeft = 0;
    var cutoutFrameOriginTop = 0;
    var lastCutoutFrameW = 0;
    var lastCutoutFrameH = 0;
    var mergeUndoStack = [];
    var pendingPreMergeSnapshot = null;
    function syncUndoMergeButton() {
      var canUndo = mergeUndoStack.length > 0 && isShootMattingAllowed() && !cutoutViewport.is(':visible');
      $('#btnUndoRembgMerge').toggle(canUndo);
    }

    // Unified Single-Canvas Compositor State
    var activeBgImg = null;
    var activeBgSrc = '';
    var activeBgMeanRgb = {
      r: 225,
      g: 225,
      b: 225
    };
    var isActiveDragGesture = false;
    var cachedTintedPersonCanvas = null;
    var cachedTintedKey = '';
    var personTintWorkCanvas = null;
    var cachedPersonShadowCanvas = null;
    var cachedPersonShadowKey = '';
    function invalidatePersonTintCache() {
      cachedTintedPersonCanvas = null;
      cachedTintedKey = '';
    }
    function normalizeTemplateUrl(path) {
      if (!path || path === 'transparent' || path === 'none') return '';
      var escaped = String(path).replace(/\\/g, '/').trim();
      if (!escaped || escaped === 'transparent' || escaped === 'none') return '';
      return escaped.startsWith('http') || escaped.startsWith('/') ? escaped : '/' + escaped;
    }
    function sampleMeanRgbFromImage(img) {
      var fallback = {
        r: 225,
        g: 225,
        b: 225
      };
      if (!img || !img.complete || !img.naturalWidth) return fallback;
      try {
        var probe = document.createElement('canvas');
        probe.width = 24;
        probe.height = 24;
        var pctx = probe.getContext('2d');
        if (!pctx) return fallback;
        pctx.drawImage(img, 0, 0, 24, 24);
        var data = pctx.getImageData(0, 0, 24, 24).data;
        var sr = 0,
          sg = 0,
          sb = 0,
          cnt = 0;
        for (var i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 20) {
            sr += data[i];
            sg += data[i + 1];
            sb += data[i + 2];
            cnt++;
          }
        }
        if (cnt > 0) {
          return {
            r: Math.round(sr / cnt),
            g: Math.round(sg / cnt),
            b: Math.round(sb / cnt)
          };
        }
      } catch (e) {}
      return fallback;
    }
    function getTintedPersonBitmap(pEl) {
      if (!pEl || !pEl.complete || !pEl.naturalWidth || !pEl.naturalHeight) return null;
      var hasBg = Boolean(activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth && currentTemplate && currentTemplate !== 'transparent' && currentTemplate !== 'none');
      // Without a background there is nothing to harmonize against; draw the full-resolution
      // cutout instead of a tinted copy so the preview stays as sharp as the composite.
      if (!hasBg) return null;
      var key = (pEl.src || '') + '|' + activeBgSrc;
      if (cachedTintedPersonCanvas && cachedTintedKey === key) {
        return cachedTintedPersonCanvas;
      }
      var bw = pEl.naturalWidth;
      var bh = pEl.naturalHeight;
      if (!cachedTintedPersonCanvas) {
        cachedTintedPersonCanvas = document.createElement('canvas');
      }
      cachedTintedPersonCanvas.width = bw;
      cachedTintedPersonCanvas.height = bh;
      var tctx = cachedTintedPersonCanvas.getContext('2d');
      if (!tctx) return pEl;
      tctx.clearRect(0, 0, bw, bh);
      tctx.drawImage(pEl, 0, 0, bw, bh);
      // Soft ambient color-temperature unification + inward-feathered rim edge wrap
      if (!personTintWorkCanvas) {
        personTintWorkCanvas = document.createElement('canvas');
      }
      personTintWorkCanvas.width = bw;
      personTintWorkCanvas.height = bh;
      var wctx = personTintWorkCanvas.getContext('2d');
      if (wctx) {
        var r = activeBgMeanRgb.r,
          g = activeBgMeanRgb.g,
          b = activeBgMeanRgb.b;
        var bgLum = 0.299 * r + 0.587 * g + 0.114 * b;
        var wrapPx = Math.max(4, Math.round(Math.min(bw, bh) * 0.006));
        wctx.clearRect(0, 0, bw, bh);
        wctx.drawImage(pEl, 0, 0, bw, bh);
        // Subtle overall ambient tint
        wctx.globalCompositeOperation = 'source-atop';
        wctx.fillStyle = "rgba(".concat(r, ", ").concat(g, ", ").concat(b, ", 0.07)");
        wctx.fillRect(0, 0, bw, bh);
        // Inner edge ambient wrap (uses inverted eroded silhouette shadow blur simulated via rim mask)
        var rimMask = document.createElement('canvas');
        rimMask.width = Math.max(64, Math.round(bw / 2));
        rimMask.height = Math.max(64, Math.round(bh / 2));
        var rctx = rimMask.getContext('2d');
        if (rctx) {
          var rw = rimMask.width,
            rh = rimMask.height;
          var rx = Math.max(2, Math.round(wrapPx / 2));
          rctx.clearRect(0, 0, rw, rh);
          rctx.fillStyle = "rgb(".concat(r, ", ").concat(g, ", ").concat(b, ")");
          rctx.fillRect(0, 0, rw, rh);
          rctx.globalCompositeOperation = 'destination-out';
          rctx.filter = "blur(".concat(rx, "px)");
          rctx.drawImage(pEl, 0, 0, rw, rh);
          rctx.filter = 'none';
          rctx.globalCompositeOperation = 'source-over';
          wctx.save();
          // Keep transparent pixels clear even on bright backgrounds.
          wctx.globalCompositeOperation = 'source-atop';
          wctx.globalAlpha = bgLum > 140 ? 0.17 : 0.12;
          wctx.drawImage(rimMask, 0, 0, bw, bh);
          wctx.restore();
        }
        wctx.globalCompositeOperation = 'source-over';
        tctx.clearRect(0, 0, bw, bh);
        tctx.drawImage(personTintWorkCanvas, 0, 0, bw, bh);
      }
      cachedTintedKey = key;
      return cachedTintedPersonCanvas;
    }
    /* Contact shadow mirroring bin/matting_core.py::composite_natural_portrait:
       the person's own alpha, depth-weighted to the lower body, blurred at 1/4 scale.
       Built once per cutout image so dragging stays cheap. */
    function getPersonShadowCanvas(pEl) {
      if (/_half\.jpg(?:$|\?)/i.test(currentTemplate)) return null;
      if (!pEl || !pEl.complete || !pEl.naturalWidth || !pEl.naturalHeight) return null;
      var key = pEl.src || '';
      if (cachedPersonShadowCanvas && cachedPersonShadowKey === key) return cachedPersonShadowCanvas;
      var sw = Math.max(16, Math.round(pEl.naturalWidth / 4));
      var sh = Math.max(16, Math.round(pEl.naturalHeight / 4));
      var probe = document.createElement('canvas');
      probe.width = sw;
      probe.height = sh;
      var pctx = probe.getContext('2d');
      if (!pctx) return null;
      pctx.drawImage(pEl, 0, 0, sw, sh);
      var pixels;
      try {
        pixels = pctx.getImageData(0, 0, sw, sh);
      } catch (e) {
        return null;
      }
      var data = pixels.data;
      var top = -1;
      var bottom = -1;
      for (var y = 0; y < sh; y++) {
        for (var x = 0; x < sw; x++) {
          if (data[(y * sw + x) * 4 + 3] > 24) {
            if (top < 0) top = y;
            bottom = y;
            break;
          }
        }
      }
      if (top < 0 || bottom >= sh - 2) return null;
      var span = Math.max(1, bottom - top);
      for (var row = 0; row < sh; row++) {
        var weight = Math.pow(Math.max(0, Math.min(1, ((row - top) / span - 0.44) / 0.56)), 1.35);
        for (var col = 0; col < sw; col++) {
          var idx = (row * sw + col) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = Math.round(data[idx + 3] * weight);
        }
      }
      pctx.putImageData(pixels, 0, 0);
      var out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      var octx = out.getContext('2d');
      if (!octx) return null;
      var ksize = Math.max(11, Math.round(Math.min(sw, sh) * 0.045)) | 1;
      if ('filter' in octx) {
        octx.filter = 'blur(' + (0.3 * ((ksize - 1) * 0.5 - 1) + 0.8).toFixed(2) + 'px)';
      }
      octx.drawImage(probe, 0, 0);
      cachedPersonShadowCanvas = out;
      cachedPersonShadowKey = key;
      return out;
    }
    function clearCompositeCanvas() {
      if (!compositeCanvas.length) return;
      var cv = compositeCanvas[0];
      var ctx = cv.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, cv.width, cv.height);
      }
    }
    window.__clearCutoutCompositeCanvas = clearCompositeCanvas;
    function resetCompositeMediaState() {
      activeBgImg = null;
      activeBgSrc = '';
      activeBgMeanRgb = {
        r: 225,
        g: 225,
        b: 225
      };
      isActiveDragGesture = false;
      invalidatePersonTintCache();
      clearCompositeCanvas();
    }
    function loadActiveBackgroundImage(tplPath) {
      var resolvedUrl = normalizeTemplateUrl(tplPath);
      if (!resolvedUrl) {
        activeBgImg = null;
        activeBgSrc = '';
        activeBgMeanRgb = {
          r: 225,
          g: 225,
          b: 225
        };
        invalidatePersonTintCache();
        renderUnifiedCutoutCanvas();
        return;
      }
      if (activeBgSrc === resolvedUrl && activeBgImg && activeBgImg.complete) {
        renderUnifiedCutoutCanvas();
        return;
      }
      activeBgSrc = resolvedUrl;
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        if (activeBgSrc !== resolvedUrl) return;
        activeBgImg = img;
        activeBgMeanRgb = sampleMeanRgbFromImage(img);
        invalidatePersonTintCache();
        // The background box now follows the template's real aspect ratio, so it has to be
        // re-measured once the image is decoded.
        updateTransformView();
      };
      img.onerror = function () {
        if (activeBgSrc !== resolvedUrl) return;
        activeBgImg = null;
        activeBgMeanRgb = {
          r: 225,
          g: 225,
          b: 225
        };
        invalidatePersonTintCache();
        renderUnifiedCutoutCanvas();
      };
      img.src = resolvedUrl;
    }
    function renderUnifiedCutoutCanvas() {
      if (!compositeCanvas.length || !cutoutFrame.length || !cutoutViewport.is(':visible')) return;
      var stageEl = document.querySelector('.stage[data-stage="result"]');
      if (!stageEl || !stageEl.classList.contains('cutout-mode-active')) {
        clearCompositeCanvas();
        return;
      }
      var frameEl = cutoutFrame[0];
      var vpW = Math.max(1, frameEl.clientWidth || cutoutViewport[0].clientWidth || window.innerWidth);
      var vpH = Math.max(1, frameEl.clientHeight || cutoutViewport[0].clientHeight || window.innerHeight);
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var cv = compositeCanvas[0];
      var targetW = Math.round(vpW * dpr);
      var targetH = Math.round(vpH * dpr);
      if (cv.width !== targetW || cv.height !== targetH) {
        cv.width = targetW;
        cv.height = targetH;
      }
      var ctx = cv.getContext('2d');
      if (!ctx) return;
      var pEl = personImg[0];
      var personReady = Boolean(pEl && pEl.complete && pEl.naturalWidth > 0);
      var isTransparentMode = !currentTemplate || currentTemplate === 'transparent' || currentTemplate === 'none';
      var hasBg = !isTransparentMode && Boolean(activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth > 0);
      var layout = getCurrentCutoutLayout(vpW, vpH, personReady ? pEl : null, hasBg ? activeBgImg : null);

      // Draw in canvas space, then stretch the canvas into the frame exactly like
      // composite-renderer.js stretches the exported photo into the frame window.
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.setTransform(dpr * vpW / layout.canvasW, 0, 0, dpr * vpH / layout.canvasH, 0, 0);
      ctx.clearRect(0, 0, layout.canvasW, layout.canvasH);
      if (isTransparentMode) {
        drawTransparentChecker(ctx, layout.canvasW, layout.canvasH);
      } else if (layout.background) {
        // Canvas filters use physical pixels. Do not bake preview blur into the source.
        var shortEdge = Math.min(targetW, targetH);
        var blurPx = currentDofMode === 'strong' ? shortEdge * 0.006 : currentDofMode === 'natural' ? shortEdge * 0.00065 : 0;
        if (blurPx > 0) {
          ctx.save();
          ctx.filter = "blur(".concat(blurPx, "px)");
          var bPad = blurPx * 2;
          ctx.drawImage(activeBgImg, layout.background.x - bPad, layout.background.y - bPad, layout.background.w + bPad * 2, layout.background.h + bPad * 2);
          ctx.restore();
        } else {
          ctx.drawImage(activeBgImg, layout.background.x, layout.background.y, layout.background.w, layout.background.h);
        }
      }
      if (personReady && isPersonActive) {
        if (layout.background) {
          var shadowCanvas = getPersonShadowCanvas(pEl);
          if (shadowCanvas) {
            ctx.save();
            ctx.globalAlpha = 0.28;
            ctx.drawImage(shadowCanvas, layout.person.x + layout.canvasW * 0.008, layout.person.y + layout.canvasH * 0.014, layout.person.w, layout.person.h);
            ctx.restore();
          }
        }
        ctx.drawImage(getTintedPersonBitmap(pEl) || pEl, layout.person.x, layout.person.y, layout.person.w, layout.person.h);
      }
    }
    function getCurrentCutoutLayout(vpW, vpH, pEl, bgEl) {
      var cw = pEl && pEl.naturalWidth ? pEl.naturalWidth : Math.max(1, Math.round(vpW));
      var ch = pEl && pEl.naturalHeight ? pEl.naturalHeight : Math.max(1, Math.round(vpH));
      return computeCutoutLayout({
        canvasW: cw,
        canvasH: ch,
        bgW: bgEl ? bgEl.naturalWidth : 0,
        bgH: bgEl ? bgEl.naturalHeight : 0,
        templateScale: customScale,
        templateOffsetX: vpW > 0 ? customOffsetX / vpW : 0,
        templateOffsetY: vpH > 0 ? customOffsetY / vpH : 0,
        personScale: personScale,
        personOffsetX: vpW > 0 ? personOffsetX / vpW : 0,
        personOffsetY: vpH > 0 ? personOffsetY / vpH : 0
      });
    }
    function getCutoutFrameSize() {
      var box = cutoutFrame.length && cutoutFrame.width() > 20 ? cutoutFrame : cutoutViewport;
      return {
        w: box.width() || window.innerWidth,
        h: box.height() || window.innerHeight
      };
    }
    function resolveCurrentLayout() {
      var size = getCutoutFrameSize();
      var pEl = personImg[0];
      var personReady = Boolean(pEl && pEl.complete && pEl.naturalWidth > 0);
      var isTransparentMode = !currentTemplate || currentTemplate === 'transparent' || currentTemplate === 'none';
      var hasBg = !isTransparentMode && Boolean(activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth > 0);
      return {
        size: size,
        layout: getCurrentCutoutLayout(size.w, size.h, personReady ? pEl : null, hasBg ? activeBgImg : null)
      };
    }
    function canvasRectToDisplay(rect, size, layout) {
      var sx = size.w / layout.canvasW;
      var sy = size.h / layout.canvasH;
      return {
        left: cutoutFrameOriginLeft + rect.x * sx,
        top: cutoutFrameOriginTop + rect.y * sy,
        width: rect.w * sx,
        height: rect.h * sy
      };
    }
    function layoutCutoutCanvasFrame() {
      if (!cutoutViewport.length || !cutoutViewport.is(':visible')) return;
      var vpRect = cutoutViewport[0].getBoundingClientRect();
      if (!vpRect || vpRect.width <= 10 || vpRect.height <= 10) return;
      var rect = null;
      var stageEl = document.querySelector('.stage[data-stage="result"]');
      if (stageEl && stageEl.classList.contains('has-classic-frame')) {
        var cs = getComputedStyle(stageEl);
        var iLeft = parseFloat(cs.getPropertyValue('--stage-frame-inner-left'));
        var iTop = parseFloat(cs.getPropertyValue('--stage-frame-inner-top'));
        var iW = parseFloat(cs.getPropertyValue('--stage-frame-inner-width'));
        var iH = parseFloat(cs.getPropertyValue('--stage-frame-inner-height'));
        var stRect = stageEl.getBoundingClientRect();
        if (!isNaN(iW) && iW > 20 && !isNaN(iH) && iH > 20) {
          rect = {
            left: stRect.left + iLeft - vpRect.left,
            top: stRect.top + iTop - vpRect.top,
            width: iW,
            height: iH
          };
        }
      }
      if (!rect) {
        var frameEl = document.getElementById('classicFrameOverlay');
        if (frameEl) {
          var fr = frameEl.getBoundingClientRect();
          if (fr.width > 20 && fr.height > 20) {
            rect = {
              left: fr.left - vpRect.left,
              top: fr.top - vpRect.top,
              width: fr.width,
              height: fr.height
            };
          }
        }
      }
      if (!rect && window.photoBooth && typeof window.photoBooth.photoRect === 'function') {
        try {
          var pr = window.photoBooth.photoRect();
          if (pr && pr.width > 20 && pr.height > 20) {
            rect = {
              left: pr.left - vpRect.left,
              top: pr.top - vpRect.top,
              width: pr.width,
              height: pr.height
            };
          }
        } catch (e) {
          // Base composite image may still be decoding after finalizeStageReplacement; fallback to cutout image bounds
        }
      }
      if (!rect) {
        var pEl = personImg[0];
        var overlayEl = document.getElementById('stickerCanvasOverlay');
        var boxRect = overlayEl ? overlayEl.getBoundingClientRect() : vpRect;
        var refRect = boxRect && boxRect.width > 20 && boxRect.height > 20 ? boxRect : vpRect;
        var nw = pEl && pEl.naturalWidth || refRect.width;
        var nh = pEl && pEl.naturalHeight || refRect.height;
        if (nw > 0 && nh > 0 && refRect.width > 20 && refRect.height > 20) {
          var sc = Math.min(refRect.width / nw, refRect.height / nh);
          var cw = nw * sc;
          var ch = nh * sc;
          rect = {
            left: refRect.left + (refRect.width - cw) * 0.5 - vpRect.left,
            top: refRect.top + (refRect.height - ch) * 0.5 - vpRect.top,
            width: cw,
            height: ch
          };
        }
      }
      if (rect && cutoutFrame.length) {
        var newW = Math.round(rect.width);
        var newH = Math.round(rect.height);
        if (newW > 20 && newH > 20) {
          if (lastCutoutFrameW > 20 && lastCutoutFrameH > 20 && (Math.abs(newW - lastCutoutFrameW) > 1 || Math.abs(newH - lastCutoutFrameH) > 1)) {
            var rx = newW / lastCutoutFrameW;
            var ry = newH / lastCutoutFrameH;
            personOffsetX = personOffsetX * rx;
            personOffsetY = personOffsetY * ry;
            customOffsetX = customOffsetX * rx;
            customOffsetY = customOffsetY * ry;
          }
          lastCutoutFrameW = newW;
          lastCutoutFrameH = newH;
        }
        cutoutFrameOriginLeft = Math.round(rect.left);
        cutoutFrameOriginTop = Math.round(rect.top);
        cutoutFrame.css({
          left: cutoutFrameOriginLeft + 'px',
          top: cutoutFrameOriginTop + 'px',
          width: newW + 'px',
          height: newH + 'px',
          right: 'auto',
          bottom: 'auto',
          'border-radius': stageEl && stageEl.classList.contains('has-classic-frame') ? '0px' : '18px'
        });
      } else {
        cutoutFrameOriginLeft = 0;
        cutoutFrameOriginTop = 0;
      }
      updatePersonTransformView();
      if (isCustomTemplateActive) updateTransformView();
      renderUnifiedCutoutCanvas();
    }
    window.rembgLayoutSync = layoutCutoutCanvasFrame;
    window.__rembgGetHudComposition = function () {
      var stageEl = document.querySelector('.stage[data-stage="result"]');
      var frameEl = cutoutFrame[0];
      var vpEl = cutoutViewport[0];
      var fw = frameEl && frameEl.clientWidth || vpEl && vpEl.clientWidth || window.innerWidth;
      var fh = frameEl && frameEl.clientHeight || vpEl && vpEl.clientHeight || window.innerHeight;
      return {
        activeBgImg: activeBgImg,
        personImg: personImg[0] || null,
        currentTemplate: currentTemplate,
        isCutoutExtracted: isCutoutExtracted,
        isPersonActive: isPersonActive,
        hasClassicFrame: Boolean(stageEl && stageEl.classList.contains('has-classic-frame')),
        customScale: customScale,
        customOffsetX: customOffsetX,
        customOffsetY: customOffsetY,
        personScale: personScale,
        personOffsetX: personOffsetX,
        personOffsetY: personOffsetY,
        frameW: fw,
        frameH: fh
      };
    };

    // Background template transform controls
    var transformBox = $('#stageTransformBox');
    var resizerBar = $('#stageBgResizerBar');
    var lblBgScaleVal = $('#lblBgScaleVal');
    var btnScaleMinus = $('#btnBgScaleMinus');
    var btnScalePlus = $('#btnBgScalePlus');
    var btnScaleFit = $('#btnBgScaleFit');
    var btnScaleReset = $('#btnBgScaleReset');

    // Cutout person transform controls
    var personTransformBox = $('#stagePersonTransformBox');
    var personResizerBar = $('#stagePersonResizerBar');
    var lblPersonScaleVal = $('#lblPersonScaleVal');
    var btnPersonScaleMinus = $('#btnPersonScaleMinus');
    var btnPersonScalePlus = $('#btnPersonScalePlus');
    var btnPersonReset = $('#btnPersonReset');
    var contourAnimationId = 0;
    $(document).off('.rembg');

    // Engine switcher (ensure disabled buttons like FeyNoBg cannot be clicked)
    $(document).off('click.rembgEngine', '.rembg-engine-btn').on('click.rembgEngine', '.rembg-engine-btn', function (e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if ($(this).is(':disabled') || $(this).hasClass('is-disabled') || isProcessingTemplate || cutoutState === 'extracting') {
        return;
      }
      var newEngine = $(this).attr('data-engine') || 'rmbg2';
      if (newEngine === selectedEngine && isCutoutExtracted) {
        return;
      }
      selectedEngine = newEngine;
      $('.rembg-engine-btn').removeClass('active');
      $(this).addClass('active');

      // If session is already open/active, smoothly switch without clearing stage or drawer
      if (modal.hasClass('active') || cutoutViewport.is(':visible') || isCutoutExtracted) {
        switchEngineInSession(selectedEngine);
      } else {
        isCutoutExtracted = false;
        cutoutPngUrl = '';
        cutoutPerson.css('visibility', 'hidden');
        startMattingAndFlow();
      }
    });
    function isShootMattingAllowed() {
      var currentMode = window.sessionPhotoboothMode || window.photoboothMode;
      var isWorkshop = Boolean(window.creativeWorkshop && window.creativeWorkshop.resultLayout) || currentMode === 'workshop';
      return currentMode === 'shoot' && !isWorkshop;
    }

    // 1. User clicks "AI抠图换景": Start flow with lock guard
    $(document).off('click.rembgOpen', '.rembgbtn, [data-command="rembgbtn"]').on('click.rembgOpen', '.rembgbtn, [data-command="rembgbtn"]', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!isShootMattingAllowed()) {
        return;
      }
      if (cutoutState === 'extracting' || isProcessingTemplate || $('.stage-matting-locked').length > 0) {
        return;
      }
      startMattingAndFlow();
    });

    // Synchronize relight opt-in checkboxes across person and background resizer bars
    $(document).off('change.rembgRelightChk', '.js-relight-confirm-checkbox').on('change.rembgRelightChk', '.js-relight-confirm-checkbox', function () {
      var checked = $(this).is(':checked');
      $('.js-relight-confirm-checkbox').prop('checked', checked);
    });

    // 2. Click template card -> Instant zero-lag frontend background switching (never block or run slow relighting here)
    $(document).off('click.rembgTemplate', '.rembg-template-card').on('click.rembgTemplate', '.rembg-template-card', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var card = $(this);
      var tplPath = card.attr('data-path');
      var tplName = card.attr('data-name');
      applyTemplateComposite(tplPath, tplName, card);
    });

    // 3. Delete custom template handler
    $(document).off('click.rembgDelTemplate', '.rembg-template-del-btn').on('click.rembgDelTemplate', '.rembg-template-del-btn', function (e) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      var btn = $(this);
      var card = btn.closest('.rembg-template-card');
      var tplPath = btn.attr('data-path') || card.attr('data-path');
      if (!tplPath || btn.prop('disabled')) return;
      var confirmed = window.confirm('确定要删除该自定义背景模板吗？删除后不可恢复。');
      if (!confirmed) return;
      btn.prop('disabled', true).addClass('is-loading');
      photoboothTools.ajaxWithCsrf({
        url: 'api/deleteTemplate.php',
        type: 'POST',
        data: {
          file: tplPath
        },
        dataType: 'json'
      }).done(function (res) {
        if (res && res.success) {
          notifyRembg('success', '自定义模板已删除');

          // If currently active template was deleted, fallback to white studio
          // background instead of delivering a transparent foreground.
          if (currentTemplate === tplPath) {
            var whitePath = 'resources/img/templates/white.jpg';
            var whiteCard = grid.find('.rembg-template-card[data-path="' + whitePath + '"]');
            applyTemplateComposite(whitePath, '纯白背景', whiteCard);
          }
          card.css({
            transition: 'opacity 0.25s ease, transform 0.25s ease',
            opacity: 0,
            transform: 'scale(0.8)'
          });
          setTimeout(function () {
            card.remove();
          }, 250);
        } else {
          notifyRembg('error', res && res.error || '删除模板失败');
          btn.prop('disabled', false).removeClass('is-loading');
        }
      }).fail(function (xhr, status, error) {
        var response = xhr && xhr.responseJSON;
        var msg = response && (response.error || response.message) || error || '删除模板请求失败';
        notifyRembg('error', msg);
        btn.prop('disabled', false).removeClass('is-loading');
      });
    });

    // Close only the template list. The cutout remains editable until "完成并应用".
    $(document).off('click.rembgClose', '#btnRembgClose').on('click.rembgClose', '#btnRembgClose', function (e) {
      e.preventDefault();
      e.stopPropagation();
      modal.removeClass('active sidenav--open').hide().attr('aria-hidden', 'true');
      $('#btnClassicCustomBg, .rembgbtn').removeClass('is-drawer-open').attr('aria-expanded', 'false');
      $('.stage--result, body').removeClass('has-result-drawer-open');
      if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
        window.photoBooth.layoutEditLayers();
      }
      layoutCutoutCanvasFrame();
      renderUnifiedCutoutCanvas();
      if (window.photoBooth && typeof window.photoBooth.resetTimeOut === 'function') {
        window.photoBooth.resetTimeOut();
      }
    });

    // Revert to original
    $(document).off('click.rembgRevert', '#btnRembgRevert').on('click.rembgRevert', '#btnRembgRevert', function (e) {
      e.preventDefault();
      e.stopPropagation();
      revertToOriginal();
    });

    // File upload for custom template
    $(document).off('change.rembgUpload', '#rembgTemplateUpload').on('change.rembgUpload', '#rembgTemplateUpload', function () {
      if (this.files && this.files[0]) {
        uploadCustomTemplate(this.files[0]);
      }
    });

    // Quick resizer toolbar events
    btnScaleMinus.on('click', function (e) {
      e.preventDefault();
      setCustomScale(customScale - 0.1);
    });
    btnScalePlus.on('click', function (e) {
      e.preventDefault();
      setCustomScale(customScale + 0.1);
    });
    btnScaleFit.on('click', function (e) {
      e.preventDefault();
      customScale = 1.0;
      customOffsetX = 0;
      customOffsetY = 0;
      updateTransformView();
      scheduleRecomposite();
    });
    btnScaleReset.on('click', function (e) {
      e.preventDefault();
      customScale = 1.0;
      customOffsetX = 0;
      customOffsetY = 0;
      updateTransformView();
      scheduleRecomposite();
    });

    // Bind interactive drag/resize on transformBox
    bindTransformBoxGestures();

    // Person quick resizer toolbar events
    btnPersonScaleMinus.on('click', function (e) {
      e.preventDefault();
      setPersonScale(personScale - 0.1);
    });
    btnPersonScalePlus.on('click', function (e) {
      e.preventDefault();
      setPersonScale(personScale + 0.1);
    });
    btnPersonReset.on('click', function (e) {
      e.preventDefault();
      personScale = 1.0;
      personOffsetX = 0;
      personOffsetY = 0;
      autoAnchor = true;
      updatePersonTransformView();
      schedulePersonRecomposite();
    });

    // Confirm & Merge Person / Background into Stage
    $(document).off('click.rembgPersonConfirm', '#btnPersonConfirm').on('click.rembgPersonConfirm', '#btnPersonConfirm', function (e) {
      e.preventDefault();
      e.stopPropagation();
      completeRembgAndApplyToStage();
    });
    $(document).off('click.rembgBgConfirm', '#btnBgConfirm').on('click.rembgBgConfirm', '#btnBgConfirm', function (e) {
      e.preventDefault();
      e.stopPropagation();
      completeRembgAndApplyToStage();
    });

    // Auto-finalize & merge when clicking empty area on stage outside transform controls
    // Item 2: Never auto-destroy or auto-flatten interactive cutout layers when clicking blank stage!
    // Editing stays non-destructive until user clicks Save/Export or explicitly chooses Revert.
    $(document).off('click.rembgStageDismiss');

    // Bind interactive drag/resize on cutout person
    bindPersonTransformGestures();

    // Window resize adjusts transform box positions
    $(window).off('resize.rembgPerson').on('resize.rembgPerson', function () {
      if (isPersonActive) {
        updatePersonTransformView();
      }
      if (isCustomTemplateActive) {
        updateTransformView();
      }
    });

    /* ========================================================
       Main Flow: Extract -> 60FPS Contour Flow -> Lift -> Pop Drawer
       ======================================================== */
    function switchEngineInSession(engine) {
      if (isProcessingTemplate || cutoutState === 'extracting') return;
      var resultPage = $('.stage[data-stage="result"]');
      baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || baseOriginalName);
      if (!baseOriginalName) {
        notifyRembg('error', '未检测到当前拍摄照片');
        return;
      }
      cutoutState = 'extracting';
      setMattingLoadingState(true, engine);
      cutoutPerson.addClass('is-switching');
      var requestId = ++cutoutRequestId;
      notifyRembg('info', '正在切换至 ' + getEngineLabel(engine) + ' 模型推理...');
      photoboothTools.ajaxWithCsrf({
        url: 'api/rembgProcess.php',
        type: 'POST',
        data: {
          file: baseOriginalName,
          template: 'transparent',
          action: 'apply',
          engine: engine || selectedEngine || 'rmbg14'
        },
        dataType: 'json',
        timeout: 160000
      }).done(function (res) {
        clearTimeout(slowWarnTimer);
        if (requestId !== cutoutRequestId) return;
        if (!res || !res.success || !res.file) {
          cutoutState = 'ready';
          setMattingLoadingState(false);
          cutoutPerson.removeClass('is-switching');
          notifyRembg('error', res && res.error || '切换抠图引擎失败');
          return;
        }
        cutoutPngUrl = '/data/images/' + res.file + '?v=' + Date.now();
        latestCompositeFile = res.file;
        isCutoutExtracted = true;
        var preloader = new Image();
        preloader.onload = function () {
          if (requestId !== cutoutRequestId) return;
          personImg.attr('src', cutoutPngUrl);
          cutoutPerson.removeClass('is-switching').css('visibility', 'visible');
          cutoutState = 'ready';
          setMattingLoadingState(false);
          notifyRembg('success', describeEngineResult(res, engine));

          // If a background template (custom or preset) was already selected, auto-recomposite with the new cutout!
          if (currentTemplate && currentTemplate !== 'transparent' && currentTemplate !== 'none') {
            var activeCard = grid.find(".rembg-template-card[data-path=\"".concat(currentTemplate, "\"]"));
            var tplName = activeCard.length && activeCard.attr('data-name') || selectedNameEl.text();
            applyTemplateComposite(currentTemplate, tplName, activeCard);
          }
        };
        preloader.onerror = function () {
          if (requestId !== cutoutRequestId) return;
          cutoutState = 'ready';
          setMattingLoadingState(false);
          cutoutPerson.removeClass('is-switching');
          notifyRembg('error', '透明前景加载异常');
        };
        preloader.src = cutoutPngUrl;
      }).fail(function (xhr, status, error) {
        if (requestId !== cutoutRequestId) return;
        cutoutState = 'ready';
        setMattingLoadingState(false);
        cutoutPerson.removeClass('is-switching');
        notifyRembg('error', '切换抠图引擎失败：' + (error || status || '网络请求异常'));
      });
    }
    var activeMattingOptions = {};
    // Let visitors pick the background during the one expensive CPU pass.
    // No selection triggers a second segmentation or changes the original.
    function chooseWhileExtracting(id) {
      $.getJSON('api/getTemplates.php').done(function (res) {
        if (id !== cutoutRequestId || cutoutState !== 'extracting' || !res.success) return;
        var scenes = res.templates.filter(function (tpl) {
          return tpl.portrait;
        });
        if (!scenes.length) return;
        var panel = $('<div class="scene-choices">').text('正在提取人像，可以先选背景');
        var row = $('<div>').appendTo(panel);
        scenes.forEach(function (tpl) {
          $('<button type="button">').attr('aria-pressed', tpl.path === currentTemplate ? 'true' : 'false').text(tpl.name).prepend($('<img alt="">').attr('src', tpl.thumbnail)).appendTo(row).on('click', function () {
            if (id !== cutoutRequestId || cutoutState !== 'extracting') return;
            currentTemplate = tpl.path;
            selectedNameEl.text(tpl.name).show();
            row.children().attr('aria-pressed', 'false');
            $(this).attr('aria-pressed', 'true');
            var preload = new Image();
            preload.src = tpl.path;
          });
        });
        $('#stageMattingLoader').addClass('with-scene-choice').append(panel);
      });
    }
    function startMattingAndFlow(options) {
      finalizeRequestId++;
      isProcessingTemplate = false;
      activeMattingOptions = options || {};
      var chosen = document.querySelector('#mattingQuality input:checked');
      if (chosen && !activeMattingOptions.autoBackground && !$('.stage--result').hasClass('cutout-mode-active')) {
        var mode = normalizeEngine(chosen.value);
        if (mode !== selectedEngine) {
          selectedEngine = mode;
          isCutoutExtracted = false;
          cutoutPngUrl = '';
          latestCompositeFile = '';
        }
      }
      var resultPage = $('.stage[data-stage="result"]');
      var prevOriginal = baseOriginalName;
      if (!resultPage.attr('data-camera-img')) {
        var initialCandidate = resultPage.attr('data-original-img') || resultPage.attr('data-img') || '';
        resultPage.attr('data-camera-img', getCleanOriginalName(initialCandidate));
      }
      baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img'));
      var isNewPhoto = Boolean(prevOriginal && prevOriginal !== baseOriginalName);
      if (isNewPhoto) {
        isCutoutExtracted = false;
        cutoutPngUrl = '';
        latestCompositeFile = '';
        currentTemplate = '';
        personScale = 1.0;
        personOffsetX = 0;
        personOffsetY = 0;
        customScale = 1.0;
        customOffsetX = 0;
        customOffsetY = 0;
      }
      if (!baseOriginalName) {
        notifyRembg('error', '未检测到当前拍摄照片');
        return;
      }
      if ($('#filternav').hasClass('sidenav--open')) {
        $('#filternav').removeClass('sidenav--open');
      }
      if ($('#beautyModal').length) {
        $('#beautyModal').removeClass('active sidenav--open').hide();
      }
      if (window.photoBooth && typeof window.photoBooth.clearTimeOut === 'function') {
        window.photoBooth.clearTimeOut();
      }

      // Keep custom background button active & clearly highlighted while open
      modal.removeClass('active sidenav--open').hide();
      $('#btnClassicCustomBg, .rembgbtn').addClass('active is-drawer-open').attr('aria-expanded', 'true');
      transformBox.hide();
      resizerBar.hide();

      // Refresh relighting model & CPU relight policy from server so admin/quick-settings edits always apply cleanly
      $.ajax({
        url: 'api/rembgCpuConfig.php',
        type: 'GET',
        dataType: 'json',
        cache: false
      }).done(function (cfgRes) {
        if (cfgRes && cfgRes.success) {
          if (!window.config) window.config = {};
          if (!window.config.rembg) window.config.rembg = {};
          if (cfgRes.relight_model) {
            window.config.rembg.relight_model = cfgRes.relight_model;
            if ($('#settingRelightModel').length) {
              $('#settingRelightModel').val(cfgRes.relight_model);
            }
          }
          if (cfgRes.gpu_mode) window.config.rembg.gpu_mode = cfgRes.gpu_mode;
          if (cfgRes.live_device) window.config.rembg.live_device = cfgRes.live_device;
          if (cfgRes.is_gpu_active !== undefined) window.config.rembg.is_gpu_active = !!cfgRes.is_gpu_active;
          if (cfgRes.cpu_disable_relight !== undefined) {
            window.config.rembg.cpu_disable_relight = !!cfgRes.cpu_disable_relight;
            if ($('#settingCpuDisableRelight').length) {
              $('#settingCpuDisableRelight').prop('checked', !!cfgRes.cpu_disable_relight);
            }
          }
          syncRelightCheckboxPolicy();
        }
      });
      syncRelightCheckboxPolicy();

      // Prepare stage viewport without resetting previously customized person offsets if already extracted
      cutoutViewport.show();
      $('#btnUndoRembgMerge').hide();
      if (isCutoutExtracted && cutoutPngUrl && personImg.attr('src')) {
        // Cutout already extracted for this photo — lay out & paint canvas BEFORE hiding stage image so there is zero white flash
        setMattingLoadingState(false);
        isPersonActive = true;
        modal.addClass('active sidenav--open').show().attr('aria-hidden', 'false');
        if (!grid.children().length) loadTemplates();
        resultPage.addClass('has-result-drawer-open');
        $('body').addClass('has-result-drawer-open');
        var syncRestoreLayout = function syncRestoreLayout() {
          if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
            try {
              window.photoBooth.layoutEditLayers();
            } catch (e) {}
          }
          layoutCutoutCanvasFrame();
          renderUnifiedCutoutCanvas();
        };
        if (activeMattingOptions.autoBackground) {
          applyTemplateComposite(activeMattingOptions.autoBackground, false);
        } else if (currentTemplate) {
          loadActiveBackgroundImage(currentTemplate);
        }
        resultPage.addClass('cutout-mode-active');
        cutoutPerson.css({
          'visibility': 'visible',
          'opacity': '1',
          'z-index': '30'
        }).addClass('is-lifted');
        personTransformBox.show();
        personResizerBar.show();
        if (isCustomTemplateActive) {
          transformBox.show();
          resizerBar.show();
        }
        syncRestoreLayout();
        requestAnimationFrame(syncRestoreLayout);
        var pDom = personImg[0];
        if (pDom && (!pDom.complete || !pDom.naturalWidth)) {
          personImg.off('load.rembgRestore').on('load.rembgRestore', syncRestoreLayout);
        }
        return;
      }

      // Fresh extraction: initialize person transforms only for a new photo, preserving any existing offsets on retry
      cachedHudPreviewImg = null;
      cachedHudPreviewUrl = '';
      resetCompositeMediaState();
      personTransformBox.hide();
      personResizerBar.hide();
      if (!prevOriginal || isNewPhoto) {
        autoAnchor = true;
        personScale = 1.0;
        personOffsetX = 0;
        personOffsetY = 0;
      }
      isPersonActive = false;
      if (cutoutPerson[0]) {
        cutoutPerson[0].style.setProperty('transform', 'none', 'important');
      }
      cutoutBg.css({
        'background-image': 'none',
        'background-color': 'transparent'
      });
      cutoutPerson.removeClass('is-lifted').css('visibility', 'hidden');
      layoutCutoutCanvasFrame();

      // Extract person mask via backend
      cutoutState = 'extracting';
      setMattingLoadingState(true, selectedEngine);
      var requestId = ++cutoutRequestId;
      if (!activeMattingOptions.autoBackground) chooseWhileExtracting(requestId);
      var slowWarnTimer = setTimeout(function () {
        if (cutoutState === 'extracting') {
          notifyRembg('info', 'AI 正在深度推理人像发丝与边缘，首次加载模型请稍候...');
        }
      }, 8000);
      photoboothTools.ajaxWithCsrf({
        url: 'api/rembgProcess.php',
        type: 'POST',
        data: {
          file: baseOriginalName,
          template: 'transparent',
          action: 'apply',
          engine: selectedEngine || 'rmbg14'
        },
        dataType: 'json',
        timeout: 160000
      }).done(function (res) {
        if (requestId !== cutoutRequestId) return;
        if (!res || !res.success || !res.file) {
          cutoutState = 'error';
          setMattingLoadingState(false);
          notifyRembg('error', res && res.error || 'AI 抠图失败');
          return;
        }
        cutoutPngUrl = '/data/images/' + res.file + '?v=' + Date.now();
        latestCompositeFile = res.file;
        isCutoutExtracted = false;
        cutoutState = 'animating';
        personImg.off('load error').on('load', function () {
          if (requestId !== cutoutRequestId) return;
          setMattingLoadingState(false);
          runContourFlowAndPopDrawer(this);
        }).on('error', function () {
          if (requestId !== cutoutRequestId) return;
          cutoutState = 'error';
          setMattingLoadingState(false);
          resultPage.removeClass('cutout-mode-active');
          cutoutViewport.hide();
          cutoutPerson.css('visibility', 'hidden');
          notifyRembg('error', '透明人物前景加载失败');
        }).attr('src', cutoutPngUrl);
      }).fail(function (xhr, status, error) {
        clearTimeout(slowWarnTimer);
        if (requestId !== cutoutRequestId) return;
        cutoutState = 'error';
        setMattingLoadingState(false);
        notifyRembg('error', 'AI 抠图失败：' + (error || status || '网络请求异常'));
      });
    }

    // Run 60FPS contour trace flow, then lift person, then slide in right drawer
    function runContourFlowAndPopDrawer(imgElem, options) {
      options = options || activeMattingOptions || {};
      var requestId = cutoutRequestId;
      setMattingLoadingState(false);
      var resultPage = $('.stage[data-stage="result"]');
      cutoutViewport.show();
      cutoutPerson.css({
        'visibility': 'visible',
        'opacity': '0'
      });
      playContourAnimation(imgElem, contourCanvas, options, function () {
        if (requestId !== cutoutRequestId) return;
        // 1. Contour flow finished -> keep background white/blank until user chooses a background template
        var defaultBgUrl = options.autoBackground ? 'resources/img/templates/' + options.autoBackground + '.jpg' : 'resources/img/templates/white.jpg';
        if (!currentTemplate) {
          currentTemplate = defaultBgUrl;
        }
        resultPage.addClass('cutout-mode-active');
        cutoutPerson.css({
          'visibility': 'visible',
          'opacity': '1',
          'z-index': '30'
        }).addClass('is-lifted');
        isCutoutExtracted = true;
        cutoutState = 'ready';
        isPersonActive = true;

        // 2. Allow customizing person position: show selection box & resizer toolbar
        personTransformBox.show();
        personResizerBar.show();
        layoutCutoutCanvasFrame();
        loadActiveBackgroundImage(currentTemplate);
        renderUnifiedCutoutCanvas();

        // 3. Smoothly pop open the right-side template selection drawer without covering photo
        setTimeout(function () {
          if (requestId !== cutoutRequestId) return;
          if ($('#beautyModal').length) {
            $('#beautyModal').removeClass('active sidenav--open').hide();
          }
          resultPage.addClass('has-result-drawer-open');
          $('body').addClass('has-result-drawer-open');
          $('#btnClassicCustomBg, .rembgbtn').addClass('active is-drawer-open').attr('aria-expanded', 'true');
          modal.addClass('active sidenav--open').show().attr('aria-hidden', 'false');
          loadTemplates();
          if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
            window.photoBooth.layoutEditLayers();
          }
          layoutCutoutCanvasFrame();
        }, 0);
      });
    }

    /* ========================================================
       60FPS High-Precision Silky Smooth Dynamic Contour Flow
       3-Stage Cinematic Matting Transition:
       Stage 1: Flowing glowing outline along person/background seam (~1100ms, ~66 frames)
       Stage 2: Original background fades out to 0, person lifts to top layer (~800ms, ~48 frames)
       Stage 3: New studio HD background smoothly fades in (~500ms, ~30 frames)
       Total frames > 140 frames @ 60FPS
       ======================================================== */
    function playContourAnimation(imgElement, canvasElement, options, onComplete) {
      if (typeof options === 'function') {
        onComplete = options;
        options = {};
      }
      options = options || {};
      var canvas = canvasElement[0] || canvasElement;
      var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
      if (!ctx) {
        if (onComplete) onComplete();
        return;
      }
      var animationToken = ++contourAnimationId;
      function isCurrentAnimation() {
        return animationToken === contourAnimationId;
      }
      var stageResult = $('.stage--result');
      var cutoutViewport = $('#stageCutoutViewport');
      var cutoutFrameEl = $('#stageCutoutCanvasFrame');
      layoutCutoutCanvasFrame();
      var canvasContainer = cutoutFrameEl.length && cutoutViewport.is(':visible') ? cutoutFrameEl : cutoutViewport.length && cutoutViewport.is(':visible') ? cutoutViewport : stageResult;
      var cWidth = canvasContainer.width() || window.innerWidth;
      var cHeight = canvasContainer.height() || window.innerHeight;
      var dpr = Math.min(window.devicePixelRatio || 1, 2.0);
      function updateCanvasSize() {
        cWidth = canvasContainer[0] && canvasContainer[0].clientWidth || canvasContainer.width() || window.innerWidth;
        cHeight = canvasContainer[0] && canvasContainer[0].clientHeight || canvasContainer.height() || window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 2.0);
        if (canvas.width !== Math.round(cWidth * dpr) || canvas.height !== Math.round(cHeight * dpr)) {
          canvas.width = Math.round(cWidth * dpr);
          canvas.height = Math.round(cHeight * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      updateCanvasSize();
      var natW = imgElement.naturalWidth || imgElement.width || cWidth;
      var natH = imgElement.naturalHeight || imgElement.height || cHeight;

      // Offscreen buffer with 2px empty margin so foreground touching frame edges still closes cleanly
      var offW = Math.min(natW, 480);
      var offH = Math.max(30, Math.round(offW * (natH / natW)));
      var pad = 2;
      var padW = offW + pad * 2;
      var padH = offH + pad * 2;
      var off = document.createElement('canvas');
      off.width = padW;
      off.height = padH;
      var offCtx = off.getContext('2d');
      offCtx.clearRect(0, 0, padW, padH);
      offCtx.drawImage(imgElement, pad, pad, offW, offH);
      var imgData;
      try {
        imgData = offCtx.getImageData(0, 0, padW, padH);
      } catch (e) {
        if (onComplete) onComplete();
        return;
      }
      var data = imgData.data;
      var totalPx = padW * padH;
      var fgRaw = new Uint8Array(totalPx);
      for (var y = pad; y < padH - pad; y++) {
        var rowOff = y * padW;
        for (var x = pad; x < padW - pad; x++) {
          if (data[(rowOff + x) * 4 + 3] > 85) {
            fgRaw[rowOff + x] = 1;
          }
        }
      }

      // Isolate the primary 8-connected foreground subject so tiny floating islands never hijack the contour
      var visited = new Uint8Array(totalPx);
      var queue = new Int32Array(totalPx);
      var bestSeed = -1;
      var bestArea = 0;
      var dx8 = [0, 1, 1, 1, 0, -1, -1, -1];
      var dy8 = [-1, -1, 0, 1, 1, 1, 0, -1];
      for (var idx = 0; idx < totalPx; idx++) {
        if (fgRaw[idx] === 1 && visited[idx] === 0) {
          var head = 0,
            tail = 0;
          queue[tail++] = idx;
          visited[idx] = 1;
          while (head < tail) {
            var cur = queue[head++];
            var cx0 = cur % padW;
            var cy0 = (cur - cx0) / padW;
            for (var d = 0; d < 8; d++) {
              var nx = cx0 + dx8[d];
              var ny = cy0 + dy8[d];
              if (nx >= 0 && nx < padW && ny >= 0 && ny < padH) {
                var ni = ny * padW + nx;
                if (fgRaw[ni] === 1 && visited[ni] === 0) {
                  visited[ni] = 1;
                  queue[tail++] = ni;
                }
              }
            }
          }
          if (tail > bestArea) {
            bestArea = tail;
            bestSeed = idx;
          }
        }
      }
      if (bestSeed === -1 || bestArea < 16) {
        if (onComplete) onComplete();
        return;
      }
      var mainMask = new Uint8Array(totalPx);
      {
        var _head = 0,
          _tail = 0;
        queue[_tail++] = bestSeed;
        mainMask[bestSeed] = 1;
        while (_head < _tail) {
          var _cur = queue[_head++];
          var _cx = _cur % padW;
          var _cy = (_cur - _cx) / padW;
          for (var _d2 = 0; _d2 < 8; _d2++) {
            var _nx = _cx + dx8[_d2];
            var _ny = _cy + dy8[_d2];
            if (_nx >= 0 && _nx < padW && _ny >= 0 && _ny < padH) {
              var _ni = _ny * padW + _nx;
              if (fgRaw[_ni] === 1 && mainMask[_ni] === 0) {
                mainMask[_ni] = 1;
                queue[_tail++] = _ni;
              }
            }
          }
        }
      }
      var maskAt = function maskAt(x, y) {
        if (x < 0 || x >= padW || y < 0 || y >= padH) return 0;
        return mainMask[y * padW + x];
      };

      // Topmost-leftmost pixel of primary subject
      var start = null;
      for (var _y = pad; _y < padH - pad; _y++) {
        for (var _x = pad; _x < padW - pad; _x++) {
          if (maskAt(_x, _y) === 1) {
            start = {
              x: _x,
              y: _y
            };
            break;
          }
        }
        if (start) break;
      }
      if (!start) {
        if (onComplete) onComplete();
        return;
      }
      var dirs = [{
        x: 0,
        y: -1
      }, {
        x: 1,
        y: -1
      }, {
        x: 1,
        y: 0
      }, {
        x: 1,
        y: 1
      }, {
        x: 0,
        y: 1
      }, {
        x: -1,
        y: 1
      }, {
        x: -1,
        y: 0
      }, {
        x: -1,
        y: -1
      }];
      var rawPts = [];
      var curr = {
        x: start.x,
        y: start.y
      };
      var checkDir = 6; // W is guaranteed background (0) at topmost-leftmost pixel

      for (var _step = 0; _step < 18000; _step++) {
        var _nx2 = Math.max(0, Math.min(1, (curr.x - pad) / offW));
        var _ny2 = Math.max(0, Math.min(1, (curr.y - pad) / offH));
        rawPts.push({
          nx: _nx2,
          ny: _ny2
        });
        var found = false;
        for (var i = 0; i < 8; i++) {
          var dirIdx = (checkDir + i) % 8;
          var testX = curr.x + dirs[dirIdx].x;
          var testY = curr.y + dirs[dirIdx].y;
          if (maskAt(testX, testY) === 1) {
            curr = {
              x: testX,
              y: testY
            };
            // Exact Moore-Neighbor 8-ring empty backtrack formula
            checkDir = dirIdx % 2 === 0 ? (dirIdx + 7) % 8 : (dirIdx + 6) % 8;
            found = true;
            break;
          }
        }
        if (!found || curr.x === start.x && curr.y === start.y && _step > 10) {
          break;
        }
      }
      if (rawPts.length < 8) {
        if (onComplete) onComplete();
        return;
      }
      var resampled = [];
      var lastP = rawPts[0];
      resampled.push(lastP);
      var minNormSpacing = 1.0 / 260.0;
      var minNormSqDist = minNormSpacing * minNormSpacing;
      for (var _i5 = 1; _i5 < rawPts.length; _i5++) {
        var p = rawPts[_i5];
        var dnx = p.nx - lastP.nx;
        var dny = p.ny - lastP.ny;
        if (dnx * dnx + dny * dny >= minNormSqDist) {
          resampled.push(p);
          lastP = p;
        }
      }
      var smoothPts = resampled;
      var n = smoothPts.length;
      for (var pass = 0; pass < 3; pass++) {
        var nextPass = [];
        for (var _i6 = 0; _i6 < n; _i6++) {
          var pPrev = smoothPts[(_i6 - 1 + n) % n];
          var pCurr = smoothPts[_i6];
          var pNext = smoothPts[(_i6 + 1) % n];
          nextPass.push({
            nx: 0.25 * pPrev.nx + 0.5 * pCurr.nx + 0.25 * pNext.nx,
            ny: 0.25 * pPrev.ny + 0.5 * pCurr.ny + 0.25 * pNext.ny
          });
        }
        smoothPts = nextPass;
      }
      var totalPts = smoothPts.length;

      // Compute exact photo image bounds strictly inside #stageCutoutCanvasFrame local coords
      // Matches .stage--result.has-classic-frame::after (100% 100% inside frame inner cutout) and unframed contain
      function getScreenRect() {
        var curW = canvasContainer[0] && canvasContainer[0].clientWidth || cWidth || window.innerWidth;
        var curH = canvasContainer[0] && canvasContainer[0].clientHeight || cHeight || window.innerHeight;
        var stageEl = document.querySelector('.stage[data-stage="result"]');
        if (stageEl && stageEl.classList.contains('has-classic-frame')) {
          return {
            x: 0,
            y: 0,
            w: curW,
            h: curH
          };
        }
        var sRatio = curW / Math.max(1, curH);
        var iRatio = natW / Math.max(1, natH);
        var rW, rH, rX, rY;
        if (iRatio > sRatio) {
          rW = curW;
          rH = curW / iRatio;
          rX = 0;
          rY = (curH - rH) / 2;
        } else {
          rH = curH;
          rW = curH * iRatio;
          rX = (curW - rW) / 2;
          rY = 0;
        }
        return {
          x: rX,
          y: rY,
          w: rW,
          h: rH
        };
      }
      function renderSplinePath(context, points, count, screenRect) {
        if (count < 2) return;
        context.beginPath();
        var toScreen = function toScreen(p) {
          return {
            x: screenRect.x + p.nx * screenRect.w,
            y: screenRect.y + p.ny * screenRect.h
          };
        };
        var p0 = toScreen(points[0]);
        var p1 = toScreen(points[1]);
        context.moveTo((p0.x + p1.x) / 2, (p0.y + p1.y) / 2);
        for (var _i7 = 1; _i7 < count; _i7++) {
          var _pCurr = toScreen(points[_i7]);
          var nextIndex = _i7 + 1 < count ? _i7 + 1 : count === points.length ? 0 : _i7;
          var _pNext = toScreen(points[nextIndex]);
          var midX = (_pCurr.x + _pNext.x) / 2;
          var midY = (_pCurr.y + _pNext.y) / 2;
          context.quadraticCurveTo(_pCurr.x, _pCurr.y, midX, midY);
        }
        if (count < points.length) {
          var last = toScreen(points[count - 1]);
          context.lineTo(last.x, last.y);
        } else {
          context.closePath();
        }
      }
      var duration1 = 125,
        duration2 = 90,
        duration3 = 70;
      var totalDuration = duration1 + duration2 + duration3;
      var resultImg = $('.stage--result .stage-image, #result--img');
      var cutoutBg = $('#stageCutoutBg');
      var defaultBgUrl = options.autoBackground ? 'resources/img/templates/' + options.autoBackground + '.jpg' : '';
      if (defaultBgUrl) {
        loadActiveBackgroundImage(defaultBgUrl);
        cutoutBg.css({
          'background-image': 'url("' + defaultBgUrl + '")',
          'background-color': 'transparent',
          'background-size': 'cover',
          'background-position': 'center center',
          'opacity': '0',
          'display': 'block',
          'z-index': '1'
        });
      } else {
        loadActiveBackgroundImage('transparent');
        cutoutBg.css({
          'background-image': 'none',
          'background-color': '#ffffff',
          'opacity': '0',
          'display': 'block',
          'z-index': '1'
        });
      }

      // 人像初始置于中间层（z-index: 30），留出上方交互缩放手柄层
      cutoutPerson.css({
        'visibility': 'visible',
        'opacity': '0',
        'z-index': '30'
      });
      var startAnimTime = null;
      function step(timestamp) {
        if (!isCurrentAnimation()) return;
        if (!startAnimTime) startAnimTime = timestamp;
        var elapsed = timestamp - startAnimTime;
        updateCanvasSize();
        var screenRect = getScreenRect();
        ctx.clearRect(0, 0, cWidth, cHeight);
        if (elapsed <= duration1) {
          // ================= 阶段 1：高亮流光线条沿分割线闭合流动穿梭 =================
          var p1 = Math.min(elapsed / duration1, 1.0);
          var currentCount = Math.floor(p1 * totalPts);
          if (currentCount > 1) {
            ctx.save();

            // 外层青蓝发光霓虹线 (Cyan Neon Glow)
            renderSplinePath(ctx, smoothPts, currentCount, screenRect);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
            ctx.shadowColor = '#00f0ff';
            ctx.shadowBlur = 22;
            ctx.lineWidth = 4.5;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke();

            // 内层核心白光激光束
            ctx.shadowBlur = 4;
            ctx.shadowColor = '#ffffff';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2.0;
            ctx.stroke();

            // 彗星光头 (Flowing Tip Comet)
            var tipNorm = smoothPts[Math.min(currentCount, totalPts - 1)];
            var tipX = screenRect.x + tipNorm.nx * screenRect.w;
            var tipY = screenRect.y + tipNorm.ny * screenRect.h;
            ctx.beginPath();
            ctx.arc(tipX, tipY, 5, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = '#38bdf8';
            ctx.shadowBlur = 24;
            ctx.fill();
            ctx.restore();
          }
          requestAnimationFrame(step);
        } else if (elapsed <= duration1 + duration2) {
          // ================= 阶段 2：原背景自然淡出至0消失，人像跃迁至最高层 =================
          var p2 = Math.min((elapsed - duration1) / duration2, 1.0);

          // 1. 原拍摄背景透明度从 1.0 自然淡出至 0
          resultImg.css('opacity', (1.0 - p2).toFixed(3));

          // 2. 抠出的人像层升起并浮现至最高层，带有微小的立体跃迁感
          var _personScale = (1.0 + 0.025 * (1.0 - p2)).toFixed(3);
          cutoutPerson.css({
            'visibility': 'visible',
            'opacity': p2.toFixed(3),
            'z-index': '30',
            'transform': 'scale(' + _personScale + ')'
          });

          // 3. 分割线流光向外轻微扩散并自然淡化
          var lineAlpha = (1.0 - p2) * 0.95;
          if (lineAlpha > 0.02) {
            ctx.save();
            renderSplinePath(ctx, smoothPts, totalPts, screenRect);
            ctx.strokeStyle = 'rgba(56, 189, 248, ' + lineAlpha.toFixed(3) + ')';
            ctx.shadowColor = '#00f0ff';
            ctx.shadowBlur = 24 * (1.0 - p2);
            ctx.lineWidth = 4.0;
            ctx.stroke();
            ctx.restore();
          }
          requestAnimationFrame(step);
        } else if (elapsed <= totalDuration) {
          // ================= 阶段 3：底层全新摄影棚高清背景平滑淡入 =================
          var p3 = Math.min((elapsed - duration1 - duration2) / duration3, 1.0);
          resultImg.hide(); // 原背景彻底隐藏
          cutoutBg.css('opacity', p3.toFixed(3)); // 全新背景平滑淡入呈现
          requestAnimationFrame(step);
        } else {
          // 动画全部完成，清理画布并呈现就绪状态
          ctx.clearRect(0, 0, cWidth, cHeight);
          resultImg.hide();
          cutoutBg.css('opacity', '1');
          cutoutPerson.css({
            'visibility': 'visible',
            'opacity': '1',
            'z-index': '30',
            'transform': 'none'
          });
          if (onComplete) onComplete();
        }
      }
      requestAnimationFrame(step);
    }

    /* ========================================================
       Instant Frontend Background Switcher (Relighting runs strictly on "确认合层")
       ======================================================== */
    function applyTemplateComposite(tplPath, tplName, cardElement) {
      if (compositeRequest && typeof compositeRequest.abort === 'function') {
        try {
          compositeRequest.abort();
        } catch (e) {}
        compositeRequest = null;
      }
      var path = tplPath || 'transparent';
      compositeRequestId++;
      compositeDirty = false;
      isProcessingTemplate = false;
      if (window.photoBooth) window.photoBooth.invalidateComposite();
      currentTemplate = path;
      if (!baseOriginalName) {
        var resultPage = $('.stage[data-stage="result"]');
        baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || '');
      } else {
        baseOriginalName = getCleanOriginalName(baseOriginalName);
      }
      var targetCard = cardElement && cardElement.length ? cardElement : grid.find(".rembg-template-card[data-path=\"".concat(path, "\"]"));

      // Highlight selected card cleanly without any spinning lock
      grid.find('.rembg-template-card').removeClass('active is-loading is-locked');
      if (targetCard && targetCard.length) {
        targetCard.addClass('active');
      }
      selectedNameEl.text(tplName || '透明背景 (PNG)').show();

      // Detect if this is a custom uploaded template
      isCustomTemplateActive = path.indexOf('custom_') !== -1 || tplName && tplName.indexOf('自定义') !== -1 || path.indexOf('/data/templates/') !== -1;
      if (isCustomTemplateActive) {
        transformBox.show();
        resizerBar.show();
        updateTransformView();
      } else {
        transformBox.hide();
        resizerBar.hide();
        customScale = 1.0;
        customOffsetX = 0;
        customOffsetY = 0;
      }

      // Purely update background layer on the unified canvas; keep person lighting & position completely unchanged
      loadActiveBackgroundImage(path);
      if (path === 'transparent' || path === 'none') {
        cutoutBg.css({
          'background-image': 'none',
          'background-color': 'transparent'
        });
        if (cutoutBg[0]) {
          cutoutBg[0].style.setProperty('background-image', 'none', 'important');
          cutoutBg[0].style.setProperty('background-color', 'transparent', 'important');
        }
      } else {
        var escapedPath = String(path).replace(/\\/g, '/').replace(/"/g, '\\"');
        var bgUrl = escapedPath.startsWith('http') || escapedPath.startsWith('/') ? escapedPath : '/' + escapedPath;
        cutoutBg.css({
          'background-color': 'transparent',
          'background-image': 'url("' + bgUrl + '")'
        });
        if (cutoutBg[0]) {
          cutoutBg[0].style.setProperty('background-image', 'url("' + bgUrl + '")', 'important');
          cutoutBg[0].style.setProperty('background-color', 'transparent', 'important');
        }
      }
      renderUnifiedCutoutCanvas();
    }
    function flushRecomposite() {
      clearTimeout(recompositeTimer);
      clearTimeout(personRecompositeTimer);
      recompositeTimer = null;
      personRecompositeTimer = null;
      compositeDirty = false;
      renderUnifiedCutoutCanvas();
    }

    /* ========================================================
       Custom Template Interactive Transform & Drag Engine
       ======================================================== */
    function getNormalizedOffsetX() {
      var vpW = getCutoutFrameSize().w;
      return vpW > 0 ? customOffsetX / vpW : 0;
    }
    function getNormalizedOffsetY() {
      var vpH = getCutoutFrameSize().h;
      return vpH > 0 ? customOffsetY / vpH : 0;
    }
    function setCustomScale(val) {
      customScale = Math.max(0.3, Math.min(3.5, parseFloat(val.toFixed(2))));
      updateTransformView();
      scheduleRecomposite();
    }
    function updateTransformView() {
      var resolved = resolveCurrentLayout();
      var bgRect = resolved.layout.background;
      if (!bgRect) {
        renderUnifiedCutoutCanvas();
        return;
      }
      var box = canvasRectToDisplay(bgRect, resolved.size, resolved.layout);
      transformBox.css({
        width: Math.round(box.width) + 'px',
        height: Math.round(box.height) + 'px',
        left: Math.round(box.left) + 'px',
        top: Math.round(box.top) + 'px'
      });
      lblBgScaleVal.text(Math.round(customScale * 100) + '%');
      renderUnifiedCutoutCanvas();
    }
    function scheduleRecomposite() {
      compositeDirty = true;
      if (recompositeTimer) clearTimeout(recompositeTimer);
      recompositeTimer = setTimeout(flushRecomposite, 350);
    }
    function bindTransformBoxGestures() {
      var isDraggingMove = false;
      var isDraggingHandle = false;
      var dragStartX = 0;
      var dragStartY = 0;
      var initOffsetX = 0;
      var initOffsetY = 0;
      var initScale = 1.0;
      var initDist = 0;

      // Handle drag center (move/pan)
      transformBox.on('pointerdown', function (e) {
        if ($(e.target).hasClass('transform-handle')) return;
        isDraggingMove = true;
        isActiveDragGesture = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        initOffsetX = customOffsetX;
        initOffsetY = customOffsetY;
        transformBox[0].setPointerCapture(e.pointerId);
        e.preventDefault();
      });

      // Handle drag corners (scale)
      transformBox.on('pointerdown', '.transform-handle', function (e) {
        e.stopPropagation();
        isDraggingHandle = true;
        isActiveDragGesture = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        initScale = customScale;
        var rect = transformBox[0].getBoundingClientRect();
        var centerX = rect.left + rect.width / 2;
        var centerY = rect.top + rect.height / 2;
        initDist = Math.hypot(e.clientX - centerX, e.clientY - centerY) || 1;
        this.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      $(document).on('pointermove.rembgTransform', function (e) {
        if (isDraggingMove) {
          var dx = e.clientX - dragStartX;
          var dy = e.clientY - dragStartY;
          customOffsetX = initOffsetX + dx;
          customOffsetY = initOffsetY + dy;
          updateTransformView();
        } else if (isDraggingHandle) {
          var rect = transformBox[0].getBoundingClientRect();
          var centerX = rect.left + rect.width / 2;
          var centerY = rect.top + rect.height / 2;
          var currDist = Math.hypot(e.clientX - centerX, e.clientY - centerY);
          var ratio = currDist / initDist;
          customScale = Math.max(0.3, Math.min(3.5, parseFloat((initScale * ratio).toFixed(2))));
          updateTransformView();
        }
      });
      $(document).on('pointerup.rembgTransform pointercancel.rembgTransform', function () {
        if (isDraggingMove || isDraggingHandle) {
          isDraggingMove = false;
          isDraggingHandle = false;
          isActiveDragGesture = false;
          renderUnifiedCutoutCanvas();
          scheduleRecomposite();
        }
      });
    }

    /* ========================================================
       Cutout Person Interactive Transform & Drag Engine
       ======================================================== */
    function getNormalizedPersonOffsetX() {
      var vpW = getCutoutFrameSize().w;
      return vpW > 0 ? personOffsetX / vpW : 0;
    }
    function getNormalizedPersonOffsetY() {
      var vpH = getCutoutFrameSize().h;
      return vpH > 0 ? personOffsetY / vpH : 0;
    }
    // Keep a cropped torso at the lower edge when scaling, until a visitor
    // deliberately moves it. A full-length portrait remains free-standing.
    var autoAnchor = true;
    var alphaProbeUrl = '',
      touchesBottom = false;
    function anchorTorso() {
      var image = personImg[0];
      if (!autoAnchor || !image || !image.complete || !image.naturalWidth) return;
      if (image.src !== alphaProbeUrl) {
        var strip = document.createElement('canvas');
        strip.width = 128;
        strip.height = 1;
        var c = strip.getContext('2d');
        c.drawImage(image, 0, image.naturalHeight - 1, image.naturalWidth, 1, 0, 0, 128, 1);
        var px = c.getImageData(0, 0, 128, 1).data;
        var count = 0;
        for (var i = 3; i < px.length; i += 4) if (px[i] > 96) count++;
        touchesBottom = count >= 4;
        alphaProbeUrl = image.src;
      }
      if (touchesBottom) personOffsetY = Math.max(0, 1 - personScale) * getCutoutFrameSize().h / 2;
    }
    function setPersonScale(val) {
      personScale = Math.max(0.25, Math.min(3.5, parseFloat(val.toFixed(2))));
      updatePersonTransformView();
      schedulePersonRecomposite();
    }
    function updatePersonTransformView() {
      anchorTorso();
      var resolved = resolveCurrentLayout();
      var box = canvasRectToDisplay(resolved.layout.person, resolved.size, resolved.layout);
      personTransformBox.css({
        width: Math.round(box.width) + 'px',
        height: Math.round(box.height) + 'px',
        left: Math.round(box.left) + 'px',
        top: Math.round(box.top) + 'px'
      });
      lblPersonScaleVal.text(Math.round(personScale * 100) + '%');
      renderUnifiedCutoutCanvas();
    }
    function schedulePersonRecomposite() {
      compositeDirty = true;
      if (personRecompositeTimer) clearTimeout(personRecompositeTimer);
      personRecompositeTimer = setTimeout(flushRecomposite, 350);
    }
    function bindPersonTransformGestures() {
      var isDraggingMove = false;
      var isDraggingHandle = false;
      var dragStartX = 0;
      var dragStartY = 0;
      var initOffsetX = 0;
      var initOffsetY = 0;
      var initScale = 1.0;
      var initDist = 0;
      var activePinchDist = 0;
      var activePinchScale = 1.0;
      personTransformBox.off('.personGestures');
      cutoutViewport.off('.personGestures');

      // Drag center anywhere on person transform box to move person
      personTransformBox.on('pointerdown.personGestures', function (e) {
        if ($(e.target).hasClass('person-transform-handle')) return;
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        isDraggingMove = true;
        isActiveDragGesture = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        initOffsetX = personOffsetX;
        initOffsetY = personOffsetY;
        cutoutPerson.addClass('is-dragging');
        personTransformBox.addClass('is-active');
        if (this.setPointerCapture) {
          try {
            this.setPointerCapture(e.pointerId);
          } catch (err) {}
        }
        e.stopPropagation();
        e.preventDefault();
      });

      // Drag 4 corners to resize person smoothly
      personTransformBox.on('pointerdown.personGestures', '.person-transform-handle', function (e) {
        e.stopPropagation();
        isDraggingHandle = true;
        isActiveDragGesture = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        initScale = personScale;
        var rect = personTransformBox[0].getBoundingClientRect();
        var centerX = rect.left + rect.width / 2;
        var centerY = rect.top + rect.height / 2;
        initDist = Math.hypot(e.clientX - centerX, e.clientY - centerY) || 1;
        cutoutPerson.addClass('is-dragging');
        personTransformBox.addClass('is-active');
        if (this.setPointerCapture) {
          try {
            this.setPointerCapture(e.pointerId);
          } catch (err) {}
        }
        e.preventDefault();
      });

      // Mouse wheel zoom directly over cutout viewport / transform box
      cutoutViewport.on('wheel.personGestures', function (e) {
        if (!personTransformBox.is(':visible') && !isPersonActive) return;
        var ev = e.originalEvent || e;
        var dy = ev.deltaY || 0;
        if (!dy) return;
        e.preventDefault();
        e.stopPropagation();
        var factor = dy < 0 ? 1.06 : 0.94;
        setPersonScale(personScale * factor);
      });

      // Two-finger touch pinch zoom
      cutoutViewport.on('touchstart.personGestures', function (e) {
        var touches = e.originalEvent && e.originalEvent.touches;
        if (touches && touches.length === 2 && personTransformBox.is(':visible')) {
          isDraggingMove = false;
          isDraggingHandle = false;
          isActiveDragGesture = true;
          activePinchDist = Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) || 1;
          activePinchScale = personScale;
        }
      }).on('touchmove.personGestures', function (e) {
        var touches = e.originalEvent && e.originalEvent.touches;
        if (touches && touches.length === 2 && activePinchDist > 0 && personTransformBox.is(':visible')) {
          e.preventDefault();
          var curDist = Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
          personScale = Math.max(0.25, Math.min(3.5, parseFloat((activePinchScale * (curDist / activePinchDist)).toFixed(2))));
          updatePersonTransformView();
        }
      }).on('touchend.personGestures touchcancel.personGestures', function (e) {
        var touches = e.originalEvent && e.originalEvent.touches;
        if (activePinchDist > 0 && (!touches || touches.length < 2)) {
          activePinchDist = 0;
          isActiveDragGesture = false;
          renderUnifiedCutoutCanvas();
          schedulePersonRecomposite();
        }
      });
      $(document).off('pointermove.rembgPersonTransform').on('pointermove.rembgPersonTransform', function (e) {
        if (isDraggingMove) {
          var dx = e.clientX - dragStartX;
          var dy = e.clientY - dragStartY;
          if (Math.abs(dy) > 2) autoAnchor = false;
          personOffsetX = initOffsetX + dx;
          personOffsetY = initOffsetY + dy;
          updatePersonTransformView();
        } else if (isDraggingHandle) {
          var rect = personTransformBox[0].getBoundingClientRect();
          var centerX = rect.left + rect.width / 2;
          var centerY = rect.top + rect.height / 2;
          var currDist = Math.hypot(e.clientX - centerX, e.clientY - centerY);
          var ratio = currDist / initDist;
          personScale = Math.max(0.25, Math.min(3.5, parseFloat((initScale * ratio).toFixed(2))));
          updatePersonTransformView();
        }
      });
      $(document).off('pointerup.rembgPersonTransform pointercancel.rembgPersonTransform').on('pointerup.rembgPersonTransform pointercancel.rembgPersonTransform', function () {
        if (isDraggingMove || isDraggingHandle) {
          isDraggingMove = false;
          isDraggingHandle = false;
          isActiveDragGesture = false;
          cutoutPerson.removeClass('is-dragging');
          personTransformBox.removeClass('is-active');
          renderUnifiedCutoutCanvas();
          schedulePersonRecomposite();
        }
      });
    }

    /* ========================================================
       Templates Management & Custom Upload
       ======================================================== */
    function loadTemplates() {
      $.ajax({
        url: 'api/getTemplates.php',
        type: 'GET',
        dataType: 'json'
      }).done(function (res) {
        if (res.success && res.templates) {
          renderTemplates(res.templates);
        }
      });
    }
    function renderTemplates(templates) {
      grid.empty();
      templates.forEach(function (tpl) {
        var isSelected = tpl.path === currentTemplate;
        var isCustom = tpl.type === 'custom' || tpl.path && tpl.path.indexOf('custom_') !== -1;
        var delBtnHtml = isCustom ? "\n                    <button type=\"button\" class=\"rembg-template-del-btn\" data-path=\"".concat(tpl.path, "\" title=\"\u5220\u9664\u6B64\u80CC\u666F\u6A21\u677F\">\n                        <i class=\"fa fa-trash-can\"></i>\n                    </button>\n                ") : '';
        var item = $("\n                    <div class=\"rembg-template-card ".concat(isSelected ? 'active' : '', "\" data-path=\"").concat(tpl.path, "\" data-name=\"").concat(tpl.name, "\" data-type=\"").concat(tpl.type || 'builtin', "\">\n                        <div class=\"rembg-thumb-wrap\">\n                            <img src=\"").concat(tpl.thumbnail, "\" alt=\"").concat(tpl.name, "\" loading=\"lazy\" />\n                            <div class=\"rembg-badge\"><i class=\"fa fa-check\"></i></div>\n                            ").concat(delBtnHtml, "\n                        </div>\n                        <div class=\"rembg-template-name\">").concat(tpl.name, "</div>\n                    </div>\n                "));
        grid.append(item);
      });
    }
    function uploadCustomTemplate(file) {
      var requestId = cutoutRequestId;
      var uploadBtn = $('#lblUploadTemplate');
      var originalText = uploadBtn.find('span').text();
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) {
        uploadInput.val('');
        notifyRembg('error', '背景图片不能超过 15 MB');
        return;
      }
      var objectUrl = URL.createObjectURL(file);
      var probe = new Image();
      probe.onload = function () {
        URL.revokeObjectURL(objectUrl);
        var shortEdge = Math.min(probe.naturalWidth, probe.naturalHeight);
        if (shortEdge < 720) {
          uploadInput.val('');
          notifyRembg('error', '背景分辨率过低（' + probe.naturalWidth + '×' + probe.naturalHeight + '），短边至少需要 720 像素');
          return;
        }
        performUpload();
      };
      probe.onerror = function () {
        URL.revokeObjectURL(objectUrl);
        uploadInput.val('');
        notifyRembg('error', '无法读取背景图片，请更换有效的 JPG、PNG 或 WEBP 文件');
      };
      probe.src = objectUrl;
      function performUpload() {
        var formData = new FormData();
        formData.append('template', file);
        uploadBtn.find('span').text('上传中...');
        photoboothTools.ajaxWithCsrf({
          url: 'api/uploadTemplate.php',
          type: 'POST',
          data: formData,
          processData: false,
          contentType: false,
          dataType: 'json'
        }).done(function (res) {
          uploadBtn.find('span').text(originalText);
          uploadInput.val('');
          if (requestId !== cutoutRequestId) return;
          if (res.success) {
            var newCard = $("\n                        <div class=\"rembg-template-card active\" data-path=\"".concat(res.path, "\" data-name=\"\u81EA\u5B9A\u4E49: ").concat(res.name, "\" data-type=\"custom\">\n                            <div class=\"rembg-thumb-wrap\">\n                                <img src=\"").concat(res.path, "\" alt=\"").concat(res.name, "\" />\n                                <div class=\"rembg-badge\"><i class=\"fa fa-check\"></i></div>\n                                <button type=\"button\" class=\"rembg-template-del-btn\" data-path=\"").concat(res.path, "\" title=\"\u5220\u9664\u6B64\u80CC\u666F\u6A21\u677F\">\n                                    <i class=\"fa fa-trash-can\"></i>\n                                </button>\n                            </div>\n                            <div class=\"rembg-template-name\">\u81EA\u5B9A\u4E49: ").concat(res.name, "</div>\n                        </div>\n                    "));
            grid.prepend(newCard);
            applyTemplateComposite(res.path, '自定义: ' + res.name, newCard);
            if (res.quality && res.quality.warning) notifyRembg('warning', res.quality.warning);
          } else {
            notifyRembg('error', res.error || '上传模板失败');
          }
        }).fail(function (xhr) {
          uploadBtn.find('span').text(originalText);
          uploadInput.val('');
          if (requestId !== cutoutRequestId) return;
          var message = xhr && xhr.responseJSON && xhr.responseJSON.error ? xhr.responseJSON.error : '上传背景模板失败';
          notifyRembg('error', message);
        });
      }
    }
    function completeRembgAndApplyToStage(opts) {
      opts = opts || {};
      if (activeFinalizePromise) return activeFinalizePromise;
      if (cutoutState === 'extracting' || cutoutState === 'animating') {
        notifyRembg('info', '正在准备人物前景，请稍候');
        return Promise.resolve(false);
      }
      if (!window.isCutoutViewportActive()) return Promise.resolve(true);
      var resultPage = $('.stage[data-stage="result"]');
      if (!baseOriginalName) {
        baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || '');
      } else {
        baseOriginalName = getCleanOriginalName(baseOriginalName);
      }
      if (!baseOriginalName) {
        notifyRembg('error', '没有找到原始照片，请重新拍摄后再试');
        return Promise.resolve(false);
      }
      if (recompositeTimer) clearTimeout(recompositeTimer);
      if (personRecompositeTimer) clearTimeout(personRecompositeTimer);
      recompositeTimer = null;
      personRecompositeTimer = null;
      compositeDirty = false;
      pendingPreMergeSnapshot = {
        prevImg: resultPage.attr('data-img') || baseOriginalName,
        prevOriginalImg: resultPage.attr('data-original-img') || baseOriginalName,
        prevMattedComposite: resultPage.attr('data-matted-composite') || '',
        prevFilter: window.currentActiveFilter || 'plain',
        template: currentTemplate || '',
        autoAnchor: autoAnchor,
        isCustomTemplateActive: isCustomTemplateActive,
        customScale: customScale,
        customOffsetX: customOffsetX,
        customOffsetY: customOffsetY,
        personScale: personScale,
        personOffsetX: personOffsetX,
        personOffsetY: personOffsetY,
        dofMode: currentDofMode,
        detailMode: currentDetailMode
      };
      var snapOffsetX = isCustomTemplateActive ? getNormalizedOffsetX() : 0.0;
      var snapOffsetY = isCustomTemplateActive ? getNormalizedOffsetY() : 0.0;
      var snapPersonOffsetX = getNormalizedPersonOffsetX();
      var snapPersonOffsetY = getNormalizedPersonOffsetY();
      var tpl = currentTemplate || 'resources/img/templates/white.jpg';
      var shouldRelight = !opts.skipRelight && !isRelightDisabledByPolicy() && $('.js-relight-confirm-checkbox:checked').length > 0;
      var domRelightVal = $('#settingRelightModel').length ? String($('#settingRelightModel').val() || '') : '';
      var cfgRelightVal = window.config && window.config.rembg && window.config.rembg.relight_model ? String(window.config.rembg.relight_model) : '';
      var activeRelightModel = cfgRelightVal || domRelightVal;
      var relightExpectedMs = !activeRelightModel || activeRelightModel === 'dpr_lightweight' ? 3200 : activeRelightModel === 'lbm_relighting' ? 45000 : 12000;
      var myFinalizeId = ++finalizeRequestId;
      isProcessingTemplate = true;
      if (compositeRequest && typeof compositeRequest.abort === 'function') {
        try {
          compositeRequest.abort();
        } catch (e) {}
        compositeRequest = null;
      }
      modal.removeClass('active sidenav--open').hide().attr('aria-hidden', 'true');
      $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
      transformBox.hide();
      resizerBar.hide();
      personTransformBox.hide();
      personResizerBar.hide();
      setMattingLoadingState(true, selectedEngine, {
        isRelight: shouldRelight,
        relightModel: activeRelightModel || 'dpr_lightweight',
        startPct: shouldRelight ? 8 : 10,
        maxPct: 98,
        expectedMs: shouldRelight ? relightExpectedMs : 12000,
        customHint: shouldRelight ? '正在识别背景光源色彩与方向，进行人物光影重建…' : '正在把人物图层与背景合成为一张成片…'
      });
      activeFinalizePromise = new Promise(function (resolve) {
        resolveActiveFinalize = resolve;
      });
      function failComposite(message) {
        if (myFinalizeId !== finalizeRequestId) return;
        activeRelightRequest = null;
        isProcessingTemplate = false;
        setMattingLoadingState(false);
        pendingPreMergeSnapshot = null;
        cancelRelightAndReturnToLayer();
        notifyRembg('error', message);
      }
      activeRelightRequest = photoboothTools.ajaxWithCsrf({
        url: 'api/rembgProcess.php',
        type: 'POST',
        data: {
          file: baseOriginalName,
          template: tpl,
          action: 'apply',
          engine: selectedEngine || 'rmbg14',
          relight: shouldRelight ? '1' : '0',
          relight_model: activeRelightModel,
          scale: isCustomTemplateActive ? customScale : 1.0,
          offset_x: snapOffsetX,
          offset_y: snapOffsetY,
          person_scale: personScale,
          person_offset_x: snapPersonOffsetX,
          person_offset_y: snapPersonOffsetY,
          dof_mode: currentDofMode,
          detail_mode: currentDetailMode,
          min_output_width: rembgConfig.min_output_width || 2560,
          min_output_height: rembgConfig.min_output_height || 1440
        },
        dataType: 'json',
        timeout: shouldRelight ? 270000 : 90000
      }).done(function (res) {
        if (myFinalizeId !== finalizeRequestId) return;
        if (!res || !res.success || !res.file) {
          failComposite(res && res.error ? res.error : '背景合成失败，请重试；已保留当前图层编辑状态');
          return;
        }
        if (res.relight) window.__lastRelightMeta = res.relight;
        if (res.quality && res.quality.warning) {
          window.__lastCompositeQuality = res.quality;
          notifyRembg('warning', res.quality.warning);
        } else {
          window.__lastCompositeQuality = res.quality || null;
        }
        latestCompositeFile = res.file;
        isProcessingTemplate = false;
        setMattingLoadingState(false);
        var applied = finalizeStageReplacement();
        var resolve = resolveActiveFinalize;
        activeFinalizePromise = null;
        resolveActiveFinalize = null;
        if (resolve) resolve(applied !== false);
      }).fail(function (xhr, status) {
        if (myFinalizeId !== finalizeRequestId || status === 'abort') return;
        failComposite(xhr && xhr.responseJSON && xhr.responseJSON.error ? xhr.responseJSON.error : '背景合成超时或失败，请重试；已保留当前图层编辑状态');
      });
      return activeFinalizePromise;
    }
    function ensureCutoutReady(opts) {
      if (!window.isCutoutViewportActive() && !isProcessingTemplate) return Promise.resolve(true);
      return completeRembgAndApplyToStage(opts);
    }
    function cancelRelightAndReturnToLayer() {
      finalizeRequestId++;
      var resolve = resolveActiveFinalize;
      activeFinalizePromise = null;
      resolveActiveFinalize = null;
      if (resolve) resolve(false);
      if (activeRelightRequest && typeof activeRelightRequest.abort === 'function') {
        try {
          activeRelightRequest.abort();
        } catch (e) {}
      }
      activeRelightRequest = null;
      pendingPreMergeSnapshot = null;
      isProcessingTemplate = false;
      setMattingLoadingState(false);
      var resultPage = $('.stage[data-stage="result"]');
      cutoutViewport.show();
      resultPage.addClass('cutout-mode-active has-result-drawer-open');
      $('body').addClass('has-result-drawer-open');
      modal.addClass('active sidenav--open').show().attr('aria-hidden', 'false');
      $('#btnClassicCustomBg, .rembgbtn').addClass('active is-drawer-open').attr('aria-expanded', 'true');
      cutoutPerson.css({
        'visibility': 'visible',
        'opacity': '1',
        'z-index': '30'
      }).addClass('is-lifted');
      personTransformBox.show();
      personResizerBar.show();
      if (isCustomTemplateActive) {
        transformBox.show();
        resizerBar.show();
      }
      syncRelightCheckboxPolicy();
      syncUndoMergeButton();
      var syncCancelRestore = function syncCancelRestore() {
        if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
          try {
            window.photoBooth.layoutEditLayers();
          } catch (e) {}
        }
        layoutCutoutCanvasFrame();
        renderUnifiedCutoutCanvas();
      };
      syncCancelRestore();
      requestAnimationFrame(syncCancelRestore);
      notifyRembg('info', '已取消光影重建，返回图层编辑');
    }
    $(document).off('click.rembgCancelRelight', '#btnCancelRelight').on('click.rembgCancelRelight', '#btnCancelRelight', function (e) {
      e.preventDefault();
      e.stopPropagation();
      cancelRelightAndReturnToLayer();
    });
    syncRelightCheckboxPolicy();
    dofSelect.off('change.rembgQuality').on('change.rembgQuality', function () {
      currentDofMode = ['off', 'natural', 'strong'].indexOf(this.value) !== -1 ? this.value : 'off';
      renderUnifiedCutoutCanvas();
      notifyRembg('info', '背景景深已设置，将在「完成并应用」时生效');
    });
    detailSelect.off('change.rembgQuality').on('change.rembgQuality', function () {
      currentDetailMode = ['off', 'soft', 'auto', 'crisp'].indexOf(this.value) !== -1 ? this.value : 'auto';
      notifyRembg('info', '成片细节已设置，将在「完成并应用」时生效');
    });
    function undoLastRembgMerge() {
      var snap = mergeUndoStack.pop();
      if (!snap || !snap.prevImg) {
        syncUndoMergeButton();
        return;
      }
      var resultPage = $('.stage[data-stage="result"]');
      var restoreFile = snap.prevImg;
      var restoreUrl = '/data/images/' + restoreFile + '?v=' + Date.now();
      resultPage.attr('data-img', restoreFile);
      resultPage.attr('data-original-img', snap.prevOriginalImg || restoreFile);
      if (snap.prevMattedComposite) {
        resultPage.attr('data-matted-composite', snap.prevMattedComposite);
      } else {
        resultPage.removeAttr('data-matted-composite');
      }
      resultPage.css('--stage-background-image', 'url("' + restoreUrl + '")');
      if (resultPage[0]) {
        resultPage[0].style.setProperty('--stage-background-image', 'url("' + restoreUrl + '")');
      }
      currentTemplate = snap.template || '';
      isCustomTemplateActive = Boolean(snap.isCustomTemplateActive);
      customScale = snap.customScale || 1.0;
      customOffsetX = snap.customOffsetX || 0;
      customOffsetY = snap.customOffsetY || 0;
      autoAnchor = snap.autoAnchor !== false;
      personScale = snap.personScale || 1.0;
      personOffsetX = snap.personOffsetX || 0;
      personOffsetY = snap.personOffsetY || 0;
      currentDofMode = snap.dofMode || 'off';
      currentDetailMode = snap.detailMode || 'auto';
      dofSelect.val(currentDofMode);
      detailSelect.val(currentDetailMode);
      latestCompositeFile = snap.prevMattedComposite || '';
      grid.find('.rembg-template-card').removeClass('active');
      if (currentTemplate) {
        grid.find('.rembg-template-card').each(function () {
          if ($(this).attr('data-path') === currentTemplate) {
            $(this).addClass('active');
          }
        });
      }
      if (window.photoEditState) {
        window.photoEditState.setCurrent(restoreFile);
        window.photoEditState.background = snap.prevMattedComposite ? snap.template || '' : '';
        window.photoEditState.begin('undo-background-merge');
      }
      if (window.photoBooth) {
        window.photoBooth.applyEditFilter(snap.prevFilter || 'plain', true);
        window.photoBooth.setBaseImage(restoreFile);
      }
      var qrImg = document.querySelector('#resultQR img.stage-code__image');
      if (qrImg && window.environment && window.environment.publicFolders) {
        qrImg.src = window.environment.publicFolders.api + '/qrcode.php?filename=' + restoreFile;
      }
      if (window.photoBooth && typeof window.photoBooth.resetTimeOut === 'function') {
        window.photoBooth.resetTimeOut();
      }
      syncUndoMergeButton();
      notifyRembg('info', '已撤销合层，已恢复合层前照片（点击「抠图换景」可继续微调）');
    }
    $(document).off('click.rembgUndoMerge', '#btnUndoRembgMerge').on('click.rembgUndoMerge', '#btnUndoRembgMerge', function (e) {
      e.preventDefault();
      e.stopPropagation();
      undoLastRembgMerge();
    });
    function finalizeStageReplacement() {
      if (isProcessingTemplate) return;
      var resultPage = $('.stage[data-stage="result"]');
      var finalFile = latestCompositeFile;
      if (!finalFile) {
        pendingPreMergeSnapshot = null;
        notifyRembg('error', '当前背景尚未成功合成，请重新选择背景后再完成');
        return false;
      }
      if (pendingPreMergeSnapshot && pendingPreMergeSnapshot.prevImg && pendingPreMergeSnapshot.prevImg !== finalFile) {
        mergeUndoStack.push(pendingPreMergeSnapshot);
        if (mergeUndoStack.length > 10) {
          mergeUndoStack.shift();
        }
      }
      pendingPreMergeSnapshot = null;

      // 1. Hide interactive transform controls and real-time cutout viewport
      clearCompositeCanvas();
      modal.removeClass('active sidenav--open').hide();
      $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
      transformBox.hide();
      resizerBar.hide();
      personTransformBox.hide();
      personResizerBar.hide();
      cutoutViewport.hide();
      resultPage.removeClass('cutout-mode-active has-result-drawer-open');
      $('body').removeClass('has-result-drawer-open');
      $('.stage--result .stage-image, #result--img').stop(true, true).show().css('opacity', '');
      if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
        window.photoBooth.layoutEditLayers();
      }

      // 2. Replace the image on the main result stage
      var finalUrl = '/data/images/' + finalFile + '?v=' + Date.now();
      resultPage.attr('data-img', finalFile);
      // CRITICAL: Set data-original-img to this new composite image!
      // Subsequent filter operations in filter menu will modify THIS image, NOT the raw camera photo!
      resultPage.attr('data-original-img', finalFile);
      resultPage.attr('data-matted-composite', finalFile);
      if (window.photoEditState) {
        window.photoEditState.setCurrent(finalFile);
        window.photoEditState.background = currentTemplate || '';
        window.photoEditState.begin('background');
      }
      resultPage.css('--stage-background-image', 'url("' + finalUrl + '")');
      if (resultPage[0]) {
        resultPage[0].style.setProperty('--stage-background-image', 'url("' + finalUrl + '")');
        resultPage[0].style.setProperty('--stage-result-filter', 'none');
      }
      resultPage.css('--stage-result-filter', 'none');
      document.documentElement.style.setProperty('--stage-result-filter', 'none');
      resultPage.removeClass(function (index, className) {
        return (className.match(/(^|\s)filter-effect-\S+/g) || []).join(' ');
      });
      cutoutViewport.removeClass(function (index, className) {
        return (className.match(/(^|\s)filter-effect-\S+/g) || []).join(' ');
      });
      cutoutPerson.removeClass(function (index, className) {
        return (className.match(/(^|\s)filter-effect-\S+/g) || []).join(' ');
      });
      if (cutoutViewport[0]) {
        cutoutViewport[0].style.removeProperty('filter');
      }
      if (cutoutPerson[0]) {
        cutoutPerson[0].style.removeProperty('filter');
      }

      // Keep the user's filter. If one was selected during synthesis, apply the latest queued choice.
      resultPage.toggleClass('is-transparent-output', !currentTemplate || currentTemplate === 'transparent' || currentTemplate === 'none');
      if (window.photoBooth) {
        window.photoBooth.setBaseImage(finalFile);
        var filterToApply = window.__pendingCutoutFilter || window.currentActiveFilter || 'plain';
        delete window.__pendingCutoutFilter;
        window.photoBooth.applyEditFilter(filterToApply, true);
      }

      // 3. Update QR code on stage if visible
      var qrImg = document.querySelector('#resultQR img.stage-code__image');
      if (qrImg && window.environment && window.environment.publicFolders) {
        qrImg.src = window.environment.publicFolders.api + '/qrcode.php?filename=' + finalFile;
      }
      var filterThumbUrl = 'resources/img/filter_model_thumb.jpg';
      $('.filter-preview-img').each(function () {
        $(this).attr('src', filterThumbUrl);
      });
      if (window.photoBooth && typeof window.photoBooth.resetTimeOut === 'function') {
        window.photoBooth.resetTimeOut();
      }
      syncUndoMergeButton();
      notifyRembg('success', '已完成并应用，人像与背景已合成为一张成片；可继续选择滤镜或撤销合层');
      return true;
    }

    /* Comprehensive cleanup and state reset when user takes a new picture */
    function cleanupRembg() {
      // Restore the operator's selected quality for the next visitor.
      $('#mattingQuality input').each(function () {
        this.checked = this.defaultChecked;
      });
      selectedEngine = normalizeEngine(configuredMattingEngine);
      finalizeRequestId++;
      if (resolveActiveFinalize) resolveActiveFinalize(false);
      activeFinalizePromise = null;
      resolveActiveFinalize = null;
      if (activeRelightRequest && typeof activeRelightRequest.abort === 'function') {
        try {
          activeRelightRequest.abort();
        } catch (e) {}
      }
      activeRelightRequest = null;
      delete window.__pendingCutoutFilter;
      compositeRequestId++;
      if (compositeRequest) compositeRequest.abort();
      compositeRequest = null;
      compositeDirty = false;
      finalizeRequested = false;
      latestCompositeFile = '';
      mergeUndoStack = [];
      pendingPreMergeSnapshot = null;
      lastCutoutFrameW = 0;
      lastCutoutFrameH = 0;
      $('#btnUndoRembgMerge').hide();
      setMattingLoadingState(false);
      contourAnimationId++;
      cutoutRequestId++;
      cutoutState = 'idle';
      isCutoutExtracted = false;
      cutoutPngUrl = '';
      isProcessingTemplate = false;
      isCustomTemplateActive = false;
      currentTemplate = '';
      baseOriginalName = '';
      customScale = 1.0;
      customOffsetX = 0;
      customOffsetY = 0;
      if (recompositeTimer) {
        clearTimeout(recompositeTimer);
        recompositeTimer = null;
      }
      personScale = 1.0;
      personOffsetX = 0;
      personOffsetY = 0;
      isPersonActive = false;
      if (personRecompositeTimer) {
        clearTimeout(personRecompositeTimer);
        personRecompositeTimer = null;
      }

      // Hide and reset cutout person
      cutoutPerson.css('visibility', 'hidden').removeClass('is-lifted is-dragging');
      if (cutoutPerson[0]) {
        cutoutPerson[0].style.setProperty('transform', 'none', 'important');
      }
      personImg.attr('src', '');

      // Hide and reset background element
      cutoutBg.css({
        'background-image': 'none',
        'background-color': 'transparent',
        'transform': 'none'
      });
      if (cutoutBg[0]) {
        cutoutBg[0].style.setProperty('background-image', 'none', 'important');
        cutoutBg[0].style.setProperty('background-color', 'transparent', 'important');
      }

      // Clear composite & contour canvases
      cachedHudPreviewImg = null;
      cachedHudPreviewUrl = '';
      cachedHudPreviewImg = null;
      cachedHudPreviewUrl = '';
      resetCompositeMediaState();
      if (contourCanvas.length) {
        var contourContext = contourCanvas[0].getContext('2d');
        if (contourContext) {
          contourContext.clearRect(0, 0, contourCanvas[0].width, contourCanvas[0].height);
        }
      }

      // Hide viewport & all transform controls
      cutoutViewport.removeClass(function (index, className) {
        return (className.match(/(^|\s)filter-effect-\S+/g) || []).join(' ');
      });
      cutoutPerson.removeClass(function (index, className) {
        return (className.match(/(^|\s)filter-effect-\S+/g) || []).join(' ');
      });
      if (cutoutViewport[0]) {
        cutoutViewport[0].style.removeProperty('filter');
      }
      if (cutoutPerson[0]) {
        cutoutPerson[0].style.removeProperty('filter');
      }
      cutoutViewport.hide();
      transformBox.hide();
      resizerBar.hide();
      personTransformBox.hide();
      personResizerBar.hide();

      // Clear result stage cutout state and original image reference
      var resultPage = $('.stage[data-stage="result"]');
      resultPage.removeClass('cutout-mode-active has-result-drawer-open is-transparent-output');
      $('body').removeClass('has-result-drawer-open');
      $('.stage--result .stage-image, #result--img').stop(true, true).show().css('opacity', '');
      resultPage.removeAttr('data-original-img');

      // Close right drawer and reset card selections
      modal.removeClass('active sidenav--open').hide();
      $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
      grid.find('.rembg-template-card').removeClass('active is-locked is-loading');
      selectedNameEl.text('').hide();
      $('.js-relight-confirm-checkbox').prop('checked', false);
    }

    // Expose globally so core.js can call it during api.reset() and api.renderPic()
    window.rembgReset = cleanupRembg;

    // Proactively bind to all buttons that trigger new capture, home, or retake
    $(document).off('click.rembgCleanup').on('click.rembgCleanup', '.takePic, .newpic, .takeCustom, .newcustom, .takeVideo, .newvideo, .newVideo, .homebtn, [data-command="homebtn"], [data-command="newpic"], [data-command="takePic"]', function () {
      cleanupRembg();
    });
    function revertToOriginal() {
      finalizeRequestId++;
      if (resolveActiveFinalize) resolveActiveFinalize(false);
      activeFinalizePromise = null;
      resolveActiveFinalize = null;
      if (activeRelightRequest && typeof activeRelightRequest.abort === 'function') {
        try {
          activeRelightRequest.abort();
        } catch (e) {}
      }
      activeRelightRequest = null;
      delete window.__pendingCutoutFilter;
      compositeRequestId++;
      if (compositeRequest) compositeRequest.abort();
      compositeRequest = null;
      compositeDirty = false;
      finalizeRequested = false;
      mergeUndoStack = [];
      pendingPreMergeSnapshot = null;
      lastCutoutFrameW = 0;
      lastCutoutFrameH = 0;
      $('#btnUndoRembgMerge').hide();
      clearTimeout(recompositeTimer);
      clearTimeout(personRecompositeTimer);
      recompositeTimer = null;
      personRecompositeTimer = null;
      var resultPage = $('.stage[data-stage="result"]');
      var origCapture = resultPage.attr('data-camera-img') || baseOriginalName;
      if (!origCapture) return;
      contourAnimationId++;
      cutoutRequestId++;
      cutoutState = 'idle';
      isCutoutExtracted = false;
      cutoutPngUrl = '';
      latestCompositeFile = '';
      isProcessingTemplate = false;
      isCustomTemplateActive = false;
      personScale = 1.0;
      personOffsetX = 0;
      personOffsetY = 0;
      isPersonActive = false;
      cutoutPerson.css('visibility', 'hidden').removeClass('is-lifted is-dragging');
      if (cutoutPerson[0]) {
        cutoutPerson[0].style.setProperty('transform', 'none', 'important');
      }
      personImg.attr('src', '');
      cutoutBg.css({
        'background-image': 'none',
        'background-color': 'transparent',
        'transform': 'none'
      });
      if (cutoutBg[0]) {
        cutoutBg[0].style.setProperty('background-image', 'none', 'important');
        cutoutBg[0].style.setProperty('background-color', 'transparent', 'important');
      }
      cachedHudPreviewImg = null;
      cachedHudPreviewUrl = '';
      resetCompositeMediaState();
      if (contourCanvas.length) {
        var contourContext = contourCanvas[0].getContext('2d');
        if (contourContext) {
          contourContext.clearRect(0, 0, contourCanvas[0].width, contourCanvas[0].height);
        }
      }
      cutoutViewport.hide();
      transformBox.hide();
      resizerBar.hide();
      personTransformBox.hide();
      personResizerBar.hide();
      resultPage.removeClass('cutout-mode-active has-result-drawer-open is-transparent-output');
      $('body').removeClass('has-result-drawer-open');
      $('.stage--result .stage-image, #result--img').stop(true, true).show().css('opacity', '');
      var origUrl = '/data/images/' + origCapture + '?v=' + Date.now();
      resultPage.attr('data-img', origCapture);
      resultPage.attr('data-original-img', origCapture);
      resultPage.removeAttr('data-matted-composite');
      resultPage.css('--stage-background-image', "url(\"".concat(origUrl, "\")"));
      resultPage.css('--stage-result-filter', 'none');
      $('#stageCutoutPerson').css('filter', 'none');
      $('#filternav .filter-card, #filternav .sidenav-list-item, .filter-card, .sidenav-list-item').removeClass('filter-card--active sidenav-list-item--active focused');
      $("#filternav .filter-card[data-filter=\"plain\"], #filternav .sidenav-list-item[data-filter=\"plain\"]").addClass('filter-card--active sidenav-list-item--active');
      if (window.photoBooth) {
        window.photoBooth.applyEditFilter('plain', true);
        window.photoBooth.setBaseImage(origCapture);
      }
      if (window.photoEditState) {
        window.photoEditState.setCurrent(origCapture);
        window.photoEditState.background = '';
        window.photoEditState.filter = 'plain';
        window.photoEditState.begin('reset-background');
      }
      var filterThumbUrl = 'resources/img/filter_model_thumb.jpg';
      $('.filter-preview-img').each(function () {
        $(this).attr('src', filterThumbUrl);
      });
      var qrImg = document.querySelector('#resultQR img.stage-code__image');
      if (qrImg && window.environment && window.environment.publicFolders) {
        qrImg.src = window.environment.publicFolders.api + '/qrcode.php?filename=' + origCapture;
      }
      currentTemplate = '';
      grid.find('.rembg-template-card').removeClass('active is-locked is-loading');
      $('.js-relight-confirm-checkbox').prop('checked', false);
      modal.removeClass('active sidenav--open').hide();
      $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
      notifyRembg('info', '已还原为拍摄原图');
    }
    window.startMattingAndFlow = startMattingAndFlow;
    window.completeRembgAndApplyToStage = completeRembgAndApplyToStage;
    window.ensureCutoutReady = ensureCutoutReady;
    window.isCutoutCompositeProcessing = function () {
      return Boolean(isProcessingTemplate);
    };
    window.isCutoutViewportActive = function () {
      return $('#stageCutoutViewport').is(':visible') || $('#stagePersonTransformBox').is(':visible');
    };
  }
  $(document).ready(function () {
    initRembg();
  });
})(jQuery);