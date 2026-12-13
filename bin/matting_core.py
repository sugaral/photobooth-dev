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
                if val == "gpu":
                    return "auto"
                if val in ("auto", "cuda", "directml", "cpu"):
                    return val
    except Exception:
        pass
    return "auto"


def normalize_device_mode(mode):
    value = str(mode or "auto").lower().strip()
    return "auto" if value == "gpu" or value not in ("auto", "cuda", "directml", "cpu") else value


apply_runtime_cpu_threads(get_persisted_threads())

import time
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
            return [("CUDAExecutionProvider", cuda_options), "CPUExecutionProvider"]
        if mode == "directml":
            if "DmlExecutionProvider" not in available:
                raise RuntimeError("DmlExecutionProvider 不可用")
            return [("DmlExecutionProvider", {"device_id": gpu_device_id}), "CPUExecutionProvider"]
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


def clean_cutout_defringe(cutout, orig_image=None):
    """Accurately recover pure foreground colors for semi-transparent edge pixels via multi-scale
    Gaussian foreground color bleed (zero TELEA hair smearing), sub-pixel edge-guided feathering,
    and stray border debris/dust pruning.
    """
    try:
        import cv2
        arr = np.array(cutout.convert("RGBA"), dtype=np.uint8)
        alpha = arr[:, :, 3]
        h, w = alpha.shape

        # 1. Clean small disconnected islands / floating noise (< 1.5% of primary subject)
        bin_mask = (alpha > 16).astype(np.uint8)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, connectivity=8)
        if num_labels > 2:
            areas = stats[1:, cv2.CC_STAT_AREA]
            max_idx = np.argmax(areas) + 1
            max_area = areas[max_idx - 1]
            for lbl in range(1, num_labels):
                if stats[lbl, cv2.CC_STAT_AREA] < max_area * 0.015:
                    alpha[labels == lbl] = 0

        # 2. Bottom corner edge-guided flare prune (removes shelf/props touching lower border)
        src_for_edge = np.array(orig_image.convert("RGB")) if orig_image is not None else arr[:, :, :3]
        if src_for_edge is not None:
            gray = cv2.cvtColor(src_for_edge, cv2.COLOR_RGB2GRAY)
            y_thresh = int(h * 0.88)
            x_r_start = int(w * 0.65)
            patch_r = alpha[y_thresh:, x_r_start:]
            if np.any(patch_r > 30):
                gray_p = gray[y_thresh:, x_r_start:]
                grad_x = np.abs(cv2.Sobel(cv2.GaussianBlur(gray_p, (5, 5), 0), cv2.CV_32F, 1, 0, ksize=3))
                col_grads = grad_x.mean(axis=0)
                if col_grads.max() > 40:
                    edge_col = int(np.argmax(col_grads))
                    if 10 < edge_col < patch_r.shape[1] - 5:
                        patch_r[:, edge_col + 2:] = 0
                        alpha[y_thresh:, x_r_start:] = patch_r

        # 3. Tight edge-preserving guided refinement (no fuzzy Gaussian halo around hair/ears/shoulders)
        alpha[alpha < 8] = 0
        alpha_f = alpha.astype(np.float32) / 255.0
        if src_for_edge is not None:
            guide_gray = cv2.cvtColor(src_for_edge, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
            if guide_gray.shape != alpha_f.shape:
                guide_gray = cv2.resize(guide_gray, (w, h), interpolation=cv2.INTER_LINEAR)
            edge_seed = ((alpha_f > 0.04) & (alpha_f < 0.94)).astype(np.uint8)
            if np.any(edge_seed):
                edge_band = cv2.dilate(edge_seed, np.ones((3, 3), np.uint8)) > 0
                guided_alpha = _guided_edge_feather(alpha_f, guide_gray, radius=2, eps=2e-4)
                refined = 0.35 * guided_alpha + 0.65 * alpha_f
                alpha_f[edge_band] = refined[edge_band]
                alpha = np.clip(alpha_f * 255.0, 0, 255).astype(np.uint8)
                alpha[alpha < 6] = 0
                alpha[alpha > 246] = 255
                alpha_f = alpha.astype(np.float32) / 255.0
        arr[:, :, 3] = alpha
        rgb_f = arr[:, :, :3].astype(np.float32)
        solid_raw = (alpha_f > 0.92).astype(np.uint8)
        solid = cv2.erode(solid_raw, np.ones((3, 3), np.uint8)).astype(np.float32)
        if not np.any(solid > 0):
            solid = (alpha_f > 0.85).astype(np.float32)
        if np.any(solid > 0) and np.any((alpha_f > 0.02) & (alpha_f < 0.88)):
            fg_weighted = rgb_f * solid[:, :, None]
            acc_rgb = np.zeros_like(rgb_f)
            acc_w = np.zeros_like(alpha_f)
            for ksize, weight in ((5, 1.0), (11, 0.45)):
                num = cv2.GaussianBlur(fg_weighted, (ksize, ksize), 0)
                den = cv2.GaussianBlur(solid, (ksize, ksize), 0)[:, :, None] + 1e-5
                est = num / den
                valid = np.clip(den[:, :, 0] * 4.0, 0.0, 1.0) * weight
                acc_rgb += est * valid[:, :, None]
                acc_w += valid
            estimated_fg = acc_rgb / (acc_w[:, :, None] + 1e-5)
            fringe = np.clip((0.88 - alpha_f) / 0.84, 0.0, 1.0) * (alpha_f > 0.02)
            clean_rgb = rgb_f * (1.0 - fringe[:, :, None]) + estimated_fg * fringe[:, :, None]
            arr[:, :, :3] = np.clip(clean_rgb, 0, 255).astype(np.uint8)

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
        return {"valid": True, "quality_check_error": str(exc)}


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
            print(f"[{label}] GPU 推理异常 ({safe_exception_msg(exc)})，释放 GPU 会话并使用 CPU 多核重试...")
            self.release_session()
            if getattr(self, "_cpu_session", None) is None:
                import onnxruntime as ort
                cpu_opts = ort.SessionOptions()
                cpu_opts.intra_op_num_threads = max(1, min(get_system_cpu_count(), int(self.threads)))
                cpu_opts.inter_op_num_threads = 1
                cpu_opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                cpu_opts.enable_mem_pattern = True
                cpu_opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
                cpu_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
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
        opts.intra_op_num_threads = 2 if is_gpu else max(1, min(get_system_cpu_count(), int(self.threads)))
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
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
        except Exception as exc:
            print(f"[BiRefNet] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_birefnet_model_path("cpu")
            opts.intra_op_num_threads = max(1, min(get_system_cpu_count(), int(self.threads)))
            opts.enable_mem_pattern = True
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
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
        w, h = image.size
        img_rgb = image.convert("RGB")
        img_1024 = img_rgb.resize((1024, 1024), Image.Resampling.BILINEAR)

        arr = np.array(img_1024, dtype=np.float32) / 255.0
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.transpose((arr - mean) / std, (2, 0, 1))[np.newaxis, ...]

        ort_outs = self._run_with_cpu_fallback(tensor, resolve_birefnet_model_path, "BiRefNet")

        out = ort_outs[0]
        if len(out.shape) == 4:
            out = out[0, 0, :, :]
        elif len(out.shape) == 3:
            out = out[0, :, :]

        # BiRefNet outputs raw logits; sigmoid maps them to [0, 1] probabilities
        prob = 1.0 / (1.0 + np.exp(-out))
        # Preserve fine hair & skin edge semi-transparent gradients cleanly
        low_th, high_th = 0.02, 0.94
        norm = np.clip((prob - low_th) / (high_th - low_th), 0.0, 1.0)
        norm = norm * norm * (3.0 - 2.0 * norm)

        mask_img = Image.fromarray((norm * 255.0).astype(np.uint8), mode="L").resize((w, h), Image.Resampling.LANCZOS)
        alpha_np = np.array(mask_img, dtype=np.uint8)
        alpha_np[alpha_np < 5] = 0
        alpha_np[alpha_np > 252] = 255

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
        opts.intra_op_num_threads = 2 if is_gpu else max(1, min(get_system_cpu_count(), int(self.threads)))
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
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
        except Exception as exc:
            print(f"[RMBG-2.0] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_rmbg2_model_path("cpu")
            opts.intra_op_num_threads = max(1, min(get_system_cpu_count(), int(self.threads)))
            opts.enable_mem_pattern = True
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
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
        w, h = image.size
        img_rgb = image.convert("RGB")
        img_1024 = img_rgb.resize((1024, 1024), Image.Resampling.BILINEAR)

        arr = np.array(img_1024, dtype=np.float32) / 255.0
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.transpose((arr - mean) / std, (2, 0, 1))[np.newaxis, ...]

        ort_outs = self._run_with_cpu_fallback(tensor, resolve_rmbg2_model_path, "RMBG-2.0")
        out = ort_outs[0]
        if len(out.shape) == 4:
            out = out[0, 0, :, :]
        elif len(out.shape) == 3:
            out = out[0, :, :]

        prob = np.clip(out.astype(np.float32), 0.0, 1.0)
        low_th, high_th = 0.02, 0.94
        norm = np.clip((prob - low_th) / (high_th - low_th), 0.0, 1.0)
        norm = norm * norm * (3.0 - 2.0 * norm)

        mask_img = Image.fromarray((norm * 255.0).astype(np.uint8), mode="L").resize((w, h), Image.Resampling.LANCZOS)
        alpha_np = np.array(mask_img, dtype=np.uint8)
        alpha_np[alpha_np < 5] = 0
        alpha_np[alpha_np > 252] = 255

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
        opts.intra_op_num_threads = 2 if is_gpu else max(1, min(get_system_cpu_count(), int(self.threads)))
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.enable_mem_pattern = not is_dml
        if is_dml:
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
        else:
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
        try:
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
        except Exception as exc:
            print(f"[RMBG-1.4] Session init with {self.providers} failed: {safe_exception_msg(exc)}. Fallback to CPU.")
            self.providers = ["CPUExecutionProvider"]
            self.prefer_cpu = True
            self.model_path = resolve_rmbg14_model_path("cpu")
            opts.intra_op_num_threads = max(1, min(get_system_cpu_count(), int(self.threads)))
            opts.enable_mem_pattern = True
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
            self.session = ort.InferenceSession(self.model_path, opts, providers=self.providers)
        self.providers = self.session.get_providers()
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
        w, h = image.size
        img_rgb = image.convert("RGB")
        img_1024 = img_rgb.resize((1024, 1024), Image.Resampling.BILINEAR)

        # BRIA RMBG-1.4 standard normalization: [0, 1] - 0.5
        arr = np.array(img_1024, dtype=np.float32) / 255.0 - 0.5
        tensor = np.transpose(arr, (2, 0, 1))[np.newaxis, ...]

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

        low_th, high_th = 0.02, 0.94
        norm = np.clip((prob - low_th) / (high_th - low_th), 0.0, 1.0)
        norm = norm * norm * (3.0 - 2.0 * norm)

        mask_img = Image.fromarray((norm * 255.0).astype(np.uint8), mode="L").resize((w, h), Image.Resampling.LANCZOS)
        alpha_np = np.array(mask_img, dtype=np.uint8)
        alpha_np[alpha_np < 5] = 0
        alpha_np[alpha_np > 252] = 255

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
        eng_key = self.resolve_engine_name(engine_name or "auto")
        eng = self.engines.get(eng_key)
        if eng:
            try:
                if self.prefer_cpu or self.device_mode == "cpu":
                    if eng.session is None:
                        eng.initialize()
                    return True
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
_GRAIN_TILE = np.random.default_rng(42).normal(0.0, 1.4, size=(256, 256, 1)).astype(np.float32)


def _get_cached_template(template_path, max_dim=2048):
    try:
        st = os.stat(template_path)
        key = (os.path.realpath(template_path), st.st_mtime_ns, st.st_size)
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
            while len(_TEMPLATE_RAM_CACHE) > 20:
                _TEMPLATE_RAM_CACHE.popitem(last=False)
    return bg


def harmonize_portrait_relighting(person_rgba, bg_rgba, strength=0.60):
    """Unifies portrait & background into a single physical photographic layer:
    1. Boundary RGB spill dilation + optical micro-feathering removes dark/gray cutout halos.
    2. Quantile-anchored LAB midtone, black-point haze & white-balance transfer with natural skin protection.
    3. Scene ambient bounce tint + luminance-adaptive dual-scale Screen Light Wrap.
    Crops per-pixel LAB/Gaussian passes to the portrait bounding box ROI for >2.5x faster CPU compositing.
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

        pad = 12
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

        # 0. Eliminate dark/gray room fringe along perimeter by eroding pure interior RGB outward
        solid_in = cv2.erode((alpha > 242).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)
        if np.any(solid_in > 0) and np.any((alpha_f > 0.01) & (alpha_f < 0.97)):
            num_edge = cv2.GaussianBlur(p_rgb * solid_in[:, :, None], (7, 7), 0)
            den_edge = cv2.GaussianBlur(solid_in, (7, 7), 0)[:, :, None] + 1e-5
            est_edge = num_edge / den_edge
            fringe_w = np.clip((0.97 - alpha_f) / 0.92, 0.0, 1.0) * (alpha_f > 0.01) * np.clip(den_edge[:, :, 0] * 3.0, 0.0, 1.0)
            p_rgb = p_rgb * (1.0 - fringe_w[:, :, None]) + est_edge * fringe_w[:, :, None]

        # Subtle optical bokeh micro-feather on silhouette alpha so sharp cutout matches shallow DOF lens
        alpha_soft = cv2.GaussianBlur(alpha_f, (3, 3), 0)
        edge_zone = (alpha_f > 0.01) & (alpha_f < 0.98)
        alpha_f_blend = np.where(edge_zone, 0.55 * alpha_f + 0.45 * alpha_soft, alpha_f)
        alpha = np.clip(alpha_f_blend * 255.0, 0, 255).astype(np.uint8)

        sw, sh = max(32, w // 4), max(32, h // 4)
        bg_sw, bg_sh = max(32, fw // 4), max(32, fh // 4)
        p_small = cv2.resize(np.clip(p_rgb, 0, 255).astype(np.uint8), (sw, sh), interpolation=cv2.INTER_AREA)
        bg_small_scene = cv2.resize(bg_full[:, :, :3], (bg_sw, bg_sh), interpolation=cv2.INTER_AREA)
        bg_small_roi = cv2.resize(bg_roi[:, :, :3], (sw, sh), interpolation=cv2.INTER_AREA)
        mask_small = cv2.resize(mask.astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST) > 0

        if np.any(mask_small):
            p_small_lab = cv2.cvtColor(p_small, cv2.COLOR_RGB2LAB).astype(np.float32)
            bg_small_lab = cv2.cvtColor(bg_small_scene, cv2.COLOR_RGB2LAB).astype(np.float32)

            bg_l_p10, bg_l_p50, bg_l_p90 = np.percentile(bg_small_lab[:, :, 0], [10, 50, 90])
            fg_l_p10, fg_l_p50, fg_l_p90 = np.percentile(p_small_lab[mask_small, 0], [10, 50, 90])
            l_gain = float(np.clip((bg_l_p90 - bg_l_p10) / max(18.0, (fg_l_p90 - fg_l_p10)), 0.78, 1.28))

            # Match scene ambient black floor + midtone exposure (eliminates 'dim room subject on bright sunlight bg')
            target_l_base = 0.45 * bg_l_p10 + 0.55 * fg_l_p10
            midtone_bias = float(np.clip((bg_l_p50 - fg_l_p50) * 0.34, -22.0, 34.0))

            bg_ab_med = np.median(bg_small_lab[:, :, 1:].reshape(-1, 2), axis=0)
            fg_ab_med = np.median(p_small_lab[mask_small, 1:], axis=0)
            ab_shift = np.clip(bg_ab_med - fg_ab_med, -30.0, 30.0) * 0.65

            ycrcb_sm = cv2.cvtColor(p_small, cv2.COLOR_RGB2YCrCb)
            cr_sm = ycrcb_sm[:, :, 1]
            cb_sm = ycrcb_sm[:, :, 2]
            skin_sm = ((cr_sm >= 125) & (cr_sm <= 180) & (cb_sm >= 72) & (cb_sm <= 135)).astype(np.float32)
            skin_sm = cv2.GaussianBlur(skin_sm, (11, 11), 0)
            skin_mask = cv2.resize(skin_sm, (w, h), interpolation=cv2.INTER_LINEAR)

            base_strength = max(0.0, min(0.75, float(strength)))
            l_weight = base_strength * (1.0 - skin_mask * 0.14)
            ab_weight = base_strength * (1.0 - skin_mask * 0.32)

            p_lab = cv2.cvtColor(np.clip(p_rgb, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
            l_target = np.clip((p_lab[:, :, 0] - fg_l_p10) * l_gain + target_l_base + midtone_bias, 12.0, 248.0)
            ab_target = np.clip(p_lab[:, :, 1:] + ab_shift[None, None, :], 0.0, 255.0)

            p_trans = p_lab
            p_trans[:, :, 0] = p_lab[:, :, 0] * (1.0 - l_weight) + l_target * l_weight
            p_trans[:, :, 1:] = p_lab[:, :, 1:] * (1.0 - ab_weight[:, :, None]) + ab_target * ab_weight[:, :, None]
            p_rgb = cv2.cvtColor(np.clip(p_trans, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB).astype(np.float32)

            bg_mean_rgb = bg_small_scene.astype(np.float32).mean(axis=(0, 1))
            bg_tint = np.clip(bg_mean_rgb / (bg_mean_rgb.mean() + 1e-5), 0.84, 1.16)
            ambient_mult = 0.80 + 0.20 * bg_tint[None, None, :]
            skin_mod = (1.0 - 0.18 * skin_mask)[:, :, None]
            p_rgb = p_rgb * ((1.0 - skin_mod) + skin_mod * ambient_mult)

        # Micro-thin ambient edge integration (2px outer perimeter only — eliminates unnatural fuzzy light halo around hair & clothes)
        fg_bin = mask.astype(np.float32)
        bg_f_small = bg_small_roi.astype(np.float32)
        eroded_edge = cv2.erode(fg_bin, np.ones((3, 3), np.uint8))
        alpha_norm = alpha.astype(np.float32) / 255.0
        # Only modulate outermost 1-2px transition pixels and soft hair tips; never bleach solid hair/ear/shirt
        outer_rim = np.clip((fg_bin - eroded_edge) * (1.0 - 0.55 * alpha_norm), 0.0, 1.0)[:, :, None]
        bg_local = cv2.resize(cv2.GaussianBlur(bg_f_small, (5, 5), 0), (w, h), interpolation=cv2.INTER_LINEAR)
        ambient_edge = 0.72 * p_rgb + 0.28 * bg_local
        final_rgb = (1.0 - outer_rim * 0.22) * p_rgb + (outer_rim * 0.22) * ambient_edge
        final_rgb = np.clip(final_rgb, 0, 255).astype(np.uint8)

        out_full = p_full.copy()
        out_full[y0:y1, x0:x1, :3] = final_rgb
        out_full[y0:y1, x0:x1, 3] = alpha
        return Image.fromarray(out_full, "RGBA")
    except Exception:
        return person_rgba


def _resolve_output_size(width, height, min_width=1280, min_height=720):
    """Return a safe output canvas without blindly enlarging low-resolution portraits."""
    width = max(10, int(width))
    height = max(10, int(height))
    min_width = max(10, int(min_width))
    min_height = max(10, int(min_height))
    scale = max(min_width / float(width), min_height / float(height), 1.0)
    if scale <= 1.001:
        return width, height, False, ""
    megapixels = width * height / 1000000.0
    if megapixels < 0.65 or scale > 1.6:
        note = f"原始照片为 {width}×{height}，已保留原尺寸以避免人物被过度放大；建议使用 1280×720 及以上照片。"
        return width, height, False, note
    out_w = max(10, int(round(width * scale)))
    out_h = max(10, int(round(height * scale)))
    note = f"原始照片为 {width}×{height}，已轻度放大至 {out_w}×{out_h} 以满足输出尺寸。"
    return out_w, out_h, True, note


def _apply_background_dof(canvas_bg, mode="natural"):
    """Apply restrained, depth-weighted background blur instead of uniform heavy softening."""
    factors = {"off": 0.0, "natural": 0.0015, "strong": 0.0040}
    factor = factors.get(str(mode).lower(), factors["natural"])
    if factor <= 0:
        return canvas_bg
    try:
        import cv2
        arr = np.array(canvas_bg, dtype=np.uint8)
        h, w = arr.shape[:2]
        sigma = max(0.35, min(w, h) * factor)
        kernel = max(3, int(round(sigma * 3)) | 1)
        blurred = cv2.GaussianBlur(arr[:, :, :3], (kernel, kernel), sigma)
        if str(mode).lower() == "natural":
            # Keep lower foreground grounding area crisper; soften distant upper background more.
            y = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None, None]
            weight = np.clip(0.30 + 0.55 * (1.0 - y), 0.0, 1.0)
            mixed = arr[:, :, :3].astype(np.float32) * (1.0 - weight) + blurred.astype(np.float32) * weight
            arr[:, :, :3] = np.clip(mixed, 0, 255).astype(np.uint8)
        else:
            arr[:, :, :3] = blurred
        return Image.fromarray(arr, "RGBA")
    except Exception:
        return canvas_bg


def _apply_final_detail(image, mode="auto"):
    """Unify denoise, local contrast and sharpening after foreground/background merge."""
    amount_map = {"off": 0.0, "soft": 0.16, "auto": 0.34, "crisp": 0.55}
    amount = amount_map.get(str(mode).lower(), amount_map["auto"])
    if amount <= 0:
        return image
    try:
        import cv2
        arr = np.array(image.convert("RGB"), dtype=np.uint8)
        denoised = cv2.bilateralFilter(arr, d=5, sigmaColor=6, sigmaSpace=3)
        arr = np.clip(arr.astype(np.float32) * 0.86 + denoised.astype(np.float32) * 0.14, 0, 255).astype(np.uint8)
        lab = cv2.cvtColor(arr, cv2.COLOR_RGB2LAB)
        clahe = cv2.createCLAHE(clipLimit=1.15, tileGridSize=(8, 8))
        l_detail = clahe.apply(lab[:, :, 0])
        lab[:, :, 0] = np.clip(lab[:, :, 0].astype(np.float32) * 0.72 + l_detail.astype(np.float32) * 0.28, 0, 255).astype(np.uint8)
        arr = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)
        blurred = cv2.GaussianBlur(arr, (0, 0), 0.8)
        arr = np.clip(arr.astype(np.float32) + amount * (arr.astype(np.float32) - blurred.astype(np.float32)), 0, 255).astype(np.uint8)
        return Image.fromarray(arr, "RGB")
    except Exception:
        return image


def composite_natural_portrait(cutout, template_path, template_scale=1.0, offset_x_ratio=0.0, offset_y_ratio=0.0, person_scale=1.0, person_offset_x=0.0, person_offset_y=0.0, harmonize=True, relight=False, relight_model="dpr_lightweight", relight_info_out=None, prefer_cpu=False, dof_mode="natural", detail_mode="auto"):
    """Accurately composite extracted person onto background template with restrained optical DOF,
    depth-weighted ground contact shadow, lighting harmonization and unified final detail.
    """
    bg = _get_cached_template(template_path)

    photo_w, photo_h = cutout.size
    bg_w, bg_h = bg.size

    # Always preserve the original captured/cutout photo dimensions so relighting and
    # compositing never shrink a portrait photo to a landscape template or shift coordinates.
    canvas_w = max(10, int(photo_w))
    canvas_h = max(10, int(photo_h))
    template_scale = max(0.1, min(5.0, float(template_scale)))
    bg_cover_scale = max(canvas_w / float(bg_w), canvas_h / float(bg_h))
    new_bg_w = max(10, int(round(bg_w * bg_cover_scale * template_scale)))
    new_bg_h = max(10, int(round(bg_h * bg_cover_scale * template_scale)))
    bg_scaled = bg.resize((new_bg_w, new_bg_h), Image.Resampling.LANCZOS)
    bg_pos_x = int(round((canvas_w - new_bg_w) * 0.5 + offset_x_ratio * canvas_w))
    bg_pos_y = int(round((canvas_h - new_bg_h) * 0.5 + offset_y_ratio * canvas_h))
    canvas_bg = Image.new("RGBA", (canvas_w, canvas_h), (255, 255, 255, 255))
    canvas_bg.paste(bg_scaled, (bg_pos_x, bg_pos_y), bg_scaled if bg_scaled.mode == "RGBA" else None)

    # 1. Restrained, depth-weighted optical DOF. Default natural mode keeps background detail.
    canvas_bg = _apply_background_dof(canvas_bg, dof_mode)

    person_scale = max(0.1, min(5.0, float(person_scale)))
    final_person_w = max(10, int(round(canvas_w * person_scale)))
    final_person_h = max(10, int(round(canvas_h * person_scale)))

    shift_x = int(round(person_offset_x * canvas_w))
    shift_y = int(round(person_offset_y * canvas_h))
    person_pos_x = int(round((canvas_w - final_person_w) * 0.5)) + shift_x
    person_pos_y = int(round((canvas_h - final_person_h) * 0.5)) + shift_y

    resized_cutout = cutout.resize((final_person_w, final_person_h), Image.Resampling.LANCZOS)
    canvas_person = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    canvas_person.paste(resized_cutout, (person_pos_x, person_pos_y), resized_cutout)

    # 2. Depth-Weighted Lower Grounding Contact Shadow (only weights lower body, zero mid-air sky halo)
    try:
        import cv2
        p_alpha = np.array(canvas_person)[:, :, 3]
        ys = np.where(p_alpha > 24)[0]
        if ys.size > 0:
            fg_top = int(ys.min())
            fg_bot = int(ys.max())
            fg_span = max(1, fg_bot - fg_top)
            y_coords = np.arange(canvas_h, dtype=np.float32)[:, None]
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
                canvas_bg,
                model_name=relight_model,
                prefer_cpu=prefer_cpu,
            )
            if isinstance(relight_info_out, dict):
                relight_info_out.update(r_meta)
        except Exception as exc:
            print(f"[MattingCore] Relight reconstruction note: {exc}")
            if harmonize:
                canvas_person = harmonize_portrait_relighting(canvas_person, canvas_bg, strength=0.52)
    elif harmonize:
        canvas_person = harmonize_portrait_relighting(canvas_person, canvas_bg, strength=0.52)

    # 4. Alpha Composite + unified final detail + sensor grain.
    comp = Image.alpha_composite(canvas_bg, canvas_person).convert("RGB")
    comp = _apply_final_detail(comp, detail_mode)
    try:
        comp_f = np.array(comp, dtype=np.float32)
        reps_y = (canvas_h + 255) // 256
        reps_x = (canvas_w + 255) // 256
        grain = np.tile(_GRAIN_TILE, (reps_y, reps_x, 1))[:canvas_h, :canvas_w, :]
        comp = Image.fromarray(np.clip(comp_f + grain, 0, 255).astype(np.uint8), "RGB")
    except Exception:
        pass
    return comp


def process_with_manager(manager, input_path, output_path, template_path=None, engine=DEFAULT_ENGINE, auto_fallback=True, model=None, template_scale=1.0, offset_x=0.0, offset_y=0.0, person_scale=1.0, person_offset_x=0.0, person_offset_y=0.0, harmonize=True, relight=False, relight_model="dpr_lightweight", on_cutout_ready=None, dof_mode="natural", detail_mode="auto", min_output_width=1280, min_output_height=720):
    started = time.time()
    if not os.path.isfile(input_path):
        return {"success": False, "error": f"Input file not found: {input_path}"}
    try:
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        base = os.path.splitext(os.path.basename(input_path))[0]
        with Image.open(input_path) as source:
            image = source.copy()
        try:
            from PIL import ImageOps
            image = ImageOps.exif_transpose(image)
        except Exception:
            pass

        canonical_engine = manager.resolve_engine_name(engine)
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
                        cutout = cached_ram
                if cutout is None:
                    with Image.open(cache) as cached:
                        candidate = cached.convert("RGBA")
                    cached_quality = inspect_quality(candidate)
                    if cached_quality.get("valid"):
                        cutout = candidate
                        with _RAM_CACHE_LOCK:
                            _CUTOUT_RAM_CACHE[ckey] = cutout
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
                    }
            except Exception:
                cutout = None

        if cutout is None:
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
            temp_cache = cache + f".{uuid.uuid4().hex}.tmp"
            try:
                cutout.save(temp_cache, format="PNG", compress_level=1)
                os.replace(temp_cache, cache)
                st_c = os.stat(cache)
                with _RAM_CACHE_LOCK:
                    _CUTOUT_RAM_CACHE[(os.path.realpath(cache), st_c.st_mtime_ns, st_c.st_size)] = cutout
                    while len(_CUTOUT_RAM_CACHE) > 6:
                        _CUTOUT_RAM_CACHE.popitem(last=False)
            except Exception:
                if os.path.exists(temp_cache):
                    os.remove(temp_cache)

        source_w, source_h = cutout.size
        output_w, output_h, output_upscaled, quality_note = _resolve_output_size(
            source_w, source_h, min_output_width, min_output_height
        )
        if output_upscaled:
            cutout = cutout.resize((output_w, output_h), Image.Resampling.LANCZOS)
        photo_w, photo_h = cutout.size
        if not template_path or template_path == "transparent" or not os.path.exists(template_path):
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
                canvas_person.paste(resized, (pos_x, pos_y), resized)
                canvas_person.save(temp, format="PNG", compress_level=1)
            elif os.path.exists(cache) and not output_upscaled:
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
            relight_info = {}
            final = composite_natural_portrait(
                cutout, template_path, template_scale, offset_x, offset_y,
                person_scale, person_offset_x, person_offset_y,
                harmonize=harmonize, relight=relight, relight_model=relight_model,
                relight_info_out=relight_info,
                prefer_cpu=(manager.device_mode == "cpu"),
                dof_mode=dof_mode,
                detail_mode=detail_mode,
            )
            temp = output_path + f".{uuid.uuid4().hex}.tmp"
            final.save(temp, format="JPEG", quality=95)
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
                "source_size": [source_w, source_h],
                "output_size": [photo_w, photo_h],
                "upscaled": output_upscaled,
                "warning": quality_note,
                "dof_mode": dof_mode,
                "detail_mode": detail_mode,
            },
        })
        return meta
    except Exception as exc:
        return {"success": False, "error": safe_exception_msg(exc), "requested_engine": engine, "time_ms": round((time.time() - started) * 1000, 2)}
