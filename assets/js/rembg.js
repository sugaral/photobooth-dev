/* Photobooth AI Cutout, 60FPS Contour Flow, Click-to-Composite & Custom Template Resizer */
/* globals photoboothTools */
(function ($) {
    'use strict';

    let mattingHudRaf = null;
    let mattingHudTimer = null;
    let cachedHudPreviewImg = null;
    let cachedHudPreviewUrl = '';

    const MATTING_STEP_COPY = [
        { title: '人像主体语义定位', sub: 'Subject & Pose Segmentation' },
        { title: '发丝级 Alpha 透明通道提取', sub: 'Sub-pixel Hairline Alpha Matte' },
        { title: '边缘去溢色与色彩净化', sub: 'Foreground Edge Decontamination' },
        { title: '场景光影匹配与自然合层', sub: 'Optical Ambient Harmonization' }
    ];

    const RELIGHT_STEP_COPY = [
        { title: '背景主光与色温采样', sub: 'Ambient Light & Color Temperature' },
        { title: '三维受光场与立体阴影建模', sub: '3D Irradiance & Shadow Field' },
        { title: '发丝轮廓光与边缘融合', sub: 'Rim Lighting & Edge Harmonization' },
        { title: '4K 无损光影重建输出', sub: '4K Neural Relight Render' }
    ];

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
        const candidates = [
            stageEl.getAttribute('data-img'),
            stageEl.getAttribute('data-matted-composite'),
            stageEl.getAttribute('data-original-img'),
            stageEl.getAttribute('data-camera-img')
        ];
        const imgFolder = (window.environment && window.environment.publicFolders && window.environment.publicFolders.images)
            ? window.environment.publicFolders.images
            : '/data/images';
        for (let i = 0; i < candidates.length; i++) {
            const rawAttr = candidates[i] ? String(candidates[i]).trim() : '';
            if (!rawAttr) continue;
            if (rawAttr.indexOf('/') !== -1 || rawAttr.startsWith('http') || rawAttr.startsWith('data:')) {
                return rawAttr;
            }
            return imgFolder.replace(/\/+$/, '') + '/' + rawAttr;
        }
        const inlineVar = stageEl.style ? stageEl.style.getPropertyValue('--stage-background-image') : '';
        const bgCss = inlineVar || getComputedStyle(stageEl).getPropertyValue('--stage-background-image') || getComputedStyle(stageEl).backgroundImage || '';
        const m = String(bgCss).match(/url\(["']?([^"')]+)["']?\)/);
        return (m && m[1]) ? m[1] : '';
    }

    function drawRoundRectPath(ctx, x, y, w, h, r) {
        const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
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

    function drawLiveCompositeIntoRect(ctx, comp, dx, dy, dw, dh) {
        if (!comp) return false;
        const isTransparent = (!comp.currentTemplate || comp.currentTemplate === 'transparent' || comp.currentTemplate === 'none');
        const hasBg = (!isTransparent && comp.activeBgImg && comp.activeBgImg.complete && comp.activeBgImg.naturalWidth > 0);
        const pEl = comp.personImg;
        const hasPerson = (pEl && pEl.complete && pEl.naturalWidth > 0);
        if (!hasBg && !hasPerson) return false;

        const refW = Math.max(1, comp.frameW || dw);
        const refH = Math.max(1, comp.frameH || dh);
        const ratioX = dw / refW;
        const ratioY = dh / refH;

        ctx.save();
        ctx.beginPath();
        ctx.rect(dx, dy, dw, dh);
        ctx.clip();

        if (hasBg) {
            const aw = comp.activeBgImg.naturalWidth;
            const ah = comp.activeBgImg.naturalHeight;
            const sBg = Math.max(dw / aw, dh / ah);
            const bgW = aw * sBg;
            const bgH = ah * sBg;
            ctx.save();
            ctx.translate(dx + dw / 2 + (comp.customOffsetX || 0) * ratioX, dy + dh / 2 + (comp.customOffsetY || 0) * ratioY);
            ctx.scale(comp.customScale || 1, comp.customScale || 1);
            ctx.drawImage(comp.activeBgImg, -bgW / 2, -bgH / 2, bgW, bgH);
            ctx.restore();
        } else {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
            ctx.fillRect(dx, dy, dw, dh);
        }

        if (hasPerson) {
            const natW = pEl.naturalWidth;
            const natH = pEl.naturalHeight;
            let baseW, baseH;
            if (comp.hasClassicFrame) {
                baseW = dw;
                baseH = dh;
            } else {
                const sPerson = Math.min(dw / natW, dh / natH);
                baseW = natW * sPerson;
                baseH = natH * sPerson;
            }
            ctx.save();
            ctx.translate(dx + dw / 2 + (comp.personOffsetX || 0) * ratioX, dy + dh / 2 + (comp.personOffsetY || 0) * ratioY);
            ctx.scale(comp.personScale || 1, comp.personScale || 1);
            ctx.drawImage(pEl, -baseW / 2, -baseH / 2, baseW, baseH);
            ctx.restore();
        }
        ctx.restore();
        return true;
    }

    function getRuntimeDeviceBadgeInfo() {
        const cfg = (window.config && window.config.rembg) ? window.config.rembg : {};
        const gpuMode = String(cfg.gpu_mode || 'auto').toLowerCase();
        const liveDevice = String(cfg.live_device || '').toLowerCase();
        const threads = parseInt(cfg.cpu_threads, 10) || 8;
        const cpuPct = parseInt(cfg.cpu_usage_percent, 10) || 0;
        const isCpu = gpuMode === 'cpu' || (gpuMode === 'auto' && liveDevice === 'cpu');
        let tag = 'GPU 4K COMPOSITE';
        if (isCpu) {
            tag = cpuPct > 0
                ? ('CPU ' + cpuPct + '% (' + threads + 'T) · 4K COMPOSITE')
                : ('CPU ' + threads + 'T · 4K COMPOSITE');
        } else if (gpuMode === 'cuda' || liveDevice === 'cuda') {
            tag = 'CUDA GPU · 4K COMPOSITE';
        } else if (gpuMode === 'directml' || liveDevice === 'directml') {
            tag = 'DirectML GPU · 4K COMPOSITE';
        }
        return { isCpu: isCpu, threads: threads, cpuPct: cpuPct, tag: tag, gpuMode: gpuMode };
    }

    function startMattingHudAnim(hudOpts) {
        stopMattingHudAnim();
        hudOpts = hudOpts || {};
        const isRelight = !!hudOpts.isRelight;
        const relightModel = String(hudOpts.relightModel || '').toLowerCase();
        const activeEngine = String(hudOpts.engine || selectedEngine || 'birefnet').toLowerCase();
        const deviceInfo = getRuntimeDeviceBadgeInfo();
        const canvas = document.getElementById('stageMattingCanvas');
        const pctEl = document.getElementById('stageMattingPct');
        const elapsedEl = document.getElementById('stageMattingElapsed');
        const fillEl = document.getElementById('stageMattingProgressFill');
        const hintEl = document.getElementById('stageMattingEngineHint');
        const stageTagEl = document.getElementById('stageMattingStageTag');
        const gpuTagEl = document.getElementById('stageMattingGpuTag');
        const badgeTextEl = document.getElementById('stageMattingBadgeText');
        const titleEl = document.getElementById('stageMattingTitle');
        const stepEls = Array.prototype.slice.call(document.querySelectorAll('#stageMattingSteps .matting-step'));

        const activeStepCopy = isRelight ? RELIGHT_STEP_COPY : MATTING_STEP_COPY;
        stepEls.forEach(function (el, idx) {
            const copy = activeStepCopy[idx];
            if (!copy) return;
            const strongEl = el.querySelector('.matting-step-copy strong');
            const spanEl = el.querySelector('.matting-step-copy span');
            if (strongEl) strongEl.textContent = copy.title;
            if (spanEl) spanEl.textContent = copy.sub;
        });

        if (isRelight) {
            const relightLabels = {
                ic_light: 'IC-LIGHT · NEURAL RELIGHT',
                lbm_relighting: 'LBM · BRIDGE RELIGHT',
                dpr_lightweight: 'DPR · FAST RELIGHT'
            };
            if (stageTagEl) stageTagEl.textContent = relightLabels[relightModel] || 'NEURAL RELIGHT STUDIO';
            if (gpuTagEl) {
                gpuTagEl.textContent = relightModel === 'dpr_lightweight'
                    ? (deviceInfo.isCpu ? ('CPU ' + deviceInfo.threads + 'C · FAST RELIGHT') : 'FAST HARMONIZE · 60FPS')
                    : (deviceInfo.isCpu ? ('CPU ' + deviceInfo.threads + 'C · DIFFUSION') : 'DIFFUSION LIGHTING · 60FPS');
            }
            if (badgeTextEl) badgeTextEl.textContent = 'NEURAL RELIGHT STUDIO · 智能光影重建';
            if (titleEl) titleEl.textContent = '正在重建背景匹配人物光影';
        } else {
            if (stageTagEl) stageTagEl.textContent = activeEngine === 'rmbg2' ? 'RMBG-2.0 · PRECISION MATTE' : 'BiRefNet · HAIRLINE ALPHA';
            if (gpuTagEl) gpuTagEl.textContent = deviceInfo.tag;
            if (badgeTextEl) badgeTextEl.textContent = deviceInfo.isCpu ? 'AI MATTING STUDIO · CPU 多核精修' : 'AI MATTING STUDIO · 实时图层分离';
            if (titleEl) titleEl.textContent = '正在精修发丝级人像图层';
        }

        const engineDisplay = activeEngine === 'rmbg2' ? 'RMBG-2.0' : 'BiRefNet';
        const stepHints = [
            '正在定位画面人像主体与关节轮廓…',
            engineDisplay + (deviceInfo.isCpu ? ' CPU 多核引擎' : ' 神经网络') + '正在精细提取发丝级透明通道…',
            '正在消除边缘背景残余溢色与杂边…',
            hudOpts.customHint || '正在匹配环境色温、地面投影与自然合层…'
        ];
        const relightPhaseHints = [
            '正在采样新背景主光方位、冷暖色温与高光反差…',
            '正在构建人物三维受光场与立体明暗光影关系…',
            '正在沿人物发丝与轮廓注入自然环境轮廓光…',
            '正在进行 4K 无损质感融合与最终合层输出…'
        ];

        const startPct = typeof hudOpts.startPct === 'number' ? hudOpts.startPct : (isRelight ? 8 : 12);
        const maxPct = typeof hudOpts.maxPct === 'number' ? hudOpts.maxPct : 98;
        const defaultMattingMs = deviceInfo.isCpu
            ? (activeEngine === 'rmbg2' ? 24000 : 16000)
            : 4500;
        const expectedMs = typeof hudOpts.expectedMs === 'number'
            ? hudOpts.expectedMs
            : (isRelight ? (relightModel === 'dpr_lightweight' ? (deviceInfo.isCpu ? 6500 : 3200) : 22000) : defaultMattingMs);
        let pct = startPct;
        const startedAt = Date.now();

        const formatElapsed = function (ms) {
            const totalSec = Math.max(0, Math.floor(ms / 1000));
            const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
            const secs = String(totalSec % 60).padStart(2, '0');
            return mins + ':' + secs;
        };

        const syncSteps = function (val, elapsedMs) {
            if (pctEl) pctEl.textContent = Math.round(val) + '%';
            if (fillEl) fillEl.style.width = val.toFixed(2) + '%';
            if (elapsedEl) elapsedEl.textContent = formatElapsed(elapsedMs);
            const activeIdx = val < 34 ? 0 : val < 62 ? 1 : val < 84 ? 2 : 3;
            stepEls.forEach(function (el, idx) {
                el.classList.toggle('is-done', idx < activeIdx);
                el.classList.toggle('is-active', idx === activeIdx);
            });
            if (hintEl) {
                if (isRelight) {
                    const phaseIdx = Math.min(relightPhaseHints.length - 1, Math.floor(elapsedMs / 1800));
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
            const elapsedMs = Date.now() - startedAt;
            // Two-stage smooth pacing: reaches ~86% around expectedMs, then eases gently to 98%
            // so CPU inference never rockets to 99% in a few seconds and stalls there.
            const tNorm = elapsedMs / Math.max(1500, expectedMs);
            let progressRatio;
            if (tNorm <= 1.0) {
                progressRatio = 0.86 * (1.0 - Math.exp(-tNorm * 2.1)) / (1.0 - Math.exp(-2.1));
            } else {
                const tail = 1.0 - Math.exp(-(tNorm - 1.0) * 0.55);
                progressRatio = 0.86 + 0.14 * tail;
            }
            pct = Math.min(maxPct, startPct + (maxPct - startPct) * progressRatio);
            syncSteps(pct, elapsedMs);
        }, 120);

        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Grab live preview synchronously when possible so image never vanishes inside loader
        const stageEl = document.querySelector('.stage[data-stage="result"]');
        const resolvedSrcUrl = resolveStagePreviewUrl(stageEl);
        let previewSrc = (cachedHudPreviewImg && cachedHudPreviewImg.complete && cachedHudPreviewImg.naturalWidth > 0 && cachedHudPreviewUrl === resolvedSrcUrl)
            ? cachedHudPreviewImg
            : null;
        if (!previewSrc && resolvedSrcUrl) {
            const tmpImg = new Image();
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
        const nodes = [];
        for (let i = 0; i < 42; i++) {
            const ang = (i / 42) * Math.PI * 2;
            const rad = 0.22 + (i % 6) * 0.044;
            nodes.push({
                ang: ang,
                rad: rad,
                speed: 0.36 + (i % 5) * 0.12,
                size: 1.8 + (i % 3) * 1.15,
                phase: i * 0.72
            });
        }

        // Rich multi-layer photon stream + ambient bokeh particles for Relight showcase
        const streamParticles = [];
        for (let i = 0; i < 72; i++) {
            streamParticles.push({
                progress: (i / 72),
                speed: 0.22 + (i % 7) * 0.045,
                lane: i % 2, // 0 = warm key light, 1 = cool rim light
                spread: ((i * 37) % 100) / 100 - 0.5,
                size: 1.6 + (i % 4) * 0.85,
                phase: i * 0.53
            });
        }

        const ambientMotes = [];
        for (let i = 0; i < 54; i++) {
            ambientMotes.push({
                x: ((i * 73) % 100) / 100,
                y: ((i * 41) % 100) / 100,
                vx: (((i * 19) % 21) - 10) * 0.0025,
                vy: -(0.025 + (i % 6) * 0.009),
                size: 1.2 + (i % 5) * 0.85,
                phase: i * 0.61,
                tint: i % 3
            });
        }

        const t0 = performance.now();
        const drawHud = function (now) {
            const rect = canvas.getBoundingClientRect();
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            const cw = Math.max(320, Math.round(rect.width * dpr));
            const ch = Math.max(240, Math.round(rect.height * dpr));
            if (canvas.width !== cw || canvas.height !== ch) {
                canvas.width = cw;
                canvas.height = ch;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const w = cw / dpr;
            const h = ch / dpr;
            const t = (now - t0) / 1000;
            const cx = w * 0.5;
            const cy = h * 0.5;
            const scale = Math.min(w, h);
            const comp = (typeof window.__rembgGetHudComposition === 'function') ? window.__rembgGetHudComposition() : null;

            ctx.clearRect(0, 0, w, h);

            if (isRelight) {
                // ========================================================
                // Bright White-Theme Relight Showcase Frame: Luminous Box,
                // Flowing Energy Ribbons, Volumetric Cones & Rich Particles
                // ========================================================
                const bgGrad = ctx.createRadialGradient(cx, cy * 0.92, scale * 0.08, cx, cy, Math.max(w, h) * 0.80);
                bgGrad.addColorStop(0, '#ffffff');
                bgGrad.addColorStop(0.58, '#f8fbff');
                bgGrad.addColorStop(1, '#eef4fb');
                ctx.fillStyle = bgGrad;
                ctx.fillRect(0, 0, w, h);

                // Smooth scrolling studio perspective grid (refined light slate)
                ctx.save();
                ctx.strokeStyle = 'rgba(37, 99, 235, 0.065)';
                ctx.lineWidth = 1;
                const gridStep = 30;
                const gxOff = (t * 18) % gridStep;
                const gyOff = (t * 10) % gridStep;
                for (let gx = gxOff; gx < w; gx += gridStep) {
                    ctx.beginPath();
                    ctx.moveTo(gx, 0);
                    ctx.lineTo(gx, h);
                    ctx.stroke();
                }
                for (let gy = gyOff; gy < h; gy += gridStep) {
                    ctx.beginPath();
                    ctx.moveTo(0, gy);
                    ctx.lineTo(w, gy);
                    ctx.stroke();
                }
                ctx.restore();

                // Orbiting virtual studio key light (warm amber) & rim light (azure-emerald)
                const keyX = cx + Math.cos(t * 0.85) * (w * 0.36);
                const keyY = cy * 0.72 + Math.sin(t * 1.15) * (h * 0.24);
                const rimX = cx + Math.cos(t * 0.85 + Math.PI) * (w * 0.36);
                const rimY = cy * 1.18 + Math.sin(t * 0.95 + 1.2) * (h * 0.22);

                // Soft atmospheric light cones across the bright white studio canvas
                ctx.save();
                const keyAura = ctx.createRadialGradient(keyX, keyY, 6, keyX, keyY, scale * 0.65);
                keyAura.addColorStop(0, 'rgba(251, 191, 36, 0.22)');
                keyAura.addColorStop(0.38, 'rgba(251, 146, 60, 0.09)');
                keyAura.addColorStop(1, 'rgba(251, 191, 36, 0)');
                ctx.fillStyle = keyAura;
                ctx.fillRect(0, 0, w, h);

                const rimAura = ctx.createRadialGradient(rimX, rimY, 6, rimX, rimY, scale * 0.62);
                rimAura.addColorStop(0, 'rgba(56, 189, 248, 0.20)');
                rimAura.addColorStop(0.42, 'rgba(16, 185, 129, 0.08)');
                rimAura.addColorStop(1, 'rgba(56, 189, 248, 0)');
                ctx.fillStyle = rimAura;
                ctx.fillRect(0, 0, w, h);
                ctx.restore();

                // Flowing harmonic Bezier energy lines weaving across the white studio frame
                ctx.save();
                for (let r = 0; r < 6; r++) {
                    const yBase = h * (0.14 + r * 0.145);
                    const amp = 18 + (r % 3) * 12;
                    const freq = 0.011 + r * 0.0022;
                    const spd = (r % 2 === 0 ? 1 : -1) * (1.4 + r * 0.22);
                    const isWarm = (r % 2 === 0);

                    ctx.beginPath();
                    for (let x = 0; x <= w; x += 10) {
                        const yy = yBase
                            + Math.sin(x * freq + t * spd + r) * amp
                            + Math.cos(x * freq * 0.55 - t * spd * 0.7) * (amp * 0.45);
                        if (x === 0) ctx.moveTo(x, yy);
                        else ctx.lineTo(x, yy);
                    }
                    const ribGrad = ctx.createLinearGradient(0, 0, w, 0);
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
                    ctx.lineWidth = 1.5 + (r % 2) * 0.6;
                    ctx.stroke();

                    // Traveling luminous pulse dot along each ribbon
                    const px = ((t * (110 + r * 28) + r * 140) % (w + 40)) - 20;
                    const py = yBase
                        + Math.sin(px * freq + t * spd + r) * amp
                        + Math.cos(px * freq * 0.55 - t * spd * 0.7) * (amp * 0.45);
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
                let boxW = w * 0.62;
                let boxH = h * 0.78;
                const refAspect = (comp && comp.frameW && comp.frameH)
                    ? (comp.frameW / comp.frameH)
                    : (previewSrc && previewSrc.naturalWidth && previewSrc.naturalHeight ? (previewSrc.naturalWidth / previewSrc.naturalHeight) : 1.33);
                if (boxW / Math.max(1, boxH) > refAspect) {
                    boxW = boxH * refAspect;
                } else {
                    boxH = boxW / Math.max(0.25, refAspect);
                }
                boxW = Math.max(180, Math.min(w * 0.76, boxW));
                boxH = Math.max(160, Math.min(h * 0.82, boxH));
                const boxX = (w - boxW) * 0.5;
                const boxY = (h - boxH) * 0.5;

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

                let drewLive = false;
                if (comp && (comp.isCutoutExtracted || comp.isPersonActive)) {
                    drewLive = drawLiveCompositeIntoRect(ctx, comp, boxX, boxY, boxW, boxH);
                }
                if (!drewLive && previewSrc) {
                    const sc = Math.max(boxW / previewSrc.naturalWidth, boxH / previewSrc.naturalHeight);
                    const dw = previewSrc.naturalWidth * sc;
                    const dh = previewSrc.naturalHeight * sc;
                    ctx.drawImage(previewSrc, boxX + (boxW - dw) * 0.5, boxY + (boxH - dh) * 0.5, dw, dh);
                    drewLive = true;
                }
                if (!drewLive) {
                    ctx.fillStyle = '#f1f5f9';
                    ctx.fillRect(boxX, boxY, boxW, boxH);
                }

                // Smooth sweeping light-field relighting pass inside the portrait box
                const sweepY = boxY + ((Math.sin(t * 1.85 - Math.PI / 2) + 1) * 0.5) * boxH;
                ctx.save();
                ctx.globalCompositeOperation = 'screen';
                const relightCone = ctx.createRadialGradient(
                    boxX + boxW * (0.5 + 0.34 * Math.cos(t * 1.1)),
                    boxY + boxH * (0.38 + 0.24 * Math.sin(t * 1.3)),
                    8,
                    cx,
                    cy,
                    Math.max(boxW, boxH) * 0.82
                );
                relightCone.addColorStop(0, 'rgba(253, 224, 71, 0.24)');
                relightCone.addColorStop(0.45, 'rgba(56, 189, 248, 0.14)');
                relightCone.addColorStop(1, 'rgba(16, 185, 129, 0)');
                ctx.fillStyle = relightCone;
                ctx.fillRect(boxX, boxY, boxW, boxH);

                const scanBand = ctx.createLinearGradient(0, sweepY - 56, 0, sweepY + 12);
                scanBand.addColorStop(0, 'rgba(56, 189, 248, 0)');
                scanBand.addColorStop(0.75, 'rgba(251, 191, 36, 0.22)');
                scanBand.addColorStop(1, 'rgba(52, 211, 153, 0)');
                ctx.fillStyle = scanBand;
                ctx.fillRect(boxX, sweepY - 56, boxW, 68);
                ctx.restore();

                // Precision laser scan line inside showcase box
                const beam = ctx.createLinearGradient(boxX, 0, boxX + boxW, 0);
                beam.addColorStop(0, 'rgba(37, 99, 235, 0.25)');
                beam.addColorStop(0.5, 'rgba(245, 158, 11, 0.98)');
                beam.addColorStop(1, 'rgba(16, 185, 129, 0.25)');
                ctx.fillStyle = beam;
                ctx.fillRect(boxX, sweepY - 1.5, boxW, 3);
                ctx.restore();

                // Crisp inner border + rotating optical targeting rings around showcase
                ctx.save();
                drawRoundRectPath(ctx, boxX, boxY, boxW, boxH, 14);
                const borderGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY + boxH);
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
                    const p = (sp.progress + t * sp.speed) % 1.0;
                    const sx = sp.lane === 0 ? keyX : rimX;
                    const sy = sp.lane === 0 ? keyY : rimY;
                    const ex = cx + sp.spread * boxW * 0.75;
                    const ey = cy + Math.sin(sp.phase + t * 1.6) * boxH * 0.36;
                    const ctrlX = (sx + ex) * 0.5 + Math.cos(sp.phase + t) * 70;
                    const ctrlY = (sy + ey) * 0.5 + sp.spread * 95;
                    const inv = 1 - p;
                    const px = inv * inv * sx + 2 * inv * p * ctrlX + p * p * ex;
                    const py = inv * inv * sy + 2 * inv * p * ctrlY + p * p * ey;
                    const alpha = Math.sin(p * Math.PI) * 0.88;

                    const color = sp.lane === 0
                        ? ('rgba(217, 119, 6, ' + alpha.toFixed(3) + ')')
                        : ('rgba(2, 132, 199, ' + alpha.toFixed(3) + ')');
                    ctx.fillStyle = color;
                    ctx.shadowColor = sp.lane === 0 ? 'rgba(245, 158, 11, 0.55)' : 'rgba(14, 165, 233, 0.55)';
                    ctx.shadowBlur = 8;
                    ctx.beginPath();
                    ctx.arc(px, py, sp.size * (0.65 + 0.55 * Math.sin(p * Math.PI)), 0, Math.PI * 2);
                    ctx.fill();
                });

                // Ambient floating energy bokeh motes across the white studio frame
                ambientMotes.forEach(function (m) {
                    const mx = ((m.x + t * m.vx + 10) % 1.0) * w;
                    const my = ((m.y + t * m.vy + 10) % 1.0) * h;
                    const pulse = 0.45 + 0.55 * Math.sin(t * 2.8 + m.phase);
                    const palette = [
                        'rgba(245, 158, 11, ',
                        'rgba(37, 99, 235, ',
                        'rgba(16, 185, 129, '
                    ][m.tint];
                    ctx.fillStyle = palette + (0.58 * pulse).toFixed(3) + ')';
                    ctx.shadowBlur = 6;
                    ctx.shadowColor = m.tint === 0 ? 'rgba(245, 158, 11, 0.45)' : (m.tint === 1 ? 'rgba(37, 99, 235, 0.45)' : 'rgba(16, 185, 129, 0.45)');
                    ctx.beginPath();
                    ctx.arc(mx, my, m.size * (0.8 + 0.35 * pulse), 0, Math.PI * 2);
                    ctx.fill();
                });
                ctx.restore();

                // Connected neural constellation mesh around frame perimeter
                const pts = [];
                nodes.forEach(function (n) {
                    const a = n.ang + t * n.speed * 0.48;
                    const rx = w * (0.31 + (n.rad - 0.22) * 0.95 + 0.025 * Math.sin(t * 2.1 + n.phase));
                    const ry = h * (0.33 + (n.rad - 0.22) * 0.95 + 0.025 * Math.cos(t * 1.9 + n.phase));
                    const px = cx + Math.cos(a) * rx;
                    const py = cy + Math.sin(a) * ry;
                    const active = Math.abs(py - sweepY) < 90;
                    pts.push({ x: px, y: py, active: active, size: n.size });
                });
                ctx.save();
                ctx.lineWidth = 1.05;
                for (let i = 0; i < pts.length; i++) {
                    for (let j = i + 1; j < pts.length; j++) {
                        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
                        if (d < 105) {
                            const boost = (pts[i].active || pts[j].active) ? 0.45 : 0.18;
                            ctx.strokeStyle = 'rgba(37, 99, 235, ' + ((1 - d / 105) * boost).toFixed(3) + ')';
                            ctx.beginPath();
                            ctx.moveTo(pts[i].x, pts[i].y);
                            ctx.lineTo(pts[j].x, pts[j].y);
                            ctx.stroke();
                        }
                    }
                }
                pts.forEach(function (p) {
                    ctx.fillStyle = p.active ? 'rgba(217, 119, 6, 0.95)' : 'rgba(37, 99, 235, 0.65)';
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.active ? p.size * 1.55 : p.size, 0, Math.PI * 2);
                    ctx.fill();
                });
                ctx.restore();

                // Bright virtual studio light orbs (Key + Rim)
                [
                    { x: keyX, y: keyY, c: '#f59e0b', inner: '#fef08a', g: 'rgba(245, 158, 11, 0.65)' },
                    { x: rimX, y: rimY, c: '#0284c7', inner: '#e0f2fe', g: 'rgba(14, 165, 233, 0.65)' }
                ].forEach(function (orb) {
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

                mattingHudRaf = requestAnimationFrame(drawHud);
                return;
            }

            // ========================================================
            // Standard AI Matting Scanner Canvas
            // ========================================================
            const scanY = ((Math.sin(t * 2.1 - Math.PI / 2) + 1) * 0.5) * h;

            // Soft animated studio grid backdrop
            ctx.save();
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
            ctx.lineWidth = 1;
            const gridStep = 28;
            const gxOff = (t * 14) % gridStep;
            for (let gx = gxOff; gx < w; gx += gridStep) {
                ctx.beginPath();
                ctx.moveTo(gx, 0);
                ctx.lineTo(gx, h);
                ctx.stroke();
            }
            for (let gy = 0; gy < h; gy += gridStep) {
                ctx.beginPath();
                ctx.moveTo(0, gy);
                ctx.lineTo(w, gy);
                ctx.stroke();
            }
            ctx.restore();

            if (previewSrc) {
                const sc = Math.min((w * 0.86) / previewSrc.naturalWidth, (h * 0.86) / previewSrc.naturalHeight);
                const dw = previewSrc.naturalWidth * sc;
                const dh = previewSrc.naturalHeight * sc;
                const dx = (w - dw) / 2;
                const dy = (h - dh) / 2;

                ctx.save();
                ctx.shadowColor = 'rgba(16, 185, 129, 0.32)';
                ctx.shadowBlur = 22;
                ctx.globalAlpha = 0.55;
                ctx.drawImage(previewSrc, dx, dy, dw, dh);
                ctx.restore();

                ctx.save();
                ctx.beginPath();
                ctx.rect(0, 0, w, scanY);
                ctx.clip();
                ctx.globalAlpha = 0.98;
                ctx.drawImage(previewSrc, dx, dy, dw, dh);
                ctx.restore();
            } else {
                const cx0 = w * 0.5;
                const cy0 = h * 0.46;
                const R0 = Math.min(w, h) * 0.22;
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

            const pulseR = ((t * 0.45) % 1.0) * scale * 0.46;
            const pulseAlpha = (1.0 - ((t * 0.45) % 1.0)) * 0.55;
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

            const pts = [];
            nodes.forEach(function (n) {
                const a = n.ang + t * n.speed * 0.45;
                const px = cx + Math.cos(a) * scale * (n.rad + 0.03 * Math.sin(t * 2.4 + n.phase));
                const py = cy + Math.sin(a) * scale * (n.rad * 1.12);
                const active = Math.abs(py - scanY) < 58;
                pts.push({ x: px, y: py, active: active, size: n.size });
            });

            ctx.save();
            ctx.lineWidth = 1;
            for (let i = 0; i < pts.length; i++) {
                if (!pts[i].active) continue;
                for (let j = i + 1; j < pts.length; j++) {
                    if (!pts[j].active) continue;
                    const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
                    if (d < 85) {
                        ctx.strokeStyle = 'rgba(52, 211, 153, ' + ((1 - d / 85) * 0.42).toFixed(3) + ')';
                        ctx.beginPath();
                        ctx.moveTo(pts[i].x, pts[i].y);
                        ctx.lineTo(pts[j].x, pts[j].y);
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

            const trail = ctx.createLinearGradient(0, scanY - 82, 0, scanY);
            trail.addColorStop(0, 'rgba(56, 189, 248, 0)');
            trail.addColorStop(0.65, 'rgba(56, 189, 248, 0.18)');
            trail.addColorStop(1, 'rgba(16, 185, 129, 0.34)');
            ctx.fillStyle = trail;
            ctx.fillRect(0, scanY - 82, w, 82);

            const beam = ctx.createLinearGradient(0, 0, w, 0);
            beam.addColorStop(0, 'rgba(56, 189, 248, 0.15)');
            beam.addColorStop(0.5, 'rgba(52, 211, 153, 1)');
            beam.addColorStop(1, 'rgba(56, 189, 248, 0.15)');
            ctx.fillStyle = beam;
            ctx.fillRect(0, scanY - 2, w, 4);

            mattingHudRaf = requestAnimationFrame(drawHud);
        };
        mattingHudRaf = requestAnimationFrame(drawHud);
    }

    function setMattingLoadingState(isLoading, engineName, hudOpts) {
        const stageResult = $('.stage[data-stage="result"]');
        const sidebarButtons = $('#resultSidebar .button, .result-sidebar .button');
        const rembgBtn = $('.rembgbtn, [data-command="rembgbtn"]');
        const loader = $('#stageMattingLoader');

        if (isLoading) {
            const isRelight = Boolean(hudOpts && hudOpts.isRelight);
            stageResult.addClass('stage-matting-locked');
            $('body').addClass('stage-matting-locked');
            rembgBtn.addClass('is-matting-loading');
            sidebarButtons.not('.rembgbtn, [data-command="rembgbtn"]').prop('disabled', true);
            loader.toggleClass('is-relight-mode', isRelight).addClass('is-active').show();
            $('#stageMattingCancelWrap').toggle(isRelight);
            const mergedHudOpts = Object.assign({ engine: engineName || selectedEngine }, hudOpts || {});
            startMattingHudAnim(mergedHudOpts);
        } else {
            stopMattingHudAnim();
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
        let name = String(rawName).trim();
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

    let currentTemplate = '';
    let baseOriginalName = '';
    let latestCompositeFile = '';
    let isCutoutExtracted = false;
    let cutoutPngUrl = '';
    let cutoutRequestId = 0;
    let cutoutState = 'idle';
    let isProcessingTemplate = false;
    let compositeRequestId = 0;
    let compositeRequest = null;
    let finalizeRequestId = 0;
    let activeRelightRequest = null;

    function isRelightDisabledByPolicy() {
        const rembgCfg = (window.config && window.config.rembg) || (typeof config !== 'undefined' && config && config.rembg) || {};
        const domMode = $('#settingInferenceDevice').length ? String($('#settingInferenceDevice').val() || '').toLowerCase() : '';
        const mode = String(domMode || rembgCfg.gpu_mode || rembgCfg.live_device || 'auto').toLowerCase();
        const isCpuMode = (mode === 'cpu') || (rembgCfg.live_device === 'cpu' && !rembgCfg.is_gpu_active);
        const domDisabled = $('#settingCpuDisableRelight').length ? $('#settingCpuDisableRelight').is(':checked') : undefined;
        const cpuDisableRelight = domDisabled !== undefined ? domDisabled : Boolean(rembgCfg.cpu_disable_relight);
        return Boolean(isCpuMode && cpuDisableRelight);
    }

    function syncRelightCheckboxPolicy() {
        const disabled = isRelightDisabledByPolicy();
        const checkboxes = $('.js-relight-confirm-checkbox');
        if (disabled) {
            checkboxes.prop('checked', false).prop('disabled', true);
        } else {
            checkboxes.prop('disabled', false);
        }
        checkboxes.closest('.resizer-relight-toggle')
            .toggleClass('is-disabled', disabled)
            .attr('title', disabled ? '已在设置中勾选“CPU模式下禁用光影重建”' : '开启后在确认合层时重新匹配背景光照');
        return disabled;
    }
    window.syncRelightCheckboxPolicy = syncRelightCheckboxPolicy;
    let compositeDirty = false;
    let finalizeRequested = false;
    let selectedEngine = 'birefnet';

    // Custom template transform parameters
    let customScale = 1.0;
    let customOffsetX = 0;
    let customOffsetY = 0;
    let isCustomTemplateActive = false;
    let recompositeTimer = null;

    // Cutout person transform parameters
    let personScale = 1.0;
    let personOffsetX = 0;
    let personOffsetY = 0;
    let isPersonActive = false;
    let personRecompositeTimer = null;

    function notifyRembg(type, message) {
        if (window.photoboothTools && window.photoboothTools.showNotification) {
            window.photoboothTools.showNotification(type, message);
        }
    }

    function initRembg() {
        const modal = $('#rembgModal');
        const grid = $('#rembgTemplateGrid');
        const selectedNameEl = $('#rembgSelectedName');
        const uploadInput = $('#rembgTemplateUpload');
        const revertBtn = $('#btnRembgRevert');
        const closeBtn = $('#btnRembgClose');

        const cutoutViewport = $('#stageCutoutViewport');
        const cutoutFrame = $('#stageCutoutCanvasFrame');
        const cutoutBg = $('#stageCutoutBg');
        const cutoutPerson = $('#stageCutoutPerson');
        const personImg = $('#stagePersonImg');
        const compositeCanvas = $('#stageCutoutCompositeCanvas');
        const contourCanvas = $('#stageContourCanvas');

        let cutoutFrameOriginLeft = 0;
        let cutoutFrameOriginTop = 0;
        let lastCutoutFrameW = 0;
        let lastCutoutFrameH = 0;
        let mergeUndoStack = [];
        let pendingPreMergeSnapshot = null;

        function syncUndoMergeButton() {
            const canUndo = mergeUndoStack.length > 0 && isShootMattingAllowed() && !cutoutViewport.is(':visible');
            $('#btnUndoRembgMerge').toggle(canUndo);
        }

        // Unified Single-Canvas Compositor State
        let activeBgImg = null;
        let activeBgSrc = '';
        let activeBgMeanRgb = { r: 225, g: 225, b: 225 };
        let backendCompositeImg = null;
        let backendCompositeSrc = '';
        let isBackendCompositeReady = false;
        let isActiveDragGesture = false;
        let cachedTintedPersonCanvas = null;
        let cachedTintedKey = '';
        let personTintWorkCanvas = null;

        function invalidatePersonTintCache() {
            cachedTintedPersonCanvas = null;
            cachedTintedKey = '';
        }

        function normalizeTemplateUrl(path) {
            if (!path || path === 'transparent' || path === 'none') return '';
            const escaped = String(path).replace(/\\/g, '/').trim();
            if (!escaped || escaped === 'transparent' || escaped === 'none') return '';
            return (escaped.startsWith('http') || escaped.startsWith('/')) ? escaped : '/' + escaped;
        }

        function sampleMeanRgbFromImage(img) {
            const fallback = { r: 225, g: 225, b: 225 };
            if (!img || !img.complete || !img.naturalWidth) return fallback;
            try {
                const probe = document.createElement('canvas');
                probe.width = 24;
                probe.height = 24;
                const pctx = probe.getContext('2d');
                if (!pctx) return fallback;
                pctx.drawImage(img, 0, 0, 24, 24);
                const data = pctx.getImageData(0, 0, 24, 24).data;
                let sr = 0, sg = 0, sb = 0, cnt = 0;
                for (let i = 0; i < data.length; i += 4) {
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
            const hasBg = Boolean(activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth && currentTemplate && currentTemplate !== 'transparent' && currentTemplate !== 'none');
            const key = (pEl.src || '') + '|' + (hasBg ? activeBgSrc : 'transparent');
            if (cachedTintedPersonCanvas && cachedTintedKey === key) {
                return cachedTintedPersonCanvas;
            }
            const maxDim = 960;
            const scaleDown = Math.min(1.0, maxDim / Math.max(pEl.naturalWidth, pEl.naturalHeight));
            const bw = Math.max(16, Math.round(pEl.naturalWidth * scaleDown));
            const bh = Math.max(16, Math.round(pEl.naturalHeight * scaleDown));

            if (!cachedTintedPersonCanvas) {
                cachedTintedPersonCanvas = document.createElement('canvas');
            }
            cachedTintedPersonCanvas.width = bw;
            cachedTintedPersonCanvas.height = bh;
            const tctx = cachedTintedPersonCanvas.getContext('2d');
            if (!tctx) return pEl;

            tctx.clearRect(0, 0, bw, bh);
            tctx.drawImage(pEl, 0, 0, bw, bh);

            if (hasBg) {
                // Soft ambient light-wrap & color-temperature unification directly onto interactive bitmap
                if (!personTintWorkCanvas) {
                    personTintWorkCanvas = document.createElement('canvas');
                }
                personTintWorkCanvas.width = bw;
                personTintWorkCanvas.height = bh;
                const wctx = personTintWorkCanvas.getContext('2d');
                if (wctx) {
                    wctx.clearRect(0, 0, bw, bh);
                    wctx.drawImage(pEl, 0, 0, bw, bh);
                    wctx.globalCompositeOperation = 'source-atop';
                    wctx.fillStyle = `rgba(${activeBgMeanRgb.r}, ${activeBgMeanRgb.g}, ${activeBgMeanRgb.b}, 0.16)`;
                    wctx.fillRect(0, 0, bw, bh);
                    wctx.globalCompositeOperation = 'source-over';
                    tctx.clearRect(0, 0, bw, bh);
                    tctx.drawImage(personTintWorkCanvas, 0, 0, bw, bh);
                }
            }
            cachedTintedKey = key;
            return cachedTintedPersonCanvas;
        }

        function getCurrentTransformKey() {
            return [
                currentTemplate || '',
                Number(customScale || 1).toFixed(2),
                Math.round(customOffsetX || 0),
                Math.round(customOffsetY || 0),
                Number(personScale || 1).toFixed(2),
                Math.round(personOffsetX || 0),
                Math.round(personOffsetY || 0)
            ].join('|');
        }

        let backendCompositeTransformKey = '';

        function clearCompositeCanvas() {
            if (!compositeCanvas.length) return;
            const cv = compositeCanvas[0];
            const ctx = cv.getContext('2d');
            if (ctx) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, cv.width, cv.height);
            }
        }
        window.__clearCutoutCompositeCanvas = clearCompositeCanvas;

        function resetCompositeMediaState() {
            activeBgImg = null;
            activeBgSrc = '';
            activeBgMeanRgb = { r: 225, g: 225, b: 225 };
            backendCompositeImg = null;
            backendCompositeSrc = '';
            backendCompositeTransformKey = '';
            isBackendCompositeReady = false;
            isActiveDragGesture = false;
            invalidatePersonTintCache();
            clearCompositeCanvas();
        }

        function loadActiveBackgroundImage(tplPath) {
            const resolvedUrl = normalizeTemplateUrl(tplPath);
            if (!resolvedUrl) {
                activeBgImg = null;
                activeBgSrc = '';
                activeBgMeanRgb = { r: 225, g: 225, b: 225 };
                invalidatePersonTintCache();
                renderUnifiedCutoutCanvas();
                return;
            }
            if (activeBgSrc === resolvedUrl && activeBgImg && activeBgImg.complete) {
                renderUnifiedCutoutCanvas();
                return;
            }
            activeBgSrc = resolvedUrl;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = function () {
                if (activeBgSrc !== resolvedUrl) return;
                activeBgImg = img;
                activeBgMeanRgb = sampleMeanRgbFromImage(img);
                invalidatePersonTintCache();
                renderUnifiedCutoutCanvas();
            };
            img.onerror = function () {
                if (activeBgSrc !== resolvedUrl) return;
                activeBgImg = null;
                activeBgMeanRgb = { r: 225, g: 225, b: 225 };
                invalidatePersonTintCache();
                renderUnifiedCutoutCanvas();
            };
            img.src = resolvedUrl;
        }

        function loadBackendCompositeImage(url, expectedRequestId, transformKey) {
            if (!url) return;
            backendCompositeSrc = url;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = function () {
                if (expectedRequestId !== compositeRequestId || backendCompositeSrc !== url) return;
                backendCompositeImg = img;
                backendCompositeTransformKey = transformKey || getCurrentTransformKey();
                isBackendCompositeReady = true;
                renderUnifiedCutoutCanvas();
            };
            img.src = url;
        }

        function renderUnifiedCutoutCanvas() {
            if (!compositeCanvas.length || !cutoutFrame.length || !cutoutViewport.is(':visible')) return;
            const stageEl = document.querySelector('.stage[data-stage="result"]');
            if (!stageEl || !stageEl.classList.contains('cutout-mode-active')) {
                clearCompositeCanvas();
                return;
            }

            const frameEl = cutoutFrame[0];
            const vpW = Math.max(1, frameEl.clientWidth || cutoutViewport[0].clientWidth || window.innerWidth);
            const vpH = Math.max(1, frameEl.clientHeight || cutoutViewport[0].clientHeight || window.innerHeight);
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const cv = compositeCanvas[0];
            const targetW = Math.round(vpW * dpr);
            const targetH = Math.round(vpH * dpr);
            if (cv.width !== targetW || cv.height !== targetH) {
                cv.width = targetW;
                cv.height = targetH;
            }
            const ctx = cv.getContext('2d');
            if (!ctx) return;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, vpW, vpH);

            const hasClassicFrame = stageEl.classList.contains('has-classic-frame');
            const isTransparentMode = (!currentTemplate || currentTemplate === 'transparent' || currentTemplate === 'none');
            const transformMatches = (backendCompositeTransformKey && backendCompositeTransformKey === getCurrentTransformKey());

            // Preview mode: draw clean white studio backdrop when transparent/blank, or chosen background template
            if (isTransparentMode) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, vpW, vpH);
            } else if (activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth > 0) {
                const aw = activeBgImg.naturalWidth;
                const ah = activeBgImg.naturalHeight;
                const sBg = Math.max(vpW / aw, vpH / ah);
                const bgDrawW = aw * sBg;
                const bgDrawH = ah * sBg;
                ctx.save();
                ctx.translate(vpW / 2 + customOffsetX, vpH / 2 + customOffsetY);
                ctx.scale(customScale, customScale);
                ctx.drawImage(activeBgImg, -bgDrawW / 2, -bgDrawH / 2, bgDrawW, bgDrawH);
                ctx.restore();
            }

            const pEl = personImg[0];
            if (pEl && pEl.complete && pEl.naturalWidth > 0 && isPersonActive) {
                const natW = pEl.naturalWidth;
                const natH = pEl.naturalHeight;
                let baseW, baseH;
                if (hasClassicFrame) {
                    baseW = vpW;
                    baseH = vpH;
                } else {
                    const sPerson = Math.min(vpW / natW, vpH / natH);
                    baseW = natW * sPerson;
                    baseH = natH * sPerson;
                }

                // Soft grounding contact shadow under lower body when composited onto a scene
                if (!isTransparentMode && activeBgImg && activeBgImg.complete && activeBgImg.naturalWidth > 0) {
                    ctx.save();
                    ctx.translate(vpW / 2 + personOffsetX, vpH / 2 + personOffsetY);
                    ctx.scale(personScale, personScale);
                    const shGrad = ctx.createRadialGradient(0, baseH * 0.42, baseW * 0.04, 0, baseH * 0.42, baseW * 0.36);
                    shGrad.addColorStop(0, 'rgba(15, 23, 42, 0.20)');
                    shGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
                    ctx.fillStyle = shGrad;
                    ctx.beginPath();
                    ctx.ellipse(0, baseH * 0.42, baseW * 0.36, Math.max(12, baseH * 0.09), 0, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }

                // Keep portrait pixel lighting/position completely stable until user clicks "确认合层"
                ctx.save();
                ctx.translate(vpW / 2 + personOffsetX, vpH / 2 + personOffsetY);
                ctx.scale(personScale, personScale);
                ctx.drawImage(pEl, -baseW / 2, -baseH / 2, baseW, baseH);
                ctx.restore();
            }
        }

        function layoutCutoutCanvasFrame() {
            if (!cutoutViewport.length || !cutoutViewport.is(':visible')) return;
            const vpRect = cutoutViewport[0].getBoundingClientRect();
            if (!vpRect || vpRect.width <= 10 || vpRect.height <= 10) return;

            let rect = null;
            const stageEl = document.querySelector('.stage[data-stage="result"]');
            if (stageEl && stageEl.classList.contains('has-classic-frame')) {
                const cs = getComputedStyle(stageEl);
                const iLeft = parseFloat(cs.getPropertyValue('--stage-frame-inner-left'));
                const iTop = parseFloat(cs.getPropertyValue('--stage-frame-inner-top'));
                const iW = parseFloat(cs.getPropertyValue('--stage-frame-inner-width'));
                const iH = parseFloat(cs.getPropertyValue('--stage-frame-inner-height'));
                const stRect = stageEl.getBoundingClientRect();
                if (!isNaN(iW) && iW > 20 && !isNaN(iH) && iH > 20) {
                    rect = {
                        left: (stRect.left + iLeft) - vpRect.left,
                        top: (stRect.top + iTop) - vpRect.top,
                        width: iW,
                        height: iH
                    };
                }
            }
            if (!rect) {
                const frameEl = document.getElementById('classicFrameOverlay');
                if (frameEl) {
                    const fr = frameEl.getBoundingClientRect();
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
                    const pr = window.photoBooth.photoRect();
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
                const pEl = personImg[0];
                const overlayEl = document.getElementById('stickerCanvasOverlay');
                const boxRect = overlayEl ? overlayEl.getBoundingClientRect() : vpRect;
                const refRect = (boxRect && boxRect.width > 20 && boxRect.height > 20) ? boxRect : vpRect;
                const nw = (pEl && pEl.naturalWidth) || refRect.width;
                const nh = (pEl && pEl.naturalHeight) || refRect.height;
                if (nw > 0 && nh > 0 && refRect.width > 20 && refRect.height > 20) {
                    const sc = Math.min(refRect.width / nw, refRect.height / nh);
                    const cw = nw * sc;
                    const ch = nh * sc;
                    rect = {
                        left: (refRect.left + (refRect.width - cw) * 0.5) - vpRect.left,
                        top: (refRect.top + (refRect.height - ch) * 0.5) - vpRect.top,
                        width: cw,
                        height: ch
                    };
                }
            }
            if (rect && cutoutFrame.length) {
                const newW = Math.round(rect.width);
                const newH = Math.round(rect.height);
                if (newW > 20 && newH > 20) {
                    if (lastCutoutFrameW > 20 && lastCutoutFrameH > 20 && (Math.abs(newW - lastCutoutFrameW) > 1 || Math.abs(newH - lastCutoutFrameH) > 1)) {
                        const rx = newW / lastCutoutFrameW;
                        const ry = newH / lastCutoutFrameH;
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
                    'border-radius': (stageEl && stageEl.classList.contains('has-classic-frame')) ? '0px' : '18px'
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
            const stageEl = document.querySelector('.stage[data-stage="result"]');
            const frameEl = cutoutFrame[0];
            const vpEl = cutoutViewport[0];
            const fw = (frameEl && frameEl.clientWidth) || (vpEl && vpEl.clientWidth) || window.innerWidth;
            const fh = (frameEl && frameEl.clientHeight) || (vpEl && vpEl.clientHeight) || window.innerHeight;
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
        const transformBox = $('#stageTransformBox');
        const resizerBar = $('#stageBgResizerBar');
        const lblBgScaleVal = $('#lblBgScaleVal');
        const btnScaleMinus = $('#btnBgScaleMinus');
        const btnScalePlus = $('#btnBgScalePlus');
        const btnScaleFit = $('#btnBgScaleFit');
        const btnScaleReset = $('#btnBgScaleReset');

        // Cutout person transform controls
        const personTransformBox = $('#stagePersonTransformBox');
        const personResizerBar = $('#stagePersonResizerBar');
        const lblPersonScaleVal = $('#lblPersonScaleVal');
        const btnPersonScaleMinus = $('#btnPersonScaleMinus');
        const btnPersonScalePlus = $('#btnPersonScalePlus');
        const btnPersonReset = $('#btnPersonReset');

        let contourAnimationId = 0;

        $(document).off('.rembg');

        // Engine switcher (ensure disabled buttons like FeyNoBg cannot be clicked)
        $(document).off('click.rembgEngine', '.rembg-engine-btn').on('click.rembgEngine', '.rembg-engine-btn', function (e) {
            e.preventDefault();
            e.stopImmediatePropagation();
            if ($(this).is(':disabled') || $(this).hasClass('is-disabled') || isProcessingTemplate || cutoutState === 'extracting') {
                return;
            }
            const newEngine = $(this).attr('data-engine') || 'rmbg2';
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
            const currentMode = window.sessionPhotoboothMode || window.photoboothMode;
            const isWorkshop = Boolean(window.creativeWorkshop && window.creativeWorkshop.resultLayout) || currentMode === 'workshop';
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
            const checked = $(this).is(':checked');
            $('.js-relight-confirm-checkbox').prop('checked', checked);
        });

        // 2. Click template card -> Instant zero-lag frontend background switching (never block or run slow relighting here)
        $(document).off('click.rembgTemplate', '.rembg-template-card').on('click.rembgTemplate', '.rembg-template-card', function (e) {
            e.preventDefault();
            e.stopPropagation();
            const card = $(this);
            const tplPath = card.attr('data-path');
            const tplName = card.attr('data-name');
            applyTemplateComposite(tplPath, tplName, card);
        });

        // 3. Delete custom template handler
        $(document).off('click.rembgDelTemplate', '.rembg-template-del-btn').on('click.rembgDelTemplate', '.rembg-template-del-btn', function (e) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const btn = $(this);
            const card = btn.closest('.rembg-template-card');
            const tplPath = btn.attr('data-path') || card.attr('data-path');

            if (!tplPath || btn.prop('disabled')) return;

            const confirmed = window.confirm('确定要删除该自定义背景模板吗？删除后不可恢复。');
            if (!confirmed) return;

            btn.prop('disabled', true).addClass('is-loading');

            $.ajax({
                url: 'api/deleteTemplate.php',
                type: 'POST',
                data: { file: tplPath },
                dataType: 'json'
            }).done(function (res) {
                if (res && res.success) {
                    notifyRembg('success', '自定义模板已删除');

                    // If currently active template was deleted, fallback to transparent
                    if (currentTemplate === tplPath) {
                        const transparentCard = grid.find('.rembg-template-card[data-path="transparent"]');
                        applyTemplateComposite('transparent', '透明背景 (PNG)', transparentCard);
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
                    notifyRembg('error', (res && res.error) || '删除模板失败');
                    btn.prop('disabled', false).removeClass('is-loading');
                }
            }).fail(function (xhr, status, error) {
                const response = xhr && xhr.responseJSON;
                const msg = (response && (response.error || response.message)) || error || '删除模板请求失败';
                notifyRembg('error', msg);
                btn.prop('disabled', false).removeClass('is-loading');
            });
        });

        // Close drawer without discarding cutout viewport or triggering relight (relight runs on "确认合层")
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

            const resultPage = $('.stage[data-stage="result"]');
            baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || baseOriginalName);

            if (!baseOriginalName) {
                notifyRembg('error', '未检测到当前拍摄照片');
                return;
            }

            cutoutState = 'extracting';
            setMattingLoadingState(true, engine);
            cutoutPerson.addClass('is-switching');
            const requestId = ++cutoutRequestId;
            notifyRembg('info', '正在切换至 ' + (engine === 'rmbg2' ? 'RMBG-2.0' : 'BiRefNet') + ' 模型推理...');

            $.ajax({
                url: 'api/rembgProcess.php',
                type: 'POST',
                data: {
                    file: baseOriginalName,
                    template: 'transparent',
                    action: 'apply',
                    engine: engine || selectedEngine || 'rmbg2'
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
                    notifyRembg('error', (res && res.error) || '切换抠图引擎失败');
                    return;
                }

                cutoutPngUrl = '/data/images/' + res.file + '?v=' + Date.now();
                latestCompositeFile = res.file;
                isCutoutExtracted = true;

                const preloader = new Image();
                preloader.onload = function () {
                    if (requestId !== cutoutRequestId) return;
                    personImg.attr('src', cutoutPngUrl);
                    cutoutPerson.removeClass('is-switching').css('visibility', 'visible');
                    cutoutState = 'ready';
                    setMattingLoadingState(false);
                    notifyRembg('success', '已切换至 ' + (engine === 'rmbg2' ? 'RMBG-2.0' : 'BiRefNet') + ' 抠图引擎');

                    // If a background template (custom or preset) was already selected, auto-recomposite with the new cutout!
                    if (currentTemplate && currentTemplate !== 'transparent' && currentTemplate !== 'none') {
                        const activeCard = grid.find(`.rembg-template-card[data-path="${currentTemplate}"]`);
                        const tplName = (activeCard.length && activeCard.attr('data-name')) || selectedNameEl.text();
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
        function startMattingAndFlow(options) {
            finalizeRequestId++;
            isProcessingTemplate = false;
            activeMattingOptions = options || {};
            const resultPage = $('.stage[data-stage="result"]');

            const prevOriginal = baseOriginalName;
            if (!resultPage.attr('data-camera-img')) {
                const initialCandidate = resultPage.attr('data-original-img') || resultPage.attr('data-img') || '';
                resultPage.attr('data-camera-img', getCleanOriginalName(initialCandidate));
            }
            baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img'));

            const isNewPhoto = Boolean(prevOriginal && prevOriginal !== baseOriginalName);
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
                const syncRestoreLayout = function () {
                    if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
                        try { window.photoBooth.layoutEditLayers(); } catch (e) {}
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
                cutoutPerson.css({ 'visibility': 'visible', 'opacity': '1', 'z-index': '30' }).addClass('is-lifted');
                personTransformBox.show();
                personResizerBar.show();
                if (isCustomTemplateActive) {
                    transformBox.show();
                    resizerBar.show();
                }
                syncRestoreLayout();
                requestAnimationFrame(syncRestoreLayout);
                const pDom = personImg[0];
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
                personScale = 1.0;
                personOffsetX = 0;
                personOffsetY = 0;
            }
            isPersonActive = false;
            if (cutoutPerson[0]) {
                cutoutPerson[0].style.setProperty('transform', 'none', 'important');
            }
            cutoutBg.css({ 'background-image': 'none', 'background-color': 'transparent' });
            cutoutPerson.removeClass('is-lifted').css('visibility', 'hidden');
            layoutCutoutCanvasFrame();

            // Extract person mask via backend
            cutoutState = 'extracting';
            setMattingLoadingState(true, selectedEngine);
            const requestId = ++cutoutRequestId;
            let slowWarnTimer = setTimeout(function () {
                if (cutoutState === 'extracting') {
                    notifyRembg('info', 'AI 正在深度推理人像发丝与边缘，首次加载模型请稍候...');
                }
            }, 8000);

            $.ajax({
                url: 'api/rembgProcess.php',
                type: 'POST',
                data: {
                    file: baseOriginalName,
                    template: 'transparent',
                    action: 'apply',
                    engine: selectedEngine || 'rmbg2'
                },
                dataType: 'json',
                timeout: 160000
            }).done(function (res) {
                if (requestId !== cutoutRequestId) return;
                if (!res || !res.success || !res.file) {
                    cutoutState = 'error';
                    setMattingLoadingState(false);
                    notifyRembg('error', (res && res.error) || 'AI 抠图失败');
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
            const requestId = cutoutRequestId;
            setMattingLoadingState(false);
            const resultPage = $('.stage[data-stage="result"]');
            cutoutViewport.show();
            cutoutPerson.css({ 'visibility': 'visible', 'opacity': '0' });

            playContourAnimation(imgElem, contourCanvas, options, function () {
                if (requestId !== cutoutRequestId) return;
                // 1. Contour flow finished -> keep background white/blank until user chooses a background template
                const defaultBgUrl = options.autoBackground ? ('resources/img/templates/' + options.autoBackground + '.jpg') : 'transparent';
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
                }, 160);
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

            const canvas = canvasElement[0] || canvasElement;
            const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
            if (!ctx) {
                if (onComplete) onComplete();
                return;
            }

            const animationToken = ++contourAnimationId;
            function isCurrentAnimation() {
                return animationToken === contourAnimationId;
            }

            const stageResult = $('.stage--result');
            const cutoutViewport = $('#stageCutoutViewport');
            const cutoutFrameEl = $('#stageCutoutCanvasFrame');
            layoutCutoutCanvasFrame();
            const canvasContainer = cutoutFrameEl.length && cutoutViewport.is(':visible')
                ? cutoutFrameEl
                : (cutoutViewport.length && cutoutViewport.is(':visible') ? cutoutViewport : stageResult);

            let cWidth = canvasContainer.width() || window.innerWidth;
            let cHeight = canvasContainer.height() || window.innerHeight;
            let dpr = Math.min(window.devicePixelRatio || 1, 2.0);

            function updateCanvasSize() {
                cWidth = (canvasContainer[0] && canvasContainer[0].clientWidth) || canvasContainer.width() || window.innerWidth;
                cHeight = (canvasContainer[0] && canvasContainer[0].clientHeight) || canvasContainer.height() || window.innerHeight;
                dpr = Math.min(window.devicePixelRatio || 1, 2.0);
                if (canvas.width !== Math.round(cWidth * dpr) || canvas.height !== Math.round(cHeight * dpr)) {
                    canvas.width = Math.round(cWidth * dpr);
                    canvas.height = Math.round(cHeight * dpr);
                }
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            }
            updateCanvasSize();

            const natW = imgElement.naturalWidth || imgElement.width || cWidth;
            const natH = imgElement.naturalHeight || imgElement.height || cHeight;

            // Offscreen buffer with 2px empty margin so foreground touching frame edges still closes cleanly
            const offW = Math.min(natW, 480);
            const offH = Math.max(30, Math.round(offW * (natH / natW)));
            const pad = 2;
            const padW = offW + pad * 2;
            const padH = offH + pad * 2;

            const off = document.createElement('canvas');
            off.width = padW;
            off.height = padH;
            const offCtx = off.getContext('2d');
            offCtx.clearRect(0, 0, padW, padH);
            offCtx.drawImage(imgElement, pad, pad, offW, offH);

            let imgData;
            try {
                imgData = offCtx.getImageData(0, 0, padW, padH);
            } catch (e) {
                if (onComplete) onComplete();
                return;
            }

            const data = imgData.data;
            const totalPx = padW * padH;
            const fgRaw = new Uint8Array(totalPx);
            for (let y = pad; y < padH - pad; y++) {
                const rowOff = y * padW;
                for (let x = pad; x < padW - pad; x++) {
                    if (data[(rowOff + x) * 4 + 3] > 85) {
                        fgRaw[rowOff + x] = 1;
                    }
                }
            }

            // Isolate the primary 8-connected foreground subject so tiny floating islands never hijack the contour
            const visited = new Uint8Array(totalPx);
            const queue = new Int32Array(totalPx);
            let bestSeed = -1;
            let bestArea = 0;
            const dx8 = [0, 1, 1, 1, 0, -1, -1, -1];
            const dy8 = [-1, -1, 0, 1, 1, 1, 0, -1];

            for (let idx = 0; idx < totalPx; idx++) {
                if (fgRaw[idx] === 1 && visited[idx] === 0) {
                    let head = 0, tail = 0;
                    queue[tail++] = idx;
                    visited[idx] = 1;
                    while (head < tail) {
                        const cur = queue[head++];
                        const cx0 = cur % padW;
                        const cy0 = (cur - cx0) / padW;
                        for (let d = 0; d < 8; d++) {
                            const nx = cx0 + dx8[d];
                            const ny = cy0 + dy8[d];
                            if (nx >= 0 && nx < padW && ny >= 0 && ny < padH) {
                                const ni = ny * padW + nx;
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

            const mainMask = new Uint8Array(totalPx);
            {
                let head = 0, tail = 0;
                queue[tail++] = bestSeed;
                mainMask[bestSeed] = 1;
                while (head < tail) {
                    const cur = queue[head++];
                    const cx0 = cur % padW;
                    const cy0 = (cur - cx0) / padW;
                    for (let d = 0; d < 8; d++) {
                        const nx = cx0 + dx8[d];
                        const ny = cy0 + dy8[d];
                        if (nx >= 0 && nx < padW && ny >= 0 && ny < padH) {
                            const ni = ny * padW + nx;
                            if (fgRaw[ni] === 1 && mainMask[ni] === 0) {
                                mainMask[ni] = 1;
                                queue[tail++] = ni;
                            }
                        }
                    }
                }
            }

            const maskAt = (x, y) => {
                if (x < 0 || x >= padW || y < 0 || y >= padH) return 0;
                return mainMask[y * padW + x];
            };

            // Topmost-leftmost pixel of primary subject
            let start = null;
            for (let y = pad; y < padH - pad; y++) {
                for (let x = pad; x < padW - pad; x++) {
                    if (maskAt(x, y) === 1) {
                        start = { x: x, y: y };
                        break;
                    }
                }
                if (start) break;
            }

            if (!start) {
                if (onComplete) onComplete();
                return;
            }

            const dirs = [
                { x: 0, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 0 }, { x: 1, y: 1 },
                { x: 0, y: 1 }, { x: -1, y: 1 }, { x: -1, y: 0 }, { x: -1, y: -1 }
            ];

            const rawPts = [];
            let curr = { x: start.x, y: start.y };
            let checkDir = 6; // W is guaranteed background (0) at topmost-leftmost pixel

            for (let step = 0; step < 18000; step++) {
                const nx = Math.max(0, Math.min(1, (curr.x - pad) / offW));
                const ny = Math.max(0, Math.min(1, (curr.y - pad) / offH));
                rawPts.push({ nx: nx, ny: ny });

                let found = false;
                for (let i = 0; i < 8; i++) {
                    const dirIdx = (checkDir + i) % 8;
                    const testX = curr.x + dirs[dirIdx].x;
                    const testY = curr.y + dirs[dirIdx].y;
                    if (maskAt(testX, testY) === 1) {
                        curr = { x: testX, y: testY };
                        // Exact Moore-Neighbor 8-ring empty backtrack formula
                        checkDir = (dirIdx % 2 === 0) ? (dirIdx + 7) % 8 : (dirIdx + 6) % 8;
                        found = true;
                        break;
                    }
                }
                if (!found || (curr.x === start.x && curr.y === start.y && step > 10)) {
                    break;
                }
            }

            if (rawPts.length < 8) {
                if (onComplete) onComplete();
                return;
            }

            const resampled = [];
            let lastP = rawPts[0];
            resampled.push(lastP);
            const minNormSpacing = 1.0 / 260.0;
            const minNormSqDist = minNormSpacing * minNormSpacing;

            for (let i = 1; i < rawPts.length; i++) {
                const p = rawPts[i];
                const dnx = p.nx - lastP.nx;
                const dny = p.ny - lastP.ny;
                if (dnx * dnx + dny * dny >= minNormSqDist) {
                    resampled.push(p);
                    lastP = p;
                }
            }

            let smoothPts = resampled;
            const n = smoothPts.length;
            for (let pass = 0; pass < 3; pass++) {
                const nextPass = [];
                for (let i = 0; i < n; i++) {
                    const pPrev = smoothPts[(i - 1 + n) % n];
                    const pCurr = smoothPts[i];
                    const pNext = smoothPts[(i + 1) % n];
                    nextPass.push({
                        nx: 0.25 * pPrev.nx + 0.5 * pCurr.nx + 0.25 * pNext.nx,
                        ny: 0.25 * pPrev.ny + 0.5 * pCurr.ny + 0.25 * pNext.ny
                    });
                }
                smoothPts = nextPass;
            }

            const totalPts = smoothPts.length;

            // Compute exact photo image bounds strictly inside #stageCutoutCanvasFrame local coords
            // Matches .stage--result.has-classic-frame::after (100% 100% inside frame inner cutout) and unframed contain
            function getScreenRect() {
                const curW = (canvasContainer[0] && canvasContainer[0].clientWidth) || cWidth || window.innerWidth;
                const curH = (canvasContainer[0] && canvasContainer[0].clientHeight) || cHeight || window.innerHeight;
                const stageEl = document.querySelector('.stage[data-stage="result"]');
                if (stageEl && stageEl.classList.contains('has-classic-frame')) {
                    return { x: 0, y: 0, w: curW, h: curH };
                }
                const sRatio = curW / Math.max(1, curH);
                const iRatio = natW / Math.max(1, natH);
                let rW, rH, rX, rY;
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
                return { x: rX, y: rY, w: rW, h: rH };
            }

            function renderSplinePath(context, points, count, screenRect) {
                if (count < 2) return;
                context.beginPath();
                const toScreen = function (p) {
                    return {
                        x: screenRect.x + p.nx * screenRect.w,
                        y: screenRect.y + p.ny * screenRect.h
                    };
                };
                const p0 = toScreen(points[0]);
                const p1 = toScreen(points[1]);
                context.moveTo((p0.x + p1.x) / 2, (p0.y + p1.y) / 2);

                for (let i = 1; i < count; i++) {
                    const pCurr = toScreen(points[i]);
                    const nextIndex = (i + 1 < count) ? (i + 1) : (count === points.length ? 0 : i);
                    const pNext = toScreen(points[nextIndex]);
                    const midX = (pCurr.x + pNext.x) / 2;
                    const midY = (pCurr.y + pNext.y) / 2;
                    context.quadraticCurveTo(pCurr.x, pCurr.y, midX, midY);
                }
                if (count < points.length) {
                    const last = toScreen(points[count - 1]);
                    context.lineTo(last.x, last.y);
                } else {
                    context.closePath();
                }
            }

            // 快速流畅 60FPS 动画时间分配（总计 900ms，轻快响应）
            const duration1 = 380; // 阶段1: 激光流光轻快穿梭分割线 (~23帧)
            const duration2 = 320; // 阶段2: 原背景自然淡出，人像跃迁就绪 (~19帧)
            const duration3 = 200; // 阶段3: 背景平滑淡入呈现 (~12帧)
            const totalDuration = duration1 + duration2 + duration3; // 总计 900ms 极速响应

            const resultImg = $('.stage--result .stage-image, #result--img');
            const cutoutBg = $('#stageCutoutBg');
            const defaultBgUrl = options.autoBackground ? ('resources/img/templates/' + options.autoBackground + '.jpg') : '';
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

            let startAnimTime = null;

            function step(timestamp) {
                if (!isCurrentAnimation()) return;
                if (!startAnimTime) startAnimTime = timestamp;
                const elapsed = timestamp - startAnimTime;

                updateCanvasSize();
                const screenRect = getScreenRect();
                ctx.clearRect(0, 0, cWidth, cHeight);

                if (elapsed <= duration1) {
                    // ================= 阶段 1：高亮流光线条沿分割线闭合流动穿梭 =================
                    const p1 = Math.min(elapsed / duration1, 1.0);
                    const currentCount = Math.floor(p1 * totalPts);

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
                        const tipNorm = smoothPts[Math.min(currentCount, totalPts - 1)];
                        const tipX = screenRect.x + tipNorm.nx * screenRect.w;
                        const tipY = screenRect.y + tipNorm.ny * screenRect.h;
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
                    const p2 = Math.min((elapsed - duration1) / duration2, 1.0);

                    // 1. 原拍摄背景透明度从 1.0 自然淡出至 0
                    resultImg.css('opacity', (1.0 - p2).toFixed(3));

                    // 2. 抠出的人像层升起并浮现至最高层，带有微小的立体跃迁感
                    const personScale = (1.0 + 0.025 * (1.0 - p2)).toFixed(3);
                    cutoutPerson.css({
                        'visibility': 'visible',
                        'opacity': p2.toFixed(3),
                        'z-index': '30',
                        'transform': 'scale(' + personScale + ')'
                    });

                    // 3. 分割线流光向外轻微扩散并自然淡化
                    const lineAlpha = (1.0 - p2) * 0.95;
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
                    const p3 = Math.min((elapsed - duration1 - duration2) / duration3, 1.0);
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
                try { compositeRequest.abort(); } catch (e) {}
                compositeRequest = null;
            }

            const path = tplPath || 'transparent';
            compositeRequestId++;
            compositeDirty = false;
            isProcessingTemplate = false;
            if (window.photoBooth) window.photoBooth.invalidateComposite();
            currentTemplate = path;

            if (!baseOriginalName) {
                const resultPage = $('.stage[data-stage="result"]');
                baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || '');
            } else {
                baseOriginalName = getCleanOriginalName(baseOriginalName);
            }

            const targetCard = (cardElement && cardElement.length)
                ? cardElement
                : grid.find(`.rembg-template-card[data-path="${path}"]`);

            // Highlight selected card cleanly without any spinning lock
            grid.find('.rembg-template-card').removeClass('active is-loading is-locked');
            if (targetCard && targetCard.length) {
                targetCard.addClass('active');
            }

            selectedNameEl.text(tplName || '透明背景 (PNG)').show();

            // Detect if this is a custom uploaded template
            isCustomTemplateActive = (
                path.indexOf('custom_') !== -1 ||
                (tplName && tplName.indexOf('自定义') !== -1) ||
                path.indexOf('/data/templates/') !== -1
            );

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
            isBackendCompositeReady = false;
            backendCompositeSrc = '';
            backendCompositeTransformKey = '';
            loadActiveBackgroundImage(path);
            if (path === 'transparent' || path === 'none') {
                cutoutBg.css({ 'background-image': 'none', 'background-color': 'transparent' });
                if (cutoutBg[0]) {
                    cutoutBg[0].style.setProperty('background-image', 'none', 'important');
                    cutoutBg[0].style.setProperty('background-color', 'transparent', 'important');
                }
            } else {
                const escapedPath = String(path).replace(/\\/g, '/').replace(/"/g, '\\"');
                const bgUrl = escapedPath.startsWith('http') || escapedPath.startsWith('/')
                    ? escapedPath
                    : '/' + escapedPath;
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
            const box = (cutoutFrame.length && cutoutFrame.width() > 20) ? cutoutFrame : cutoutViewport;
            const vpW = box.width() || window.innerWidth;
            return vpW > 0 ? (customOffsetX / vpW) : 0;
        }

        function getNormalizedOffsetY() {
            const box = (cutoutFrame.length && cutoutFrame.height() > 20) ? cutoutFrame : cutoutViewport;
            const vpH = box.height() || window.innerHeight;
            return vpH > 0 ? (customOffsetY / vpH) : 0;
        }

        function setCustomScale(val) {
            customScale = Math.max(0.3, Math.min(3.5, parseFloat(val.toFixed(2))));
            updateTransformView();
            scheduleRecomposite();
        }

        function updateTransformView() {
            // Apply scale & translation to background layer in canvas frame
            cutoutBg.css({
                'transform': `translate(${customOffsetX}px, ${customOffsetY}px) scale(${customScale})`,
                'transform-origin': 'center center'
            });

            const box = (cutoutFrame.length && cutoutFrame.width() > 20) ? cutoutFrame : cutoutViewport;
            const vpW = box.width() || window.innerWidth;
            const vpH = box.height() || window.innerHeight;
            const boxW = Math.min(vpW, vpH * 1.5) * 0.8 * customScale;
            const boxH = (boxW * (vpH / vpW));

            transformBox.css({
                width: boxW + 'px',
                height: boxH + 'px',
                left: Math.round(cutoutFrameOriginLeft + vpW / 2 + customOffsetX - boxW / 2) + 'px',
                top: Math.round(cutoutFrameOriginTop + vpH / 2 + customOffsetY - boxH / 2) + 'px'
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
            let isDraggingMove = false;
            let isDraggingHandle = false;
            let dragStartX = 0;
            let dragStartY = 0;
            let initOffsetX = 0;
            let initOffsetY = 0;
            let initScale = 1.0;
            let initDist = 0;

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

                const rect = transformBox[0].getBoundingClientRect();
                const centerX = rect.left + rect.width / 2;
                const centerY = rect.top + rect.height / 2;
                initDist = Math.hypot(e.clientX - centerX, e.clientY - centerY) || 1;
                this.setPointerCapture(e.pointerId);
                e.preventDefault();
            });

            $(document).on('pointermove.rembgTransform', function (e) {
                if (isDraggingMove) {
                    const dx = e.clientX - dragStartX;
                    const dy = e.clientY - dragStartY;
                    customOffsetX = initOffsetX + dx;
                    customOffsetY = initOffsetY + dy;
                    updateTransformView();
                } else if (isDraggingHandle) {
                    const rect = transformBox[0].getBoundingClientRect();
                    const centerX = rect.left + rect.width / 2;
                    const centerY = rect.top + rect.height / 2;
                    const currDist = Math.hypot(e.clientX - centerX, e.clientY - centerY);
                    const ratio = currDist / initDist;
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
            const box = (cutoutFrame.length && cutoutFrame.width() > 20) ? cutoutFrame : cutoutViewport;
            const vpW = box.width() || window.innerWidth;
            return vpW > 0 ? (personOffsetX / vpW) : 0;
        }

        function getNormalizedPersonOffsetY() {
            const box = (cutoutFrame.length && cutoutFrame.height() > 20) ? cutoutFrame : cutoutViewport;
            const vpH = box.height() || window.innerHeight;
            return vpH > 0 ? (personOffsetY / vpH) : 0;
        }

        function setPersonScale(val) {
            personScale = Math.max(0.25, Math.min(3.5, parseFloat(val.toFixed(2))));
            updatePersonTransformView();
            schedulePersonRecomposite();
        }

        function updatePersonTransformView() {
            if (cutoutPerson[0]) {
                cutoutPerson[0].style.setProperty(
                    'transform',
                    `translate(${personOffsetX}px, ${personOffsetY}px) scale(${personScale})`,
                    'important'
                );
                cutoutPerson[0].style.setProperty('transform-origin', 'center center', 'important');
            }

            const box = (cutoutFrame.length && cutoutFrame.width() > 20) ? cutoutFrame : cutoutViewport;
            const vpW = box.width() || window.innerWidth;
            const vpH = box.height() || window.innerHeight;
            const img = personImg[0];
            const natW = (img && img.naturalWidth) || vpW;
            const natH = (img && img.naturalHeight) || vpH;
            const imgRatio = natW / natH;
            const vpRatio = vpW / vpH;

            let baseW, baseH;
            if (imgRatio > vpRatio) {
                baseW = vpW;
                baseH = vpW / imgRatio;
            } else {
                baseH = vpH;
                baseW = vpH * imgRatio;
            }

            const boxW = baseW * personScale;
            const boxH = baseH * personScale;
            const centerX = cutoutFrameOriginLeft + vpW / 2 + personOffsetX;
            const centerY = cutoutFrameOriginTop + vpH / 2 + personOffsetY;

            personTransformBox.css({
                width: Math.round(boxW) + 'px',
                height: Math.round(boxH) + 'px',
                left: Math.round(centerX - boxW / 2) + 'px',
                top: Math.round(centerY - boxH / 2) + 'px'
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
            let isDraggingMove = false;
            let isDraggingHandle = false;
            let dragStartX = 0;
            let dragStartY = 0;
            let initOffsetX = 0;
            let initOffsetY = 0;
            let initScale = 1.0;
            let initDist = 0;
            let activePinchDist = 0;
            let activePinchScale = 1.0;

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
                    try { this.setPointerCapture(e.pointerId); } catch (err) {}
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

                const rect = personTransformBox[0].getBoundingClientRect();
                const centerX = rect.left + rect.width / 2;
                const centerY = rect.top + rect.height / 2;
                initDist = Math.hypot(e.clientX - centerX, e.clientY - centerY) || 1;
                cutoutPerson.addClass('is-dragging');
                personTransformBox.addClass('is-active');
                if (this.setPointerCapture) {
                    try { this.setPointerCapture(e.pointerId); } catch (err) {}
                }
                e.preventDefault();
            });

            // Mouse wheel zoom directly over cutout viewport / transform box
            cutoutViewport.on('wheel.personGestures', function (e) {
                if (!personTransformBox.is(':visible') && !isPersonActive) return;
                const ev = e.originalEvent || e;
                const dy = ev.deltaY || 0;
                if (!dy) return;
                e.preventDefault();
                e.stopPropagation();
                const factor = dy < 0 ? 1.06 : 0.94;
                setPersonScale(personScale * factor);
            });

            // Two-finger touch pinch zoom
            cutoutViewport.on('touchstart.personGestures', function (e) {
                const touches = e.originalEvent && e.originalEvent.touches;
                if (touches && touches.length === 2 && personTransformBox.is(':visible')) {
                    isDraggingMove = false;
                    isDraggingHandle = false;
                    isActiveDragGesture = true;
                    activePinchDist = Math.hypot(
                        touches[0].clientX - touches[1].clientX,
                        touches[0].clientY - touches[1].clientY
                    ) || 1;
                    activePinchScale = personScale;
                }
            }).on('touchmove.personGestures', function (e) {
                const touches = e.originalEvent && e.originalEvent.touches;
                if (touches && touches.length === 2 && activePinchDist > 0 && personTransformBox.is(':visible')) {
                    e.preventDefault();
                    const curDist = Math.hypot(
                        touches[0].clientX - touches[1].clientX,
                        touches[0].clientY - touches[1].clientY
                    );
                    personScale = Math.max(0.25, Math.min(3.5, parseFloat((activePinchScale * (curDist / activePinchDist)).toFixed(2))));
                    updatePersonTransformView();
                }
            }).on('touchend.personGestures touchcancel.personGestures', function (e) {
                const touches = e.originalEvent && e.originalEvent.touches;
                if (activePinchDist > 0 && (!touches || touches.length < 2)) {
                    activePinchDist = 0;
                    isActiveDragGesture = false;
                    renderUnifiedCutoutCanvas();
                    schedulePersonRecomposite();
                }
            });

            $(document).off('pointermove.rembgPersonTransform').on('pointermove.rembgPersonTransform', function (e) {
                if (isDraggingMove) {
                    const dx = e.clientX - dragStartX;
                    const dy = e.clientY - dragStartY;
                    personOffsetX = initOffsetX + dx;
                    personOffsetY = initOffsetY + dy;
                    updatePersonTransformView();
                } else if (isDraggingHandle) {
                    const rect = personTransformBox[0].getBoundingClientRect();
                    const centerX = rect.left + rect.width / 2;
                    const centerY = rect.top + rect.height / 2;
                    const currDist = Math.hypot(e.clientX - centerX, e.clientY - centerY);
                    const ratio = currDist / initDist;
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
                const isSelected = (tpl.path === currentTemplate);
                const isCustom = (tpl.type === 'custom' || (tpl.path && tpl.path.indexOf('custom_') !== -1));

                const delBtnHtml = isCustom ? `
                    <button type="button" class="rembg-template-del-btn" data-path="${tpl.path}" title="删除此背景模板">
                        <i class="fa fa-trash-can"></i>
                    </button>
                ` : '';

                const item = $(`
                    <div class="rembg-template-card ${isSelected ? 'active' : ''}" data-path="${tpl.path}" data-name="${tpl.name}" data-type="${tpl.type || 'builtin'}">
                        <div class="rembg-thumb-wrap">
                            <img src="${tpl.thumbnail}" alt="${tpl.name}" loading="lazy" />
                            <div class="rembg-badge"><i class="fa fa-check"></i></div>
                            ${delBtnHtml}
                        </div>
                        <div class="rembg-template-name">${tpl.name}</div>
                    </div>
                `);

                grid.append(item);
            });
        }

        function uploadCustomTemplate(file) {
            const requestId = cutoutRequestId;
            const formData = new FormData();
            formData.append('template', file);

            const uploadBtn = $('#lblUploadTemplate');
            const originalText = uploadBtn.find('span').text();
            uploadBtn.find('span').text('上传中...');

            $.ajax({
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
                    const newCard = $(`
                        <div class="rembg-template-card active" data-path="${res.path}" data-name="自定义: ${res.name}" data-type="custom">
                            <div class="rembg-thumb-wrap">
                                <img src="${res.path}" alt="${res.name}" />
                                <div class="rembg-badge"><i class="fa fa-check"></i></div>
                                <button type="button" class="rembg-template-del-btn" data-path="${res.path}" title="删除此背景模板">
                                    <i class="fa fa-trash-can"></i>
                                </button>
                            </div>
                            <div class="rembg-template-name">自定义: ${res.name}</div>
                        </div>
                    `);
                    grid.prepend(newCard);
                    applyTemplateComposite(res.path, '自定义: ' + res.name, newCard);
                } else {
                    notifyRembg('error', res.error || '上传模板失败');
                }
            }).fail(function () {
                uploadBtn.find('span').text(originalText);
                uploadInput.val('');
                if (requestId !== cutoutRequestId) return;
                notifyRembg('error', '上传背景模板失败');
            });
        }

        function completeRembgAndApplyToStage(opts) {
            opts = opts || {};
            if (cutoutState === 'extracting' || cutoutState === 'animating') {
                notifyRembg('info', '正在准备人物前景，请稍候');
                return;
            }
            const curStageEl = $('.stage[data-stage="result"]');
            pendingPreMergeSnapshot = {
                prevImg: curStageEl.attr('data-img') || baseOriginalName || '',
                prevOriginalImg: curStageEl.attr('data-original-img') || baseOriginalName || '',
                prevMattedComposite: curStageEl.attr('data-matted-composite') || '',
                prevFilter: window.currentActiveFilter || 'plain',
                template: currentTemplate || '',
                isCustomTemplateActive: isCustomTemplateActive,
                customScale: customScale,
                customOffsetX: customOffsetX,
                customOffsetY: customOffsetY,
                personScale: personScale,
                personOffsetX: personOffsetX,
                personOffsetY: personOffsetY
            };
            if (recompositeTimer) {
                clearTimeout(recompositeTimer);
                recompositeTimer = null;
            }
            if (personRecompositeTimer) {
                clearTimeout(personRecompositeTimer);
                personRecompositeTimer = null;
            }
            compositeDirty = false;

            // Capture exact normalized transforms BEFORE closing the right-side background drawer
            const snapOffsetX = isCustomTemplateActive ? getNormalizedOffsetX() : 0.0;
            const snapOffsetY = isCustomTemplateActive ? getNormalizedOffsetY() : 0.0;
            const snapPersonOffsetX = getNormalizedPersonOffsetX();
            const snapPersonOffsetY = getNormalizedPersonOffsetY();

            // Immediately hide right-side "更换背景模板" drawer and transform controls on confirm
            modal.removeClass('active sidenav--open').hide().attr('aria-hidden', 'true');
            $('#btnClassicCustomBg, .rembgbtn').removeClass('active is-drawer-open').attr('aria-expanded', 'false');
            $('.stage--result, body').removeClass('has-result-drawer-open');
            transformBox.hide();
            resizerBar.hide();
            personTransformBox.hide();
            personResizerBar.hide();
            if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
                window.photoBooth.layoutEditLayers();
            }

            const tpl = currentTemplate || 'transparent';
            if (!tpl || tpl === 'transparent' || tpl === 'none') {
                const needsPersonTransform = (Math.abs(personScale - 1.0) > 0.01 || Math.abs(personOffsetX) > 1 || Math.abs(personOffsetY) > 1);
                if (!needsPersonTransform && latestCompositeFile) {
                    finalizeRequested = false;
                    finalizeStageReplacement();
                    return;
                }
                if (!baseOriginalName) {
                    const resultPage = $('.stage[data-stage="result"]');
                    baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || '');
                } else {
                    baseOriginalName = getCleanOriginalName(baseOriginalName);
                }
                const myFinalizeId = ++finalizeRequestId;
                isProcessingTemplate = true;
                photoboothTools.ajaxWithCsrf({
                    url: 'api/rembgProcess.php',
                    type: 'POST',
                    data: {
                        file: baseOriginalName,
                        template: 'transparent',
                        action: 'apply',
                        engine: selectedEngine || 'birefnet',
                        person_scale: personScale,
                        person_offset_x: snapPersonOffsetX,
                        person_offset_y: snapPersonOffsetY
                    },
                    dataType: 'json',
                    timeout: 90000
                }).done(function (res) {
                    if (myFinalizeId !== finalizeRequestId) return;
                    isProcessingTemplate = false;
                    if (res && res.success && res.file) {
                        latestCompositeFile = res.file;
                    }
                    finalizeStageReplacement();
                }).fail(function () {
                    if (myFinalizeId !== finalizeRequestId) return;
                    isProcessingTemplate = false;
                    finalizeStageReplacement();
                });
                return;
            }

            if (compositeRequest && typeof compositeRequest.abort === 'function') {
                try { compositeRequest.abort(); } catch (e) {}
                compositeRequest = null;
            }

            if (!baseOriginalName) {
                const resultPage = $('.stage[data-stage="result"]');
                baseOriginalName = getCleanOriginalName(resultPage.attr('data-camera-img') || resultPage.attr('data-original-img') || resultPage.attr('data-img') || '');
            } else {
                baseOriginalName = getCleanOriginalName(baseOriginalName);
            }

            const shouldRelight = !opts.skipRelight && !isRelightDisabledByPolicy() && $('.js-relight-confirm-checkbox:checked').length > 0;
            const domRelightVal = $('#settingRelightModel').length ? String($('#settingRelightModel').val() || '') : '';
            const cfgRelightVal = (window.config && window.config.rembg && window.config.rembg.relight_model) ? String(window.config.rembg.relight_model) : '';
            const activeRelightModel = cfgRelightVal || domRelightVal;
            const relightExpectedMs = (!activeRelightModel || activeRelightModel === 'dpr_lightweight')
                ? 3200
                : (activeRelightModel === 'lbm_relighting' ? 45000 : 12000);
            const myFinalizeId = ++finalizeRequestId;
            isProcessingTemplate = true;
            if (shouldRelight) {
                setMattingLoadingState(true, selectedEngine, {
                    isRelight: true,
                    relightModel: activeRelightModel || 'dpr_lightweight',
                    startPct: 8,
                    maxPct: 98,
                    expectedMs: relightExpectedMs,
                    customHint: '正在识别背景光源色彩与方向，进行人物光影重建…'
                });
            }
            const relightPostData = {
                file: baseOriginalName,
                template: tpl,
                action: 'apply',
                engine: selectedEngine || 'birefnet',
                relight: shouldRelight ? '1' : '0',
                relight_model: activeRelightModel,
                scale: isCustomTemplateActive ? customScale : 1.0,
                offset_x: snapOffsetX,
                offset_y: snapOffsetY,
                person_scale: personScale,
                person_offset_x: snapPersonOffsetX,
                person_offset_y: snapPersonOffsetY
            };

            if (activeRelightRequest && typeof activeRelightRequest.abort === 'function') {
                try { activeRelightRequest.abort(); } catch (e) {}
            }
            activeRelightRequest = photoboothTools.ajaxWithCsrf({
                url: 'api/rembgProcess.php',
                type: 'POST',
                data: relightPostData,
                dataType: 'json',
                timeout: 270000
            }).done(function (res) {
                if (myFinalizeId !== finalizeRequestId) return;
                activeRelightRequest = null;
                if (res && res.success && res.file) {
                    if (res.relight) {
                        window.__lastRelightMeta = res.relight;
                    }
                    latestCompositeFile = res.file;
                    isProcessingTemplate = false;
                    setMattingLoadingState(false);
                    finalizeStageReplacement();
                } else {
                    isProcessingTemplate = false;
                    setMattingLoadingState(false);
                    if (latestCompositeFile) {
                        finalizeStageReplacement();
                    } else {
                        pendingPreMergeSnapshot = null;
                        notifyRembg('error', (res && res.error) ? res.error : '人物光影重建失败，请重试');
                    }
                }
            }).fail(function (xhr, status) {
                if (myFinalizeId !== finalizeRequestId) return;
                activeRelightRequest = null;
                isProcessingTemplate = false;
                setMattingLoadingState(false);
                if (status === 'abort') return;
                if (latestCompositeFile) {
                    finalizeStageReplacement();
                } else {
                    pendingPreMergeSnapshot = null;
                    notifyRembg('error', '人物光影重建超时，请重试');
                }
            });
        }

        function cancelRelightAndReturnToLayer() {
            finalizeRequestId++;
            if (activeRelightRequest && typeof activeRelightRequest.abort === 'function') {
                try { activeRelightRequest.abort(); } catch (e) {}
            }
            activeRelightRequest = null;
            pendingPreMergeSnapshot = null;
            isProcessingTemplate = false;
            setMattingLoadingState(false);

            const resultPage = $('.stage[data-stage="result"]');
            cutoutViewport.show();
            resultPage.addClass('cutout-mode-active has-result-drawer-open');
            $('body').addClass('has-result-drawer-open');
            modal.addClass('active sidenav--open').show().attr('aria-hidden', 'false');
            $('#btnClassicCustomBg, .rembgbtn').addClass('active is-drawer-open').attr('aria-expanded', 'true');
            cutoutPerson.css({ 'visibility': 'visible', 'opacity': '1', 'z-index': '30' }).addClass('is-lifted');
            personTransformBox.show();
            personResizerBar.show();
            if (isCustomTemplateActive) {
                transformBox.show();
                resizerBar.show();
            }
            syncRelightCheckboxPolicy();
            syncUndoMergeButton();

            const syncCancelRestore = function () {
                if (window.photoBooth && typeof window.photoBooth.layoutEditLayers === 'function') {
                    try { window.photoBooth.layoutEditLayers(); } catch (e) {}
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

        function undoLastRembgMerge() {
            const snap = mergeUndoStack.pop();
            if (!snap || !snap.prevImg) {
                syncUndoMergeButton();
                return;
            }
            const resultPage = $('.stage[data-stage="result"]');
            const restoreFile = snap.prevImg;
            const restoreUrl = '/data/images/' + restoreFile + '?v=' + Date.now();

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
            personScale = snap.personScale || 1.0;
            personOffsetX = snap.personOffsetX || 0;
            personOffsetY = snap.personOffsetY || 0;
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
                window.photoEditState.background = snap.prevMattedComposite ? (snap.template || '') : '';
                window.photoEditState.begin('undo-background-merge');
            }
            if (window.photoBooth) {
                window.photoBooth.applyEditFilter(snap.prevFilter || 'plain', true);
                window.photoBooth.setBaseImage(restoreFile);
            }
            const qrImg = document.querySelector('#resultQR img.stage-code__image');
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
            const resultPage = $('.stage[data-stage="result"]');
            const finalFile = latestCompositeFile;

            if (!finalFile) {
                pendingPreMergeSnapshot = null;
                notifyRembg('error', '当前背景尚未成功合成，请重新选择背景后再完成');
                return;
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
            const finalUrl = '/data/images/' + finalFile + '?v=' + Date.now();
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

            // Reset active filter card back to "原图" (plain)
            $('#filternav .filter-card, #filternav .sidenav-list-item, .filter-card, .sidenav-list-item').removeClass('filter-card--active sidenav-list-item--active focused');
            $(`#filternav .filter-card[data-filter="plain"], #filternav .sidenav-list-item[data-filter="plain"]`).addClass('filter-card--active sidenav-list-item--active');

            if (window.photoBooth) {
                window.photoBooth.applyEditFilter('plain', true);
                window.photoBooth.setBaseImage(finalFile);
            }

            // 3. Update QR code on stage if visible
            const qrImg = document.querySelector('#resultQR img.stage-code__image');
            if (qrImg && window.environment && window.environment.publicFolders) {
                qrImg.src = window.environment.publicFolders.api + '/qrcode.php?filename=' + finalFile;
            }

            const filterThumbUrl = 'resources/img/filter_model_thumb.jpg';
            $('.filter-preview-img').each(function () {
                $(this).attr('src', filterThumbUrl);
            });

            if (window.photoBooth && typeof window.photoBooth.resetTimeOut === 'function') {
                window.photoBooth.resetTimeOut();
            }

            syncUndoMergeButton();
            notifyRembg('success', '已替换为主界面成片，您可继续选择滤镜或点击「撤销合层」回退');
        }

        /* Comprehensive cleanup and state reset when user takes a new picture */
        function cleanupRembg() {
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
                const contourContext = contourCanvas[0].getContext('2d');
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
            const resultPage = $('.stage[data-stage="result"]');
            resultPage.removeClass('cutout-mode-active has-result-drawer-open');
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
            const resultPage = $('.stage[data-stage="result"]');
            const origCapture = resultPage.attr('data-camera-img') || baseOriginalName;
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
                const contourContext = contourCanvas[0].getContext('2d');
                if (contourContext) {
                    contourContext.clearRect(0, 0, contourCanvas[0].width, contourCanvas[0].height);
                }
            }

            cutoutViewport.hide();
            transformBox.hide();
            resizerBar.hide();
            personTransformBox.hide();
            personResizerBar.hide();

            resultPage.removeClass('cutout-mode-active has-result-drawer-open');
            $('body').removeClass('has-result-drawer-open');
            $('.stage--result .stage-image, #result--img').stop(true, true).show().css('opacity', '');
            const origUrl = '/data/images/' + origCapture + '?v=' + Date.now();

            resultPage.attr('data-img', origCapture);
            resultPage.attr('data-original-img', origCapture);
            resultPage.removeAttr('data-matted-composite');
            resultPage.css('--stage-background-image', `url("${origUrl}")`);
            resultPage.css('--stage-result-filter', 'none');
            $('#stageCutoutPerson').css('filter', 'none');

            $('#filternav .filter-card, #filternav .sidenav-list-item, .filter-card, .sidenav-list-item').removeClass('filter-card--active sidenav-list-item--active focused');
            $(`#filternav .filter-card[data-filter="plain"], #filternav .sidenav-list-item[data-filter="plain"]`).addClass('filter-card--active sidenav-list-item--active');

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

            const filterThumbUrl = 'resources/img/filter_model_thumb.jpg';
            $('.filter-preview-img').each(function () {
                $(this).attr('src', filterThumbUrl);
            });

            const qrImg = document.querySelector('#resultQR img.stage-code__image');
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
        window.isCutoutViewportActive = function () {
            return $('#stageCutoutViewport').is(':visible') || $('#stagePersonTransformBox').is(':visible');
        };
    }

    $(document).ready(function () {
        initRembg();
    });
})(jQuery);
