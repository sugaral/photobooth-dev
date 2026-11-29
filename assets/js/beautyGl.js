"use strict";

/**
 * Commercial 60FPS WebGL Real-Time Beauty Engine for Photobooth
 * Performs continuous GPU coordinate warping (Eye Enlargement & V-Line Slimming)
 * and bilateral skin smoothing with YCrCb tone preservation. Zero seams, zero tearing.
 */
(function (window) {
  'use strict';

  var gl = null;
  var canvasEl = null;
  var program = null;
  var texture = null;
  var uniforms = {};
  var isInitialized = false;
  var vsSource = "\n        attribute vec2 a_position;\n        attribute vec2 a_texCoord;\n        varying vec2 v_texCoord;\n        void main() {\n            gl_Position = vec4(a_position, 0.0, 1.0);\n            v_texCoord = a_texCoord;\n        }\n    ";
  var fsSource = [
    'precision mediump float;',
    'uniform sampler2D u_image;',
    'uniform vec2 u_resolution;',
    'uniform vec2 u_eye_left;',
    'uniform vec2 u_eye_right;',
    'uniform float u_eye_radius;',
    'uniform float u_eye_strength;',
    'uniform vec2 u_jaw_left;',
    'uniform vec2 u_jaw_right;',
    'uniform float u_jaw_radius;',
    'uniform float u_jaw_shift;',
    'uniform vec2 u_chin;',
    'uniform float u_chin_radius;',
    'uniform float u_chin_shift;',
    'uniform vec2 u_face_center;',
    'uniform vec2 u_face_size;',
    'uniform float u_face_detected;',
    'uniform vec2 u_mouth_center;',
    'uniform vec2 u_mouth_radius;',
    'uniform vec2 u_brow_left;',
    'uniform vec2 u_brow_right;',
    'uniform vec2 u_brow_radius;',
    'uniform float u_smooth;',
    'uniform float u_white;',
    'uniform float u_rosy;',
    'uniform float u_clarity;',
    '',
    'varying vec2 v_texCoord;',
    '',
    'float ellipseProtect(vec2 p, vec2 c, vec2 rad) {',
    '    vec2 d = (p - c) / max(vec2(0.001), rad);',
    '    float dist = length(d);',
    '    return smoothstep(0.65, 1.15, dist);',
    '}',
    '',
    'void main() {',
    '    vec2 uv = v_texCoord;',
    '    float aspect = u_resolution.x / max(1.0, u_resolution.y);',
    '    ',
    '    // 1. Natural Eye Enlargement (Radial continuous expansion, zero seam at r = R)',
    '    if (u_eye_strength > 0.0) {',
    '        vec2 dl = uv - u_eye_left;',
    '        float dist_l = length(vec2(dl.x, dl.y * (1.0 / aspect)));',
    '        if (dist_l < u_eye_radius) {',
    '            float f = 1.0 - u_eye_strength * pow(1.0 - dist_l / u_eye_radius, 1.6);',
    '            uv = u_eye_left + dl * f;',
    '        }',
    '        vec2 dr = uv - u_eye_right;',
    '        float dist_r = length(vec2(dr.x, dr.y * (1.0 / aspect)));',
    '        if (dist_r < u_eye_radius) {',
    '            float f = 1.0 - u_eye_strength * pow(1.0 - dist_r / u_eye_radius, 1.6);',
    '            uv = u_eye_right + dr * f;',
    '        }',
    '    }',
    '    ',
    '    // 2. V-Line Jaw Slimming (C2 continuous polynomial inward pinch)',
    '    if (u_jaw_shift > 0.0) {',
    '        vec2 djl = uv - u_jaw_left;',
    '        float dist_jl = length(vec2(djl.x, djl.y * (1.0 / aspect)));',
    '        if (dist_jl < u_jaw_radius) {',
    '            float f = pow(1.0 - pow(dist_jl / u_jaw_radius, 2.0), 2.0);',
    '            uv.x -= u_jaw_shift * f;',
    '        }',
    '        vec2 djr = uv - u_jaw_right;',
    '        float dist_jr = length(vec2(djr.x, djr.y * (1.0 / aspect)));',
    '        if (dist_jr < u_jaw_radius) {',
    '            float f = pow(1.0 - pow(dist_jr / u_jaw_radius, 2.0), 2.0);',
    '            uv.x += u_jaw_shift * f;',
    '        }',
    '        vec2 dc = uv - u_chin;',
    '        float dist_c = length(vec2(dc.x, dc.y * (1.0 / aspect)));',
    '        if (dist_c < u_chin_radius) {',
    '            float f = pow(1.0 - pow(dist_c / u_chin_radius, 2.0), 2.0);',
    '            uv.y += u_chin_shift * f;',
    '        }',
    '    }',
    '    ',
    '    vec4 baseColor = texture2D(u_image, uv);',
    '    ',
    '    // 3. Bilateral Skin Smoothing, Natural Luminous Whitening & 3D Stereoscopic Contouring',
    '    if (u_face_detected > 0.5 && (u_smooth > 0.0 || u_white > 0.0 || u_rosy > 0.0 || u_clarity > 0.0)) {',
    '        float r = baseColor.r;',
    '        float g = baseColor.g;',
    '        float b = baseColor.b;',
    '        float cr = 0.5 + 0.5 * r - 0.4187 * g - 0.0813 * b;',
    '        float cb = 0.5 - 0.1687 * r - 0.3313 * g + 0.5 * b;',
    '        ',
    '        // Smooth human skin chrominance gate: excludes neutral walls & cool backgrounds without creating dark eye/brow patches',
    '        float maxC = max(r, max(g, b));',
    '        float minC = min(r, min(g, b));',
    '        float sat = maxC - minC;',
    '        float has_skin_color = smoothstep(0.035, 0.11, sat);',
    '        float warm_skin = smoothstep(-0.04, 0.025, r - b);',
    '        ',
    '        float is_skin = has_skin_color * warm_skin',
    '                      * smoothstep(0.485, 0.520, cr) * (1.0 - smoothstep(0.68, 0.72, cr))',
    '                      * smoothstep(0.27, 0.31, cb) * (1.0 - smoothstep(0.49, 0.53, cb));',
    '                      ',
    '        // Head-centered facial envelope + narrow anatomical neck corridor (matches neck tone without background halo)',
    '        vec2 df = uv - u_face_center;',
    '        float fw = max(0.001, u_face_size.x * 0.62);',
    '        float fh = max(0.001, u_face_size.y * 0.62);',
    '        float norm_x = df.x / fw;',
    '        float norm_y = df.y > 0.0 ? (df.y / (fh * 1.15)) : (df.y / (fh * 1.05));',
    '        float head_dist = length(vec2(norm_x, norm_y));',
    '        float face_oval = (1.0 - smoothstep(0.72, 1.05, head_dist));',
    '        ',
    '        // Narrow vertical neck corridor below chin so neck matches face naturally without spilling into background',
    '        float neck_x = 1.0 - smoothstep(0.32, 0.58, abs(df.x) / max(0.001, u_face_size.x * 0.55));',
    '        float neck_y = smoothstep(0.15, 0.50, df.y / fh) * (1.0 - smoothstep(1.05, 1.48, df.y / fh));',
    '        float neck_mask = neck_x * neck_y * 0.85;',
    '        ',
    '        float spatial = max(face_oval, neck_mask);',
    '        float skin_weight = is_skin * spatial;',
    '        ',
    '        // Multi-scale bilateral skin smoothing with crisp micro-pore retention',
    '        vec3 texturedSkin = baseColor.rgb;',
    '        vec3 high_pass = vec3(0.0);',
    '        if (u_smooth > 0.0 || u_clarity > 0.0) {',
    '            vec2 uvStep = (2.0 + u_smooth * 3.0) / u_resolution;',
    '            vec4 sum = baseColor;',
    '            float w_sum = 1.0;',
    '            ',
    '            // 8-tap concentric Poisson-like sampling (orthogonal inner ring + diagonal outer ring)',
    '            vec4 c0 = texture2D(u_image, uv + vec2( 1.0,  0.0) * uvStep);',
    '            float w0 = exp(-dot(c0.rgb - baseColor.rgb, c0.rgb - baseColor.rgb) * 55.0);',
    '            sum += c0 * w0; w_sum += w0;',
    '            vec4 c1 = texture2D(u_image, uv + vec2(-1.0,  0.0) * uvStep);',
    '            float w1 = exp(-dot(c1.rgb - baseColor.rgb, c1.rgb - baseColor.rgb) * 55.0);',
    '            sum += c1 * w1; w_sum += w1;',
    '            vec4 c2 = texture2D(u_image, uv + vec2( 0.0,  1.0) * uvStep);',
    '            float w2 = exp(-dot(c2.rgb - baseColor.rgb, c2.rgb - baseColor.rgb) * 55.0);',
    '            sum += c2 * w2; w_sum += w2;',
    '            vec4 c3 = texture2D(u_image, uv + vec2( 0.0, -1.0) * uvStep);',
    '            float w3 = exp(-dot(c3.rgb - baseColor.rgb, c3.rgb - baseColor.rgb) * 55.0);',
    '            sum += c3 * w3; w_sum += w3;',
    '            vec4 c4 = texture2D(u_image, uv + vec2( 1.7,  1.7) * uvStep);',
    '            float w4 = exp(-dot(c4.rgb - baseColor.rgb, c4.rgb - baseColor.rgb) * 55.0) * 0.75;',
    '            sum += c4 * w4; w_sum += w4;',
    '            vec4 c5 = texture2D(u_image, uv + vec2(-1.7,  1.7) * uvStep);',
    '            float w5 = exp(-dot(c5.rgb - baseColor.rgb, c5.rgb - baseColor.rgb) * 55.0) * 0.75;',
    '            sum += c5 * w5; w_sum += w5;',
    '            vec4 c6 = texture2D(u_image, uv + vec2( 1.7, -1.7) * uvStep);',
    '            float w6 = exp(-dot(c6.rgb - baseColor.rgb, c6.rgb - baseColor.rgb) * 55.0) * 0.75;',
    '            sum += c6 * w6; w_sum += w6;',
    '            vec4 c7 = texture2D(u_image, uv + vec2(-1.7, -1.7) * uvStep);',
    '            float w7 = exp(-dot(c7.rgb - baseColor.rgb, c7.rgb - baseColor.rgb) * 55.0) * 0.75;',
    '            sum += c7 * w7; w_sum += w7;',
    '            ',
    '            vec3 smoothColor = sum.rgb / max(0.0001, w_sum);',
    '            high_pass = baseColor.rgb - smoothColor;',
    '            ',
    '            // Dual-band detail reconstruction: separate micro-pores from coarse blemishes',
    '            vec3 fine_pores = clamp(high_pass, -0.025, 0.025);',
    '            vec3 coarse_bumps = high_pass - fine_pores;',
    '            ',
    '            // High-end pore texture retention: 12%~35% micro pores so skin breathes naturally',
    '            float fine_weight = mix(0.35, 0.12, u_smooth);',
    '            float coarse_weight = mix(0.10, 0.00, u_smooth);',
    '            vec3 smoothed = smoothColor + fine_pores * fine_weight + coarse_bumps * coarse_weight;',
    '            texturedSkin = mix(baseColor.rgb, smoothed, u_smooth);',
    '        }',
    '        ',
    '        // Natural Luminous Skin Whitening (Soft-Knee Midtone Lift + Bounded De-Yellowing + Highlight Protection)',
    '        vec3 toned = texturedSkin;',
    '        if (u_white > 0.0 || u_rosy > 0.0) {',
    '            float yellow_excess = max(0.0, min(texturedSkin.r, texturedSkin.g) - texturedSkin.b);',
    '            float deyellow = u_white * 0.36;',
    '            toned.b += yellow_excess * deyellow;',
    '            toned.g -= yellow_excess * (deyellow * 0.08);',
    '            ',
    '            float lum = dot(texturedSkin, vec3(0.299, 0.587, 0.114));',
    '            float peak = max(texturedSkin.r, max(texturedSkin.g, texturedSkin.b));',
    '            float hl_protect = (1.0 - smoothstep(0.54, 0.94, peak)) * smoothstep(0.02, 0.14, lum);',
    '            float mid_bell = clamp(lum * (1.0 - lum) * 4.0, 0.0, 1.0) * (1.0 - smoothstep(0.75, 0.98, peak));',
    '            toned *= (1.0 + u_white * 0.28 * hl_protect);',
    '            toned += vec3(0.042, 0.038, 0.035) * (u_white * mid_bell) * max(vec3(0.0), 1.0 - toned);',
    '            toned += vec3(0.055, 0.012, 0.015) * (u_rosy * mid_bell) * max(vec3(0.0), 1.0 - toned);',
    '        }',
    '        ',
    '        vec3 finalRgb = mix(baseColor.rgb, clamp(toned, 0.0, 1.0), clamp(skin_weight, 0.0, 1.0));',
    '        ',
    '        // 4. Stereo 3D Contouring & Clarity strictly gated by skin_weight (zero edge halo)',
    '        if (u_clarity > 0.0) {',
    '            finalRgb += high_pass * (u_clarity * 1.10) * skin_weight;',
    '            ',
    '            // T-Zone 3D Specular Highlight (nose bridge and forehead)',
    '            float t_x = abs(df.x) / max(0.001, fw * 0.45);',
    '            float t_y = df.y / max(0.001, fh * 1.1);',
    '            float t_zone = (1.0 - smoothstep(0.0, 1.0, t_x)) * smoothstep(-1.0, -0.1, t_y) * (1.0 - smoothstep(0.2, 0.7, t_y));',
    '            ',
    '            // Lateral Cheek & Jaw Contouring (sculpted V-line shading)',
    '            float contour_x = smoothstep(0.55, 1.00, abs(df.x) / max(0.001, fw));',
    '            float contour = contour_x * skin_weight;',
    '            ',
    '            finalRgb += vec3(0.018, 0.018, 0.018) * (t_zone * u_clarity * skin_weight);',
    '            finalRgb = mix(finalRgb, finalRgb * 0.91, contour * u_clarity * 0.40);',
    '        }',
    '        ',
    '        gl_FragColor = vec4(clamp(finalRgb, 0.0, 1.0), baseColor.a);',
    '    } else {',
    '        gl_FragColor = baseColor;',
    '    }',
    '}'
  ].join('\n');
  function compileShader(glCtx, type, src) {
    var shader = glCtx.createShader(type);
    glCtx.shaderSource(shader, src);
    glCtx.compileShader(shader);
    if (!glCtx.getShaderParameter(shader, glCtx.COMPILE_STATUS)) {
      console.error('Shader compile error:', glCtx.getShaderInfoLog(shader));
      glCtx.deleteShader(shader);
      return null;
    }
    return shader;
  }
  function onContextLost(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    isInitialized = false;
  }
  function onContextRestored() {
    isInitialized = false;
  }
  function init(canvas) {
    if (!canvas) return false;
    canvasEl = canvas;
    if (!canvas.__beautyGlCtxBound) {
      canvas.addEventListener('webglcontextlost', onContextLost, false);
      canvas.addEventListener('webglcontextrestored', onContextRestored, false);
      canvas.__beautyGlCtxBound = true;
    }
    try {
      gl = canvas.getContext('webgl', {
        preserveDrawingBuffer: true,
        alpha: true,
        antialias: false
      });
      if (!gl) {
        console.warn('WebGL not available on canvas');
        return false;
      }
      var vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
      var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
      if (!vs || !fs) return false;
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(program));
        return false;
      }
      gl.useProgram(program);

      // Quad positions
      var posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      var aPos = gl.getAttribLocation(program, 'a_position');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      // Texcoords (top-to-bottom matching MediaPipe landmarks)
      var texBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, texBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]), gl.STATIC_DRAW);
      var aTex = gl.getAttribLocation(program, 'a_texCoord');
      gl.enableVertexAttribArray(aTex);
      gl.vertexAttribPointer(aTex, 2, gl.FLOAT, false, 0, 0);

      // Texture
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      // Uniform locations
      uniforms = {
        u_image: gl.getUniformLocation(program, 'u_image'),
        u_resolution: gl.getUniformLocation(program, 'u_resolution'),
        u_eye_left: gl.getUniformLocation(program, 'u_eye_left'),
        u_eye_right: gl.getUniformLocation(program, 'u_eye_right'),
        u_eye_radius: gl.getUniformLocation(program, 'u_eye_radius'),
        u_eye_strength: gl.getUniformLocation(program, 'u_eye_strength'),
        u_jaw_left: gl.getUniformLocation(program, 'u_jaw_left'),
        u_jaw_right: gl.getUniformLocation(program, 'u_jaw_right'),
        u_jaw_radius: gl.getUniformLocation(program, 'u_jaw_radius'),
        u_jaw_shift: gl.getUniformLocation(program, 'u_jaw_shift'),
        u_chin: gl.getUniformLocation(program, 'u_chin'),
        u_chin_radius: gl.getUniformLocation(program, 'u_chin_radius'),
        u_chin_shift: gl.getUniformLocation(program, 'u_chin_shift'),
        u_face_center: gl.getUniformLocation(program, 'u_face_center'),
        u_face_size: gl.getUniformLocation(program, 'u_face_size'),
        u_face_detected: gl.getUniformLocation(program, 'u_face_detected'),
        u_mouth_center: gl.getUniformLocation(program, 'u_mouth_center'),
        u_mouth_radius: gl.getUniformLocation(program, 'u_mouth_radius'),
        u_brow_left: gl.getUniformLocation(program, 'u_brow_left'),
        u_brow_right: gl.getUniformLocation(program, 'u_brow_right'),
        u_brow_radius: gl.getUniformLocation(program, 'u_brow_radius'),
        u_smooth: gl.getUniformLocation(program, 'u_smooth'),
        u_white: gl.getUniformLocation(program, 'u_white'),
        u_rosy: gl.getUniformLocation(program, 'u_rosy'),
        u_clarity: gl.getUniformLocation(program, 'u_clarity')
      };
      isInitialized = true;
      return true;
    } catch (e) {
      console.error('Failed to init WebGL Beauty Engine:', e);
      return false;
    }
  }
  function polyBounds(poly) {
    if (!Array.isArray(poly) || !poly.length) return null;
    var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0;
    for (var i = 0; i < poly.length; i++) {
      var pt = poly[i];
      if (!pt) continue;
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
    return {
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      rx: Math.max(0.01, (maxX - minX) * 0.58),
      ry: Math.max(0.008, (maxY - minY) * 0.65)
    };
  }
  function render(video, params, face) {
    if (!isInitialized || !gl || (gl.isContextLost && gl.isContextLost()) || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      return false;
    }
    var width = video.videoWidth;
    var height = video.videoHeight;
    if (canvasEl.width !== width || canvasEl.height !== height) {
      canvasEl.width = width;
      canvasEl.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(program);

    // Upload current video frame to GPU texture
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (uploadErr) {
      return false;
    }
    gl.uniform1i(uniforms.u_image, 0);
    gl.uniform2f(uniforms.u_resolution, width, height);

    // Slider parameters
    var sNorm = (params.smooth || 0) / 100.0;
    var wNorm = (params.white || 0) / 100.0;
    var rNorm = (params.rosy || 0) / 100.0;
    var cNorm = (params.clarity || 0) / 100.0;
    var eyeNorm = (params.eye || 0) / 100.0;
    var slimNorm = (params.slim || 0) / 100.0;
    gl.uniform1f(uniforms.u_smooth, sNorm);
    gl.uniform1f(uniforms.u_white, wNorm);
    gl.uniform1f(uniforms.u_rosy, rNorm);
    gl.uniform1f(uniforms.u_clarity, cNorm);
    if (face && face.bounds && face.bounds.center) {
      var cx = face.bounds.center[0];
      var cy = face.bounds.center[1];
      var fw = face.bounds.size[0];
      var fh = face.bounds.size[1];
      gl.uniform1f(uniforms.u_face_detected, 1.0);
      gl.uniform2f(uniforms.u_face_center, cx, cy);
      gl.uniform2f(uniforms.u_face_size, fw, fh);

      if (face.eyes && face.eyes.left && face.eyes.right) {
        gl.uniform2f(uniforms.u_eye_left, face.eyes.left.center[0], face.eyes.left.center[1]);
        gl.uniform2f(uniforms.u_eye_right, face.eyes.right.center[0], face.eyes.right.center[1]);
      } else {
        gl.uniform2f(uniforms.u_eye_left, cx - fw * 0.20, cy - fh * 0.12);
        gl.uniform2f(uniforms.u_eye_right, cx + fw * 0.20, cy - fh * 0.12);
      }

      var bLeft = face.protect && polyBounds(face.protect[2]);
      var bRight = face.protect && polyBounds(face.protect[3]);
      var mouthB = face.protect && polyBounds(face.protect[4]);
      gl.uniform2f(uniforms.u_brow_left, bLeft ? bLeft.cx : (cx - fw * 0.20), bLeft ? bLeft.cy : (cy - fh * 0.22));
      gl.uniform2f(uniforms.u_brow_right, bRight ? bRight.cx : (cx + fw * 0.20), bRight ? bRight.cy : (cy - fh * 0.22));
      gl.uniform2f(uniforms.u_brow_radius, bLeft ? bLeft.rx : fw * 0.16, bLeft ? bLeft.ry : fh * 0.06);
      gl.uniform2f(uniforms.u_mouth_center, mouthB ? mouthB.cx : cx, mouthB ? mouthB.cy : (cy + fh * 0.26));
      gl.uniform2f(uniforms.u_mouth_radius, mouthB ? mouthB.rx : fw * 0.20, mouthB ? mouthB.ry : fh * 0.09);

      // Eye deformation
      if (face.eyes && face.eyes.left && face.eyes.right && eyeNorm > 0.0) {
        var eyeR = Math.max(0.055, (face.eyes.left.width || 0.05) * 1.65);
        gl.uniform1f(uniforms.u_eye_radius, eyeR);
        gl.uniform1f(uniforms.u_eye_strength, eyeNorm * 0.45);
      } else {
        gl.uniform1f(uniforms.u_eye_strength, 0.0);
      }

      // Always upload jaw & chin landmarks so jawline neck cutoff works even when slimming is 0
      var jLeft = face.jaw ? face.jaw.left : [cx - fw * 0.34, cy + fh * 0.22];
      var jRight = face.jaw ? face.jaw.right : [cx + fw * 0.34, cy + fh * 0.22];
      var chinPt = face.jaw ? face.jaw.chin : [cx, cy + fh * 0.48];
      gl.uniform2f(uniforms.u_jaw_left, jLeft[0], jLeft[1]);
      gl.uniform2f(uniforms.u_jaw_right, jRight[0], jRight[1]);
      gl.uniform2f(uniforms.u_chin, chinPt[0], chinPt[1]);

      // Jaw V-line slimming
      if (slimNorm > 0.0) {
        gl.uniform1f(uniforms.u_jaw_radius, fw * 0.45);
        gl.uniform1f(uniforms.u_jaw_shift, slimNorm * (fw * 0.090));
        gl.uniform1f(uniforms.u_chin_radius, fw * 0.30);
        gl.uniform1f(uniforms.u_chin_shift, slimNorm * (fh * 0.035));
      } else {
        gl.uniform1f(uniforms.u_jaw_shift, 0.0);
        gl.uniform1f(uniforms.u_chin_shift, 0.0);
      }
    } else {
      gl.uniform1f(uniforms.u_face_detected, 0.0);
      gl.uniform1f(uniforms.u_eye_strength, 0.0);
      gl.uniform1f(uniforms.u_jaw_shift, 0.0);
      gl.uniform1f(uniforms.u_chin_shift, 0.0);
      gl.uniform2f(uniforms.u_face_center, 0.5, 0.5);
      gl.uniform2f(uniforms.u_face_size, 0.35, 0.45);
    }
    try {
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (!render._checkedErr) {
        render._checkedErr = true;
        if (gl.getError() !== gl.NO_ERROR) {
          return false;
        }
      }
      return true;
    } catch (drawErr) {
      return false;
    }
  }
  function stop() {
    if (canvasEl && gl) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }
  window.beautyGl = {
    init: init,
    render: render,
    stop: stop,
    isReady: function isReady() {
      return Boolean(isInitialized && gl && !(gl.isContextLost && gl.isContextLost()));
    },
    isSupported: function isSupported() {
      try {
        var test = document.createElement('canvas');
        return !!(window.WebGLRenderingContext && test.getContext('webgl'));
      } catch (e) {
        return false;
      }
    }
  };
})(window);