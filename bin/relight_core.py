#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Background-Aware Portrait Relighting Engine
Supports 3 selectable open-source relighting architectures:
1. 'dpr_lightweight' (Default): DPR Hourglass 512 neural relighting + spherical harmonics background field (<10s even on pure CPU)
2. 'lbm_relighting': Latent Bridge Matching (jasperai/LBM_relighting) 1-step bridge relighting
3. 'ic_light': IC-Light background-conditioned latent diffusion relighting (lllyasviel/ic-light)
"""

import gc
import os
import threading
import time
import cv2
import numpy as np
from PIL import Image

def _get_relight_models_root():
    env_dir = os.environ.get("PHOTOBOOTH_MODELS_DIR", "").strip()
    if env_dir:
        cand = os.path.join(env_dir, "relighting")
        if os.path.isdir(cand):
            return cand
    project_rel = os.path.join(
        os.path.dirname(os.path.dirname(os.path.realpath(__file__))),
        "models",
        "relighting",
    )
    if os.path.isdir(project_rel):
        return project_rel
    fallback_rel = os.path.expanduser(r"~\.rembg\models\relighting")
    if os.path.isdir(fallback_rel):
        return fallback_rel
    return project_rel


REELIGHT_MODELS_ROOT = _get_relight_models_root()
DPR_WEIGHT_PATH = os.path.join(REELIGHT_MODELS_ROOT, "dpr", "trained_model_03.t7")
DPR_ONNX_PATH = os.path.join(REELIGHT_MODELS_ROOT, "dpr", "dpr_512.onnx")
IC_FBC_PATH = os.path.join(REELIGHT_MODELS_ROOT, "ic_light", "iclight_sd15_fbc.safetensors")
IC_SD15_DIR = os.path.join(REELIGHT_MODELS_ROOT, "ic_light", "sd15_base")
LBM_DIR = os.path.join(REELIGHT_MODELS_ROOT, "lbm_relighting")
SDXL_BACKBONE_DIR = os.path.join(REELIGHT_MODELS_ROOT, "sdxl_backbone")
os.environ.setdefault("HF_HOME", os.path.join(REELIGHT_MODELS_ROOT, "hf_cache"))

DEFAULT_RELIGHT_MODEL = "dpr_lightweight"

MODEL_ALIASES = {
    "dpr": "dpr_lightweight",
    "dpr_lightweight": "dpr_lightweight",
    "lightweight": "dpr_lightweight",
    "cpu": "dpr_lightweight",
    "lbm": "lbm_relighting",
    "lbm_relighting": "lbm_relighting",
    "iclight": "ic_light",
    "ic_light": "ic_light",
    "ic-light": "ic_light",
}

_RELIGHT_LOCK = threading.Lock()
_DPR_ORT_SESSION = None
_LBM_MODEL = None
_LBM_DEVICE = None
_IC_PIPELINE = None
_IC_DEVICE = None
_TORCH_CUDA_OK = None


def resolve_relight_model(name):
    raw = str(name or DEFAULT_RELIGHT_MODEL).strip().lower()
    return MODEL_ALIASES.get(raw, DEFAULT_RELIGHT_MODEL)


def _probe_torch_cuda():
    global _TORCH_CUDA_OK
    if _TORCH_CUDA_OK is not None:
        return _TORCH_CUDA_OK
    try:
        import torch
        if torch.cuda.is_available():
            x = torch.zeros(1, device="cuda")
            _ = (x + 1).item()
            _TORCH_CUDA_OK = True
            return True
    except Exception as exc:
        print(f"[RelightCore] PyTorch CUDA kernel probe failed ({exc}); using CPU safely.")
    _TORCH_CUDA_OK = False
    return False


def release_heavy_relighters():
    """Free resident diffusion relighting pipelines to keep GPU/system memory clean."""
    global _LBM_MODEL, _LBM_DEVICE, _IC_PIPELINE, _IC_DEVICE
    released = False
    if _LBM_MODEL is not None:
        _LBM_MODEL = None
        _LBM_DEVICE = None
        released = True
    if _IC_PIPELINE is not None:
        _IC_PIPELINE = None
        _IC_DEVICE = None
        released = True
    if released:
        gc.collect()
        try:
            import torch
            if _probe_torch_cuda():
                torch.cuda.empty_cache()
        except Exception:
            pass
    return released


def estimate_background_lighting(bg_rgb):
    """
    Analyze background image spatial brightness, key light vector (lx, ly),
    highlight-to-shadow contrast, upper sky light tint & lower ground bounce tint.
    Returns dict with sh_vector (9 floats), prompt, key_dir (lx, ly), tints, contrast.
    """
    sm = cv2.resize(bg_rgb, (96, 64), interpolation=cv2.INTER_AREA)
    lab = cv2.cvtColor(sm, cv2.COLOR_RGB2LAB).astype(np.float32)
    lum = lab[:, :, 0] / 255.0

    # Highlight-weighted spatial centroid for key light vector [-1..+1]
    yy, xx = np.mgrid[0:64, 0:96]
    nx = (xx - 47.5) / 47.5
    ny = (47.5 - yy) / 47.5  # positive = top
    weights = np.clip(lum - np.percentile(lum, 55), 0.0, 1.0) ** 1.5 + 1e-4
    w_sum = float(weights.sum())
    lx = float((weights * nx).sum() / w_sum)
    ly = float((weights * ny).sum() / w_sum)

    l_p15, l_p50, l_p90 = np.percentile(lum, [15, 50, 90])
    contrast = float(np.clip((l_p90 - l_p15) * 1.4, 0.15, 1.0))

    # Top third key/sky color & bottom third ground bounce color
    top_rgb = sm[:22, :, :].reshape(-1, 3).mean(axis=0).astype(np.float32)
    bot_rgb = sm[42:, :, :].reshape(-1, 3).mean(axis=0).astype(np.float32)
    med_ab = np.median(lab[:, :, 1:].reshape(-1, 2), axis=0) - 128.0

    # Build DPR 9-element Spherical Harmonics target vector
    # SH order in DPR: [ambient, ny (up/down), nz (front/back), nx (left/right), ...]
    sh = np.zeros(9, dtype=np.float32)
    sh[0] = float(np.clip(0.55 + 0.45 * l_p50, 0.45, 1.05))
    sh[1] = float(np.clip(ly * 0.48 + 0.14, -0.55, 0.65))
    sh[2] = float(np.clip(0.42 - 0.18 * max(0.0, l_p90 - l_p50), 0.12, 0.60))
    sh[3] = float(np.clip(lx * (0.45 + 0.35 * contrast), -0.75, 0.75))
    sh[4] = float(np.clip(lx * ly * 0.22, -0.35, 0.35))
    sh[5] = float(np.clip(-0.08 * contrast, -0.25, 0.25))
    sh[6] = float(np.clip(0.10 * ly, -0.25, 0.25))
    sh[7] = float(np.clip(0.12 * lx, -0.25, 0.25))
    sh[8] = float(np.clip(0.06 * contrast, -0.25, 0.25))

    # Build semantic prompt describing background lighting for IC-Light
    horiz = "left" if lx < -0.15 else ("right" if lx > 0.15 else "front")
    vert = "overhead " if ly > 0.22 else ""
    temp = "warm golden sunlight" if med_ab[0] > 4 or med_ab[1] > 7 else (
        "cool blue moonlight neon glow" if med_ab[1] < -6 else "soft natural ambient daylight"
    )
    prompt = f"photorealistic portrait, {vert}{temp} from {horiz}, harmonious shadows and rim light, natural skin texture"

    return {
        "lx": round(lx, 4),
        "ly": round(ly, 4),
        "contrast": round(contrast, 4),
        "l_p50": round(float(l_p50), 4),
        "top_rgb": top_rgb,
        "bot_rgb": bot_rgb,
        "med_ab": med_ab,
        "sh": sh,
        "prompt": prompt,
    }


def _build_dpr_hourglass_pytorch():
    """Exact HourglassNet definition matching zhhoper/DPR trained_model_03.t7."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    def conv3x3(in_planes, out_planes, stride=1):
        return nn.Conv2d(in_planes, out_planes, kernel_size=3, stride=stride, padding=1, bias=False)

    class BasicBlock(nn.Module):
        def __init__(self, inplanes, outplanes, batchNorm_type=0, stride=1, downsample=None):
            super().__init__()
            self.inplanes = inplanes
            self.outplanes = outplanes
            self.conv1 = conv3x3(inplanes, outplanes, 1)
            self.conv2 = conv3x3(outplanes, outplanes, 1)
            if batchNorm_type == 0:
                self.bn1 = nn.BatchNorm2d(outplanes)
                self.bn2 = nn.BatchNorm2d(outplanes)
            else:
                self.bn1 = nn.InstanceNorm2d(outplanes)
                self.bn2 = nn.InstanceNorm2d(outplanes)
            self.shortcuts = nn.Conv2d(inplanes, outplanes, kernel_size=1, stride=1, bias=False)

        def forward(self, x):
            out = F.relu(self.bn1(self.conv1(x)))
            out = self.bn2(self.conv2(out))
            out = out + (self.shortcuts(x) if self.inplanes != self.outplanes else x)
            return F.relu(out)

    class HourglassBlock(nn.Module):
        def __init__(self, inplane, mid_plane, middleNet, skipLayer=True):
            super().__init__()
            self.skipLayer = True
            self.upper = BasicBlock(inplane, inplane, batchNorm_type=1)
            self.downSample = nn.MaxPool2d(kernel_size=2, stride=2)
            self.upSample = nn.Upsample(scale_factor=2, mode="nearest")
            self.low1 = BasicBlock(inplane, mid_plane)
            self.middle = middleNet
            self.low2 = BasicBlock(mid_plane, inplane, batchNorm_type=1)

        def forward(self, x, light, count, skip_count):
            out_upper = self.upper(x)
            out_lower = self.low1(self.downSample(x))
            out_lower, out_middle = self.middle(out_lower, light, count + 1, skip_count)
            out_lower = self.upSample(self.low2(out_lower))
            out = (out_lower + out_upper) if (count >= skip_count and self.skipLayer) else out_lower
            return out, out_middle

    class lightingNet(nn.Module):
        def __init__(self, ncInput, ncOutput, ncMiddle):
            super().__init__()
            self.ncInput = ncInput
            self.ncOutput = ncOutput
            self.ncMiddle = ncMiddle
            self.predict_FC1 = nn.Conv2d(self.ncInput, self.ncMiddle, kernel_size=1, stride=1, bias=False)
            self.predict_relu1 = nn.PReLU()
            self.predict_FC2 = nn.Conv2d(self.ncMiddle, self.ncOutput, kernel_size=1, stride=1, bias=False)
            self.post_FC1 = nn.Conv2d(self.ncOutput, self.ncMiddle, kernel_size=1, stride=1, bias=False)
            self.post_relu1 = nn.PReLU()
            self.post_FC2 = nn.Conv2d(self.ncMiddle, self.ncInput, kernel_size=1, stride=1, bias=False)
            self.post_relu2 = nn.ReLU()

        def forward(self, innerFeat, target_light, count, skip_count):
            x = innerFeat[:, 0:self.ncInput, :, :]
            _, _, row, col = x.shape
            feat = x.mean(dim=(2, 3), keepdim=True)
            light = self.predict_FC2(self.predict_relu1(self.predict_FC1(feat)))
            upFeat = self.post_relu2(self.post_FC2(self.post_relu1(self.post_FC1(target_light))))
            upFeat = upFeat.repeat((1, 1, row, col))
            outFeat = torch.cat([upFeat, innerFeat[:, self.ncInput:, :, :]], dim=1)
            return outFeat, light

    class HourglassNet(nn.Module):
        def __init__(self, baseFilter=16, gray=True):
            super().__init__()
            self.ncLight = 27
            self.baseFilter = baseFilter
            self.ncOutLight = 9 if gray else 27
            self.ncPre = self.baseFilter
            self.ncHG3 = self.baseFilter
            self.ncHG2 = 2 * self.baseFilter
            self.ncHG1 = 4 * self.baseFilter
            self.ncHG0 = 8 * self.baseFilter + self.ncLight
            self.pre_conv = nn.Conv2d(1, self.ncPre, kernel_size=5, stride=1, padding=2)
            self.pre_bn = nn.BatchNorm2d(self.ncPre)
            self.light = lightingNet(self.ncLight, self.ncOutLight, 128)
            self.HG0 = HourglassBlock(self.ncHG1, self.ncHG0, self.light)
            self.HG1 = HourglassBlock(self.ncHG2, self.ncHG1, self.HG0)
            self.HG2 = HourglassBlock(self.ncHG3, self.ncHG2, self.HG1)
            self.HG3 = HourglassBlock(self.ncPre, self.ncHG3, self.HG2)
            self.conv_1 = nn.Conv2d(self.ncPre, self.ncPre, kernel_size=3, stride=1, padding=1)
            self.bn_1 = nn.BatchNorm2d(self.ncPre)
            self.conv_2 = nn.Conv2d(self.ncPre, self.ncPre, kernel_size=1, stride=1, padding=0)
            self.bn_2 = nn.BatchNorm2d(self.ncPre)
            self.conv_3 = nn.Conv2d(self.ncPre, self.ncPre, kernel_size=1, stride=1, padding=0)
            self.bn_3 = nn.BatchNorm2d(self.ncPre)
            self.output = nn.Conv2d(self.ncPre, 1, kernel_size=1, stride=1, padding=0)

        def forward(self, x, target_light):
            feat = F.relu(self.pre_bn(self.pre_conv(x)))
            feat, out_light = self.HG3(feat, target_light, 0, 0)
            feat = F.relu(self.bn_1(self.conv_1(feat)))
            feat = F.relu(self.bn_2(self.conv_2(feat)))
            feat = F.relu(self.bn_3(self.conv_3(feat)))
            out_img = torch.sigmoid(self.output(feat))
            return out_img, out_light

    return HourglassNet()


