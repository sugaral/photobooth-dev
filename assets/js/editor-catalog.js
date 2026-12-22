/* Curated aesthetic atmospheric filter catalog & unified archival light-matte frames. */
(function (root) {
    'use strict';

    const sample = 'resources/img/filter_model_thumb.jpg';

    // Each curated filter operates in strict sRGB color space so CSS url(#pb-flt-...)
    // and Canvas 2D ImageData pixel export produce identical atmospheric grading.
    // matrix: 20 floats (4x5 RGBA)
    // gamma: optional { r:[amp,exp,off], g:[amp,exp,off], b:[amp,exp,off] } matching SVG feFunc
    const specs = [
        {
            id: 'plain',
            name: '原图',
            category: '基础',
            css: 'none',
            matrix: null,
            gamma: null
        },
        // ================= 1. 胶片质感 (Film Emulation) =================
        {
            id: 'fuji_cc',
            name: '富士 CC 胶片',
            category: '胶片',
            // Classic Chrome: muted foliage greens, cool slate shadows, creamy warm highlights
            matrix: [
                1.02, 0.04, -0.02, 0, -0.015,
                0.02, 0.96, 0.03, 0, -0.010,
                -0.01, 0.04, 0.99, 0, 0.012,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.04, 0.94, 0.01], g: [1.03, 0.95, 0.01], b: [1.00, 0.97, 0.02] }
        },
        {
            id: 'portra_400',
            name: '柯达 Portra',
            category: '胶片',
            // Luminous warm peach skin, open shadows, fine pastel contrast
            matrix: [
                1.03, 0.05, -0.02, 0, 0.018,
                0.01, 0.99, 0.01, 0, 0.012,
                -0.02, 0.02, 0.94, 0, 0.016,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.00, 0.90, 0.015], g: [0.99, 0.92, 0.012], b: [0.96, 0.94, 0.02] }
        },
        {
            id: 'nc_classic',
            name: '富士 NC 负片',
            category: '胶片',
            // Classic Neg: punchy micro-contrast, slightly teal deep shadows, warm reds
            matrix: [
                1.07, -0.02, -0.01, 0, -0.025,
                0.01, 0.98, 0.03, 0, -0.018,
                -0.03, 0.06, 0.95, 0, 0.008,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.08, 1.03, -0.01], g: [1.06, 1.02, -0.005], b: [1.02, 1.00, 0.015] }
        },
        {
            id: 'cinestill_800',
            name: '夜景 800T',
            category: '胶片',
            // CineStill 800T: cool tungsten cyan shadows, radiant amber/warm highlights
            matrix: [
                1.04, -0.03, 0.00, 0, -0.012,
                0.00, 1.00, 0.05, 0, 0.005,
                0.01, 0.04, 1.08, 0, 0.022,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.06, 0.95, 0.0], g: [1.03, 0.96, 0.01], b: [1.00, 0.92, 0.03] }
        },
        {
            id: 'kodak_gold',
            name: '柯达 Gold',
            category: '胶片',
            // Warm golden afternoon sunlight glow
            matrix: [
                1.08, 0.04, -0.04, 0, 0.015,
                0.02, 1.01, -0.02, 0, 0.006,
                -0.05, 0.02, 0.88, 0, 0.012,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.04, 0.93, 0.01], g: [1.02, 0.95, 0.008], b: [0.95, 0.97, 0.015] }
        },
        {
            id: 'agfa_vista',
            name: '爱克发 Vista',
            category: '胶片',
            // Crisp reddish-cherry warmth with clean neutral highlights
            matrix: [
                1.06, 0.03, -0.02, 0, -0.006,
                -0.01, 0.99, 0.02, 0, -0.004,
                0.00, 0.03, 0.96, 0, 0.010,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.05, 0.96, 0.01], g: [1.03, 0.97, 0.006], b: [1.02, 0.96, 0.01] }
        },

        // ================= 2. 清透人像 (Portrait Glow) =================
        {
            id: 'porcelain',
            name: '清透冷白皮',
            category: '人像',
            // Clean fair skin luminosity, tames yellow cast, bright airy finish
            matrix: [
                0.99, 0.02, 0.03, 0, 0.024,
                -0.01, 1.00, 0.03, 0, 0.022,
                0.01, 0.04, 1.06, 0, 0.032,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.01, 0.89, 0.01], g: [1.01, 0.90, 0.01], b: [1.02, 0.88, 0.015] }
        },
        {
            id: 'peach_cream',
            name: '蜜桃奶油',
            category: '人像',
            // Soft rosy peach skin with silky shadow rolloff
            matrix: [
                1.04, 0.04, 0.00, 0, 0.028,
                -0.01, 0.97, 0.02, 0, 0.015,
                0.01, 0.01, 0.95, 0, 0.020,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.00, 0.88, 0.018], g: [0.99, 0.91, 0.014], b: [0.98, 0.92, 0.018] }
        },
        {
            id: 'seoul_glass',
            name: '首尔通透',
            category: '人像',
            // High-clarity clean editorial Korean studio grade
            matrix: [
                0.98, 0.02, 0.02, 0, 0.014,
                0.00, 1.01, 0.02, 0, 0.016,
                0.02, 0.02, 1.04, 0, 0.024,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.03, 0.92, 0.008], g: [1.03, 0.92, 0.008], b: [1.03, 0.91, 0.012] }
        },
        {
            id: 'soft_blush',
            name: '微醺玫瑰',
            category: '人像',
            // Delicate rose-berry shadow blush without losing clean whites
            matrix: [
                1.05, 0.01, 0.02, 0, 0.016,
                -0.02, 0.96, 0.02, 0, 0.006,
                0.02, 0.02, 1.01, 0, 0.020,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.01, 0.91, 0.015], g: [0.99, 0.93, 0.012], b: [1.00, 0.92, 0.018] }
        },
        {
            id: 'milk_tea',
            name: '日杂奶茶',
            category: '人像',
            // Calm desaturated warm beige editorial tone
            matrix: [
                0.92, 0.12, 0.02, 0, 0.020,
                0.05, 0.89, 0.04, 0, 0.014,
                0.02, 0.08, 0.80, 0, 0.016,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [0.98, 0.93, 0.022], g: [0.97, 0.94, 0.020], b: [0.95, 0.95, 0.022] }
        },
        {
            id: 'honey_skin',
            name: '柔光蜜糖',
            category: '人像',
            // Warm healthy sun-kissed complexion
            matrix: [
                1.06, 0.04, -0.03, 0, 0.018,
                0.01, 0.99, -0.01, 0, 0.010,
                -0.03, 0.03, 0.90, 0, 0.010,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.03, 0.92, 0.010], g: [1.01, 0.94, 0.008], b: [0.97, 0.96, 0.012] }
        },

        // ================= 3. 日系森系 (Airy & Daylight) =================
        {
            id: 'kyoto_day',
            name: '京都晴日',
            category: '日系',
            // Translucent high-key sky blues with soft lifted shadows
            matrix: [
                0.96, 0.04, 0.02, 0, 0.018,
                0.01, 1.01, 0.03, 0, 0.022,
                0.02, 0.05, 1.07, 0, 0.028,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [0.98, 0.91, 0.02], g: [0.99, 0.90, 0.022], b: [1.00, 0.89, 0.03] }
        },
        {
            id: 'kamakura',
            name: '镰仓海风',
            category: '日系',
            // Crisp ocean aqua tint & sunlit skin preservation
            matrix: [
                0.95, 0.02, -0.02, 0, 0.008,
                0.01, 1.02, 0.04, 0, 0.016,
                0.00, 0.06, 1.08, 0, 0.026,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.01, 0.93, 0.012], g: [1.02, 0.91, 0.018], b: [1.02, 0.90, 0.028] }
        },
        {
            id: 'matcha_mist',
            name: '宇治抹茶',
            category: '日系',
            // Refined muted olive-jade forest calm
            matrix: [
                0.94, 0.06, -0.02, 0, 0.012,
                0.02, 1.00, -0.01, 0, 0.020,
                -0.02, 0.06, 0.89, 0, 0.018,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [0.99, 0.94, 0.018], g: [1.00, 0.92, 0.022], b: [0.97, 0.95, 0.022] }
        },
        {
            id: 'summer_soda',
            name: '夏日汽水',
            category: '日系',
            // Sparkling cyan-blue brightness for outdoor fresh shots
            matrix: [
                0.98, 0.02, 0.01, 0, 0.010,
                0.00, 1.04, 0.03, 0, 0.014,
                0.01, 0.04, 1.10, 0, 0.022,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.04, 0.92, 0.008], g: [1.05, 0.91, 0.012], b: [1.04, 0.90, 0.018] }
        },
        {
            id: 'nordic_clean',
            name: '北欧晨雾',
            category: '日系',
            // Minimalist silver-cool desaturated gallery finish
            matrix: [
                0.88, 0.10, 0.05, 0, 0.008,
                0.06, 0.90, 0.07, 0, 0.010,
                0.04, 0.09, 0.96, 0, 0.020,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.02, 0.95, 0.012], g: [1.02, 0.95, 0.014], b: [1.02, 0.94, 0.022] }
        },

        // ================= 4. 落日氛围 (Sunset & Mood) =================
        {
            id: 'golden_hour',
            name: '日落熔金',
            category: '氛围',
            // Rich sunset amber glow with teal-balanced shadow anchor
            matrix: [
                1.10, 0.05, -0.05, 0, 0.018,
                0.02, 0.98, -0.02, 0, 0.004,
                -0.06, 0.02, 0.84, 0, 0.012,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.06, 0.92, 0.010], g: [1.02, 0.95, 0.005], b: [0.94, 0.98, 0.016] }
        },
        {
            id: 'cafe_mocha',
            name: '法式咖啡',
            category: '氛围',
            // Deep roasted espresso shadows & cream highlights
            matrix: [
                0.99, 0.08, 0.00, 0, 0.008,
                0.04, 0.93, 0.01, 0, -0.002,
                0.00, 0.05, 0.80, 0, 0.006,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.04, 0.96, 0.012], g: [1.01, 0.97, 0.008], b: [0.95, 0.99, 0.014] }
        },
        {
            id: 'lavender_dusk',
            name: '暮色紫雾',
            category: '氛围',
            // Dreamy dusk lilac split-tone balanced with clean skin tone
            matrix: [
                1.00, 0.02, 0.04, 0, 0.014,
                -0.01, 0.94, 0.04, 0, 0.006,
                0.04, 0.03, 1.06, 0, 0.030,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.00, 0.94, 0.014], g: [0.98, 0.95, 0.012], b: [1.02, 0.91, 0.026] }
        },
        {
            id: 'amber_glow',
            name: '琥珀晚风',
            category: '氛围',
            // Warm analog candlelit ambiance
            matrix: [
                1.08, 0.06, -0.04, 0, 0.014,
                0.02, 0.97, -0.01, 0, 0.004,
                -0.04, 0.03, 0.83, 0, 0.012,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.05, 0.94, 0.008], g: [1.02, 0.96, 0.006], b: [0.95, 0.98, 0.016] }
        },

        // ================= 5. 高定黑白 (Monochrome Film) =================
        {
            id: 'ilford_hp5',
            name: 'Ilford HP5',
            category: '黑白',
            // Classic silver-halide panchromatic weighting
            matrix: [
                0.32, 0.56, 0.12, 0, 0.01,
                0.32, 0.56, 0.12, 0, 0.01,
                0.32, 0.56, 0.12, 0, 0.01,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.06, 0.98, 0.012], g: [1.06, 0.98, 0.012], b: [1.06, 0.98, 0.012] }
        },
        {
            id: 'leica_mono',
            name: '徕卡黑白',
            category: '黑白',
            // Deep velvety blacks & crisp silver highlights
            matrix: [
                0.35, 0.54, 0.11, 0, -0.02,
                0.35, 0.54, 0.11, 0, -0.02,
                0.35, 0.54, 0.11, 0, -0.02,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [1.12, 1.04, -0.02], g: [1.12, 1.04, -0.02], b: [1.12, 1.04, -0.02] }
        },
        {
            id: 'soft_silver',
            name: '柔光银盐',
            category: '黑白',
            // Dreamy airy high-key portrait monochrome
            matrix: [
                0.33, 0.57, 0.10, 0, 0.04,
                0.33, 0.57, 0.10, 0, 0.04,
                0.32, 0.57, 0.11, 0, 0.048,
                0, 0, 0, 1, 0
            ],
            gamma: { r: [0.98, 0.90, 0.028], g: [0.98, 0.90, 0.028], b: [0.99, 0.90, 0.032] }
        }
    ];

    // Ensure embedded SVG color-grading filters exist in browser DOM
    function ensureSvgFilterDefs() {
        if (typeof document === 'undefined' || !document.body) return;
        let svg = document.getElementById('pbColorGradingDefs');
        if (!svg) {
            svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('id', 'pbColorGradingDefs');
            svg.setAttribute('aria-hidden', 'true');
            svg.setAttribute('width', '0');
            svg.setAttribute('height', '0');
            svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;';
            document.body.appendChild(svg);
        }
        const defsHtml = specs.filter(function (s) { return s.matrix; }).map(function (s) {
            const g = s.gamma || { r: [1, 1, 0], g: [1, 1, 0], b: [1, 1, 0] };
            return (
                '<filter id="pb-flt-' + s.id + '" color-interpolation-filters="sRGB">' +
                '<feColorMatrix type="matrix" values="' + s.matrix.join(' ') + '" result="cm"/>' +
                '<feComponentTransfer in="cm">' +
                '<feFuncR type="gamma" amplitude="' + g.r[0] + '" exponent="' + g.r[1] + '" offset="' + g.r[2] + '"/>' +
                '<feFuncG type="gamma" amplitude="' + g.g[0] + '" exponent="' + g.g[1] + '" offset="' + g.g[2] + '"/>' +
                '<feFuncB type="gamma" amplitude="' + g.b[0] + '" exponent="' + g.b[1] + '" offset="' + g.b[2] + '"/>' +
                '<feFuncA type="identity"/>' +
                '</feComponentTransfer>' +
                '</filter>'
            );
        }).join('');
        svg.innerHTML = '<defs>' + defsHtml + '</defs>';
    }

    if (typeof document !== 'undefined') {
        if (document.body) ensureSvgFilterDefs();
        else document.addEventListener('DOMContentLoaded', ensureSvgFilterDefs);
    }

    const filters = specs.map(function (s) {
        const css = s.matrix ? ('url(#pb-flt-' + s.id + ')') : 'none';
        return { id: s.id, name: s.name, category: s.category, css: css };
    });

    const filterMap = Object.freeze(Object.fromEntries(filters.map(function (f) { return [f.id, f.css]; })));
    const filterSpecMap = Object.freeze(Object.fromEntries(specs.map(function (s) { return [s.id, s]; })));

    // Build 256-entry fast gamma LUT for pixel-accurate Canvas export matching SVG feComponentTransfer
    function buildLut(tuple) {
        const lut = new Uint8ClampedArray(256);
        const amp = tuple[0], exp = tuple[1], off = tuple[2];
        for (let i = 0; i < 256; i++) {
            const c = i / 255;
            lut[i] = Math.round(Math.min(255, Math.max(0, 255 * (amp * Math.pow(c, exp) + off))));
        }
        return lut;
    }

    // Applies the exact sRGB matrix + gamma transfer over a rendered canvas rectangle
    function applyCanvasFilter(ctx, x, y, w, h, filterCssOrId) {
        if (!ctx || !filterCssOrId || filterCssOrId === 'none' || filterCssOrId === 'plain') return false;
        let id = String(filterCssOrId).trim();
        const match = /#pb-flt-([a-z0-9_]+)/i.exec(id);
        if (match) id = match[1];
        const spec = filterSpecMap[id];
        if (!spec || !spec.matrix) return false;

        const rx = Math.max(0, Math.round(x));
        const ry = Math.max(0, Math.round(y));
        const rw = Math.max(1, Math.round(w));
        const rh = Math.max(1, Math.round(h));
        const imgData = ctx.getImageData(rx, ry, rw, rh);
        const d = imgData.data;
        const m = spec.matrix;
        const g = spec.gamma || { r: [1, 1, 0], g: [1, 1, 0], b: [1, 1, 0] };
        const lutR = buildLut(g.r);
        const lutG = buildLut(g.g);
        const lutB = buildLut(g.b);

        const m0 = m[0], m1 = m[1], m2 = m[2], m4 = m[4] * 255;
        const m5 = m[5], m6 = m[6], m7 = m[7], m9 = m[9] * 255;
        const m10 = m[10], m11 = m[11], m12 = m[12], m14 = m[14] * 255;

        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue;
            const r = d[i], gr = d[i + 1], b = d[i + 2];
            const nr = Math.min(255, Math.max(0, (m0 * r + m1 * gr + m2 * b + m4 + 0.5) | 0));
            const ng = Math.min(255, Math.max(0, (m5 * r + m6 * gr + m7 * b + m9 + 0.5) | 0));
            const nb = Math.min(255, Math.max(0, (m10 * r + m11 * gr + m12 * b + m14 + 0.5) | 0));
            d[i] = lutR[nr];
            d[i + 1] = lutG[ng];
            d[i + 2] = lutB[nb];
        }
        ctx.putImageData(imgData, rx, ry);
        return true;
    }

    // Unified Archival Light-Matte Paper Frames (Item 10)
    // Cohesive museum paper palette across all frames — zero mismatched black/white clashes
    const frames = [
        { id: 'gallery_white', name: '美术馆纯白', bg: '#FFFFFF', line: '#E4E7EC', accent: '#94A3B8', ink: '#334155', kind: 'gallery', caption: 'GALLERY ARCHIVE' },
        { id: 'museum_ivory', name: '博物馆象牙', bg: '#FAF7F0', line: '#DFD8C8', accent: '#A89F8D', ink: '#474139', kind: 'bevel', caption: 'ATELIER PORTRAIT' },
        { id: 'polaroid_classic', name: '经典拍立得', bg: '#FBF9F5', line: '#E5DFD3', accent: '#9E9689', ink: '#44403C', kind: 'polaroid', caption: 'INSTANT MEMORY · ED.01' },
        { id: 'polaroid_cream', name: '奶油拍立得', bg: '#FDF6E9', line: '#EADBC2', accent: '#B89F7D', ink: '#574A38', kind: 'polaroid', caption: 'SUNLIT STUDIO EDITION' },
        { id: 'linen_editorial', name: '亚麻画册', bg: '#F4EFE6', line: '#D8CFC0', accent: '#8E8475', ink: '#3F3A33', kind: 'double', caption: 'LINEN FOLIO NO.04' },
        { id: 'kyoto_washi', name: '京都和纸', bg: '#FCFAF6', line: '#E6DFD3', accent: '#B0A696', ink: '#4A453E', kind: 'corner', caption: 'KYOTO WASHI PAPER' },
        { id: 'scandi_pearl', name: '北欧珍珠白', bg: '#F3F5F8', line: '#D6DCE5', accent: '#8492A6', ink: '#334155', kind: 'gallery', caption: 'SCANDI STUDIO' },
        { id: 'blossom_milk', name: '樱花奶霜', bg: '#FDF5F7', line: '#ECD5DC', accent: '#C48F9E', ink: '#5C3D46', kind: 'polaroid', caption: 'BLOSSOM EDITION' },
        { id: 'sage_paper', name: '晨雾鼠尾草', bg: '#F2F6F3', line: '#D3E0D6', accent: '#7D9885', ink: '#354A3C', kind: 'bevel', caption: 'BOTANICAL MATTE' },
        { id: 'cloud_lilac', name: '云朵浅紫', bg: '#F7F5FB', line: '#E1DAF0', accent: '#9584BD', ink: '#43385C', kind: 'polaroid', caption: 'DREAMY STUDIO' },
        { id: 'slim_minimal', name: '极简细白边', bg: '#FFFFFF', line: '#E2E8F0', accent: '#CBD5E1', ink: '#475569', kind: 'slim', caption: '' },
        { id: 'fine_art_archival', name: '高定卡纸', bg: '#F7F4ED', line: '#CFC7B8', accent: '#8F8573', ink: '#3D372E', kind: 'deepmat', caption: 'FINE ART ARCHIVAL PRINT' }
    ];

    const svgUrl = function (svg) {
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    };

    const paperWindows = {
      journal: [.145, .108, .701, .797], friends: [.206, .135, .605, .597],
      picnic: [.095, .227, .800, .567], winter: [.063, .203, .508, .403]
    };
    frames.unshift({id:'journal', name:'旧日手札'}, {id:'friends', name:'粉彩挚友'},
      {id:'picnic', name:'蓝格野餐'}, {id:'winter', name:'冬日来信'});
    function frameUrl(id, w, h, thumb) {
      if (paperWindows[id]) return 'api/paperFrame.php?art=' + id + '&wide=' + (!thumb && w > h ? 1 : 0);
      return svgUrl(frameSvg(id, w, h, thumb));
    }
    function findFrame(id) {
        for (let i = 0; i < frames.length; i++) {
            if (frames[i].id === id) return frames[i];
        }
        return frames[0];
    }

    function frameGeometry(id, width, height) {
        const w = Math.max(100, Number(width) || 1200);
        const h = Math.max(100, Number(height) || 900);
        if (!id) return { width: w, height: h, innerX: 0, innerY: 0, innerWidth: w, innerHeight: h };
        const f = findFrame(id);

        if (paperWindows[id]) {
      const wide = {
        journal: [.108,.154,.797,.701], friends: [.193,.155,.620,.577],
        picnic: [.227,.105,.567,.800], winter: [.050,.115,.673,.766]
      };
      const box = w > h ? wide[id] : paperWindows[id];
      return { width:w, height:h, innerX:Math.floor(w*box[0]), innerY:Math.floor(h*box[1]),
        innerWidth:Math.ceil(w*box[2]), innerHeight:Math.ceil(h*box[3]), paper:true };
    }
    if (f.kind === 'polaroid') {
            const padX = Math.round(w * 0.065);
            const topY = Math.round(h * 0.055);
            const bottomH = Math.round(h * 0.165);
            return {
                width: w,
                height: h,
                innerX: padX,
                innerY: topY,
                innerWidth: w - padX * 2,
                innerHeight: Math.max(40, h - topY - bottomH)
            };
        }
        if (f.kind === 'slim') {
            const m = Math.round(Math.min(w, h) * 0.036);
            return { width: w, height: h, innerX: m, innerY: m, innerWidth: w - m * 2, innerHeight: h - m * 2 };
        }
        if (f.kind === 'deepmat') {
            const mx = Math.round(w * 0.088);
            const my = Math.round(h * 0.095);
            return { width: w, height: h, innerX: mx, innerY: my, innerWidth: w - mx * 2, innerHeight: h - my * 2 };
        }
        const pad = Math.round(Math.min(w, h) * 0.068);
        return { width: w, height: h, innerX: pad, innerY: pad, innerWidth: w - pad * 2, innerHeight: h - pad * 2 };
    }

    function frameSvg(id, width, height, isThumb) {
        const w = Math.max(100, Number(width) || 1200);
        const h = Math.max(100, Number(height) || 900);
        const f = findFrame(id);
        const geom = frameGeometry(id, w, h);
        const ix = geom.innerX, iy = geom.innerY, iw = geom.innerWidth, ih = geom.innerHeight;
        const unit = Math.min(w, h);
        const sw = Math.max(1, unit * 0.0022);
        const bg = f.bg;
        const line = f.line;
        const accent = f.accent;
        const ink = f.ink;

        // Cutout bezel polygon using evenodd fill so photo area inside (ix,iy,iw,ih) is 100% transparent!
        const matPath = 'M0,0 H' + w + ' V' + h + ' H0 Z M' + ix + ',' + iy + ' V' + (iy + ih) + ' H' + (ix + iw) + ' V' + iy + ' Z';
        let parts = '<path d="' + matPath + '" fill="' + bg + '" fill-rule="evenodd"/>';

        // Crisp inner rabbet stroke separating matte paper and photo cleanly
        parts += '<rect x="' + (ix - sw * 0.5) + '" y="' + (iy - sw * 0.5) + '" width="' + (iw + sw) + '" height="' + (ih + sw) + '" fill="none" stroke="' + line + '" stroke-width="' + sw + '"/>';

        if (f.kind === 'double' || f.kind === 'deepmat' || f.kind === 'bevel') {
            const inset = Math.max(4, Math.min(ix, iy) * 0.38);
            parts += '<rect x="' + inset + '" y="' + inset + '" width="' + (w - inset * 2) + '" height="' + (h - inset * 2) + '" fill="none" stroke="' + line + '" stroke-width="' + (sw * 0.9) + '" opacity="0.85"/>';
        }

        if (f.kind === 'corner') {
            const cOff = Math.max(5, Math.min(ix, iy) * 0.42);
            const cLen = Math.max(10, unit * 0.045);
            parts +=
                '<path d="M' + cOff + ',' + (cOff + cLen) + ' V' + cOff + ' H' + (cOff + cLen) +
                ' M' + (w - cOff - cLen) + ',' + cOff + ' H' + (w - cOff) + ' V' + (cOff + cLen) +
                ' M' + cOff + ',' + (h - cOff - cLen) + ' V' + (h - cOff) + ' H' + (cOff + cLen) +
                ' M' + (w - cOff - cLen) + ',' + (h - cOff) + ' H' + (w - cOff) + ' V' + (h - cOff - cLen) +
                '" fill="none" stroke="' + accent + '" stroke-width="' + (sw * 1.35) + '" stroke-linecap="square" opacity="0.78"/>';
        }

        if (f.caption && (!isThumb || f.kind === 'polaroid')) {
            const fontSize = Math.round(unit * (f.kind === 'polaroid' ? 0.025 : 0.017));
            const labelY = f.kind === 'polaroid'
                ? Math.round(iy + ih + (h - iy - ih) * 0.56)
                : Math.round(h - Math.max(6, (h - iy - ih) * 0.38));
            parts += '<text x="' + (w / 2) + '" y="' + labelY + '" fill="' + ink + '" opacity="0.72" font-family="Georgia, \'Times New Roman\', sans-serif" font-size="' + fontSize + '" font-weight="600" letter-spacing="' + Math.max(1.5, fontSize * 0.22) + '" text-anchor="middle">' + f.caption + '</text>';
        }

        if (isThumb) {
            parts = '<rect x="' + (ix - 1) + '" y="' + (iy - 1) + '" width="' + (iw + 2) + '" height="' + (ih + 2) + '" fill="#E8EEF6"/>' + parts;
            parts += '<rect x="0.75" y="0.75" width="' + (w - 1.5) + '" height="' + (h - 1.5) + '" fill="none" stroke="' + line + '" stroke-width="1.5"/>';
        }

        return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" shape-rendering="geometricPrecision">' + parts + '</svg>';
    }

    root.PhotoboothCatalog = Object.freeze({
        filters: filters,
        filterMap: filterMap,
        filterSpecMap: filterSpecMap,
        applyCanvasFilter: applyCanvasFilter,
        ensureSvgFilterDefs: ensureSvgFilterDefs,
        frames: frames,
        sample: sample,
        svgUrl: svgUrl,
        frameGeometry: frameGeometry,
        frameUrl: frameUrl, frameSvg: frameSvg
    });
    if (typeof module === 'object') module.exports = root.PhotoboothCatalog;
})(window);
