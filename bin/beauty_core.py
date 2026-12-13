#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Photobooth AI Beauty Core Engine
Features:
1. Multi-face synchronous detection (up to 10 faces) via MediaPipe FaceLandmarker.
2. Local radial eye enlargement (preserves iris clarity).
3. V-line chin/jaw slimming via interactive local translation warping.
4. Bilateral skin smoothing + High-pass texture retention (preserves natural pore texture).
5. S-curve Lab luminance whitening with rosy peach tone balance.
6. Landmark caching and dual-mode execution (ultra-fast preview vs high-res bake).
"""

import os
import sys

# Ensure CUDA and cuDNN DLL paths are initialized before any native inference module loads
try:
    import cuda_init
except ImportError:
    try:
        from bin import cuda_init
    except Exception:
        pass

import time
import argparse
import numpy as np
import cv2

# Mediapipe Tasks Vision API
try:
    import mediapipe as mp
    from mediapipe.tasks import python
    from mediapipe.tasks.python import vision
except ImportError:
    mp = None
    python = None
    vision = None


def find_model_path():
    candidates = [
        os.environ.get("PHOTOBOOTH_FACE_LANDMARKER", ""),
        os.path.expanduser("~/.rembg/models/face_landmarker/face_landmarker.task"),
        os.path.join(os.path.dirname(__file__), "..", "models", "face_landmarker.task"),
    ]
    for c in candidates:
        if not c:
            continue
        if os.path.isfile(c) and os.path.getsize(c) > 1000000:
            return os.path.abspath(c)
    return None


def cv_read_image(path):
    """
    Robust image loader on Windows supporting non-ASCII / Unicode paths.
    Bypasses OpenCV C++ imread ANSI path limitations.
    """
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "rb") as f:
            data = f.read()
        if not data:
            return None
        return cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    except Exception as exc:
        print(f"[BeautyEngine] Failed to read image {path}: {exc}")
        return None


def cv_write_image(path, img, quality=95):
    """
    Robust image writer on Windows supporting non-ASCII / Unicode paths.
    Bypasses OpenCV C++ imwrite ANSI path limitations.
    """
    if img is None:
        return False
    try:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        ext = os.path.splitext(path)[1].lower()
        if ext in (".jpg", ".jpeg"):
            params = [int(cv2.IMWRITE_JPEG_QUALITY), int(quality), int(cv2.IMWRITE_JPEG_OPTIMIZE), 1]
        elif ext == ".png":
            params = [int(cv2.IMWRITE_PNG_COMPRESSION), 3]
        else:
            params = [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)]
        success, enc = cv2.imencode(ext if ext else ".jpg", img, params)
        if not success:
            return False
        with open(path, "wb") as f:
            f.write(enc.tobytes())
        return True
    except Exception as exc:
        print(f"[BeautyEngine] Failed to write image {path}: {exc}")
        return False


class BeautyEngine:
    def __init__(self, model_path=None):
        self.model_path = model_path or find_model_path()
        self.detector = None
        self.bisenet_sess = None
        self._landmarks_cache = {}  # key -> list of normalized landmark arrays
        self._skin_mask_cache = {}  # (cache_key, eye, slim, w, h) -> float32 mask
        self._init_detector()
        self._init_bisenet()

    def _init_bisenet(self):
        bisenet_path = os.path.join(os.environ.get("PHOTOBOOTH_FACE_MODELS_DIR", os.path.expanduser("~/.insightface/models")), "bisenet_resnet_34.onnx")
        if not os.path.exists(bisenet_path):
            return
        try:
            import onnxruntime as ort
            providers = ["DmlExecutionProvider", "CPUExecutionProvider"] if "DmlExecutionProvider" in ort.get_available_providers() else ["CPUExecutionProvider"]
            opts = ort.SessionOptions()
            if "DmlExecutionProvider" in providers:
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
            else:
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                try:
                    from matting_core import get_persisted_threads, get_system_cpu_count
                    b_threads = max(1, min(get_system_cpu_count(), int(get_persisted_threads())))
                except Exception:
                    b_threads = max(1, int(os.cpu_count() or 8))
                opts.intra_op_num_threads = b_threads
                opts.inter_op_num_threads = 1
                opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            self.bisenet_sess = ort.InferenceSession(bisenet_path, sess_options=opts, providers=providers)
            print("[BeautyEngine] BiSeNet ResNet34 19-class semantic face parsing initialized")
        except Exception as exc:
            print(f"[BeautyEngine] BiSeNet init note: {exc}")

    def _init_detector(self):
        if not vision or not self.model_path or not os.path.isfile(self.model_path):
            print(f"[BeautyEngine] Warning: Model not found at {self.model_path}")
            return
        try:
            base_opts = python.BaseOptions(model_asset_path=self.model_path)
            opts = vision.FaceLandmarkerOptions(
                base_options=base_opts,
                output_face_blendshapes=False,
                output_facial_transformation_matrixes=False,
                num_faces=10,
                min_face_detection_confidence=0.35,
                min_face_presence_confidence=0.35,
            )
            self.detector = vision.FaceLandmarker.create_from_options(opts)
            print("[BeautyEngine] MediaPipe FaceLandmarker initialized (num_faces=10)")
        except Exception as exc:
            print(f"[BeautyEngine] Failed to initialize FaceLandmarker: {exc}")
            self.detector = None

    def get_landmarks(self, img_bgr, cache_key=None):
        """
        Detects normalized face landmarks [0..1] for all detected faces.
        Returns list of numpy arrays, each of shape (478, 2).
        """
        if cache_key and cache_key in self._landmarks_cache:
            return self._landmarks_cache[cache_key]

        if self.detector is None:
            self._init_detector()
            if self.detector is None:
                return []

        rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        detection = self.detector.detect(mp_img)
        faces_landmarks = []
        if detection and detection.face_landmarks:
            for face in detection.face_landmarks:
                pts = np.array([(lm.x, lm.y) for lm in face], dtype=np.float32)
                faces_landmarks.append(pts)

        if cache_key:
            if len(self._landmarks_cache) > 50:
                self._landmarks_cache.clear()
            self._landmarks_cache[cache_key] = faces_landmarks

        return faces_landmarks

    def parse_neck_mask(self, img_bgr, face_pts):
        """
        Extracts semantic neck and collar skin region using BiSeNet when available,
        fused with an adaptive anatomical neck extension and skin-chrominance matching.
        Eliminates the 'white face, yellow neck' boundary seam.
        """
        h, w = img_bgr.shape[:2]
        neck_mask = np.zeros((h, w), dtype=np.uint8)
        try:
            x_min, y_min = np.min(face_pts, axis=0)
            x_max, y_max = np.max(face_pts, axis=0)
            fw = float(x_max - x_min)
            fh = float(y_max - y_min)
            if fw < 10 or fh < 10:
                return neck_mask

            chin = face_pts[152]
            left_jaw = face_pts[397]
            right_jaw = face_pts[172]
            jw = float(np.linalg.norm(left_jaw - right_jaw))

            # 1. BiSeNet 19-class semantic neck parsing (Label 14 = Neck)
            if self.bisenet_sess is not None:
                pad_x = fw * 0.45
                pad_y_top = fh * 0.35
                pad_y_bot = fh * 1.15
                crop_x1 = max(0, int(x_min - pad_x))
                crop_y1 = max(0, int(y_min - pad_y_top))
                crop_x2 = min(w, int(x_max + pad_x))
                crop_y2 = min(h, int(y_max + pad_y_bot))

                roi = img_bgr[crop_y1:crop_y2, crop_x1:crop_x2]
                roi_h, roi_w = roi.shape[:2]
                if roi_h > 20 and roi_w > 20:
                    blob = cv2.resize(roi, (512, 512))
                    blob = cv2.cvtColor(blob, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
                    blob = (blob - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
                    blob = np.transpose(blob, (2, 0, 1))[None, ...].astype(np.float32)
                    out = self.bisenet_sess.run(None, {'input': blob})[0]
                    parsed_512 = np.argmax(out[0], axis=0).astype(np.uint8)
                    parsed_roi = cv2.resize(parsed_512, (roi_w, roi_h), interpolation=cv2.INTER_NEAREST)
                    bisenet_neck = (parsed_roi == 14).astype(np.uint8)
                    neck_mask[crop_y1:crop_y2, crop_x1:crop_x2] = np.maximum(
                        neck_mask[crop_y1:crop_y2, crop_x1:crop_x2], bisenet_neck * 255
                    )

            # 2. Anatomical Neck Polygon Corridor:
            # Extends from jawline points downward by up to 0.85 * fh to guarantee
            # complete coverage of throat and upper chest even if BiSeNet has gaps.
            jaw_indices = [58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397]
            jaw_pts = [face_pts[idx] for idx in jaw_indices if idx < len(face_pts)]
            if len(jaw_pts) >= 4:
                top_head = face_pts[10] if 10 < len(face_pts) else np.array([x_min + fw * 0.5, y_min])
                v_axis = chin - top_head
                norm_axis = np.linalg.norm(v_axis)
                if norm_axis > 1.0:
                    v_down = v_axis / norm_axis
                else:
                    v_down = np.array([0.0, 1.0])
                v_right = np.array([-v_down[1], v_down[0]])

                neck_len = min(float(h - chin[1] - 1), max(25.0, fh * 0.85))
                bot_center = chin + v_down * neck_len
                bot_left = bot_center - v_right * (jw * 0.65)
                bot_right = bot_center + v_right * (jw * 0.65)

                neck_poly = np.array(
                    jaw_pts + [bot_left, bot_right, jaw_pts[0]], dtype=np.int32
                )
                geom_mask = np.zeros((h, w), dtype=np.uint8)
                cv2.fillPoly(geom_mask, [neck_poly], 255)
                neck_mask = np.maximum(neck_mask, geom_mask)
        except Exception as exc:
            print(f"[BeautyEngine] parse_neck_mask note: {exc}")
        return neck_mask

    def detect_glasses(self, img_bgr):
        """
        Fast semantic eyeglasses detection on captured face via CelebAMask-HQ BiSeNet (class 6 = eye_g).
        Returns dict with detected, has_glasses, ratio, reason.
        """
        if img_bgr is None or img_bgr.size == 0:
            return {"success": False, "detected": False, "has_glasses": False, "ratio": 0.0, "reason": "invalid_image"}

        h, w = img_bgr.shape[:2]
        landmarks_list = self.get_landmarks(img_bgr)
        if not landmarks_list:
            return {"success": True, "detected": False, "has_glasses": False, "ratio": 0.0, "reason": "no_face"}

        # Primary face (largest bbox)
        primary_pts = None
        max_area = -1.0
        for pts in landmarks_list:
            area = float((pts[:, 0].max() - pts[:, 0].min()) * (pts[:, 1].max() - pts[:, 1].min()))
            if area > max_area:
                max_area = area
                primary_pts = pts

        if primary_pts is None:
            return {"success": True, "detected": False, "has_glasses": False, "ratio": 0.0, "reason": "no_face"}

        if self.bisenet_sess is None:
            return {"success": True, "detected": True, "has_glasses": False, "ratio": 0.0, "reason": "bisenet_unavailable"}

        face_pts = primary_pts * np.array([w, h], dtype=np.float32)
        x_min, x_max = float(face_pts[:, 0].min()), float(face_pts[:, 0].max())
        y_min, y_max = float(face_pts[:, 1].min()), float(face_pts[:, 1].max())
        fw = max(20.0, x_max - x_min)
        fh = max(20.0, y_max - y_min)

        crop_x1 = max(0, int(x_min - fw * 0.35))
        crop_y1 = max(0, int(y_min - fh * 0.30))
        crop_x2 = min(w, int(x_max + fw * 0.35))
        crop_y2 = min(h, int(y_max + fh * 0.30))
        roi = img_bgr[crop_y1:crop_y2, crop_x1:crop_x2]
        roi_h, roi_w = roi.shape[:2]
        if roi_h < 24 or roi_w < 24:
            return {"success": True, "detected": True, "has_glasses": False, "ratio": 0.0, "reason": "face_too_small"}

        blob = cv2.resize(roi, (512, 512), interpolation=cv2.INTER_LINEAR)
        blob = cv2.cvtColor(blob, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        blob = (blob - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
        blob = np.transpose(blob, (2, 0, 1))[None, ...].astype(np.float32)
        out = self.bisenet_sess.run(None, {'input': blob})[0]
        parsed_512 = np.argmax(out[0], axis=0).astype(np.uint8)

        # Evaluate eye-band in 512x512 parsed space
        ey_top = max(0, int(((min(float(face_pts[70][1]), float(face_pts[300][1]), float(face_pts[105][1]), float(face_pts[334][1])) - fh * 0.06) - crop_y1) * 512.0 / roi_h))
        ey_bot = min(512, int(((max(float(face_pts[145][1]), float(face_pts[374][1]), float(face_pts[195][1])) + fh * 0.05) - crop_y1) * 512.0 / roi_h))
        ex_left = max(0, int(((min(float(face_pts[33][0]), float(face_pts[130][0])) - fw * 0.10) - crop_x1) * 512.0 / roi_w))
        ex_right = min(512, int(((max(float(face_pts[263][0]), float(face_pts[359][0])) + fw * 0.10) - crop_x1) * 512.0 / roi_w))

        if ey_bot <= ey_top + 4 or ex_right <= ex_left + 8:
            ey_top, ey_bot, ex_left, ex_right = 0, 512, 0, 512

        eye_band = parsed_512[ey_top:ey_bot, ex_left:ex_right]
        eye_g_mask = (eye_band == 6).astype(np.uint8)
        eye_g_pixels = int(np.count_nonzero(eye_g_mask))
        band_area = max(1, int(eye_band.shape[0] * eye_band.shape[1]))
        ratio = float(eye_g_pixels) / float(band_area)

        eye_pixels = int(np.count_nonzero(np.isin(eye_band, [4, 5])))
        has_glasses = bool(ratio >= 0.035 or (eye_g_pixels >= 180 and ratio >= 0.020))

        return {
            "success": True,
            "detected": True,
            "has_glasses": has_glasses,
            "ratio": round(ratio, 4),
            "eye_g_pixels": eye_g_pixels,
            "eye_pixels": eye_pixels,
            "reason": "glasses_detected" if has_glasses else "ok",
        }

    def _build_semantic_skin_mask(self, img_bgr, faces_landmarks, cache_key=None, eye_k=0.0, slim_k=0.0):
        """Build a tight pixel-accurate skin mask excluding hair, background, clothes, eyes, brows, and lips."""
        h, w = img_bgr.shape[:2]
        full_cache_key = (cache_key, round(float(eye_k), 3), round(float(slim_k), 3), w, h) if cache_key else None
        if full_cache_key and full_cache_key in self._skin_mask_cache:
            return self._skin_mask_cache[full_cache_key]

        mask = np.zeros((h, w), dtype=np.float32)
        contour_indices = [
            10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
            397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
            172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
        ]
        protected_polys = [
            [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
            [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
            [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
            [336, 296, 334, 293, 300, 276, 283, 282, 295, 285],
            [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
        ]

        for norm_pts in faces_landmarks:
            pts_px = norm_pts * np.array([w, h], dtype=np.float32)
            x_min, y_min = float(pts_px[:, 0].min()), float(pts_px[:, 1].min())
            x_max, y_max = float(pts_px[:, 0].max()), float(pts_px[:, 1].max())
            fw = max(20.0, x_max - x_min)
            fh = max(20.0, y_max - y_min)

            used_bisenet = False
            if self.bisenet_sess is not None:
                try:
                    crop_x1 = max(0, int(x_min - fw * 0.35))
                    crop_y1 = max(0, int(y_min - fh * 0.30))
                    crop_x2 = min(w, int(x_max + fw * 0.35))
                    crop_y2 = min(h, int(y_max + fh * 0.85))
                    roi = img_bgr[crop_y1:crop_y2, crop_x1:crop_x2]
                    roi_h, roi_w = roi.shape[:2]
                    if roi_h > 20 and roi_w > 20:
                        blob = cv2.resize(roi, (512, 512), interpolation=cv2.INTER_LINEAR)
                        blob = cv2.cvtColor(blob, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
                        blob = (blob - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
                        blob = np.transpose(blob, (2, 0, 1))[None, ...].astype(np.float32)
                        out = self.bisenet_sess.run(None, {"input": blob})[0]
                        parsed_512 = np.argmax(out[0], axis=0).astype(np.uint8)
                        # CelebAMask-HQ outer head/neck silhouette: face(1), brows(2,3), eyes(4,5), nose(10), neck(14), ears(7,8),
                        # while strictly excluding background(0), glasses(6), cloth(16), hair(17), hat(18) to prevent background/collar halo.
                        skin_512 = np.zeros((512, 512), dtype=np.float32)
                        skin_512[np.isin(parsed_512, [1, 2, 3, 4, 5, 10])] = 1.0
                        skin_512[parsed_512 == 14] = 0.82
                        skin_512[(parsed_512 == 7) | (parsed_512 == 8)] = 0.55
                        skin_512[np.isin(parsed_512, [11, 12, 13])] = 0.20
                        # Erode non-skin boundary slightly so background/hair/clothes never bleed into face skin
                        non_skin = (parsed_512 == 0) | (parsed_512 == 16) | (parsed_512 == 17) | (parsed_512 == 18)
                        non_skin_dil = cv2.dilate(non_skin.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
                        skin_512[non_skin_dil] = 0.0
                        skin_512 = cv2.GaussianBlur(skin_512, (11, 11), 0)
                        skin_roi = cv2.resize(skin_512, (roi_w, roi_h), interpolation=cv2.INTER_LINEAR)
                        mask[crop_y1:crop_y2, crop_x1:crop_x2] = np.maximum(
                            mask[crop_y1:crop_y2, crop_x1:crop_x2], skin_roi
                        )
                        used_bisenet = True
                except Exception as exc:
                    print(f"[BeautyEngine] BiSeNet skin mask fallback: {exc}")

            if not used_bisenet:
                poly_mask = np.zeros((h, w), dtype=np.uint8)
                contour_pts = np.array([pts_px[i] for i in contour_indices if i < len(pts_px)], dtype=np.int32)
                if len(contour_pts) >= 3:
                    cv2.fillPoly(poly_mask, [contour_pts], 255)
                for p_idx in protected_polys:
                    p_pts = np.array([pts_px[i] for i in p_idx if i < len(pts_px)], dtype=np.int32)
                    if len(p_pts) >= 3:
                        cv2.fillPoly(poly_mask, [p_pts], 0)
                k = max(9, int(round(min(fw, fh) * 0.08)) | 1)
                poly_f = cv2.GaussianBlur(poly_mask.astype(np.float32) / 255.0, (k, k), 0)
                mask = np.maximum(mask, poly_f)

        if full_cache_key:
            if len(self._skin_mask_cache) > 20:
                self._skin_mask_cache.clear()
            self._skin_mask_cache[full_cache_key] = mask
        return mask

    def apply_retouch(self, img_bgr, faces_landmarks, eye=15, slim=15, smooth=30, white=25, rosy=20, clarity=15, cache_key=None):
        """
        Applies parameterized beauty retouching to all faces in img_bgr.
        Uses a unified continuous C2 deformation field and additive skin tone blending.
        Zero boundary seams, zero brightness steps, zero layer misalignments.
        """
        h, w = img_bgr.shape[:2]
        eye_k = max(0.0, min(100.0, float(eye))) / 100.0
        slim_k = max(0.0, min(100.0, float(slim))) / 100.0
        smooth_k = max(0.0, min(100.0, float(smooth))) / 100.0
        white_k = max(0.0, min(100.0, float(white))) / 100.0
        rosy_k = max(0.0, min(100.0, float(rosy))) / 100.0
        clarity_k = max(0.0, min(100.0, float(clarity))) / 100.0

        has_faces = len(faces_landmarks) > 0

        # Step 1: Unified Continuous Deformation Field matched 1:1 to WebGL beautyGl.js
        warped = img_bgr

        if has_faces and (eye_k > 0.001 or slim_k > 0.001):
            warp_patches = []
            wx1, wy1, wx2, wy2 = w, h, 0, 0

            for norm_pts in faces_landmarks:
                coords = norm_pts * np.array([w, h], dtype=np.float32)
                fx_min = float(coords[:, 0].min())
                fx_max = float(coords[:, 0].max())
                fy_min = float(coords[:, 1].min())
                fy_max = float(coords[:, 1].max())
                face_w_px = max(20.0, fx_max - fx_min)
                face_h_px = max(20.0, fy_max - fy_min)
                face_cx = (fx_min + fx_max) * 0.5

                # 1.1 V-Line Jawline & Chin Slimming (exact WebGL radius & C2 polynomial falloff)
                if slim_k > 0.001:
                    jaw_r = max(12.0, face_w_px * 0.45)
                    jaw_shift = slim_k * (face_w_px * 0.090)
                    jaw_left = coords[172]
                    jaw_right = coords[397]
                    left_dir = 1.0 if float(jaw_left[0]) < face_cx else -1.0
                    right_dir = 1.0 if float(jaw_right[0]) < face_cx else -1.0

                    for pt, s_dir in [(jaw_left, left_dir), (jaw_right, right_dir)]:
                        px, py = float(pt[0]), float(pt[1])
                        edge_margin = min(px, py, float(w) - px, float(h) - py)
                        edge_factor = float(np.clip(edge_margin / max(jaw_r, 1.0), 0.0, 1.0))
                        if edge_factor < 0.15:
                            continue
                        bx1, bx2 = max(0, int(px - jaw_r)), min(w, int(px + jaw_r + 1))
                        by1, by2 = max(0, int(py - jaw_r)), min(h, int(py + jaw_r + 1))
                        if bx2 <= bx1 or by2 <= by1:
                            continue
                        gx, gy = np.meshgrid(
                            np.arange(bx1, bx2, dtype=np.float32),
                            np.arange(by1, by2, dtype=np.float32),
                        )
                        dist = np.sqrt((gx - px) ** 2 + (gy - py) ** 2)
                        c_mask = dist < jaw_r
                        if np.any(c_mask):
                            w_c2 = (1.0 - (dist[c_mask] / jaw_r) ** 2) ** 2
                            dx_p = np.zeros(dist.shape, dtype=np.float32)
                            dx_p[c_mask] = (s_dir * jaw_shift * edge_factor) * w_c2
                            warp_patches.append((by1, by2, bx1, bx2, dx_p, None))
                            wx1, wy1 = min(wx1, bx1), min(wy1, by1)
                            wx2, wy2 = max(wx2, bx2), max(wy2, by2)

                    # Chin vertical taper matching beautyGl.js u_chin_shift
                    chin = coords[152]
                    chin_r = max(10.0, face_w_px * 0.30)
                    chin_shift = slim_k * (face_h_px * 0.035)
                    cx_c, cy_c = float(chin[0]), float(chin[1])
                    c_edge = float(np.clip(min(cx_c, cy_c, float(w) - cx_c, float(h) - cy_c) / max(chin_r, 1.0), 0.0, 1.0))
                    if c_edge >= 0.15:
                        bx1, bx2 = max(0, int(cx_c - chin_r)), min(w, int(cx_c + chin_r + 1))
                        by1, by2 = max(0, int(cy_c - chin_r)), min(h, int(cy_c + chin_r + 1))
                        if bx2 > bx1 and by2 > by1:
                            gx, gy = np.meshgrid(
                                np.arange(bx1, bx2, dtype=np.float32),
                                np.arange(by1, by2, dtype=np.float32),
                            )
                            dist = np.sqrt((gx - cx_c) ** 2 + (gy - cy_c) ** 2)
                            c_mask = dist < chin_r
                            if np.any(c_mask):
                                w_c2 = (1.0 - (dist[c_mask] / chin_r) ** 2) ** 2
                                dy_p = np.zeros(dist.shape, dtype=np.float32)
                                dy_p[c_mask] = -(chin_shift * c_edge) * w_c2
                                warp_patches.append((by1, by2, bx1, bx2, None, dy_p))
                                wx1, wy1 = min(wx1, bx1), min(wy1, by1)
                                wx2, wy2 = max(wx2, bx2), max(wy2, by2)

                # 1.2 Eye Enlargement (exact WebGL radius max(0.055*W, width*1.65) and eye_k * 0.45)
                if eye_k > 0.001:
                    left_iris = coords[468]
                    right_iris = coords[473]
                    eye_w_l = abs(float(coords[133][0] - coords[33][0]))
                    eye_w_r = abs(float(coords[362][0] - coords[263][0]))
                    radius_l = max(0.055 * float(w), eye_w_l * 1.65)
                    radius_r = max(0.055 * float(w), eye_w_r * 1.65)
                    alpha_eye = eye_k * 0.45

                    for iris, r in [(left_iris, radius_l), (right_iris, radius_r)]:
                        cx, cy = float(iris[0]), float(iris[1])
                        eye_edge_factor = float(np.clip(
                            min(cx, cy, float(w) - cx, float(h) - cy) / max(r, 1.0),
                            0.0,
                            1.0,
                        ))
                        if eye_edge_factor < 0.20:
                            continue
                        bx1, bx2 = max(0, int(cx - r)), min(w, int(cx + r + 1))
                        by1, by2 = max(0, int(cy - r)), min(h, int(cy + r + 1))
                        if bx2 <= bx1 or by2 <= by1:
                            continue

                        gx, gy = np.meshgrid(
                            np.arange(bx1, bx2, dtype=np.float32),
                            np.arange(by1, by2, dtype=np.float32),
                        )
                        dist = np.sqrt((gx - cx) ** 2 + (gy - cy) ** 2)
                        e_mask = (dist < r) & (dist > 0.1)
                        if not np.any(e_mask):
                            continue

                        factor = alpha_eye * eye_edge_factor * ((1.0 - dist[e_mask] / r) ** 1.6)
                        dx_p = np.zeros(dist.shape, dtype=np.float32)
                        dy_p = np.zeros(dist.shape, dtype=np.float32)
                        dx_p[e_mask] = (gx[e_mask] - cx) * factor
                        dy_p[e_mask] = (gy[e_mask] - cy) * factor
                        warp_patches.append((by1, by2, bx1, bx2, dx_p, dy_p))
                        wx1, wy1 = min(wx1, bx1), min(wy1, by1)
                        wx2, wy2 = max(wx2, bx2), max(wy2, by2)

            if warp_patches and wx2 > wx1 and wy2 > wy1:
                disp_x_roi = np.zeros((wy2 - wy1, wx2 - wx1), dtype=np.float32)
                disp_y_roi = np.zeros((wy2 - wy1, wx2 - wx1), dtype=np.float32)
                for by1, by2, bx1, bx2, dx_p, dy_p in warp_patches:
                    if dx_p is not None:
                        disp_x_roi[by1 - wy1:by2 - wy1, bx1 - wx1:bx2 - wx1] += dx_p
                    if dy_p is not None:
                        disp_y_roi[by1 - wy1:by2 - wy1, bx1 - wx1:bx2 - wx1] += dy_p
                grid_roi_x, grid_roi_y = np.meshgrid(
                    np.arange(wx1, wx2, dtype=np.float32), np.arange(wy1, wy2, dtype=np.float32)
                )
                map_x = np.clip(grid_roi_x - disp_x_roi, 0.0, float(w - 1))
                map_y = np.clip(grid_roi_y - disp_y_roi, 0.0, float(h - 1))
                warped = img_bgr.copy()
                warped[wy1:wy2, wx1:wx2] = cv2.remap(
                    img_bgr,
                    map_x,
                    map_y,
                    interpolation=cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_REPLICATE,
                )

        if smooth_k <= 0.001 and white_k <= 0.001 and rosy_k <= 0.001 and clarity_k <= 0.001:
            return warped

        # Never whiten/blur the background when no face is detected in the image
        if not has_faces:
            return warped

        # Step 2: Semantic + Chrominance Skin Mask & Retouching restricted to Face+Neck Union ROI
        def _smoothstep(edge0, edge1, x):
            t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
            return t * t * (3.0 - 2.0 * t)

        semantic_mask_full = self._build_semantic_skin_mask(warped, faces_landmarks, cache_key=cache_key, eye_k=eye_k, slim_k=slim_k)

        # Compute union ROI around all faces (padded for neck) so background pixels incur zero compute
        rx1, ry1, rx2, ry2 = w, h, 0, 0
        for norm_pts in faces_landmarks:
            fx1 = float(norm_pts[:, 0].min()) * w
            fx2 = float(norm_pts[:, 0].max()) * w
            fy1 = float(norm_pts[:, 1].min()) * h
            fy2 = float(norm_pts[:, 1].max()) * h
            fw_f = max(20.0, fx2 - fx1)
            fh_f = max(20.0, fy2 - fy1)
            rx1 = min(rx1, max(0, int(fx1 - fw_f * 0.45)))
            ry1 = min(ry1, max(0, int(fy1 - fh_f * 0.35)))
            rx2 = max(rx2, min(w, int(fx2 + fw_f * 0.45)))
            ry2 = max(ry2, min(h, int(fy2 + fh_f * 0.90)))
        if rx2 <= rx1 or ry2 <= ry1:
            return warped

        rw = rx2 - rx1
        rh = ry2 - ry1
        semantic_mask = semantic_mask_full[ry1:ry2, rx1:rx2]
        if float(semantic_mask.max()) <= 1e-4:
            return warped

        rgb = warped[ry1:ry2, rx1:rx2, ::-1].astype(np.float32) / 255.0
        r_c = rgb[:, :, 0]
        g_c = rgb[:, :, 1]
        b_c = rgb[:, :, 2]

        cr = 0.5 + 0.5 * r_c - 0.4187 * g_c - 0.0813 * b_c
        cb = 0.5 - 0.1687 * r_c - 0.3313 * g_c + 0.5 * b_c
        max_c = np.maximum(np.maximum(r_c, g_c), b_c)
        min_c = np.minimum(np.minimum(r_c, g_c), b_c)
        sat = max_c - min_c

        has_skin_color = _smoothstep(0.035, 0.11, sat)
        warm_skin = _smoothstep(-0.04, 0.025, r_c - b_c)
        is_skin = (
            has_skin_color
            * warm_skin
            * _smoothstep(0.485, 0.520, cr) * (1.0 - _smoothstep(0.68, 0.72, cr))
            * _smoothstep(0.27, 0.31, cb) * (1.0 - _smoothstep(0.49, 0.53, cb))
        )

        t_zone_mask = np.zeros((rh, rw), dtype=np.float32)
        contour_cheek_mask = np.zeros((rh, rw), dtype=np.float32)

        if clarity_k > 0.001:
            ys_grid = (np.arange(ry1, ry2, dtype=np.float32) + 0.5) / float(h)
            xs_grid = (np.arange(rx1, rx2, dtype=np.float32) + 0.5) / float(w)
            for norm_pts in faces_landmarks:
                nx_min, nx_max = float(norm_pts[:, 0].min()), float(norm_pts[:, 0].max())
                ny_min, ny_max = float(norm_pts[:, 1].min()), float(norm_pts[:, 1].max())
                cx_n = (nx_min + nx_max) * 0.5
                cy_n = (ny_min + ny_max) * 0.5
                fw_n = max(1e-3, (nx_max - nx_min) * 0.52)
                fh_n = max(1e-3, (ny_max - ny_min) * 0.55)

                df_x = (xs_grid[None, :] - cx_n)
                df_y = (ys_grid[:, None] - cy_n)
                t_x = np.abs(df_x) / max(1e-3, fw_n * 0.45)
                t_y = df_y / max(1e-3, fh_n * 1.1)
                tz = (1.0 - _smoothstep(0.0, 1.0, t_x)) * _smoothstep(-1.0, -0.1, t_y) * (1.0 - _smoothstep(0.2, 0.7, t_y))
                t_zone_mask = np.maximum(t_zone_mask, tz)
                cx_c = _smoothstep(0.55, 1.0, np.abs(df_x) / max(1e-3, fw_n))
                contour_cheek_mask = np.maximum(contour_cheek_mask, cx_c * semantic_mask * is_skin)

        # Combine semantic face mask with chrominance gate (0.30 floor inside verified semantic skin keeps shadows smooth)
        skin_weight = semantic_mask * (0.30 + 0.70 * is_skin)

        # Step 3: 8-Tap Concentric Bilateral Skin Smoothing & Dual-Band Pore Reconstruction (ROI only)
        textured_skin = rgb.copy()
        high_pass = np.zeros_like(rgb)
        if smooth_k > 0.001 or clarity_k > 0.001:
            scale_step = max(1.0, float(min(w, h)) / 720.0)
            step_ortho = max(2, int(round((2.0 + smooth_k * 3.0) * scale_step)))
            step_diag = max(3, int(round(step_ortho * 1.7)))
            taps = [
                (step_ortho, 0, 1.0),
                (-step_ortho, 0, 1.0),
                (0, step_ortho, 1.0),
                (0, -step_ortho, 1.0),
                (step_diag, step_diag, 0.75),
                (-step_diag, step_diag, 0.75),
                (step_diag, -step_diag, 0.75),
                (-step_diag, -step_diag, 0.75),
            ]
            pad_max = step_diag
            rgb_pad = np.pad(rgb, ((pad_max, pad_max), (pad_max, pad_max), (0, 0)), mode="edge")
            acc = rgb.copy()
            w_acc = np.ones((rh, rw), dtype=np.float32)
            for dx, dy, mul in taps:
                sample = rgb_pad[pad_max + dy:pad_max + dy + rh, pad_max + dx:pad_max + dx + rw, :]
                diff = sample - rgb
                dist2 = np.sum(diff * diff, axis=2)
                w_tap = np.exp(-dist2 * 55.0) * mul
                acc += sample * w_tap[:, :, None]
                w_acc += w_tap

            smooth_color = acc / np.maximum(1e-4, w_acc[:, :, None])
            high_pass = rgb - smooth_color

            fine_pores = np.clip(high_pass, -0.025, 0.025)
            coarse_bumps = high_pass - fine_pores
            fine_weight = 0.35 + (0.12 - 0.35) * smooth_k
            coarse_weight = 0.10 * (1.0 - smooth_k)
            smoothed = smooth_color + fine_pores * fine_weight + coarse_bumps * coarse_weight
            textured_skin = rgb * (1.0 - smooth_k) + smoothed * smooth_k

        # Step 4: Natural Luminous Skin Whitening (Soft-Knee Midtone Lift + Bounded De-Yellowing + Highlight Protection)
        toned = textured_skin.copy()
        if white_k > 0.001 or rosy_k > 0.001:
            tr = textured_skin[:, :, 0]
            tg = textured_skin[:, :, 1]
            tb = textured_skin[:, :, 2]

            # 4.1 Subtle bounded de-yellowing (preserves natural warm skin undertone R > G > B, never chalky/gray)
            yellow_excess = np.maximum(0.0, np.minimum(tr, tg) - tb)
            deyellow = white_k * 0.36
            tb_new = tb + yellow_excess * deyellow
            tg_new = tg - yellow_excess * (deyellow * 0.08)

            toned[:, :, 1] = tg_new
            toned[:, :, 2] = tb_new

            # 4.2 Highlight-protected perceptual midtone lift (uses max channel peak so bright skin never clips at 255)
            lum = 0.299 * tr + 0.587 * tg + 0.114 * tb
            peak = np.maximum(np.maximum(tr, tg), tb)
            hl_protect = (1.0 - _smoothstep(0.54, 0.94, peak)) * _smoothstep(0.02, 0.14, lum)
            mid_bell = np.clip(lum * (1.0 - lum) * 4.0, 0.0, 1.0) * (1.0 - _smoothstep(0.75, 0.98, peak))
            gain = 1.0 + white_k * 0.28 * hl_protect
            toned = toned * gain[:, :, None]
            # Warm-ivory translucent glow using soft screen shoulder (1 - toned) to prevent highlight clipping
            glow = np.array([0.042, 0.038, 0.035], dtype=np.float32) * white_k
            toned = toned + mid_bell[:, :, None] * glow[None, None, :] * np.maximum(0.0, 1.0 - toned)

            # 4.3 Healthy rosy peach blush (highlight-safe screen blend)
            if rosy_k > 0.001:
                rosy_tint = np.array([0.055, 0.012, 0.015], dtype=np.float32) * rosy_k
                toned = toned + mid_bell[:, :, None] * rosy_tint[None, None, :] * np.maximum(0.0, 1.0 - toned)

        blend_factor = np.clip(skin_weight, 0.0, 1.0)[:, :, None]
        final_rgb = rgb * (1.0 - blend_factor) + np.clip(toned, 0.0, 1.0) * blend_factor

        # Step 5: Stereo 3D Contouring & Clarity strictly gated by skin_weight (zero edge halo)
        if clarity_k > 0.001:
            final_rgb = final_rgb + high_pass * (clarity_k * 1.10) * skin_weight[:, :, None]
            final_rgb = final_rgb + 0.018 * (t_zone_mask * clarity_k * skin_weight)[:, :, None]
            contour_alpha = (contour_cheek_mask * clarity_k * 0.40)[:, :, None]
            final_rgb = final_rgb * (1.0 - contour_alpha) + (final_rgb * 0.91) * contour_alpha

        final_u8_rgb = np.clip(final_rgb * 255.0, 0.0, 255.0).astype(np.uint8)
        out_img = warped.copy() if warped is not img_bgr else img_bgr.copy()
        out_img[ry1:ry2, rx1:rx2] = final_u8_rgb[:, :, ::-1]
        return out_img

    def process_image(self, input_path, output_path, eye=15, slim=15, smooth=30, white=25, rosy=20, clarity=15, preview=False, preview_max=960):
        """
        High-level image processing pipeline with dual-mode execution (preview vs bake).
        """
        t0 = time.time()
        if not os.path.isfile(input_path):
            return {"success": False, "error": f"Input image not found: {input_path}"}

        img = cv_read_image(input_path)
        if img is None:
            return {"success": False, "error": f"Failed to load image: {input_path}"}

        h, w = img.shape[:2]

        # Landmark caching key based on original image file status
        stat = os.stat(input_path)
        cache_key = f"{os.path.abspath(input_path)}_{stat.st_mtime}_{stat.st_size}"

        # Detect landmarks
        norm_landmarks = self.get_landmarks(img, cache_key=cache_key)

        # Scale down for ultra-fast slider preview if requested
        if preview and max(h, w) > preview_max:
            scale = float(preview_max) / float(max(h, w))
            new_w = int(round(w * scale))
            new_h = int(round(h * scale))
            proc_img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)
        else:
            proc_img = img

        # Apply retouching
        retouched = self.apply_retouch(
            proc_img,
            norm_landmarks,
            eye=eye,
            slim=slim,
            smooth=smooth,
            white=white,
            rosy=rosy,
            clarity=clarity,
            cache_key=cache_key
        )

        # Save output image
        quality = 85 if preview else 95
        success = cv_write_image(output_path, retouched, quality=quality)
        elapsed_ms = (time.time() - t0) * 1000.0

        if not success:
            return {"success": False, "error": f"Failed to write output image: {output_path}"}

        return {
            "success": True,
            "output": os.path.abspath(output_path),
            "num_faces": len(norm_landmarks),
            "preview": bool(preview),
            "time_ms": round(elapsed_ms, 1),
            "params": {
                "eye": eye,
                "slim": slim,
                "smooth": smooth,
                "white": white,
                "rosy": rosy,
                "clarity": clarity,
            }
        }


def main():
    parser = argparse.ArgumentParser(description="Photobooth AI Beauty Core CLI")
    parser.add_argument("--input", "-i", required=True, help="Input image path")
    parser.add_argument("--output", "-o", required=False, default="", help="Output image path")
    parser.add_argument("--check-glasses", action="store_true", help="Detect whether primary face is wearing glasses")
    parser.add_argument("--eye", type=float, default=15, help="Eye enlargement (0-100)")
    parser.add_argument("--slim", type=float, default=15, help="Face slimming (0-100)")
    parser.add_argument("--smooth", type=float, default=30, help="Skin smoothing (0-100)")
    parser.add_argument("--white", type=float, default=25, help="Skin whitening (0-100)")
    parser.add_argument("--rosy", type=float, default=20, help="Rosy blush (0-100)")
    parser.add_argument("--clarity", type=float, default=15, help="Clarity & Contour (0-100)")
    parser.add_argument("--preview", action="store_true", help="Generate fast preview (<=960px)")
    parser.add_argument("--preview-max", type=int, default=960, help="Max preview dimension")
    args = parser.parse_args()

    engine = BeautyEngine()
    import json
    if args.check_glasses:
        img = cv_read_image(args.input)
        res = engine.detect_glasses(img)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        sys.exit(0 if res.get("success") else 1)

    if not args.output:
        print(json.dumps({"success": False, "error": "--output is required"}, ensure_ascii=False))
        sys.exit(1)

    res = engine.process_image(
        args.input,
        args.output,
        eye=args.eye,
        slim=args.slim,
        smooth=args.smooth,
        white=args.white,
        rosy=args.rosy,
        clarity=args.clarity,
        preview=args.preview,
        preview_max=args.preview_max,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    sys.exit(0 if res.get("success") else 1)


if __name__ == "__main__":
    main()