def _get_configured_threads():
    try:
        try:
            from matting_core import get_persisted_threads, get_system_cpu_count
        except ImportError:
            from bin.matting_core import get_persisted_threads, get_system_cpu_count
        return max(1, min(get_system_cpu_count(), int(get_persisted_threads())))
    except Exception:
        return max(1, int(os.cpu_count() or 8))


def reset_cpu_sessions(threads=None):
    """Drop cached CPU ONNX sessions and sync PyTorch thread count when CPU tier changes."""
    global _DPR_ORT_SESSION
    import sys
    with _RELIGHT_LOCK:
        if _DPR_ORT_SESSION is not None:
            _DPR_ORT_SESSION = None
        if threads is not None and "torch" in sys.modules:
            try:
                t = max(1, int(threads))
                sys.modules["torch"].set_num_threads(t)
            except Exception:
                pass


def _get_dpr_session(prefer_cpu=False):
    global _DPR_ORT_SESSION
    import onnxruntime as ort

    if not os.path.isfile(DPR_WEIGHT_PATH):
        raise FileNotFoundError(f"DPR model weight not found: {DPR_WEIGHT_PATH}")

    if not os.path.isfile(DPR_ONNX_PATH):
        import torch
        net = _build_dpr_hourglass_pytorch()
        ckpt = torch.load(DPR_WEIGHT_PATH, map_location="cpu", weights_only=False)
        net.load_state_dict(ckpt, strict=True)
        net.eval()
        dummy_img = torch.randn(1, 1, 512, 512)
        dummy_sh = torch.randn(1, 9, 1, 1)
        os.makedirs(os.path.dirname(DPR_ONNX_PATH), exist_ok=True)
        torch.onnx.export(
            net,
            (dummy_img, dummy_sh),
            DPR_ONNX_PATH,
            input_names=["image", "sh_light"],
            output_names=["relit_image", "pred_sh"],
            opset_version=17,
            dynamo=False,
        )

    if _DPR_ORT_SESSION is None:
        avail = ort.get_available_providers()
        if prefer_cpu:
            provs = ["CPUExecutionProvider"]
        else:
            provs = [p for p in ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"] if p in avail]
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if provs and provs[0] == "CPUExecutionProvider":
            opts.intra_op_num_threads = _get_configured_threads()
            opts.inter_op_num_threads = 1
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            opts.add_session_config_entry("session.intra_op.allow_spinning", "1")
        _DPR_ORT_SESSION = ort.InferenceSession(DPR_ONNX_PATH, opts, providers=provs)
    return _DPR_ORT_SESSION


def _detect_head_and_skin_safe(rgb_u8, alpha_u8):
    try:
        from matting_core import _detect_portrait_head_and_skin
        return _detect_portrait_head_and_skin(rgb_u8, alpha_u8)
    except ImportError:
        try:
            from bin.matting_core import _detect_portrait_head_and_skin
            return _detect_portrait_head_and_skin(rgb_u8, alpha_u8)
        except Exception:
            h, w = alpha_u8.shape
            return None, np.zeros((h, w), dtype=np.float32)


def _apply_directional_color_and_rim(p_rgb, bg_rgb, alpha, light_info, strength=0.42):
    """Apply subtle physically aligned ambient color bounce and directional rim tint from background."""
    h, w = alpha.shape
    fg_mask = alpha > 24
    if not np.any(fg_mask):
        return p_rgb

    # Horizontal + vertical normalized coordinates inside foreground bounding box
    ys, xs = np.where(fg_mask)
    x1, x2 = int(xs.min()), int(xs.max()) + 1
    y1, y2 = int(ys.min()), int(ys.max()) + 1
    cx = (x1 + x2) * 0.5
    cy = (y1 + y2) * 0.5
    rx = max(16.0, (x2 - x1) * 0.5)
    ry = max(16.0, (y2 - y1) * 0.5)

    gx = (np.arange(w, dtype=np.float32)[None, :] - cx) / rx
    gy = (cy - np.arange(h, dtype=np.float32)[:, None]) / ry

    lx, ly = light_info["lx"], light_info["ly"]
    dir_align = np.clip(0.5 + 0.5 * (gx * lx + gy * ly * 0.6), 0.0, 1.0)

    top_tint = light_info["top_rgb"] / max(1.0, light_info["top_rgb"].mean())
    bot_tint = light_info["bot_rgb"] / max(1.0, light_info["bot_rgb"].mean())
    top_tint = np.clip(top_tint, 0.80, 1.25)
    bot_tint = np.clip(bot_tint, 0.80, 1.25)

    # Illumination-invariant skin mask (robust for backlit/underexposed faces)
    _, skin_2d = _detect_head_and_skin_safe(np.clip(p_rgb, 0, 255).astype(np.uint8), alpha)
    skin_mask = skin_2d[:, :, None]

    # Blend key-side sky tint & shadow-side ground bounce tint cleanly, preventing cyan/green cast on skin
    local_tint = dir_align[:, :, None] * top_tint[None, None, :] + (1.0 - dir_align[:, :, None]) * bot_tint[None, None, :]
    skin_safe_tint = local_tint.copy()
    skin_safe_tint[:, :, 1] = np.minimum(skin_safe_tint[:, :, 1], skin_safe_tint[:, :, 0] * 1.02)
    effective_tint = local_tint * (1.0 - skin_mask) + skin_safe_tint * skin_mask
    tint_strength = strength * (1.0 - 0.55 * skin_mask)
    recolored = p_rgb * ((1.0 - tint_strength) + tint_strength * effective_tint)

    # Tight directional rim light strictly on the edge facing the key light
    fg_bin = fg_mask.astype(np.float32)
    eroded = cv2.erode(fg_bin, np.ones((3, 3), np.uint8))
    alpha_f = alpha.astype(np.float32) / 255.0
    rim_band = np.clip((fg_bin - eroded) * (1.0 - 0.5 * alpha_f), 0.0, 1.0)
    dir_rim = rim_band * np.clip(0.35 + 0.85 * dir_align, 0.0, 1.0) * (0.35 + 0.65 * light_info["contrast"])
    rim_color = light_info["top_rgb"][None, None, :]
    recolored = recolored * (1.0 - dir_rim[:, :, None] * 0.24) + rim_color * (dir_rim[:, :, None] * 0.24)

    return np.clip(recolored, 0.0, 255.0)


def _transfer_relit_lighting_highres(orig_person_rgb, relit_low_rgb, alpha, light_info, strength=0.78):
    """Detail-preserving illumination ratio transfer: computes a foreground-masked coarse
    shading ratio field and ambient chroma shift so 100% crisp facial/eye/hair detail
    is preserved without diffusion blur or halo bleeding."""
    h, w = alpha.shape
    fg_mask = alpha > 24
    if not np.any(fg_mask):
        return orig_person_rgb.astype(np.float32)

    orig_u8 = np.clip(orig_person_rgb, 0, 255).astype(np.uint8)
    relit_u8 = np.clip(relit_low_rgb, 0, 255).astype(np.uint8)

    # Compute macro illumination ratio on a clean proxy (eliminates blur & edge bleeding)
    proxy_max = 280
    pscale = min(1.0, proxy_max / float(max(h, w)))
    pw = max(64, int(round(w * pscale)))
    ph = max(64, int(round(h * pscale)))

    orig_sm = cv2.resize(orig_u8, (pw, ph), interpolation=cv2.INTER_AREA)
    relit_sm = cv2.resize(relit_u8, (pw, ph), interpolation=cv2.INTER_AREA)
    alpha_sm = cv2.resize(alpha, (pw, ph), interpolation=cv2.INTER_AREA).astype(np.float32)
    fg_w = np.clip((alpha_sm - 10.0) / 180.0, 0.0, 1.0)

    ys, xs = np.where(fg_w > 0.15)
    if len(xs) == 0:
        return orig_person_rgb.astype(np.float32)
    fg_minor = max(24, min(int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)))

    orig_lab_sm = cv2.cvtColor(orig_sm, cv2.COLOR_RGB2LAB).astype(np.float32)
    relit_lab_sm = cv2.cvtColor(relit_sm, cv2.COLOR_RGB2LAB).astype(np.float32)

    # Broad illumination kernel (6.5% of portrait span -> leaves eyes/brows/skin pores razor crisp)
    sigma_l = max(8.0, fg_minor * 0.065)
    den_l = np.maximum(cv2.GaussianBlur(fg_w, (0, 0), sigma_l), 1e-4)
    orig_macro_l = cv2.GaussianBlur(orig_lab_sm[:, :, 0] * fg_w, (0, 0), sigma_l) / den_l
    relit_macro_l = cv2.GaussianBlur(relit_lab_sm[:, :, 0] * fg_w, (0, 0), sigma_l) / den_l
    ratio_sm = np.clip((relit_macro_l + 24.0) / (orig_macro_l + 24.0), 0.62, 1.48)

    # Gentle atmospheric chroma bounce (wider radius prevents localized muddy shifts)
    sigma_c = max(10.0, fg_minor * 0.09)
    den_c = np.maximum(cv2.GaussianBlur(fg_w, (0, 0), sigma_c), 1e-4)
    delta_a_sm = cv2.GaussianBlur((relit_lab_sm[:, :, 1] - orig_lab_sm[:, :, 1]) * fg_w, (0, 0), sigma_c) / den_c
    delta_b_sm = cv2.GaussianBlur((relit_lab_sm[:, :, 2] - orig_lab_sm[:, :, 2]) * fg_w, (0, 0), sigma_c) / den_c

    ratio_full = cv2.resize(ratio_sm, (w, h), interpolation=cv2.INTER_CUBIC)
    delta_a_full = cv2.resize(delta_a_sm, (w, h), interpolation=cv2.INTER_CUBIC)
    delta_b_full = cv2.resize(delta_b_sm, (w, h), interpolation=cv2.INTER_CUBIC)

    out_lab = cv2.cvtColor(orig_u8, cv2.COLOR_RGB2LAB).astype(np.float32)
    eff_ratio = 1.0 + (ratio_full - 1.0) * float(strength)
    out_lab[:, :, 0] = np.clip(out_lab[:, :, 0] * eff_ratio, 6.0, 250.0)

    c_strength = min(0.66, float(strength) * 0.72)
    out_lab[:, :, 1] = np.clip(out_lab[:, :, 1] + np.clip(delta_a_full, -30.0, 30.0) * c_strength, 0.0, 255.0)
    out_lab[:, :, 2] = np.clip(out_lab[:, :, 2] + np.clip(delta_b_full, -30.0, 30.0) * c_strength, 0.0, 255.0)

    relit_rgb = cv2.cvtColor(out_lab.astype(np.uint8), cv2.COLOR_LAB2RGB).astype(np.float32)
    return _apply_directional_color_and_rim(relit_rgb, None, alpha, light_info, strength=0.22)


