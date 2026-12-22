#!/usr/bin/env python3
"""Photobooth SOTA AI 人像抠图核心模块.

已全面升级为当前计算机视觉界最顶级的两大 SOTA 开源模型：
1. BiRefNet (BiRefNet-Portrait):
   - 专为人像发丝与边缘半透明细节优化，发丝缕空精度极高。
   - 【最适合场景】：半身照、自拍照、大头贴、披肩散发、近景肖像。
2. RMBG-2.0 (BRIA RMBG-2.0):
   - 商业级通用高清去底模型，主体识别稳定，严防误扣衣服与身体。
   - 【最适合场景】：全身照、站姿、多人合影、复杂服装与手势、杂乱背景。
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

# Keep OpenMP and MKL worker threads active during inference bursts for full multi-core utilization
os.environ["OMP_WAIT_POLICY"] = "ACTIVE"
os.environ["KMP_BLOCKTIME"] = "50"

VALID_CPU_USAGE_TIERS = (20, 40, 60, 80, 100)
VALID_DEVICE_MODES = ("auto", "gpu", "cuda", "directml", "cpu")


def optimize_windows_cpu_scheduling():
    """Disable Windows 11 EcoQoS background throttling and elevate priority to maximize P+E core boost."""
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel32.SetPriorityClass.restype = wintypes.BOOL
        kernel32.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        kernel32.SetProcessInformation.restype = wintypes.BOOL
        handle = kernel32.GetCurrentProcess()

        # ABOVE_NORMAL_PRIORITY_CLASS = 0x00008000 (keeps UI responsive while preventing background throttling)
        ok_prio = bool(kernel32.SetPriorityClass(handle, 0x00008000))

        # ProcessPowerThrottling = 4, PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1
        class PROCESS_POWER_THROTTLING_STATE(ctypes.Structure):
            _fields_ = [
                ("Version", wintypes.ULONG),
                ("ControlMask", wintypes.ULONG),
                ("StateMask", wintypes.ULONG),
            ]

        state = PROCESS_POWER_THROTTLING_STATE(1, 0x1, 0x0)
        ok_qos = bool(kernel32.SetProcessInformation(handle, 4, ctypes.byref(state), ctypes.sizeof(state)))
        return ok_prio or ok_qos
    except Exception:
        return False


def _configure_cpu_session_options(opts, threads, ort_mod):
    """Apply aggressive multi-core CPU execution options for hybrid P+E core CPUs."""
    t = max(1, min(get_system_cpu_count(), int(threads)))
    opts.intra_op_num_threads = t
    if t >= 8:
        opts.inter_op_num_threads = 2
        opts.execution_mode = ort_mod.ExecutionMode.ORT_PARALLEL
    else:
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort_mod.ExecutionMode.ORT_SEQUENTIAL
    opts.enable_mem_pattern = True
    opts.graph_optimization_level = ort_mod.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
    opts.add_session_config_entry("session.inter_op.allow_spinning", "1")
    opts.add_session_config_entry("session.set_denormal_as_zero", "1")


def _sigmoid_f32(x):
    x_c = np.clip(x.astype(np.float32), -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-x_c))


def _map_prob_to_soft_alpha_u8(prob_f32, out_w, out_h):
    """Preserve native sub-pixel hair & clothing alpha gradients without cubic S-curve hardening or Lanczos ringing."""
    import cv2
    low_th, high_th = 0.012, 0.985
    norm = np.clip((prob_f32.astype(np.float32) - low_th) / (high_th - low_th), 0.0, 1.0)
    if norm.shape[1] != out_w or norm.shape[0] != out_h:
        alpha_f = cv2.resize(norm, (int(out_w), int(out_h)), interpolation=cv2.INTER_CUBIC)
    else:
        alpha_f = norm
    alpha_f = np.clip(alpha_f, 0.0, 1.0)
    alpha_f[alpha_f < 0.008] = 0.0
    alpha_f[alpha_f > 0.996] = 1.0
    return np.clip(np.rint(alpha_f * 255.0), 0, 255).astype(np.uint8)


def get_system_cpu_count():
    """Auto-detect total logical CPU threads on the current machine."""
    return max(1, int(os.cpu_count() or 4))


def snap_cpu_usage_percent(pct, default=80):
    """Snap any CPU usage percentage onto the nearest supported tier (20/40/60/80/100)."""
    try:
        val = float(pct)
    except (TypeError, ValueError):
        return default
    if val <= 30.0:
        return 20
    if val <= 50.0:
        return 40
    if val <= 70.0:
        return 60
    if val <= 90.0:
        return 80
    return 100


def percent_to_threads(pct, max_threads=None):
    """Map CPU usage tier (20/40/60/80/100%) to allocated thread count."""
    max_t = max(1, int(max_threads if max_threads is not None else get_system_cpu_count()))
    tier = snap_cpu_usage_percent(pct)
    if tier >= 100:
        return max_t
    return max(1, min(max_t, (max_t * tier + 50) // 100))


def threads_to_usage_percent(threads, max_threads=None):
    """Infer nearest CPU usage tier (20/40/60/80/100%) from a thread count."""
    max_t = max(1, int(max_threads if max_threads is not None else get_system_cpu_count()))
    try:
        t = max(1, int(threads))
    except (TypeError, ValueError):
        return 80
    return snap_cpu_usage_percent((t / float(max_t)) * 100.0)


def _read_rembg_config_text():
    cfg_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "config", "my.config.inc.php")
    if os.path.exists(cfg_path):
        with open(cfg_path, "r", encoding="utf-8") as f:
            return f.read()
    return ""


def get_persisted_cpu_usage_percent():
    try:
        content = _read_rembg_config_text()
        if content:
            import re
            m_pct = re.search(r"['\"]cpu_usage_percent['\"]\s*=>\s*(\d+)", content)
            if m_pct and int(m_pct.group(1)) > 0:
                return snap_cpu_usage_percent(int(m_pct.group(1)))
            m_thr = re.search(r"['\"]cpu_threads['\"]\s*=>\s*(\d+)", content)
            if m_thr:
                return threads_to_usage_percent(int(m_thr.group(1)), get_system_cpu_count())
    except Exception:
        pass
    return 80


def get_persisted_threads():
    max_t = get_system_cpu_count()
    try:
        content = _read_rembg_config_text()
        if content:
            import re
            m_pct = re.search(r"['\"]cpu_usage_percent['\"]\s*=>\s*(\d+)", content)
            if m_pct and int(m_pct.group(1)) > 0:
                return percent_to_threads(int(m_pct.group(1)), max_t)
            m_thr = re.search(r"['\"]cpu_threads['\"]\s*=>\s*(\d+)", content)
            if m_thr:
                val = int(m_thr.group(1))
                return max(1, min(max_t, val))
    except Exception:
        pass
    return percent_to_threads(80, max_t)


def apply_runtime_cpu_threads(threads):
    """Synchronize OpenMP/BLAS env vars, OpenCV thread pool, and PyTorch CPU threads."""
    t = max(1, min(get_system_cpu_count(), int(threads)))
    for env_key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        os.environ[env_key] = str(t)
    try:
        import cv2
        cv2.setNumThreads(t)
    except Exception:
        pass
    if "torch" in sys.modules:
        try:
            sys.modules["torch"].set_num_threads(t)
        except Exception:
            pass
    return t


def get_persisted_gpu_mode():
    try:
        content = _read_rembg_config_text()
        if content:
            import re
            m = re.search(r"['\"]gpu_mode['\"]\s*=>\s*['\"]([^'\"]+)['\"]", content)
            if m:
                val = m.group(1).lower().strip()
                if val in VALID_DEVICE_MODES:
                    return val
    except Exception:
        pass
    return "auto"


def normalize_device_mode(mode):
    value = str(mode or "auto").lower().strip()
    return value if value in VALID_DEVICE_MODES else "auto"


apply_runtime_cpu_threads(get_persisted_threads())
optimize_windows_cpu_scheduling()

import time
import hashlib
import uuid
import gc
import shutil
import numpy as np
from PIL import Image

MODELS_ROOT = os.environ.get("PHOTOBOOTH_MODELS_DIR", os.path.join(os.path.expanduser("~"), ".rembg", "models"))
BIREFNET_MODEL_PATH = os.path.join(MODELS_ROOT, "birefnet-portrait", "birefnet-portrait.onnx")
RMBG2_MODEL_PATH = os.path.join(MODELS_ROOT, "rmbg-2.0", "rmbg-2.0.onnx")

def _get_model_search_roots():
    roots = []
    if "PHOTOBOOTH_MODELS_DIR" in os.environ:
        roots.append(os.environ["PHOTOBOOTH_MODELS_DIR"])
    local_root = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "models")
    if os.path.isdir(local_root):
        roots.append(local_root)
    roots.append(os.path.join(os.path.expanduser("~"), ".rembg", "models"))
    # Deduplicate while preserving order
    seen = set()
    uniq = []
    for r in roots:
        norm = os.path.normpath(r)
        if norm not in seen:
            seen.add(norm)
            uniq.append(norm)
    return uniq

def resolve_birefnet_model_path(device_mode="auto"):
    """Find the optimal BiRefNet model. On CUDA/DirectML GPU, prioritizes FP16 for 3x speed and 60% less VRAM."""
    is_gpu = str(device_mode).lower().strip() in ("cuda", "directml", "auto")
    roots = _get_model_search_roots()
    if is_gpu:
        for r in roots:
            fp16 = os.path.join(r, "birefnet-portrait", "birefnet-portrait-fp16.onnx")
            if os.path.isfile(fp16):
                return fp16
    for r in roots:
        fp32 = os.path.join(r, "birefnet-portrait", "birefnet-portrait.onnx")
        if os.path.isfile(fp32):
            return fp32
    return BIREFNET_MODEL_PATH

def resolve_rmbg2_model_path(device_mode="auto"):
    """Find the RMBG-2.0 model path."""
    roots = _get_model_search_roots()
    for r in roots:
        fp32 = os.path.join(r, "rmbg-2.0", "rmbg-2.0.onnx")
        if os.path.isfile(fp32):
            return fp32
    return RMBG2_MODEL_PATH

def resolve_rmbg14_model_path(device_mode="auto"):
    """Find the BRIA RMBG-1.4 (bria-rmbg.onnx) fast CPU matting model path."""
    roots = _get_model_search_roots()
    for r in roots:
        fp32 = os.path.join(r, "bria-rmbg", "bria-rmbg.onnx")
        if os.path.isfile(fp32):
            return fp32
    return os.path.join(MODELS_ROOT, "bria-rmbg", "bria-rmbg.onnx")

VALID_ENGINES = ("birefnet", "rmbg2", "rmbg14")
DEFAULT_ENGINE = "rmbg14"


def configured_engine():
    import re
    match = re.search(r"""['"]engine['"]\s*=>\s*['"]([a-z0-9_\-]+)['"]""", _read_rembg_config_text())
    return ENGINE_ALIASES.get(match.group(1), DEFAULT_ENGINE) if match else DEFAULT_ENGINE


ENGINE_ALIASES = {
    "birefnet": "birefnet",
    "birefnet-portrait": "birefnet",
    "birefnet_portrait": "birefnet",
    "rmbg2": "rmbg2",
    "rmbg-2.0": "rmbg2",
    "rmbg_2": "rmbg2",
    "bria-rmbg-2.0": "rmbg2",
    "rmbg14": "rmbg14",
    "rmbg-1.4": "rmbg14",
    "bria-rmbg": "rmbg14",
    "cpu_fast": "rmbg14",
    # 兼容历史调用别名
    "rembg": "birefnet",
    "feynobg": "rmbg2",
}


def safe_exception_msg(exc):
    """Safely format exceptions on Windows to prevent UnicodeDecodeError with GBK/ANSI error bytes."""
    try:
        return str(exc)
    except Exception:
        try:
            if hasattr(exc, "args") and exc.args:
                parts = []
                for a in exc.args:
                    if isinstance(a, bytes):
                        parts.append(a.decode("gbk", errors="replace"))
                    else:
                        parts.append(repr(a))
                return " ".join(parts)
            return repr(exc)
        except Exception:
            return "Internal Execution Exception"


def get_best_providers(prefer_cpu=True, gpu_device_id=0, device_mode=None, cudnn_conv_algo_search="HEURISTIC"):
    """Return optimal execution providers for ONNX Runtime."""
    mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
    if mode == "cpu":
        return ["CPUExecutionProvider"]
    try:
        import onnxruntime as ort
        available = ort.get_available_providers()
        cuda_options = {
            "device_id": gpu_device_id,
            "cudnn_conv_algo_search": cudnn_conv_algo_search,
            "arena_extend_strategy": "kSameAsRequested",
            "do_copy_in_default_stream": True,
        }
        if mode == "cuda":
            if "CUDAExecutionProvider" not in available:
                raise RuntimeError("CUDAExecutionProvider 不可用")
            return [("CUDAExecutionProvider", cuda_options)]
        if mode == "directml":
            if "DmlExecutionProvider" not in available:
                raise RuntimeError("DmlExecutionProvider 不可用")
            return [("DmlExecutionProvider", {"device_id": gpu_device_id})]
        if mode == "gpu":
            gpu_provs = []
            if "CUDAExecutionProvider" in available:
                gpu_provs.append(("CUDAExecutionProvider", cuda_options))
            if "DmlExecutionProvider" in available:
                gpu_provs.append(("DmlExecutionProvider", {"device_id": gpu_device_id}))
            if not gpu_provs:
                raise RuntimeError("纯 GPU 模式不可用：未检测到 CUDAExecutionProvider 或 DmlExecutionProvider")
            return gpu_provs
        providers = []
        if "CUDAExecutionProvider" in available:
            providers.append(("CUDAExecutionProvider", cuda_options))
        if "DmlExecutionProvider" in available:
            providers.append(("DmlExecutionProvider", {"device_id": gpu_device_id}))
        providers.append("CPUExecutionProvider")
        return providers
    except Exception:
        if mode != "auto":
            raise
        return ["CPUExecutionProvider"]


def validate_device_mode(device_mode):
    """Validate an explicitly selected provider before changing live state."""
    mode = normalize_device_mode(device_mode)
    if mode in ("auto", "cpu"):
        return {"mode": mode, "available": True, "providers": ["CPUExecutionProvider"]}
    try:
        import onnxruntime as ort
        available = list(ort.get_available_providers())
    except Exception as exc:
        raise RuntimeError(f"无法读取 ONNX Runtime provider: {exc}") from exc
    if mode == "gpu":
        if "CUDAExecutionProvider" not in available and "DmlExecutionProvider" not in available:
            raise RuntimeError("纯 GPU 模式不可用：未检测到 CUDA 或 DirectML 推理 provider")
        return {"mode": mode, "available": True, "providers": available}
    provider = "CUDAExecutionProvider" if mode == "cuda" else "DmlExecutionProvider"
    if provider not in available:
        label = "CUDA" if mode == "cuda" else "DirectML"
        raise RuntimeError(f"{label} 推理 provider 不可用，未切换设备")
    return {"mode": mode, "available": True, "providers": available}


def _guided_edge_feather(alpha_f, guide_gray_f, radius=4, eps=1e-3):
    """Fast O(N) edge-preserving guided filter aligning alpha mattes to luminance edges."""
    import cv2
    ksize = (2 * radius + 1, 2 * radius + 1)
    mean_I = cv2.boxFilter(guide_gray_f, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(alpha_f, cv2.CV_32F, ksize)
    mean_Ip = cv2.boxFilter(guide_gray_f * alpha_f, cv2.CV_32F, ksize)
    cov_Ip = mean_Ip - mean_I * mean_p
    mean_II = cv2.boxFilter(guide_gray_f * guide_gray_f, cv2.CV_32F, ksize)
    var_I = mean_II - mean_I * mean_I
    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I
    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    return np.clip(mean_a * guide_gray_f + mean_b, 0.0, 1.0)


def _detect_portrait_head_and_skin(rgb_u8, alpha_u8):
    """Detect a padded 1:1 square head/face ROI and an illumination-invariant skin mask.

    Works reliably across underexposed indoor silhouettes and bright outdoor shots.
    Returns (head_box_tuple_or_None, skin_mask_float32_HxW).
    """
    import cv2
    h, w = alpha_u8.shape
    skin_mask = np.zeros((h, w), dtype=np.float32)
    fg = alpha_u8 > 64
    ys, xs = np.where(fg)
    if ys.size < 32:
        return None, skin_mask

    y_top = int(ys.min())
    y_bot = int(ys.max())
    fg_h = max(1, y_bot - y_top + 1)

    # Scan upper 65% of the silhouette to locate head width and neck/shoulder widening.
    scan_end = min(y_bot + 1, y_top + max(16, int(round(fg_h * 0.65))))
    row_widths = []
    row_centers = []
    row_ys = []
    for y in range(y_top, scan_end):
        row_xs = np.where(fg[y])[0]
        if row_xs.size >= 4:
            row_widths.append(int(row_xs[-1] - row_xs[0] + 1))
            row_centers.append(0.5 * float(row_xs[0] + row_xs[-1]))
            row_ys.append(y)

    head_box = None
    if row_widths:
        rw_arr = np.asarray(row_widths, dtype=np.float32)
        rc_arr = np.asarray(row_centers, dtype=np.float32)
        ry_arr = np.asarray(row_ys, dtype=np.int32)
        # Skip the top crown tip (first 15% of scanned rows) to estimate typical head width.
        n = len(rw_arr)
        head_slice_end = max(1, min(n, int(round(n * 0.38))))
        head_slice_start = min(head_slice_end - 1, int(round(n * 0.08)))
        head_w = float(np.median(rw_arr[head_slice_start:head_slice_end]))
        head_w = max(12.0, head_w)

        # Find shoulder transition where silhouette widens markedly past head width.
        shoulder_idx = None
        for i in range(head_slice_start + 1, n):
            if rw_arr[i] > head_w * 1.38:
                shoulder_idx = i
                break
        if shoulder_idx is not None:
            head_y1 = int(ry_arr[shoulder_idx])
            head_cx = float(np.median(rc_arr[:shoulder_idx]))
            raw_hw = max(head_w, float(np.percentile(rw_arr[:shoulder_idx], 85)))
        else:
            head_y1 = min(y_bot + 1, y_top + max(16, int(round(fg_h * 0.42))))
            head_cx = float(np.median(rc_arr[:max(1, int(round(n * 0.5)))]))
            raw_hw = max(head_w, float(np.percentile(rw_arr[:max(1, int(round(n * 0.5)))], 80)))

        raw_hh = max(16.0, float(head_y1 - y_top))
        side = int(round(max(raw_hw * 1.35, raw_hh * 1.18)))
        side = max(24, min(max(h, w), side))
        head_cy = y_top + raw_hh * 0.48
        hx0 = int(round(head_cx - side * 0.5))
        hy0 = int(round(head_cy - side * 0.5))
        hx0 = max(0, min(w - side, hx0)) if w >= side else 0
        hy0 = max(0, min(h - side, hy0)) if h >= side else 0
        hx1 = min(w, hx0 + side)
        hy1 = min(h, hy0 + side)
        head_box = (hx0, hy0, hx1, hy1)

    # Illumination-invariant skin detection on 1/4-scale RGB.
    sw = max(32, w // 4)
    sh = max(32, h // 4)
    rgb_sm = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
    r = rgb_sm[:, :, 0]
    g = rgb_sm[:, :, 1]
    b = rgb_sm[:, :, 2]
    rgb_sum = r + g + b
    inv_sum = 1.0 / np.maximum(rgb_sum, 1.0)
    r_n = r * inv_sum
    g_n = g * inv_sum
    b_n = b * inv_sum
    c_max = np.maximum(np.maximum(r, g), b)
    c_min = np.minimum(np.minimum(r, g), b)
    rel_chroma = (c_max - c_min) / (c_max + 6.0)

    skin_sm = (
        (rgb_sum > 36.0)
        & (r_n >= 0.365) & (r_n <= 0.565)
        & (g_n >= 0.260) & (g_n <= 0.365)
        & (b_n >= 0.130) & (b_n <= 0.315)
        & ((r_n - g_n) >= 0.030)
        & (g_n >= (b_n - 0.015))
        & (rel_chroma >= 0.09) & (rel_chroma <= 0.68)
    ).astype(np.float32)

    # Weight head ROI at 1.0, torso/lower body at 0.55 to protect face/neck/hands without
    # letting beige clothing dominate exposure sampling.
    roi_weight = np.full((sh, sw), 0.55, dtype=np.float32)
    if head_box is not None:
        hx0, hy0, hx1, hy1 = head_box
        sx0 = max(0, int(round(hx0 * sw / float(w))))
        sy0 = max(0, int(round(hy0 * sh / float(h))))
        sx1 = min(sw, int(round(hx1 * sw / float(w))))
        sy1 = min(sh, int(round(hy1 * sh / float(h))))
        roi_weight[sy0:sy1, sx0:sx1] = 1.0

    skin_sm = skin_sm * roi_weight
    skin_sm = cv2.GaussianBlur(skin_sm, (11, 11), 0)
    skin_mask = cv2.resize(skin_sm, (w, h), interpolation=cv2.INTER_LINEAR)
    return head_box, np.clip(skin_mask, 0.0, 1.0).astype(np.float32)


def clean_cutout_defringe(cutout, orig_image=None):
    """Accurately recover pure foreground colors for semi-transparent and background-contaminated
    perimeter pixels via deeper foreground seed bleeding, exterior-background spill affinity
    detection, and edge-guided alpha refinement strictly restricted to the silhouette band.
    """
    try:
        import cv2
        arr = np.array(cutout.convert("RGBA"), dtype=np.uint8)
        alpha = arr[:, :, 3].copy()
        h, w = alpha.shape

        # 1. Clean small disconnected islands / floating noise (< 0.1% of primary subject)
        bin_mask = (alpha > 16).astype(np.uint8)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, connectivity=8)
        if num_labels > 2:
            areas = stats[1:, cv2.CC_STAT_AREA]
            max_idx = np.argmax(areas) + 1
            max_area = areas[max_idx - 1]
            small = stats[:, cv2.CC_STAT_AREA] < max_area * 0.001
            small[0] = False
            alpha[small[labels]] = 0

        src_for_edge = np.asarray(orig_image.convert("RGB")) if orig_image is not None else arr[:, :, :3]
        if src_for_edge.shape[:2] != (h, w):
            src_for_edge = cv2.resize(src_for_edge, (w, h), interpolation=cv2.INTER_LINEAR)

        # Restrict ALL alpha/color modifications strictly to the exterior boundary band
        # where a real alpha gradient exists, leaving deep interior pixels untouched.
        bg_outside = (alpha < 16).astype(np.uint8)
        band_r = max(5, min(14, int(round(min(h, w) * 0.008))))
        band_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * band_r + 1, 2 * band_r + 1))
        near_bg = cv2.dilate(bg_outside, band_k) > 0
        morph_grad = cv2.morphologyEx(alpha, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
        edge_zone = near_bg & (morph_grad > 6)

        # 2. Region-adaptive edge transition:
        #    - Hair/head zone: softer guided filter preserves wisps & semi-transparency
        #    - Body/clothing zone: subtle 0.7px inward trim + optical PSF Gaussian roll-off removes hard paper cut
        alpha[alpha < 6] = 0
        alpha_f = alpha.astype(np.float32) / 255.0
        head_box, _ = _detect_portrait_head_and_skin(src_for_edge, alpha)
        hair_mask = np.zeros((h, w), dtype=np.float32)
        if head_box is not None:
            hx0, hy0, hx1, hy1 = head_box
            pad_h = max(8, int(round((hy1 - hy0) * 0.25)))
            pad_w = max(8, int(round((hx1 - hx0) * 0.20)))
            hair_mask[max(0, hy0 - pad_h):min(h, hy1 + int(pad_h * 0.2)), max(0, hx0 - pad_w):min(w, hx1 + pad_w)] = 1.0
            hair_mask = cv2.GaussianBlur(hair_mask, (0, 0), max(6.0, min(h, w) * 0.012))

        if np.any(edge_zone):
            guide_gray = cv2.cvtColor(src_for_edge, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
            gf_r = max(3, min(6, int(round(min(h, w) * 0.0035))))
            guided_alpha = _guided_edge_feather(alpha_f, guide_gray, radius=gf_r, eps=3.5e-3)
            # Soft optical PSF roll-off across silhouette band so shoulders/clothes melt naturally into background
            sigma_psf = max(1.35, min(3.4, min(h, w) * 0.0018))
            trimmed = cv2.erode(alpha_f, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
            body_base = 0.72 * alpha_f + 0.28 * trimmed
            body_psf = cv2.GaussianBlur(body_base, (0, 0), sigma_psf)
            hair_refined = 0.58 * guided_alpha + 0.42 * cv2.GaussianBlur(alpha_f, (0, 0), max(0.85, sigma_psf * 0.48))
            blended_edge = hair_mask * hair_refined + (1.0 - hair_mask) * body_psf

            # Only touch exterior band while keeping very faint hair alpha alive
            soft_band = near_bg & ((morph_grad > 3) | ((alpha_f > 0.01) & (alpha_f < 0.99)))
            alpha_f[soft_band] = blended_edge[soft_band]
            alpha_new = np.clip(alpha_f * 255.0, 0, 255).astype(np.uint8)
            alpha_new[soft_band & (alpha_new < 3)] = 0
            alpha[soft_band] = alpha_new[soft_band]
            alpha_f = alpha.astype(np.float32) / 255.0

        # 3. Deep interior pure foreground seed bleeding (excludes 2-5px residual indoor wall fringe)
        rgb_f = arr[:, :, :3].astype(np.float32)
        er_r = max(3, min(9, int(round(min(h, w) * 0.0055))))
        er_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * er_r + 1, 2 * er_r + 1))
        solid_raw = (alpha > 235).astype(np.uint8)
        solid = cv2.erode(solid_raw, er_k).astype(np.float32)
        if not np.any(solid > 0):
            solid = cv2.erode((alpha_f > 0.90).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)
        if not np.any(solid > 0):
            solid = (alpha_f > 0.85).astype(np.float32)

        boundary_fg = near_bg & (alpha > 2)
        if np.any(solid > 0) and np.any(boundary_fg):
            fg_weighted = rgb_f * solid[:, :, None]
            acc_rgb = np.zeros_like(rgb_f)
            acc_w = np.zeros_like(alpha_f)
            k1 = max(7, (er_r * 2 + 1) | 1)
            k2 = max(17, (er_r * 4 + 1) | 1)
            for ksize, weight in ((k1, 1.0), (k2, 0.55)):
                num = cv2.GaussianBlur(fg_weighted, (ksize, ksize), 0)
                den = cv2.GaussianBlur(solid, (ksize, ksize), 0)[:, :, None] + 1e-5
                est = num / den
                valid = np.clip(den[:, :, 0] * 4.0, 0.0, 1.0) * weight
                acc_rgb += est * valid[:, :, None]
                acc_w += valid
            estimated_fg = acc_rgb / (acc_w[:, :, None] + 1e-5)

            semi_w = np.clip((0.97 - alpha_f) / 0.90, 0.0, 1.0) * near_bg * np.clip(acc_w, 0.0, 1.0)
            decontam_w = semi_w

            # 4. Exterior background spill affinity: detect opaque-ish halo pixels matching
            # the original indoor wall/background better than interior hair/clothing.
            if orig_image is not None:
                ext_seed = (alpha < 12).astype(np.float32)
                if np.any(ext_seed > 0):
                    src_f = src_for_edge.astype(np.float32)
                    bg_num = cv2.GaussianBlur(src_f * ext_seed[:, :, None], (15, 15), 0)
                    bg_den = cv2.GaussianBlur(ext_seed, (15, 15), 0)[:, :, None] + 1e-5
                    est_bg = bg_num / bg_den
                    valid_bg = np.clip(bg_den[:, :, 0] * 4.0, 0.0, 1.0)

                    d_fg = np.linalg.norm(rgb_f - estimated_fg, axis=2)
                    d_bg = np.linalg.norm(rgb_f - est_bg, axis=2)
                    sep = np.linalg.norm(estimated_fg - est_bg, axis=2)
                    spill = np.clip((d_fg - d_bg * 0.65) / (d_fg + d_bg + 14.0), 0.0, 1.0)
                    spill = np.where((sep > 22.0) & (valid_bg > 0.1), spill, 0.0)

                    outer_3px = cv2.dilate(bg_outside, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 0
                    outer_2px = cv2.dilate(bg_outside, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
                    decontam_w = np.maximum(decontam_w, spill * outer_3px * np.clip(acc_w, 0.0, 1.0) * (alpha > 4))

                    # Gently attenuate outermost 2px high-alpha background-contaminated fringe
                    att_mask = outer_2px & (alpha > 4)
                    if np.any(att_mask):
                        alpha_f_att = alpha_f * (1.0 - 0.42 * spill * att_mask)
                        alpha[att_mask] = np.clip(alpha_f_att[att_mask] * 255.0, 0, 255).astype(np.uint8)

            decontam_w = decontam_w * boundary_fg
            clean_rgb = rgb_f * (1.0 - decontam_w[:, :, None]) + estimated_fg * decontam_w[:, :, None]
            arr[:, :, :3] = np.clip(clean_rgb, 0, 255).astype(np.uint8)

        arr[:, :, 3] = alpha
        return Image.fromarray(arr, mode="RGBA")
    except Exception:
        return cutout.convert("RGBA")


def inspect_quality(cutout):
    """Return lightweight alpha diagnostics and a validity decision."""
    try:
        alpha = np.asarray(cutout.convert("RGBA"))[:, :, 3]
        foreground = alpha > 8
        ratio = float(foreground.mean()) if foreground.size else 0.0
        edge = np.concatenate((alpha[0, :], alpha[-1, :], alpha[:, 0], alpha[:, -1]))
        edge_ratio = float((edge > 8).mean()) if edge.size else 0.0
        valid = bool(alpha.size and alpha.max() > 8 and ratio >= 0.001 and ratio <= 0.995)
        return {
            "valid": valid,
            "foreground_ratio": round(ratio, 6),
            "edge_foreground_ratio": round(edge_ratio, 6),
            "alpha_min": int(alpha.min()) if alpha.size else 0,
            "alpha_max": int(alpha.max()) if alpha.size else 0,
        }
    except Exception as exc:
        return {"valid": False, "quality_check_error": str(exc)}


class _BaseMattingEngine:
    """Shared session lifecycle and cached CPU fallback for ONNX matting engines."""

    def release_session(self):
        released = False
        if getattr(self, "session", None) is not None:
            del self.session
            self.session = None
            released = True
        self.providers = []
        if released:
            gc.collect()
        return released

    def _run_with_cpu_fallback(self, tensor, cpu_resolver, label):
        try:
            return self.session.run([self.output_name], {self.input_name: tensor})
        except Exception as exc:
            if getattr(self, "device_mode", "auto") in ("gpu", "cuda", "directml"):
                raise RuntimeError(f"[{label}] 纯 GPU 模式 ({self.device_mode}) 推理失败: {safe_exception_msg(exc)}") from exc
            print(f"[{label}] GPU 推理异常 ({safe_exception_msg(exc)})，释放 GPU 会话并使用 CPU 多核重试...")
            self.release_session()
            if getattr(self, "_cpu_session", None) is None:
                import onnxruntime as ort
                cpu_opts = ort.SessionOptions()
                _configure_cpu_session_options(cpu_opts, self.threads, ort)
                cpu_model_path = cpu_resolver("cpu")
                self._cpu_session = ort.InferenceSession(
                    cpu_model_path, cpu_opts, providers=["CPUExecutionProvider"]
                )
            return self._cpu_session.run([self.output_name], {self.input_name: tensor})


class BiRefNetPortraitEngine(_BaseMattingEngine):
    """BiRefNet-Portrait 人像精细抠图引擎.

    适合场景：【半身照 / 自拍照 / 大头贴 / 精细发丝】
    优势：对细软碎发、半透明发丝提取极其出色，具有发丝级 Alpha 透光质感。
    """
    name = "birefnet"
    display_name = "BiRefNet-Portrait"
    suitable_for = "适合半身照 / 自拍照 / 大头贴 / 精细发丝"

    def __init__(self, model_path=None, prefer_cpu=False, threads=None, device_mode=None):
        self.explicit_path = model_path is not None
        self.model_path = model_path
        self.prefer_cpu = prefer_cpu
        self.device_mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        self.threads = max(1, min(get_system_cpu_count(), int(threads or get_persisted_threads())))
        self.session = None
        self._cpu_session = None
        self.providers = []
        self.error = None
        self.input_name = None
        self.output_name = None

    def initialize(self):
        self.providers = get_best_providers(self.prefer_cpu, device_mode=self.device_mode)
        names = [p[0] if isinstance(p, tuple) else p for p in self.providers]
        is_gpu = 'CUDAExecutionProvider' in names or 'DmlExecutionProvider' in names

        if not self.explicit_path or not self.model_path:
            self.model_path = resolve_birefnet_model_path("cuda" if is_gpu else "cpu")

        if not os.path.exists(self.model_path):
            raise FileNotFoundError(f"BiRefNet 模型文件不存在: {self.model_path}")
        import onnxruntime as ort
        opts = ort.SessionOptions()
        if is_gpu:
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            if 'CUDAExecutionProvider' in names and hasattr(ort, 'preload_dlls'):
                try:
                    ort.preload_dlls()
                except Exception:
                    pass
            if 'DmlExecutionProvider' in names:
                opts.enable_mem_pattern = False
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
            else:
                opts.enable_mem_pattern = True
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        else:
            _configure_cpu_session_options(opts, self.threads, ort)
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
            if self.device_mode in ("gpu", "cuda", "directml") and not any("CUDA" in str(p) or "Dml" in str(p) for p in active):
                raise RuntimeError(f"纯 GPU 模式 ({self.device_mode}) 未成功激活显卡 Provider，实际: {active}")
        except Exception as exc:
            if self.device_mode in ("gpu", "cuda", "directml"):
                self.session = None
                self.error = safe_exception_msg(exc)
                raise RuntimeError(f"[BiRefNet] 纯 GPU 模式 ({self.device_mode}) 启动失败: {self.error}") from exc
            print(f"[BiRefNet] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_birefnet_model_path("cpu")
            opts = ort.SessionOptions()
            _configure_cpu_session_options(opts, self.threads, ort)
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
        self.providers = active

        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name
        self.error = None

    def set_threads(self, threads):
        threads = max(1, min(get_system_cpu_count(), int(threads)))
        if self.threads != threads:
            self.threads = threads
            self._cpu_session = None
            if self.session is not None and self.prefer_cpu:
                self.release_session()

    def set_device(self, prefer_cpu=False, device_mode=None):
        prefer_cpu = bool(prefer_cpu)
        mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        if self.prefer_cpu != prefer_cpu or self.device_mode != mode:
            self.prefer_cpu = prefer_cpu
            self.device_mode = mode
            self._cpu_session = None
            if not self.explicit_path:
                self.model_path = None
            self.release_session()

    def predict(self, image):
        if self.session is None:
            self.initialize()
        import cv2
        w, h = image.size
        img_rgb = image.convert("RGB")
        src_np = np.asarray(img_rgb, dtype=np.uint8)
        interp = cv2.INTER_AREA if (w > 1024 or h > 1024) else cv2.INTER_LINEAR
        arr_1024 = cv2.resize(src_np, (1024, 1024), interpolation=interp).astype(np.float32) * (1.0 / 255.0)
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.ascontiguousarray(np.transpose((arr_1024 - mean) / std, (2, 0, 1))[np.newaxis, ...])

        ort_outs = self._run_with_cpu_fallback(tensor, resolve_birefnet_model_path, "BiRefNet")

        out = ort_outs[0]
        if len(out.shape) == 4:
            out = out[0, 0, :, :]
        elif len(out.shape) == 3:
            out = out[0, :, :]

        prob = _sigmoid_f32(out)
        alpha_np = _map_prob_to_soft_alpha_u8(prob, w, h)

        cutout = img_rgb.convert("RGBA")
        cutout.putalpha(Image.fromarray(alpha_np, mode="L"))
        return cutout

    def info(self):
        resolved = self.model_path or resolve_birefnet_model_path(self.device_mode)
        return {
            "available": os.path.exists(resolved) if resolved else False,
            "initialized": self.session is not None,
            "name": self.display_name,
            "suitable_for": self.suitable_for,
            "model_path": self.model_path or resolved,
            "prefer_cpu": self.prefer_cpu,
            "providers": self.providers,
            "threads": self.threads,
            "error": self.error,
        }


class RMBG2Engine(_BaseMattingEngine):
    """RMBG-2.0 商业级通用高清抠图引擎.

    适合场景：【全身照 / 站姿 / 多人合影 / 复杂服装与手势】
    优势：主体识别极稳健，不会误把衣服褶皱/胸口掏空，对复杂全身照鲁棒性极高。
    """
    name = "rmbg2"
    display_name = "RMBG-2.0"
    suitable_for = "适合全身照 / 站姿 / 多人合影 / 复杂服装与手势"

    def __init__(self, model_path=None, prefer_cpu=True, threads=None, device_mode=None):
        self.explicit_path = model_path is not None
        self.model_path = model_path
        self.prefer_cpu = prefer_cpu
        self.device_mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        self.threads = max(1, min(get_system_cpu_count(), int(threads or get_persisted_threads())))
        self.session = None
        self._cpu_session = None
        self.providers = []
        self.error = None
        self.input_name = None
        self.output_name = None

    def initialize(self):
        # RMBG-2.0 contains dynamic shape attention blocks and Memcpy nodes;
        # HEURISTIC + kNextPowerOfTwo caused >80s stalls and full VRAM exhaustion on CUDA.
        self.providers = get_best_providers(
            self.prefer_cpu,
            device_mode=self.device_mode,
            cudnn_conv_algo_search="DEFAULT",
        )
        names = [p[0] if isinstance(p, tuple) else p for p in self.providers]
        is_gpu = 'CUDAExecutionProvider' in names or 'DmlExecutionProvider' in names

        if not self.explicit_path or not self.model_path:
            self.model_path = resolve_rmbg2_model_path("cuda" if is_gpu else "cpu")

        if not os.path.exists(self.model_path):
            raise FileNotFoundError(f"RMBG-2.0 模型文件不存在: {self.model_path}")
        import onnxruntime as ort
        opts = ort.SessionOptions()
        if is_gpu:
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            if 'CUDAExecutionProvider' in names and hasattr(ort, 'preload_dlls'):
                try:
                    ort.preload_dlls()
                except Exception:
                    pass
            if 'DmlExecutionProvider' in names:
                opts.enable_mem_pattern = False
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
            else:
                opts.enable_mem_pattern = True
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        else:
            _configure_cpu_session_options(opts, self.threads, ort)
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
            if self.device_mode in ("gpu", "cuda", "directml") and not any("CUDA" in str(p) or "Dml" in str(p) for p in active):
                raise RuntimeError(f"纯 GPU 模式 ({self.device_mode}) 未成功激活显卡 Provider，实际: {active}")
        except Exception as exc:
            if self.device_mode in ("gpu", "cuda", "directml"):
                self.session = None
                self.error = safe_exception_msg(exc)
                raise RuntimeError(f"[RMBG-2.0] 纯 GPU 模式 ({self.device_mode}) 启动失败: {self.error}") from exc
            print(f"[RMBG-2.0] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_rmbg2_model_path("cpu")
            opts = ort.SessionOptions()
            _configure_cpu_session_options(opts, self.threads, ort)
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
        self.providers = active
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name
        self.error = None

    def set_threads(self, threads):
        threads = max(1, min(get_system_cpu_count(), int(threads)))
        if self.threads != threads:
            self.threads = threads
            self._cpu_session = None
            if self.session is not None and self.prefer_cpu:
                self.release_session()

    def set_device(self, prefer_cpu=False, device_mode=None):
        prefer_cpu = bool(prefer_cpu)
        mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        if self.prefer_cpu != prefer_cpu or self.device_mode != mode:
            self.prefer_cpu = prefer_cpu
            self.device_mode = mode
            self._cpu_session = None
            if not self.explicit_path:
                self.model_path = None
            self.release_session()

    def predict(self, image):
        if self.session is None:
            self.initialize()
        import cv2
        w, h = image.size
        img_rgb = image.convert("RGB")
        src_np = np.asarray(img_rgb, dtype=np.uint8)
        interp = cv2.INTER_AREA if (w > 1024 or h > 1024) else cv2.INTER_LINEAR
        arr_1024 = cv2.resize(src_np, (1024, 1024), interpolation=interp).astype(np.float32) * (1.0 / 255.0)
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.ascontiguousarray(np.transpose((arr_1024 - mean) / std, (2, 0, 1))[np.newaxis, ...])

        ort_outs = self._run_with_cpu_fallback(tensor, resolve_rmbg2_model_path, "RMBG-2.0")
        out = ort_outs[0]
        if len(out.shape) == 4:
            out = out[0, 0, :, :]
        elif len(out.shape) == 3:
            out = out[0, :, :]

        prob = np.clip(out.astype(np.float32), 0.0, 1.0)
        alpha_np = _map_prob_to_soft_alpha_u8(prob, w, h)

        cutout = img_rgb.convert("RGBA")
        cutout.putalpha(Image.fromarray(alpha_np, mode="L"))
        return cutout

    def info(self):
        resolved = self.model_path or resolve_rmbg2_model_path(self.device_mode)
        return {
            "available": os.path.exists(resolved) if resolved else False,
            "initialized": self.session is not None,
            "name": self.display_name,
            "suitable_for": self.suitable_for,
            "model_path": self.model_path or resolved,
            "prefer_cpu": self.prefer_cpu,
            "providers": self.providers,
            "threads": self.threads,
            "error": self.error,
        }


class RMBG14Engine(_BaseMattingEngine):
    """BRIA RMBG-1.4 CPU 极速高清人像抠图引擎 (1024×1024).

    在纯 CPU 终端下提供 <1s 级别的高清人像抠图，兼顾发丝边缘质量与商用响应速度。
    """
    name = "rmbg14"
    display_name = "BRIA RMBG-1.4 (CPU极速)"
    suitable_for = "CPU 极速高清人像抠图 (1024×1024)"

    def __init__(self, model_path=None, prefer_cpu=True, threads=None, device_mode=None):
        self.explicit_path = model_path is not None
        self.model_path = model_path
        self.prefer_cpu = prefer_cpu
        self.device_mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        self.threads = max(1, min(get_system_cpu_count(), int(threads or get_persisted_threads())))
        self.session = None
        self._cpu_session = None
        self.providers = []
        self.error = None
        self.input_name = None
        self.output_name = None

    def initialize(self):
        self.providers = get_best_providers(self.prefer_cpu, device_mode=self.device_mode)
        names = [p[0] if isinstance(p, tuple) else p for p in self.providers]
        is_gpu = 'CUDAExecutionProvider' in names or 'DmlExecutionProvider' in names
        is_dml = 'DmlExecutionProvider' in names

        if not self.explicit_path or not self.model_path:
            self.model_path = resolve_rmbg14_model_path("cuda" if is_gpu else "cpu")

        if not os.path.exists(self.model_path):
            raise FileNotFoundError(f"BRIA RMBG-1.4 模型文件不存在: {self.model_path}")
        import onnxruntime as ort
        opts = ort.SessionOptions()
        if is_gpu:
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            opts.enable_mem_pattern = not is_dml
            if is_dml:
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
            else:
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        else:
            _configure_cpu_session_options(opts, self.threads, ort)
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
            if self.device_mode in ("gpu", "cuda", "directml") and not any("CUDA" in str(p) or "Dml" in str(p) for p in active):
                raise RuntimeError(f"纯 GPU 模式 ({self.device_mode}) 未成功激活显卡 Provider，实际: {active}")
        except Exception as exc:
            if self.device_mode in ("gpu", "cuda", "directml"):
                self.session = None
                self.error = safe_exception_msg(exc)
                raise RuntimeError(f"[RMBG-1.4] 纯 GPU 模式 ({self.device_mode}) 启动失败: {self.error}") from exc
            print(f"[RMBG-1.4] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_rmbg14_model_path("cpu")
            opts = ort.SessionOptions()
            _configure_cpu_session_options(opts, self.threads, ort)
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
            active = self.session.get_providers()
        self.providers = active
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name
        self.error = None

    def set_threads(self, threads):
        threads = max(1, min(get_system_cpu_count(), int(threads)))
        if self.threads != threads:
            self.threads = threads
            self._cpu_session = None
            if self.session is not None and self.prefer_cpu:
                self.release_session()

    def set_device(self, prefer_cpu=False, device_mode=None):
        prefer_cpu = bool(prefer_cpu)
        mode = normalize_device_mode(device_mode or ("cpu" if prefer_cpu else "auto"))
        if self.prefer_cpu != prefer_cpu or self.device_mode != mode:
            self.prefer_cpu = prefer_cpu
            self.device_mode = mode
            self._cpu_session = None
            if not self.explicit_path:
                self.model_path = None
            self.release_session()

    def predict(self, image):
        if self.session is None:
            self.initialize()
        import cv2
        w, h = image.size
        img_rgb = image.convert("RGB")
        src_np = np.asarray(img_rgb, dtype=np.uint8)
        interp = cv2.INTER_AREA if (w > 1024 or h > 1024) else cv2.INTER_LINEAR
        arr_1024 = cv2.resize(src_np, (1024, 1024), interpolation=interp).astype(np.float32) * (1.0 / 255.0) - 0.5
        tensor = np.ascontiguousarray(np.transpose(arr_1024, (2, 0, 1))[np.newaxis, ...])

        ort_outs = self._run_with_cpu_fallback(tensor, resolve_rmbg14_model_path, "RMBG-1.4")
        out = ort_outs[0]
        if len(out.shape) == 4:
            out = out[0, 0, :, :]
        elif len(out.shape) == 3:
            out = out[0, :, :]

        out_f = out.astype(np.float32)
        mi, ma = float(out_f.min()), float(out_f.max())
        if ma > 1.05 or mi < -0.05:
            prob = np.clip((out_f - mi) / (ma - mi + 1e-8), 0.0, 1.0)
        else:
            prob = np.clip(out_f, 0.0, 1.0)

        alpha_np = _map_prob_to_soft_alpha_u8(prob, w, h)

        cutout = img_rgb.convert("RGBA")
        cutout.putalpha(Image.fromarray(alpha_np, mode="L"))
        return cutout

    def info(self):
        resolved = self.model_path or resolve_rmbg14_model_path(self.device_mode)
        return {
            "available": os.path.exists(resolved) if resolved else False,
            "initialized": self.session is not None,
            "name": self.display_name,
            "suitable_for": self.suitable_for,
            "model_path": self.model_path or resolved,
            "prefer_cpu": self.prefer_cpu,
            "providers": self.providers,
            "threads": self.threads,
            "error": self.error,
        }


class MattingEngineManager:
    """Manages SOTA portrait matting engines with lazy initialization and graceful fallback."""

    def __init__(self, default_engine=DEFAULT_ENGINE, prefer_cpu=None, threads=None, cpu_usage_percent=None):
        if prefer_cpu is None:
            self.device_mode = normalize_device_mode(get_persisted_gpu_mode())
            self.prefer_cpu = self.device_mode == "cpu"
        else:
            self.prefer_cpu = bool(prefer_cpu)
            self.device_mode = "cpu" if self.prefer_cpu else "auto"
        self.max_threads = get_system_cpu_count()
        if cpu_usage_percent is not None:
            self.cpu_usage_percent = snap_cpu_usage_percent(cpu_usage_percent)
            self.threads = percent_to_threads(self.cpu_usage_percent, self.max_threads)
        elif threads is not None:
            self.threads = max(1, min(self.max_threads, int(threads)))
            self.cpu_usage_percent = threads_to_usage_percent(self.threads, self.max_threads)
        else:
            self.cpu_usage_percent = get_persisted_cpu_usage_percent()
            self.threads = percent_to_threads(self.cpu_usage_percent, self.max_threads)
        apply_runtime_cpu_threads(self.threads)
        self.default_engine = ENGINE_ALIASES.get(default_engine, DEFAULT_ENGINE)
        self.engines = {
            "birefnet": BiRefNetPortraitEngine(prefer_cpu=self.prefer_cpu, device_mode=self.device_mode, threads=self.threads),
            "rmbg2": RMBG2Engine(prefer_cpu=self.prefer_cpu, device_mode=self.device_mode, threads=self.threads),
            "rmbg14": RMBG14Engine(prefer_cpu=self.prefer_cpu, device_mode=self.device_mode, threads=self.threads),
        }

    def set_threads(self, threads, cpu_usage_percent=None):
        self.max_threads = get_system_cpu_count()
        threads = max(1, min(self.max_threads, int(threads)))
        self.threads = threads
        self.cpu_usage_percent = (
            snap_cpu_usage_percent(cpu_usage_percent)
            if cpu_usage_percent is not None
            else threads_to_usage_percent(threads, self.max_threads)
        )
        apply_runtime_cpu_threads(threads)
        for engine in self.engines.values():
            if hasattr(engine, "set_threads"):
                engine.set_threads(threads)

    def set_device(self, prefer_cpu=False, device_mode=None):
        self.prefer_cpu = bool(prefer_cpu)
        self.device_mode = normalize_device_mode(device_mode or ("cpu" if self.prefer_cpu else "auto"))
        for engine in self.engines.values():
            if hasattr(engine, "set_device"):
                engine.set_device(self.prefer_cpu, self.device_mode)

    def release_gpu_sessions(self, keep_engine=None):
        """Release ONNX sessions for inactive matting engines that actually hold GPU providers."""
        released = False
        for key, engine in self.engines.items():
            if keep_engine is not None and key == keep_engine:
                continue
            sess = getattr(engine, "session", None)
            if sess is not None and hasattr(engine, "release_session"):
                try:
                    providers = sess.get_providers()
                except Exception:
                    providers = getattr(engine, "providers", []) or []
                if any("CUDA" in str(p) or "Dml" in str(p) for p in providers):
                    if engine.release_session():
                        released = True
        return released

    def warmup(self, engine_name=None):
        """Warm up engine model session asynchronously or synchronously to eliminate cold-start latency."""
        eng_key = self.resolve_engine_name(engine_name or self.default_engine)
        eng = self.engines.get(eng_key)
        if eng:
            try:
                dummy = Image.new("RGB", (64, 64), (128, 128, 128))
                eng.predict(dummy)
                return True
            except Exception as exc:
                print(f"[MattingManager] Warmup for {eng_key} failed: {exc}")
        return False

    def get_device_status(self):
        providers = []
        for engine in self.engines.values():
            if engine.session is not None:
                providers.extend(engine.session.get_providers())
        active = list(dict.fromkeys(providers))
        # Installed providers and requested settings are not live sessions.
        # A failed/reset session may also leave stale engine.providers behind.
        active_gpu = any("CUDA" in str(p) or "Dml" in str(p) for p in active)
        return {
            "device": self.device_mode,
            "device_mode": self.device_mode,
            "is_gpu_active": active_gpu,
            "session_initialized": bool(active),
            "prefer_cpu": self.prefer_cpu,
            "gpu_name": next((p for p in active if "CUDA" in p or "Dml" in p), ""),
            "providers": active,
            "threads": self.threads,
            "max_threads": get_system_cpu_count(),
            "cpu_usage_percent": getattr(self, "cpu_usage_percent", get_persisted_cpu_usage_percent()),
        }

    def resolve_engine_name(self, requested):
        req = str(requested or "").lower().strip()
        # "auto" is the only request that may use the CPU fast path. An
        # explicit birefnet/rmbg2 selection must run that engine, otherwise
        # the settings page and the actual result disagree.
        if req in ("", "auto"):
            if (self.prefer_cpu or self.device_mode == "cpu") and os.path.isfile(resolve_rmbg14_model_path("cpu")):
                return "rmbg14"
            return self.default_engine
        return ENGINE_ALIASES.get(req, self.default_engine)

    def predict(self, image, requested_engine=None, auto_fallback=True):
        canonical = self.resolve_engine_name(requested_engine)
        self.release_gpu_sessions(keep_engine=canonical)
        target = self.engines.get(canonical)
        fallback_used = False
        error_msg = None

        try:
            cutout = target.predict(image)
            return cutout, {
                "requested_engine": requested_engine,
                "used_engine": canonical,
                "engine_name": target.display_name,
                "suitable_for": target.suitable_for,
                "fallback": False,
                "quality": inspect_quality(cutout),
            }
        except Exception as exc:
            error_msg = safe_exception_msg(exc)
            if not auto_fallback:
                raise

        # Fallback to the other engine
        alt_key = "birefnet" if canonical == "rmbg14" else ("rmbg2" if canonical == "birefnet" else "birefnet")
        alt_target = self.engines[alt_key]
        try:
            print(f"[MattingManager] Engine '{canonical}' failed ({error_msg}). Falling back to '{alt_key}'.")
            cutout = alt_target.predict(image)
            return cutout, {
                "requested_engine": requested_engine,
                "used_engine": alt_key,
                "engine_name": alt_target.display_name,
                "suitable_for": alt_target.suitable_for,
                "fallback": True,
                "fallback_reason": error_msg,
                "quality": inspect_quality(cutout),
            }
        except Exception as alt_exc:
            alt_msg = safe_exception_msg(alt_exc)
            raise RuntimeError(f"Primary engine '{canonical}' failed: {error_msg}; Alternate '{alt_key}' failed: {alt_msg}") from alt_exc

    def diagnostics(self):
        return {
            "default_engine": self.default_engine,
            "device_status": self.get_device_status(),
            "threads": self.threads,
            "max_system_threads": os.cpu_count() or 4,
            "engines": {k: eng.info() for k, eng in self.engines.items()},
        }


from collections import OrderedDict
import threading

_RAM_CACHE_LOCK = threading.Lock()
_TEMPLATE_RAM_CACHE = OrderedDict()
_CUTOUT_RAM_CACHE = OrderedDict()
_GRAIN_TILE = np.random.default_rng(42).normal(0.0, 0.85, size=(256, 256, 1)).astype(np.float32)


def _get_cached_template(template_path, max_dim=4096):
    try:
        st = os.stat(template_path)
        key = (os.path.realpath(template_path), st.st_mtime_ns, st.st_size, max_dim)
    except OSError:
        key = None
    if key is not None:
        with _RAM_CACHE_LOCK:
            cached = _TEMPLATE_RAM_CACHE.get(key)
            if cached is not None:
                _TEMPLATE_RAM_CACHE.move_to_end(key)
                return cached
    with Image.open(template_path) as template_file:
        bg = template_file.convert("RGBA")
        bw, bh = bg.size
        if max(bw, bh) > max_dim:
            sc = float(max_dim) / float(max(bw, bh))
            bg = bg.resize((max(10, int(round(bw * sc))), max(10, int(round(bh * sc)))), Image.Resampling.LANCZOS)
    if key is not None:
        with _RAM_CACHE_LOCK:
            _TEMPLATE_RAM_CACHE[key] = bg
            while len(_TEMPLATE_RAM_CACHE) > 6 or sum(im.width * im.height for im in _TEMPLATE_RAM_CACHE.values()) > 32_000_000:
                _TEMPLATE_RAM_CACHE.popitem(last=False)
    return bg


def _match_scene_light(lum, alpha, skin, scene_lum, head_box, strength):
    """Match broad illumination while keeping pores, eyelashes and clothing texture intact."""
    import cv2
    h, w = lum.shape
    # Work on an alpha-weighted light field so the old room cannot leak into the face.
    sh, sw = max(12, h // 6), max(12, w // 6)
    def small(channel):
        return cv2.resize(channel, (sw, sh), interpolation=cv2.INTER_AREA)

    a = alpha.astype(np.float32) / 255.0
    skin_s = small(skin)
    weight = a * (0.15 + 0.85 * skin)
    radius = max(1.2, min(sw, sh) * 0.036)
    def smooth(field):
        return cv2.GaussianBlur(small(field), (0, 0), radius)
    diffuse = smooth(lum * weight) / np.maximum(smooth(weight), 0.001)
    # Use opposing areas of the actual scene, not the brightness of a single sky pixel.
    bh, bw = scene_lum.shape
    top = scene_lum[:max(1, int(bh * 0.72))]
    third = max(1, bw // 3)
    side = np.clip((np.mean(top[:, -third:]) - np.mean(top[:, :third])) / 80.0, -1, 1)
    above = np.clip((np.mean(scene_lum[:max(1, bh//3)]) - np.mean(scene_lum[-max(1, bh//3):])) / 100.0, -1, 1)
    x = np.linspace(-1, 1, sw, dtype=np.float32)[None, :]
    y = np.linspace(-1, 1, sh, dtype=np.float32)[:, None]
    bias = (side * x * 14.0 - above * y * 5.0) * strength
    if head_box is not None:
        l, t, r, b = head_box
        u = (x + 1) * w * 0.5
        v = (y + 1) * h * 0.5
        face = np.exp(-((u-(l+r)*.5)/max(1, (r-l)*.56))**2
                      -((v-(t+b)*.5)/max(1, (b-t)*.56))**2)
        valid = (face > .30) & (skin_s > .4) & (small(a) > .90)
        if np.count_nonzero(valid) >= 12:
            # Soften the broad overhead hotspot and lift shadows. Do not paint a
            # new directional highlight onto eyes or change the face geometry.
            ref = np.median(diffuse[valid])
            correction = np.clip((ref - diffuse) * .42, -13, 13)
            bias += correction * face * skin_s * strength
            # Reduce an overhead cast only when a dark crown has a distinct bright
            # hotspot. Keep pale hair, skin and the original specular texture.
            crown = face * np.clip((t + .53 * (b-t) - v) / max(1, .25*(b-t)), 0, 1)
            hair = (crown > .2) & (skin_s < .16) & (small(a) > .92)
            if np.count_nonzero(hair) > 12:
                neutral = small(lum)
                level = np.median(neutral[hair])
                compression = np.clip((neutral-level-5.) * .45, 0., 18.)
                bias -= compression * crown * (1.-skin_s) * np.clip((148.-level)/55., 0., 1.)
    field = cv2.resize(bias, (w, h), interpolation=cv2.INTER_LINEAR)
    return field * np.clip(lum / 44.0, 0, 1) * np.clip((255 - lum) / 45.0, 0, 1)


def _remove_edge_spill(layer):
    """Replace excess fringe chroma with nearby fabric/hair chroma before scaling.

    The cutout can carry old backdrop RGB even when alpha is correct. Never
    borrow across a hole or edit the center of an opaque or isolated strand.
    """
    import cv2
    pixels = np.asarray(layer)
    alpha = np.ascontiguousarray(pixels[:, :, 3])
    y, x = np.nonzero((alpha > 5) & (alpha < 240))
    if not y.size:
        return layer
    h, w = alpha.shape
    scale = max(.75, min(2., min(w, h)/900.))
    ramp = cv2.GaussianBlur(alpha, (0, 0), 1.55 * scale)
    gx = cv2.Sobel(ramp, cv2.CV_32F, 1, 0)[y, x]
    gy = cv2.Sobel(ramp, cv2.CV_32F, 0, 1)[y, x]
    norm = np.hypot(gx, gy)
    stride = scale / np.maximum(norm, 1.)
    dx, dy = gx * stride, gy * stride

    def inward(distance):
        sx = np.clip(x + np.rint(dx * distance).astype(np.int32), 0, w-1)
        sy = np.clip(y + np.rint(dy * distance).astype(np.int32), 0, h-1)
        return pixels[sy, sx]

    first, near, deep = inward(2.), inward(5.), inward(8.)
    valid = (norm > 36.) & (first[:, 3] > alpha[y, x]) & (near[:, 3] > 240) & (deep[:, 3] > 240)
    if not np.any(valid):
        return layer
    y, x = y[valid], x[valid]
    source = pixels[y, x, :3].astype(np.float32)
    ref = .7 * near[valid, :3].astype(np.float32) + .3 * deep[valid, :3].astype(np.float32)
    delta = ref - source
    luma = delta @ np.array([.299, .587, .114], dtype=np.float32)
    chroma = delta - luma[:, None]
    excess = np.max(np.abs(chroma), axis=1)
    amount = np.clip((excess-4.) / 19., 0., 1.) * np.clip((243.-alpha[y, x]) / 95., 0., 1.)
    # A small luma correction can suppress a dark old halo without erasing
    # real highlights or converting a pale sleeve into a flat solid fill.
    change = chroma + np.clip(luma * .36, -16., 16.)[:, None]
    result = pixels.copy()
    result[y, x, :3] = np.clip(np.rint(source + amount[:, None] * change), 0, 255).astype(np.uint8)
    return Image.fromarray(result)


def _refine_matte(alpha, skin, head_box):
    """Feather abrupt contours only. Preserve flyaway hair and existing motion blur."""
    import cv2
    h, w = alpha.shape
    a = alpha.astype(np.float32) / 255.0
    edge = cv2.morphologyEx(a, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
    hard = np.clip((edge - .28) / .50, 0, 1)
    # A thin strand has no solid core. Exclude it from silhouette smoothing.
    core = cv2.erode((a > .90).astype(np.uint8), np.ones((3, 3), np.uint8))
    hard *= cv2.dilate(core, np.ones((9, 9), np.uint8))
    amount = cv2.GaussianBlur(cv2.dilate(hard, np.ones((3, 3), np.uint8)), (0, 0), .90)
    amount *= .58 + .14 * skin
    if head_box is not None:
        l, t, r, b = head_box
        yy = np.arange(h, dtype=np.float32)[:, None]
        xx = np.arange(w, dtype=np.float32)[None, :]
        head = np.clip(1.0 - (yy - t) / max(1, b-t), 0, 1)
        side = np.clip(1.4 - np.abs(xx-(l+r)*.5) / max(1, (r-l)*.55), 0, 1)
        amount *= 1.0 - .84 * head * side * (1.0 - skin)
    soft = cv2.GaussianBlur(a, (0, 0), np.clip(min(h, w)*.00185, .95, 1.65))
    # Limit displacement on the transparent side, where RGB is undefined.
    delta = np.clip((soft-a) * amount, -.105, .105)
    out = np.where((alpha > 1) & (alpha < 254), a+delta, a)
    return np.rint(np.clip(out, 0, 1) * 255).astype(np.uint8)


def harmonize_portrait_relighting(person_rgba, bg_rgba, strength=0.60):
    """Unifies portrait & background into a single physical photographic layer:
    1. Boundary RGB spill dilation + optical micro-feathering removes dark/gray cutout halos.
    2. Face-aware Filmic exposure curve with black-toe protection (lifts backlit faces while
       keeping dark jackets rich black) + chroma saturation compensation.
    3. Illuminant CCT white-balance estimated from sky/highlights with strict skin hue protection.
    4. Dual-scale luminance-gated optical Screen Light Wrap.
    """
    try:
        import cv2
        if person_rgba.mode != "RGBA" or bg_rgba.mode != "RGBA":
            return person_rgba

        p_full = np.array(person_rgba)
        bg_full = np.array(bg_rgba)

        alpha_full = p_full[:, :, 3]
        fh, fw = alpha_full.shape
        ys, xs = np.where(alpha_full > 4)
        if ys.size == 0:
            return person_rgba

        pad = max(16, int(round(min(fh, fw) * 0.03)))
        y0 = max(0, int(ys.min()) - pad)
        y1 = min(fh, int(ys.max()) + 1 + pad)
        x0 = max(0, int(xs.min()) - pad)
        x1 = min(fw, int(xs.max()) + 1 + pad)

        p_np = p_full[y0:y1, x0:x1]
        bg_roi = bg_full[y0:y1, x0:x1]
        alpha = p_np[:, :, 3]
        h, w = alpha.shape
        mask = alpha > 24
        if not np.any(mask):
            return person_rgba

        alpha_f = alpha.astype(np.float32) / 255.0
        p_rgb = p_np[:, :, :3].astype(np.float32)
        base_strength = max(0.0, min(0.85, float(strength)))

        # 0. Eliminate dark/gray room fringe along perimeter by eroding pure interior RGB outward
        solid_in = cv2.erode((alpha > 240).astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32)
        if np.any(solid_in > 0) and np.any((alpha_f > 0.01) & (alpha_f < 0.98)):
            num_edge = cv2.GaussianBlur(p_rgb * solid_in[:, :, None], (9, 9), 0)
            den_edge = cv2.GaussianBlur(solid_in, (9, 9), 0)[:, :, None] + 1e-5
            est_edge = num_edge / den_edge
            fringe_w = np.clip((0.98 - alpha_f) / 0.92, 0.0, 1.0) * (alpha_f > 0.01) * np.clip(den_edge[:, :, 0] * 3.0, 0.0, 1.0)
            p_rgb = p_rgb * (1.0 - fringe_w[:, :, None]) + est_edge * fringe_w[:, :, None]

        p_rgb_u8 = np.clip(p_rgb, 0, 255).astype(np.uint8)
        head_box, skin_mask = _detect_portrait_head_and_skin(p_rgb_u8, alpha)
        alpha = _refine_matte(alpha, skin_mask, head_box)

        sw, sh = max(32, w // 4), max(32, h // 4)
        bg_sw, bg_sh = max(32, fw // 4), max(32, fh // 4)
        p_small = cv2.resize(p_rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
        bg_small_scene = cv2.resize(bg_full[:, :, :3], (bg_sw, bg_sh), interpolation=cv2.INTER_AREA)
        skin_small = cv2.resize(skin_mask, (sw, sh), interpolation=cv2.INTER_LINEAR)
        alpha_small = cv2.resize(alpha, (sw, sh), interpolation=cv2.INTER_AREA)
        mask_small = alpha_small > 24

        if np.any(mask_small):
            p_small_lab = cv2.cvtColor(p_small, cv2.COLOR_RGB2LAB).astype(np.float32)
            bg_small_lab = cv2.cvtColor(bg_small_scene, cv2.COLOR_RGB2LAB).astype(np.float32)

            bg_l_all = bg_small_lab[:, :, 0]
            bg_med_l = float(np.percentile(bg_l_all, 50))
            bg_top_l = bg_small_lab[:max(1, int(bg_sh * 0.50)), :, 0]
            bg_sky_l = float(np.percentile(bg_top_l, 65))

            # Step 1: Face-aware target luminance
            face_sample = np.zeros((sh, sw), dtype=bool)
            if head_box is not None:
                hx0, hy0, hx1, hy1 = head_box
                sx0 = max(0, int(round(hx0 * sw / float(w))))
                sy0 = max(0, int(round(hy0 * sh / float(h))))
                sx1 = min(sw, int(round(hx1 * sw / float(w))))
                sy1 = min(sh, int(round(hy1 * sh / float(h))))
                head_sm = np.zeros((sh, sw), dtype=bool)
                head_sm[sy0:sy1, sx0:sx1] = True
                face_sample = head_sm & (skin_small > 0.25) & (alpha_small > 160)

            target_face_l = float(np.clip(0.56 * bg_med_l + 0.22 * bg_sky_l + 18.0, 102.0, 164.0))
            used_face_sample = int(face_sample.sum()) >= 24
            if used_face_sample:
                face_l = float(np.percentile(p_small_lab[face_sample, 0], 55))
            else:
                upper_mask = mask_small.copy()
                upper_mask[int(sh * 0.58):, :] = False
                ref_mask = upper_mask if np.any(upper_mask) else mask_small
                face_l = float(np.percentile(p_small_lab[ref_mask, 0], 65))

            p_lab = cv2.cvtColor(p_rgb_u8, cv2.COLOR_RGB2LAB).astype(np.float32)
            l_old = p_lab[:, :, 0]
            l_n = np.clip(l_old / 255.0, 0.0, 1.0)
            lift_amount = max(0.0, target_face_l - face_l)

            # Filmic gamma + black-toe protection keeps dark jackets rich black while lifting face
            if target_face_l > face_l + 4.0:
                gamma = float(np.clip(
                    np.log(max(0.05, target_face_l / 255.0)) / np.log(max(0.12, face_l / 255.0)),
                    0.48,
                    1.0,
                ))
                eff_gamma = 1.0 - (1.0 - gamma) * min(0.92, base_strength * 1.35)
                toe = np.clip((l_n - 0.03) / 0.14, 0.18, 1.0)
                l_lifted = l_n + (np.power(np.maximum(l_n, 1e-5), eff_gamma) - l_n) * toe
            elif face_l > target_face_l + 14.0:
                gamma = float(np.clip(
                    np.log(max(0.05, target_face_l / 255.0)) / np.log(max(0.15, min(0.95, face_l / 255.0))),
                    1.0,
                    1.28,
                ))
                eff_gamma = 1.0 + (gamma - 1.0) * min(0.75, base_strength)
                l_lifted = np.power(np.maximum(l_n, 1e-5), eff_gamma)
            else:
                l_lifted = l_n

            # Soft Gaussian fill reflector on severely backlit faces (avoids washing out jacket)
            if head_box is not None and lift_amount > 28.0:
                hx0, hy0, hx1, hy1 = head_box
                hcx = (hx0 + hx1) * 0.5
                hcy = (hy0 + hy1) * 0.52
                hrx = max(12.0, (hx1 - hx0) * 0.55)
                hry = max(12.0, (hy1 - hy0) * 0.55)
                gy = (np.arange(h, dtype=np.float32)[:, None] - hcy) / hry
                gx = (np.arange(w, dtype=np.float32)[None, :] - hcx) / hrx
                fill_gauss = np.exp(-0.5 * (gx * gx + gy * gy))
                fill_boost = float(np.clip((lift_amount - 28.0) / 55.0 * 0.06 + 0.04, 0.04, 0.10))
                fill_weight = fill_gauss * np.clip(skin_mask * 0.75 + 0.25, 0.0, 1.0) * np.clip((l_n - 0.04) / 0.14, 0.2, 1.0)
                l_lifted = np.clip(l_lifted + fill_boost * fill_weight, 0.0, 0.985)

            # Use the scene direction as well as the global exposure. Preserve deep
            # blacks and leave room for bright crowns and specular highlights.
            direct = _match_scene_light(l_old, alpha, skin_mask, bg_l_all, head_box, base_strength)
            l_new = np.clip(l_old + np.clip(l_lifted * 255.0 - l_old, -22.0, 21.0) + direct, 0, 255)
            p_lab[:, :, 0] = l_new

            # Compensate chroma saturation when lifting dark faces so skin stays rosy, not ash-grey
            chroma_scale = np.clip(np.power(l_new / np.maximum(l_old, 38.0), 0.18), 0.96, 1.09)
            p_lab[:, :, 1] = 128.0 + (p_lab[:, :, 1] - 128.0) * chroma_scale
            p_lab[:, :, 2] = 128.0 + (p_lab[:, :, 2] - 128.0) * chroma_scale

            # Step 2: Illuminant CCT estimation from upper 45% + top-35% bright pixels
            top_h = max(1, int(round(bg_sh * 0.45)))
            bg_top = bg_small_lab[:top_h, :, :]
            bg_top_l_flat = bg_top[:, :, 0].reshape(-1)
            bg_top_ab_flat = bg_top[:, :, 1:].reshape(-1, 2)
            bright_thr = float(np.percentile(bg_top_l_flat, 65))
            bright_sel = bg_top_l_flat >= bright_thr
            key_ab = np.median(bg_top_ab_flat[bright_sel], axis=0) if np.any(bright_sel) else np.median(bg_top_ab_flat, axis=0)
            bg_all_med_ab = np.median(bg_small_lab[:, :, 1:].reshape(-1, 2), axis=0)
            light_ab = 0.72 * key_ab + 0.28 * bg_all_med_ab

            fg_ab_med = np.median(p_small_lab[mask_small, 1:], axis=0)
            non_skin_shift = np.clip(light_ab - fg_ab_med, -22.0, 22.0) * (0.48 * base_strength)

            # Strict skin hue protection: forbid green/cyan shift on skin!
            delta_a_skin = float(np.clip((light_ab[0] - 128.0) * 0.22, -1.0, 7.5))
            if lift_amount > 20.0 and bg_sky_l > 140.0:
                delta_a_skin *= 0.75
            delta_b_skin = float(np.clip((light_ab[1] - 128.0) * 0.26, -4.5, 9.5))

            inv_skin = 1.0 - skin_mask
            p_lab[:, :, 1] = np.clip(p_lab[:, :, 1] + inv_skin * non_skin_shift[0] + skin_mask * delta_a_skin, 0.0, 255.0)
            p_lab[:, :, 2] = np.clip(p_lab[:, :, 2] + inv_skin * non_skin_shift[1] + skin_mask * delta_b_skin, 0.0, 255.0)

            p_rgb = cv2.cvtColor(np.clip(p_lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB).astype(np.float32)

        # Step 3: All-luminance Bidirectional Edge Color Bleed + Dual-scale Screen Light Wrap
        ref_dim = min(fh, fw)
        sigma_tight = max(2.0, ref_dim * 0.0032)
        sigma_wide = max(7.0, ref_dim * 0.0125)
        alpha_norm = alpha.astype(np.float32) / 255.0
        outside = 1.0 - alpha_norm
        w_tight = cv2.GaussianBlur(outside, (0, 0), sigma_tight)
        w_wide = cv2.GaussianBlur(outside, (0, 0), sigma_wide)

        bg_f = bg_roi[:, :, :3].astype(np.float32)
        bg_tight = cv2.GaussianBlur(bg_f, (0, 0), sigma_tight)
        bg_wide = cv2.GaussianBlur(bg_f, (0, 0), sigma_wide)
        bg_wrap_rgb = 0.56 * bg_tight + 0.44 * bg_wide

        # 3a. Bidirectional Edge Color Bleed (works on DARK, MIDTONE, and BRIGHT backgrounds!)
        # Gently sinks perimeter RGB toward local background tone so dark night/forest scenes don't leave bright cutout rims.
        skin_protect = 1.0 - 0.55 * skin_mask
        bleed_env = np.clip(w_tight * 0.85 + w_wide * 0.30, 0.0, 1.0)
        bleed_w = np.clip(bleed_env * (0.12 + 0.10 * base_strength) * skin_protect, 0.0, 0.36)
        bleed_w = np.where(alpha > 2, bleed_w, 0.0)
        p_bled = p_rgb * (1.0 - bleed_w[:, :, None]) + bg_wrap_rgb * bleed_w[:, :, None]

        # 3b. Highlight Screen Light Wrap (wraps luminous sky / backlight around hair & shoulders)
        bg_wide_lum = 0.299 * bg_wide[:, :, 0] + 0.587 * bg_wide[:, :, 1] + 0.114 * bg_wide[:, :, 2]
        fg_lum = 0.299 * p_bled[:, :, 0] + 0.587 * p_bled[:, :, 1] + 0.114 * p_bled[:, :, 2]
        bright_gate = np.power(np.clip((bg_wide_lum - fg_lum * 0.68) / 135.0, 0.0, 1.0), 1.1)

        wrap_w = np.clip((0.18 * w_tight + 0.13 * w_wide) * bright_gate * (0.68 + 0.55 * base_strength), 0.0, 0.54)
        wrap_w = np.where(alpha > 2, wrap_w, 0.0)
        final_rgb = 255.0 - (255.0 - p_bled) * (1.0 - (bg_wrap_rgb / 255.0) * wrap_w[:, :, None])
        final_rgb = np.clip(final_rgb, 0, 255).astype(np.uint8)

        out_full = p_full.copy()
        out_full[y0:y1, x0:x1, :3] = final_rgb
        out_full[y0:y1, x0:x1, 3] = alpha
        return Image.fromarray(out_full, "RGBA")
    except Exception as exc:
        print(f"[Composite] Portrait lighting skipped: {exc}")
        return person_rgba


def _resolve_output_size(width, height, min_width=2560, min_height=1440):
    """Choose the composite canvas independently of the camera, without stretching faces."""
    width, height = max(1, int(width)), max(1, int(height))
    tw, th = max(1, int(min_width)), max(1, int(min_height))
    if (width < height) != (tw < th):
        tw, th = th, tw
    target = max(tw / width, th / height)
    # A very wide crop must not allocate an unbounded strip just to meet a height.
    scale = max(1.0, min(target, max(tw, th) / max(width, height)))
    ow, oh = int(round(width * scale)), int(round(height * scale))
    note = "相机原图较小，人物细节受拍摄分辨率限制。" if scale > 2.1 else ""
    return ow, oh, (ow, oh) != (width, height), note


def _apply_background_dof(canvas_bg, mode="off", person_alpha=None):
    """Preserve the photographed depth by default. Extra defocus is always opt-in."""
    if mode not in ("natural", "strong"):
        return canvas_bg
    import cv2
    rgb = np.asarray(canvas_bg)
    sigma = max(0.4, min(canvas_bg.size) * (0.006 if mode == "strong" else 0.00065))
    return Image.fromarray(cv2.GaussianBlur(rgb, (0, 0), sigma))


def _place_layer(plate, layer, scale, dx, dy, background=False):
    """Sample the visible region once, even when a visitor zooms to 500%."""
    w, h = plate.size
    scale = min(5.0, max(0.1, float(scale)))
    if background:
        scale *= max(w / layer.width, h / layer.height)
        rw, rh = round(layer.width * scale), round(layer.height * scale)
    else:
        rw, rh = round(w * scale), round(h * scale)
    rw, rh = max(1, rw), max(1, rh)
    x, y = round((w - rw) / 2 + dx * w), round((h - rh) / 2 + dy * h)
    l, t, r, b = max(0, x), max(0, y), min(w, x + rw), min(h, y + rh)
    if l >= r or t >= b:
        return
    box = ((l-x)*layer.width/rw, (t-y)*layer.height/rh,
           (r-x)*layer.width/rw, (b-y)*layer.height/rh)
    # Pillow resamples RGBA premultiplied. Never use the same alpha as a second mask.
    sample = layer.resize((r-l, b-t), Image.Resampling.LANCZOS, box=box)
    if background and sample.mode == "RGBA":
        plate.alpha_composite(sample, (l, t))
    else:
        plate.paste(sample, (l, t))


def _apply_final_detail(image, mode="auto", person_alpha=None):
    """Recover camera detail in the opaque interior. Keep scenery and matte boundaries neutral."""
    amount = {"off": 0., "soft": .14, "auto": .42, "crisp": .64}.get(mode, .42)
    if not amount:
        return image
    import cv2
    rgb = np.asarray(image)
    h, w = rgb.shape[:2]
    y = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    scale = np.clip(min(h, w) / 720., 1., 3.)
    # Filter only the luma residual. No global CLAHE on already sharpened scenes.
    low = cv2.GaussianBlur(y, (0, 0), 1.25 * scale)
    detail = y.astype(np.float32) - low
    gain = np.clip((np.abs(detail) - 1.) / 3., 0, 1) * amount
    if person_alpha is not None:
        radius = int(round(2 * scale))
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius*2+1, radius*2+1))
        inside = cv2.erode(person_alpha, k)
        inside = cv2.GaussianBlur(inside, (0, 0), scale)
        gain *= np.clip((inside.astype(np.float32) - 185.) / 70., 0, 1)
    correction = np.rint(np.clip(detail * gain, -8, 8)).astype(np.int16)
    result = np.empty_like(rgb)
    for channel in range(3):
        result[:, :, channel] = cv2.add(rgb[:, :, channel], correction, dtype=cv2.CV_8U)
    return Image.fromarray(result)


def composite_natural_portrait(cutout, template_path, template_scale=1.0, offset_x_ratio=0.0, offset_y_ratio=0.0, person_scale=1.0, person_offset_x=0.0, person_offset_y=0.0, harmonize=True, relight=False, relight_model="dpr_lightweight", relight_info_out=None, prefer_cpu=False, dof_mode="off", detail_mode="auto", output_size=None):
    """Accurately composite extracted person onto background template with restrained optical DOF,
    depth-weighted ground contact shadow, lighting harmonization and unified final detail.
    """
    bg = _get_cached_template(template_path)
    if harmonize or relight:
        cutout = _remove_edge_spill(cutout)

    canvas_w, canvas_h = output_size or cutout.size
    canvas_bg = Image.new("RGBA", (canvas_w, canvas_h), (255, 255, 255, 255))
    _place_layer(canvas_bg, bg, template_scale, offset_x_ratio, offset_y_ratio, background=True)
    canvas_bg = _apply_background_dof(canvas_bg, dof_mode)

    # Measure light at camera scale. A larger print must not make the model,
    # illumination field or edge blur operate on millions of interpolated pixels.
    work_scale = min(1., 1280. / max(canvas_w, canvas_h))
    work_size = (max(1, round(canvas_w * work_scale)), max(1, round(canvas_h * work_scale)))
    light_bg = canvas_bg if work_size == canvas_bg.size else canvas_bg.resize(work_size, Image.Resampling.BOX)
    canvas_person = Image.new("RGBA", work_size)
    _place_layer(canvas_person, cutout, person_scale, person_offset_x, person_offset_y)
    original_person = canvas_person
    p_alpha = np.asarray(canvas_person)[:, :, 3]

    # 2. Depth-Weighted Lower Grounding Contact Shadow (only weights lower body, zero mid-air sky halo)
    try:
        import cv2
        ys = np.where(p_alpha > 24)[0]
        # A waist-up portrait has no floor contact. Inspect the original
        # silhouette before resizing it, including after a manual pan.
        bottom = np.asarray(cutout.getchannel("A"))[-3:]
        if ys.size > 0 and not np.any(bottom > 24) and not os.path.basename(template_path).endswith("_half.jpg"):
            fg_top = int(ys.min())
            fg_bot = int(ys.max())
            fg_span = max(1, fg_bot - fg_top)
            y_coords = np.arange(p_alpha.shape[0], dtype=np.float32)[:, None]
            y_rel = (y_coords - fg_top) / float(fg_span)
            depth_weight = np.clip((y_rel - 0.44) / 0.56, 0.0, 1.0) ** 1.35

            sw, sh = max(16, canvas_w // 4), max(16, canvas_h // 4)
            weighted_alpha = (p_alpha.astype(np.float32) / 255.0) * depth_weight
            alpha_sm = cv2.resize(weighted_alpha, (sw, sh), interpolation=cv2.INTER_AREA)
            shadow_k = max(11, int(min(sh, sw) * 0.045)) | 1
            shadow_sm = cv2.GaussianBlur(alpha_sm, (shadow_k, shadow_k), 0)
            shadow_full = cv2.resize(shadow_sm, (canvas_w, canvas_h), interpolation=cv2.INTER_LINEAR)

            dx = int(canvas_w * 0.008)
            dy = int(canvas_h * 0.014)
            M = np.float32([[1, 0, dx], [0, 1, dy]])
            shadow_full = cv2.warpAffine(shadow_full, M, (canvas_w, canvas_h))

            bg_f = np.array(canvas_bg, dtype=np.float32)
            bg_f[:, :, :3] = bg_f[:, :, :3] * (1.0 - 0.28 * shadow_full[:, :, None])
            canvas_bg = Image.fromarray(np.clip(bg_f, 0, 255).astype(np.uint8), "RGBA")
    except Exception:
        pass

    # 3. Portrait Relighting Reconstruction (on confirm composite) or Fast LAB Harmonization (on preview)
    if relight:
        try:
            try:
                from relight_core import reconstruct_portrait_lighting
            except ImportError:
                from bin.relight_core import reconstruct_portrait_lighting
            canvas_person, r_meta = reconstruct_portrait_lighting(
                canvas_person,
                light_bg,
                model_name=relight_model,
                prefer_cpu=prefer_cpu,
            )
            # Explicit relighting replaces the global grade, but must still
            # respect the same hair/skin/cloth edge rules as the standard path.
            person_arr = np.asarray(canvas_person)
            head, skin = _detect_portrait_head_and_skin(person_arr[:, :, :3], person_arr[:, :, 3])
            refined = _refine_matte(person_arr[:, :, 3], skin, head)
            canvas_person = canvas_person.copy()
            canvas_person.putalpha(Image.fromarray(refined))
            if isinstance(relight_info_out, dict):
                relight_info_out.update(r_meta)
        except Exception as exc:
            print(f"[MattingCore] Relight reconstruction note: {exc}")
            if harmonize:
                canvas_person = harmonize_portrait_relighting(canvas_person, light_bg, strength=0.52)
    elif harmonize:
        canvas_person = harmonize_portrait_relighting(canvas_person, light_bg, strength=0.52)

    if canvas_person.size != canvas_bg.size:
        if max(cutout.size) <= max(work_size) and person_scale >= .999:
            canvas_person = canvas_person.resize(canvas_bg.size, Image.Resampling.LANCZOS)
        else:
            # Transfer the lighting residual only. A native HD/4K portrait or
            # manually reduced layer retains its original high-frequency detail.
            import cv2
            high = Image.new("RGBA", canvas_bg.size)
            _place_layer(high, cutout, person_scale, person_offset_x, person_offset_y)
            delta = np.asarray(canvas_person).astype(np.int16) - np.asarray(original_person)
            delta = cv2.resize(delta, canvas_bg.size, interpolation=cv2.INTER_LINEAR)
            pixels = np.asarray(high)
            delta[:, :, 3][(pixels[:, :, 3] == 0) | (pixels[:, :, 3] == 255)] = 0
            canvas_person = Image.fromarray(cv2.add(pixels, delta, dtype=cv2.CV_8U))
            del high, pixels, delta

    # 4. Alpha Composite + optical seam micro-diffusion + seam-protected detail + sensor grain.
    comp = Image.alpha_composite(canvas_bg, canvas_person).convert("RGB")
    try:
        import cv2
        pa_after = np.array(canvas_person)[:, :, 3]
        if np.any((pa_after > 4) & (pa_after < 251)):
            comp_arr = np.array(comp, dtype=np.float32)
            # Simulate subtle camera OLPF optical mixing strictly across the 2-3px foreground/background seam
            sigma_seam = max(0.85, min(1.8, min(canvas_h, canvas_w) * 0.0010))
            comp_soft = cv2.GaussianBlur(comp_arr, (0, 0), sigma_seam)
            pa_f = pa_after.astype(np.float32) / 255.0
            seam_band = np.clip(4.0 * pa_f * (1.0 - pa_f), 0.0, 1.0)
            seam_band = cv2.GaussianBlur(seam_band, (0, 0), max(0.9, sigma_seam))
            seam_mix = np.clip(seam_band * 0.42, 0.0, 0.42)[:, :, None]
            comp = Image.fromarray(np.clip(comp_arr * (1.0 - seam_mix) + comp_soft * seam_mix, 0, 255).astype(np.uint8), "RGB")
    except Exception:
        pass
    comp = _apply_final_detail(comp, detail_mode, person_alpha=np.array(canvas_person)[:, :, 3])
    try:
        comp_f = np.array(comp, dtype=np.float32)
        reps_y = (canvas_h + 255) // 256
        reps_x = (canvas_w + 255) // 256
        grain = np.tile(_GRAIN_TILE, (reps_y, reps_x, 1))[:canvas_h, :canvas_w, :]
        comp = Image.fromarray(np.clip(comp_f + grain, 0, 255).astype(np.uint8), "RGB")
    except Exception:
        pass
    return comp


def process_with_manager(manager, input_path, output_path, template_path=None, engine=DEFAULT_ENGINE, auto_fallback=True, model=None, template_scale=1.0, offset_x=0.0, offset_y=0.0, person_scale=1.0, person_offset_x=0.0, person_offset_y=0.0, harmonize=True, relight=False, relight_model="dpr_lightweight", on_cutout_ready=None, dof_mode="off", detail_mode="auto", min_output_width=2560, min_output_height=1440):
    started = time.time()
    if not os.path.isfile(input_path):
        return {"success": False, "error": f"Input file not found: {input_path}"}
    try:
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        from PIL import ImageOps
        canonical_engine = manager.resolve_engine_name(engine)
        active_model = manager.engines.get(canonical_engine)
        model_path = getattr(active_model, "model_path", None)
        if not model_path:
            resolve = {"birefnet": resolve_birefnet_model_path, "rmbg14": resolve_rmbg14_model_path,
                       "rmbg2": resolve_rmbg2_model_path}[canonical_engine]
            model_path = resolve(manager.device_mode)
        stamp = os.stat(model_path).st_mtime_ns if model_path and os.path.isfile(model_path) else 0
        # The photograph can be overwritten in place. Hash compressed bytes
        # and skip the full RGB decode on a cache hit.
        signature = hashlib.sha256(f"matte-v5|{canonical_engine}|{model_path}|{stamp}".encode())
        with open(input_path, "rb") as stream:
            encoded = stream.read()
        signature.update(encoded)
        base = signature.hexdigest()
        cache_root = os.environ.get(
            "PHOTOBOOTH_CACHE_DIR",
            os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "cache"),
        )
        os.makedirs(cache_root, exist_ok=True)
        cache = os.path.join(
            cache_root,
            f"{base}_cutout_cache_{canonical_engine}.png",
        )
        cutout = None
        meta = None
        if os.path.exists(cache):
            try:
                st_c = os.stat(cache)
                ckey = (os.path.realpath(cache), st_c.st_mtime_ns, st_c.st_size)
                with _RAM_CACHE_LOCK:
                    cached_ram = _CUTOUT_RAM_CACHE.get(ckey)
                    if cached_ram is not None:
                        _CUTOUT_RAM_CACHE.move_to_end(ckey)
                        cutout, cached_quality = cached_ram
                if cutout is None:
                    with Image.open(cache) as cached:
                        candidate = cached.convert("RGBA")
                    cached_quality = inspect_quality(candidate)
                    if cached_quality.get("valid"):
                        cutout = candidate
                        with _RAM_CACHE_LOCK:
                            _CUTOUT_RAM_CACHE[ckey] = (cutout, cached_quality)
                            while len(_CUTOUT_RAM_CACHE) > 6:
                                _CUTOUT_RAM_CACHE.popitem(last=False)
                if cutout is not None:
                    eng_obj = manager.engines.get(canonical_engine)
                    meta = {
                        "requested_engine": engine,
                        "used_engine": canonical_engine,
                        "engine_name": eng_obj.display_name if eng_obj else canonical_engine,
                        "suitable_for": eng_obj.suitable_for if eng_obj else "",
                        "fallback": False,
                        "cache": True,
                        "quality": cached_quality,
                    }
            except Exception:
                cutout = None

        if cutout is None:
            from io import BytesIO
            with Image.open(BytesIO(encoded)) as source:
                image = ImageOps.exif_transpose(source)
            cutout, meta = manager.predict(image, canonical_engine, auto_fallback)
            quality = (meta or {}).get("quality") or inspect_quality(cutout)
            if not quality.get("valid"):
                return {
                    "success": False,
                    "error": "未检测到清晰人像，请正对镜头、保持人物在取景框内后重拍",
                    "requested_engine": engine,
                    "quality": quality,
                }
            cutout = clean_cutout_defringe(cutout, orig_image=image)
            # Never attribute fallback output to the requested engine.
            if meta.get("fallback"):
                cache = None
        if cache and not meta.get("cache"):
            temp_cache = cache + f".{uuid.uuid4().hex}.tmp"
            try:
                cutout.save(temp_cache, format="PNG", compress_level=1)
                os.replace(temp_cache, cache)
                st_c = os.stat(cache)
                with _RAM_CACHE_LOCK:
                    _CUTOUT_RAM_CACHE[(os.path.realpath(cache), st_c.st_mtime_ns, st_c.st_size)] = (cutout, quality)
                    while len(_CUTOUT_RAM_CACHE) > 6:
                        _CUTOUT_RAM_CACHE.popitem(last=False)
            except Exception:
                if os.path.exists(temp_cache):
                    os.remove(temp_cache)

        source_w, source_h = cutout.size
        transparent = not template_path or template_path == "transparent" or not os.path.exists(template_path)
        if transparent:
            # Lossless cutouts stay in camera coordinates for reuse by any print size.
            output_w, output_h, output_upscaled, quality_note = source_w, source_h, False, ""
            photo_w, photo_h = cutout.size
            temp = output_path + f".{uuid.uuid4().hex}.tmp"
            if person_scale != 1.0 or person_offset_x != 0.0 or person_offset_y != 0.0:
                final_w = max(10, int(round(photo_w * person_scale)))
                final_h = max(10, int(round(photo_h * person_scale)))
                shift_x = int(round(person_offset_x * photo_w))
                shift_y = int(round(person_offset_y * photo_h))
                pos_x = int(round((photo_w - final_w) * 0.5)) + shift_x
                pos_y = int(round((photo_h - final_h) * 0.5)) + shift_y
                canvas_person = Image.new("RGBA", (photo_w, photo_h), (0, 0, 0, 0))
                resized = cutout.resize((final_w, final_h), Image.Resampling.LANCZOS)
                canvas_person.paste(resized, (pos_x, pos_y))
                canvas_person.save(temp, format="PNG", compress_level=1)
            elif cache and os.path.exists(cache) and not output_upscaled:
                shutil.copy2(cache, temp)
            else:
                cutout.save(temp, format="PNG", compress_level=1)
            os.replace(temp, output_path)
            kind = "png"
        else:
            if callable(on_cutout_ready):
                try:
                    on_cutout_ready()
                except Exception:
                    pass
            output_w, output_h, output_upscaled, quality_note = _resolve_output_size(
                source_w, source_h, min_output_width, min_output_height
            )
            relight_info = {}
            final = composite_natural_portrait(
                cutout, template_path, template_scale, offset_x, offset_y,
                person_scale, person_offset_x, person_offset_y,
                harmonize=harmonize, relight=relight, relight_model=relight_model,
                relight_info_out=relight_info,
                prefer_cpu=(manager.device_mode == "cpu"),
                dof_mode=dof_mode,
                detail_mode=detail_mode, output_size=(output_w, output_h),
            )
            temp = output_path + f".{uuid.uuid4().hex}.tmp"
            final.save(temp, format="JPEG", quality=95, subsampling=0)
            os.replace(temp, output_path)
            kind = "jpeg"
            if relight_info:
                meta["relight"] = relight_info
        meta.update({
            "success": True,
            "output": output_path,
            "type": kind,
            "time_ms": round((time.time() - started) * 1000, 2),
            "quality": {
                **(meta.get("quality") or {}),
                "source_size": [source_w, source_h],
                "output_size": [output_w, output_h],
                "upscaled": output_upscaled,
                "warning": quality_note,
                "dof_mode": dof_mode,
                "detail_mode": detail_mode,
            },
        })
        return meta
    except Exception as exc:
        return {"success": False, "error": safe_exception_msg(exc), "requested_engine": engine, "time_ms": round((time.time() - started) * 1000, 2)}