def _relight_dpr(person_rgb, alpha, bg_rgb, light_info, prefer_cpu=False):
    h, w = alpha.shape
    sess = _get_dpr_session(prefer_cpu=prefer_cpu)

    p_u8 = np.clip(person_rgb, 0, 255).astype(np.uint8)
    head_box, skin_mask = _detect_head_and_skin_safe(p_u8, alpha)
    orig_lab = cv2.cvtColor(p_u8, cv2.COLOR_RGB2LAB).astype(np.float32)
    fg_mask = alpha > 24

    # Crop 1:1 square head/face ROI (matches DPR's training domain instead of squashing 16:9 canvas)
    if head_box is None:
        ys, xs = np.where(fg_mask)
        if ys.size == 0:
            return person_rgb
        y_top, y_bot = int(ys.min()), int(ys.max()) + 1
        x_l, x_r = int(xs.min()), int(xs.max()) + 1
        side = max(32, min(max(h, w), max(y_bot - y_top, x_r - x_l)))
        cx, cy = (x_l + x_r) * 0.5, (y_top + y_bot) * 0.5
        hx0 = max(0, min(w - side, int(round(cx - side * 0.5)))) if w >= side else 0
        hy0 = max(0, min(h - side, int(round(cy - side * 0.5)))) if h >= side else 0
        hx1 = min(w, hx0 + side)
        hy1 = min(h, hy0 + side)
    else:
        hx0, hy0, hx1, hy1 = head_box

    roi_l = orig_lab[hy0:hy1, hx0:hx1, 0]
    roi_a = alpha[hy0:hy1, hx0:hx1].astype(np.float32) / 255.0
    roi_skin = skin_mask[hy0:hy1, hx0:hx1]
    roi_face_sel = (roi_skin > 0.25) & (roi_a > 0.6)
    if np.any(roi_face_sel):
        fg_face_med_l = float(np.percentile(roi_l[roi_face_sel], 55))
    elif np.any(roi_a > 0.1):
        fg_face_med_l = float(np.median(roi_l[roi_a > 0.1]))
    else:
        fg_face_med_l = 128.0

    # Fill outside-alpha pixels with neutral mid-luminance so cutout borders don't create dark gradients
    roi_l_neutral = roi_l * roi_a + fg_face_med_l * (1.0 - roi_a)
    l_512 = cv2.resize(roi_l_neutral, (512, 512), interpolation=cv2.INTER_AREA)
    l_in = (np.clip(l_512, 0.0, 255.0) / 255.0)[None, None, :, :].astype(np.float32)
    sh_in = light_info["sh"].reshape(1, 9, 1, 1).astype(np.float32)

    out_l, _ = sess.run(None, {"image": l_in, "sh_light": sh_in})
    relit_l_512 = np.clip(out_l[0, 0] * 255.0, 0.0, 255.0)

    # Smooth low-frequency DPR shading ratio inside head ROI, feathered into a gentle
    # global directional light field across torso & shoulders.
    rh, rw = max(1, hy1 - hy0), max(1, hx1 - hx0)
    ratio_512 = np.clip((relit_l_512 + 28.0) / (l_512 + 28.0), 0.72, 1.38)
    ratio_512 = cv2.GaussianBlur(ratio_512, (21, 21), 0)
    ratio_roi = cv2.resize(ratio_512, (rw, rh), interpolation=cv2.INTER_CUBIC)

    # Global gentle directional shading field across the whole portrait
    lx, ly = light_info["lx"], light_info["ly"]
    contrast = light_info["contrast"]
    gy_f = np.linspace(1.0, -1.0, h, dtype=np.float32)[:, None]
    gx_f = np.linspace(-1.0, 1.0, w, dtype=np.float32)[None, :]
    global_ratio = np.clip(1.0 + (gx_f * lx * 0.14 + gy_f * ly * 0.08) * (0.45 + 0.55 * contrast), 0.85, 1.18)

    # Feather head ROI smoothly onto global ratio field
    feath_y = np.hanning(rh).astype(np.float32)[:, None]
    feath_x = np.hanning(rw).astype(np.float32)[None, :]
    roi_blend = np.clip(np.sqrt(feath_y * feath_x) * 1.35, 0.0, 1.0)
    full_ratio = global_ratio.copy()
    full_ratio[hy0:hy1, hx0:hx1] = (
        global_ratio[hy0:hy1, hx0:hx1] * (1.0 - roi_blend)
        + ratio_roi * roi_blend
    )

    # Face-aware Filmic exposure lifting + dark-clothing black-toe protection
    bg_sm = cv2.resize(bg_rgb, (96, 64), interpolation=cv2.INTER_AREA)
    bg_lab_sm = cv2.cvtColor(bg_sm, cv2.COLOR_RGB2LAB).astype(np.float32)
    bg_med_l = float(np.percentile(bg_lab_sm[:, :, 0], 50))
    bg_sky_l = float(np.percentile(bg_lab_sm[:32, :, 0], 65))
    target_face_l = float(np.clip(0.56 * bg_med_l + 0.22 * bg_sky_l + 18.0, 102.0, 164.0))

    l_old = orig_lab[:, :, 0]
    l_n = np.clip(l_old / 255.0, 0.0, 1.0)
    lift_amount = max(0.0, target_face_l - fg_face_med_l)
    if target_face_l > fg_face_med_l + 4.0:
        gamma = float(np.clip(
            np.log(max(0.05, target_face_l / 255.0)) / np.log(max(0.12, fg_face_med_l / 255.0)),
            0.50,
            1.0,
        ))
        eff_gamma = 1.0 - (1.0 - gamma) * 0.85
        toe = np.clip((l_n - 0.03) / 0.14, 0.18, 1.0)
        l_base = (l_n + (np.power(np.maximum(l_n, 1e-5), eff_gamma) - l_n) * toe) * 255.0
    else:
        l_base = l_old

    # Blend DPR 3D directional shading onto the exposure-normalized portrait
    eff_ratio = 1.0 + (full_ratio - 1.0) * 0.72
    l_new = np.clip(l_base * eff_ratio, 4.0, 250.0)
    orig_lab[:, :, 0] = l_new

    # Chroma saturation compensation when lifting dark faces
    chroma_scale = np.clip(np.power(l_new / np.maximum(l_old, 38.0), 0.30), 0.96, 1.24)
    orig_lab[:, :, 1] = 128.0 + (orig_lab[:, :, 1] - 128.0) * chroma_scale
    orig_lab[:, :, 2] = 128.0 + (orig_lab[:, :, 2] - 128.0) * chroma_scale

    # Illuminant CCT from upper 45% + top-35% bright pixels with strict skin hue protection
    bg_top_l = bg_lab_sm[:29, :, 0].reshape(-1)
    bg_top_ab = bg_lab_sm[:29, :, 1:].reshape(-1, 2)
    bright_thr = float(np.percentile(bg_top_l, 65))
    bright_sel = bg_top_l >= bright_thr
    key_ab = np.median(bg_top_ab[bright_sel], axis=0) if np.any(bright_sel) else np.median(bg_top_ab, axis=0)
    bg_all_ab = np.median(bg_lab_sm[:, :, 1:].reshape(-1, 2), axis=0)
    light_ab = 0.72 * key_ab + 0.28 * bg_all_ab

    fg_ab_med = np.median(orig_lab[fg_mask, 1:], axis=0) if np.any(fg_mask) else np.array([128.0, 128.0])
    non_skin_shift = np.clip(light_ab - fg_ab_med, -20.0, 20.0) * 0.32
    delta_a_skin = float(np.clip((light_ab[0] - 128.0) * 0.22, -1.0, 7.5))
    if lift_amount > 20.0 and bg_sky_l > 140.0:
        delta_a_skin = min(7.5, delta_a_skin + 2.0)
    delta_b_skin = float(np.clip((light_ab[1] - 128.0) * 0.26, -4.5, 9.5))

    inv_skin = 1.0 - skin_mask
    orig_lab[:, :, 1] = np.clip(orig_lab[:, :, 1] + inv_skin * non_skin_shift[0] + skin_mask * delta_a_skin, 0.0, 255.0)
    orig_lab[:, :, 2] = np.clip(orig_lab[:, :, 2] + inv_skin * non_skin_shift[1] + skin_mask * delta_b_skin, 0.0, 255.0)

    relit_rgb = cv2.cvtColor(np.clip(orig_lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB).astype(np.float32)
    return _apply_directional_color_and_rim(relit_rgb, bg_rgb, alpha, light_info, strength=0.34)


def _get_lbm_model():
    global _LBM_MODEL, _LBM_DEVICE
    import yaml
    import torch
    from safetensors.torch import load_file
    from lbm.inference.utils import _get_model_from_config

    use_cuda = _probe_torch_cuda()
    dev = "cuda" if use_cuda else "cpu"
    dtype = torch.bfloat16 if use_cuda else torch.float32
    if dev == "cpu":
        try:
            torch.set_num_threads(_get_configured_threads())
        except Exception:
            pass

    if _LBM_MODEL is not None and _LBM_DEVICE == dev:
        return _LBM_MODEL, _LBM_DEVICE, dtype

    release_heavy_relighters()
    weights_path = os.path.join(LBM_DIR, "model.safetensors")
    cfg_path = os.path.join(LBM_DIR, "config.yaml")
    if not os.path.isfile(weights_path) or not os.path.isfile(cfg_path):
        raise FileNotFoundError(f"LBM_relighting weights missing under {LBM_DIR}")

    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f) or {}
    if os.path.isdir(os.path.join(SDXL_BACKBONE_DIR, "vae")):
        cfg["backbone_signature"] = SDXL_BACKBONE_DIR

    model = _get_model_from_config(**cfg, torch_dtype=dtype)
    sd = load_file(weights_path, device="cpu")
    model.load_state_dict(sd, strict=True)
    model.to(dev).to(dtype)
    model.eval()
    _LBM_MODEL = model
    _LBM_DEVICE = dev
    return _LBM_MODEL, _LBM_DEVICE, dtype


def _relight_lbm(person_rgb, alpha, bg_rgb, light_info):
    import torch
    from torchvision.transforms import ToPILImage, ToTensor
    from lbm.inference.inference import ASPECT_RATIOS

    model, dev, dtype = _get_lbm_model()
    if dev == "cpu":
        try:
            torch.set_num_threads(_get_configured_threads())
        except Exception:
            pass
    h, w = alpha.shape
    a_f = (alpha.astype(np.float32) / 255.0)[:, :, None]
    comp_np = np.clip(person_rgb * a_f + bg_rgb.astype(np.float32) * (1.0 - a_f), 0, 255).astype(np.uint8)
    comp_pil = Image.fromarray(comp_np, mode="RGB")

    # Select closest LBM aspect ratio
    ar = w / float(h)
    best_key = min(ASPECT_RATIOS, key=lambda k: abs((ASPECT_RATIOS[k][0] / ASPECT_RATIOS[k][1]) - ar))
    rw, rh = ASPECT_RATIOS[best_key]
    if dev == "cpu":
        # Keep CPU memory & speed bounded to 512..768 multiples of 64
        sc = 640.0 / max(rw, rh)
        rw = max(256, int(round((rw * sc) / 64.0)) * 64)
        rh = max(256, int(round((rh * sc) / 64.0)) * 64)

    resized = comp_pil.resize((rw, rh), Image.Resampling.LANCZOS)
    t_in = (ToTensor()(resized).unsqueeze(0) * 2.0 - 1.0).to(device=dev, dtype=dtype)
    with torch.no_grad():
        z_src = model.vae.encode(t_in)
        out = model.sample(
            z=z_src,
            num_steps=1,
            conditioner_inputs={"source_image": t_in},
            max_samples=1,
        ).clamp(-1, 1)
    out_np = np.array(ToPILImage()(((out[0].float().cpu() + 1.0) * 0.5).clamp(0, 1)), dtype=np.uint8)
    return _transfer_relit_lighting_highres(person_rgb, out_np, alpha, light_info, strength=0.85)


def _get_ic_light_pipeline():
    global _IC_PIPELINE, _IC_DEVICE
    import torch
    import safetensors.torch as sf
    from diffusers import AutoencoderKL, UNet2DConditionModel, DPMSolverMultistepScheduler
    from diffusers.models.attention_processor import AttnProcessor2_0
    from transformers import CLIPTextModel, CLIPTokenizer

    use_cuda = _probe_torch_cuda()
    dev = "cuda" if use_cuda else "cpu"
    dtype = torch.float16 if use_cuda else torch.float32

    if _IC_PIPELINE is not None and _IC_DEVICE == dev:
        return _IC_PIPELINE, _IC_DEVICE, dtype

    release_heavy_relighters()
    if not os.path.isfile(IC_FBC_PATH) or not os.path.isdir(IC_SD15_DIR):
        raise FileNotFoundError(f"IC-Light weights missing under {os.path.dirname(IC_FBC_PATH)}")

    variant = "fp16" if os.path.isfile(os.path.join(IC_SD15_DIR, "unet", "diffusion_pytorch_model.fp16.safetensors")) else None
    if dev == "cpu":
        try:
            torch.set_num_threads(_get_configured_threads())
        except Exception:
            pass
    tokenizer = CLIPTokenizer.from_pretrained(IC_SD15_DIR, subfolder="tokenizer")
    text_encoder = CLIPTextModel.from_pretrained(IC_SD15_DIR, subfolder="text_encoder", variant=variant, torch_dtype=dtype, low_cpu_mem_usage=True)
    vae = AutoencoderKL.from_pretrained(IC_SD15_DIR, subfolder="vae", variant=variant, torch_dtype=dtype, low_cpu_mem_usage=True)
    unet = UNet2DConditionModel.from_pretrained(IC_SD15_DIR, subfolder="unet", variant=variant, torch_dtype=dtype, low_cpu_mem_usage=True)

    # Patch UNet conv_in to 12 channels (sample + fg_latent + bg_latent) & apply IC-Light FBC weight offsets
    with torch.no_grad():
        new_conv_in = torch.nn.Conv2d(
            12,
            unet.conv_in.out_channels,
            unet.conv_in.kernel_size,
            unet.conv_in.stride,
            unet.conv_in.padding,
            dtype=unet.conv_in.weight.dtype,
            device=unet.conv_in.weight.device,
        )
        new_conv_in.weight.zero_()
        new_conv_in.weight[:, :4, :, :].copy_(unet.conv_in.weight)
        new_conv_in.bias = unet.conv_in.bias
        unet.conv_in = new_conv_in

    unet_orig_forward = unet.forward

    def hooked_unet_forward(sample, timestep, encoder_hidden_states, **kwargs):
        c_concat = kwargs["cross_attention_kwargs"]["concat_conds"].to(sample)
        if sample.shape[0] != c_concat.shape[0]:
            c_concat = torch.cat([c_concat] * (sample.shape[0] // c_concat.shape[0]), dim=0)
        new_sample = torch.cat([sample, c_concat], dim=1)
        kwargs["cross_attention_kwargs"] = {}
        return unet_orig_forward(new_sample, timestep, encoder_hidden_states, **kwargs)

    unet.forward = hooked_unet_forward

    sd_offset = sf.load_file(IC_FBC_PATH, device="cpu")
    sd_origin = unet.state_dict()
    for k in sd_offset:
        if k in sd_origin:
            sd_origin[k] = sd_origin[k] + sd_offset[k].to(dtype=sd_origin[k].dtype, device=sd_origin[k].device)
    unet.load_state_dict(sd_origin, strict=True)

    unet.set_attn_processor(AttnProcessor2_0())
    vae.set_attn_processor(AttnProcessor2_0())

    text_encoder = text_encoder.to(dev, dtype=dtype)
    vae = vae.to(dev, dtype=dtype)
    unet = unet.to(dev, dtype=dtype)

    from diffusers import StableDiffusionImg2ImgPipeline
    scheduler = DPMSolverMultistepScheduler.from_pretrained(IC_SD15_DIR, subfolder="scheduler", algorithm_type="sde-dpmsolver++", use_karras_sigmas=True)
    pipe = StableDiffusionImg2ImgPipeline(
        vae=vae,
        text_encoder=text_encoder,
        tokenizer=tokenizer,
        unet=unet,
        scheduler=scheduler,
        safety_checker=None,
        feature_extractor=None,
        requires_safety_checker=False,
    )

    _IC_PIPELINE = pipe
    _IC_DEVICE = dev
    return _IC_PIPELINE, _IC_DEVICE, dtype


def _relight_ic_light(person_rgb, alpha, bg_rgb, light_info):
    import torch

    pipe, dev, dtype = _get_ic_light_pipeline()
    if dev == "cpu":
        try:
            torch.set_num_threads(_get_configured_threads())
        except Exception:
            pass
    h, w = alpha.shape
    # Fit aspect inside SD1.5 resolution multiple of 64 (640px GPU is fast & clean; 384px fallback CPU)
    base_max = 640 if dev == "cuda" else 384
    sc = base_max / float(max(h, w))
    rw = max(256, int(round((w * sc) / 64.0)) * 64)
    rh = max(256, int(round((h * sc) / 64.0)) * 64)

    a_sm = cv2.resize(alpha, (rw, rh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    p_sm = cv2.resize(np.clip(person_rgb, 0, 255).astype(np.uint8), (rw, rh), interpolation=cv2.INTER_AREA).astype(np.float32)
    bg_sm = cv2.resize(np.clip(bg_rgb, 0, 255).astype(np.uint8), (rw, rh), interpolation=cv2.INTER_AREA).astype(np.float32)

    fg_gray = np.clip(p_sm * a_sm[:, :, None] + 127.0 * (1.0 - a_sm[:, :, None]), 0, 255).astype(np.uint8)
    comp_init = Image.fromarray(np.clip(p_sm * a_sm[:, :, None] + bg_sm * (1.0 - a_sm[:, :, None]), 0, 255).astype(np.uint8))

    def to_latent(np_img):
        t = torch.from_numpy(np_img).float() / 127.5 - 1.0
        t = t.permute(2, 0, 1).unsqueeze(0).to(device=dev, dtype=dtype)
        with torch.no_grad():
            return pipe.vae.encode(t).latent_dist.mode() * pipe.vae.config.scaling_factor

    fg_lat = to_latent(fg_gray)
    bg_lat = to_latent(bg_sm.astype(np.uint8))
    concat_conds = torch.cat([fg_lat, bg_lat], dim=1)

    steps = 14 if dev == "cuda" else 6
    guidance = 2.0 if dev == "cuda" else 1.8
    gen = torch.Generator(device=dev).manual_seed(42)
    with torch.no_grad():
        res_pil = pipe(
            prompt=light_info["prompt"],
            negative_prompt="lowres, distorted face, cartoon, anime, unnatural color",
            image=comp_init,
            strength=0.74,
            num_inference_steps=steps,
            guidance_scale=guidance,
            cross_attention_kwargs={"concat_conds": concat_conds},
            generator=gen,
        ).images[0]

    out_np = np.array(res_pil, dtype=np.uint8)
    return _transfer_relit_lighting_highres(person_rgb, out_np, alpha, light_info, strength=0.78)


def reconstruct_portrait_lighting(person_rgba, bg_rgba, model_name=DEFAULT_RELIGHT_MODEL, prefer_cpu=False):
    """
    Recognize background lighting direction, contrast & color environment and reconstruct portrait lighting.
    Returns (relit_person_rgba, metadata_dict).
    """
    t0 = time.time()
    requested = resolve_relight_model(model_name)
    used = requested
    fallback_reason = None

    p_np = np.array(person_rgba.convert("RGBA"))
    bg_np = np.array(bg_rgba.convert("RGBA"))
    alpha = p_np[:, :, 3]
    p_rgb = p_np[:, :, :3].astype(np.float32)
    bg_rgb = bg_np[:, :, :3]

    if not np.any(alpha > 24):
        return person_rgba, {"relight_requested": requested, "relight_used": "none", "relight_ms": 0.0}

    light_info = estimate_background_lighting(bg_rgb)

    with _RELIGHT_LOCK:
        try:
            if requested == "lbm_relighting":
                relit_rgb = _relight_lbm(p_rgb, alpha, bg_rgb, light_info)
            elif requested == "ic_light":
                relit_rgb = _relight_ic_light(p_rgb, alpha, bg_rgb, light_info)
            else:
                relit_rgb = _relight_dpr(p_rgb, alpha, bg_rgb, light_info, prefer_cpu=prefer_cpu)
        except Exception as exc:
            print(f"[RelightCore] {requested} failed ({exc}); falling back to DPR lightweight.")
            fallback_reason = str(exc)
            used = "dpr_lightweight"
            relit_rgb = _relight_dpr(p_rgb, alpha, bg_rgb, light_info, prefer_cpu=prefer_cpu)

    final_rgba = Image.fromarray(np.dstack([np.clip(relit_rgb, 0, 255).astype(np.uint8), alpha]), "RGBA")
    dur_ms = round((time.time() - t0) * 1000.0, 1)
    return final_rgba, {
        "relight_requested": requested,
        "relight_used": used,
        "relight_fallback_reason": fallback_reason,
        "relight_ms": dur_ms,
        "light_dir": [light_info["lx"], light_info["ly"]],
        "light_prompt": light_info["prompt"],
    }
