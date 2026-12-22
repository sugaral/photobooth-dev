import errno
import os
import socket
import sys


def _resolve_service_port():
    for i, arg in enumerate(sys.argv[1:], start=1):
        if arg == "--port" and i + 1 < len(sys.argv):
            try:
                p = int(sys.argv[i + 1])
                if 1 <= p <= 65535:
                    return p
            except Exception:
                pass
        elif arg.startswith("--port="):
            try:
                p = int(arg.split("=", 1)[1])
                if 1 <= p <= 65535:
                    return p
            except Exception:
                pass
    env_port = os.environ.get("PHOTOBOOTH_AI_PORT", "").strip()
    if env_port:
        try:
            p = int(env_port)
            if 1 <= p <= 65535:
                return p
        except Exception:
            pass
    return 8001


SERVICE_PORT = _resolve_service_port()

if __name__ == '__main__':
    # Immediate port probe: prevent duplicate processes from launching heavy AI models
    _probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        _probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
        _probe.bind(("127.0.0.1", SERVICE_PORT))
        _probe.close()
    except PermissionError as exc:
        print(f"[MattingService] Port {SERVICE_PORT} is blocked by OS/WinNAT reserved port range ({exc}).", file=sys.stderr)
        sys.exit(1)
    except OSError as exc:
        if getattr(exc, "winerror", None) == 10013 or exc.errno == errno.EACCES:
            print(f"[MattingService] Port {SERVICE_PORT} is blocked by OS/WinNAT reserved port range ({exc}).", file=sys.stderr)
            sys.exit(1)
        print(f"[MattingService] Port {SERVICE_PORT} is already in use by another running instance. Exiting immediately.")
        sys.exit(0)
    except Exception:
        try:
            _probe.close()
        except Exception:
            pass

try:
    from ai_runtime import use_project_runtime
except ImportError:
    from bin.ai_runtime import use_project_runtime
if __name__ == '__main__':
    use_project_runtime()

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

# Keep worker threads active during compute bursts without excessive sleep/wake overhead
os.environ["OMP_WAIT_POLICY"] = "ACTIVE"
os.environ["KMP_BLOCKTIME"] = "50"

import json
import gc
import threading
import time
import base64
import numpy as np
import cv2
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

try:
    from matting_core import (
        MattingEngineManager,
        process_with_manager,
        DEFAULT_ENGINE, configured_engine,
        get_persisted_threads,
        get_persisted_cpu_usage_percent,
        get_persisted_gpu_mode,
        validate_device_mode,
        get_system_cpu_count,
        snap_cpu_usage_percent,
        percent_to_threads,
        threads_to_usage_percent,
        apply_runtime_cpu_threads,
        optimize_windows_cpu_scheduling,
    )
except ImportError:
    from bin.matting_core import (
        MattingEngineManager,
        process_with_manager,
        DEFAULT_ENGINE, configured_engine,
        get_persisted_threads,
        get_persisted_cpu_usage_percent,
        get_persisted_gpu_mode,
        validate_device_mode,
        get_system_cpu_count,
        snap_cpu_usage_percent,
        percent_to_threads,
        threads_to_usage_percent,
        apply_runtime_cpu_threads,
        optimize_windows_cpu_scheduling,
    )

try:
    from beauty_core import BeautyEngine, cv_read_image
except ImportError:
    from bin.beauty_core import BeautyEngine, cv_read_image

try:
    from faceswap_core import FaceSwapEngine
except ImportError:
    try:
        from bin.faceswap_core import FaceSwapEngine
    except ImportError:
        FaceSwapEngine = None

HOST = "127.0.0.1"
PORT = SERVICE_PORT
MANAGER = MattingEngineManager(
    default_engine=configured_engine(),
    prefer_cpu=None,
    threads=get_persisted_threads(),
)
apply_runtime_cpu_threads(MANAGER.threads)
optimize_windows_cpu_scheduling()
MANAGER_LOCK = threading.Lock()
WARM = False
WARMUP_ERROR = ""
BEAUTY_ENGINE = None
BEAUTY_LOCK = threading.Lock()
FACESWAP_ENGINE = None
FACESWAP_LOCK = threading.Lock()
GPU_LOCK = threading.Lock()
CURRENT_RELIGHT_MODEL = "dpr_lightweight"


class RembgHandler(BaseHTTPRequestHandler):
    def _json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path == "/ready":
            # Liveness must not wait for inference locks or initialize any model.
            self._json({
                "status": "ok",
                "service": "photobooth-ai",
                "project_root": os.path.dirname(os.path.dirname(os.path.realpath(__file__))),
                "python_executable": sys.executable,
                "device_mode": MANAGER.device_mode,
                "warm": bool(WARM),
                "warmup_error": WARMUP_ERROR,
                "engine": MANAGER.default_engine,
                "model_ready": WARM and not WARMUP_ERROR and MANAGER.engines[MANAGER.default_engine].session is not None,
            })
        elif self.path == "/health":
            with MANAGER_LOCK:
                diagnostics = MANAGER.diagnostics()
            with FACESWAP_LOCK:
                face_status = FACESWAP_ENGINE.get_device_status() if FACESWAP_ENGINE else None
            self._json({
                "status": "ok",
                "python_executable": sys.executable,
                "faceswap": face_status,
                "default_engine": diagnostics.get("default_engine"),
                "device_status": diagnostics.get("device_status"),
                "threads": diagnostics.get("threads"),
                "max_system_threads": diagnostics.get("max_system_threads"),
                "engines": diagnostics.get("engines"),
            })
        elif self.path in ("/device", "/threads", "/cpu"):
            with MANAGER_LOCK:
                dev_status = MANAGER.get_device_status()
                dev_status["max_threads"] = get_system_cpu_count()
                dev_status["cpu_usage_percent"] = getattr(MANAGER, "cpu_usage_percent", get_persisted_cpu_usage_percent())
                dev_status["relight_model"] = CURRENT_RELIGHT_MODEL
                self._json({
                    "status": "ok",
                    "success": True,
                    **dev_status,
                })
        else:
            self._json({"error": "Not Found"}, 404)

    def do_POST(self):
        global BEAUTY_ENGINE, FACESWAP_ENGINE, CURRENT_RELIGHT_MODEL
        if self.path in ("/device", "/threads", "/cpu"):
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                relight_changed_only = False
                max_t = get_system_cpu_count()
                threads_changed = False
                new_threads = MANAGER.threads
                # Match lock order GPU_LOCK -> FACESWAP_LOCK -> MANAGER_LOCK everywhere.
                with GPU_LOCK, FACESWAP_LOCK, MANAGER_LOCK:
                    next_engine = str(data.get("engine", MANAGER.default_engine))
                    engine_changed = next_engine in MANAGER.engines and next_engine != MANAGER.default_engine
                    if engine_changed:
                        MANAGER.default_engine = next_engine
                    if "device" in data or "prefer_cpu" in data or "gpu_mode" in data:
                        dev = str(data.get("device") or data.get("gpu_mode") or "").lower().strip()
                        mode = dev if dev in ("auto", "gpu", "cpu", "cuda", "directml") else ("cpu" if data.get("prefer_cpu") else "auto")
                        validate_device_mode(mode)
                        MANAGER.set_device(prefer_cpu=(mode == "cpu"), device_mode=mode)
                        # Recreate face swap sessions after a device change so
                        # they cannot continue using the previous provider.
                        FACESWAP_ENGINE = None
                    if data.get("cpu_usage_percent") is not None or "threads" in data:
                        if data.get("cpu_usage_percent") is not None:
                            pct = snap_cpu_usage_percent(data.get("cpu_usage_percent"))
                            threads = percent_to_threads(pct, max_t)
                        else:
                            threads = max(1, min(max_t, int(data.get("threads", 4))))
                            pct = threads_to_usage_percent(threads, max_t)
                        threads_changed = (MANAGER.threads != threads)
                        new_threads = threads
                        if threads_changed and MANAGER.device_mode == "cpu":
                            FACESWAP_ENGINE = None
                        MANAGER.set_threads(threads, cpu_usage_percent=pct)
                    if "relight_model" in data and data.get("relight_model"):
                        next_relight = str(data.get("relight_model")).strip().lower()
                        if next_relight in ("dpr_lightweight", "lbm_relighting", "ic_light"):
                            if next_relight != CURRENT_RELIGHT_MODEL:
                                try:
                                    try:
                                        from relight_core import release_heavy_relighters
                                    except ImportError:
                                        from bin.relight_core import release_heavy_relighters
                                    if release_heavy_relighters():
                                        print(f"[MattingService] Released cached heavy relighter for switch -> {next_relight}")
                                except Exception:
                                    pass
                                CURRENT_RELIGHT_MODEL = next_relight
                            relight_changed_only = (
                                "device" not in data
                                and "prefer_cpu" not in data
                                and "gpu_mode" not in data
                                and "threads" not in data
                                and "cpu_usage_percent" not in data
                            )
                    status = MANAGER.get_device_status()
                    status["max_threads"] = max_t
                    status["cpu_usage_percent"] = getattr(MANAGER, "cpu_usage_percent", get_persisted_cpu_usage_percent())
                    status["relight_model"] = CURRENT_RELIGHT_MODEL
                if threads_changed:
                    with BEAUTY_LOCK:
                        BEAUTY_ENGINE = None
                    try:
                        try:
                            from relight_core import reset_cpu_sessions
                        except ImportError:
                            from bin.relight_core import reset_cpu_sessions
                        reset_cpu_sessions(new_threads)
                    except Exception:
                        pass
                if not relight_changed_only and (engine_changed or threads_changed or MANAGER.engines[MANAGER.default_engine].session is None):
                    def _bg_warmup():
                        with GPU_LOCK, FACESWAP_LOCK, MANAGER_LOCK:
                            if FACESWAP_ENGINE is not None:
                                return
                            try:
                                MANAGER.warmup()
                            except Exception:
                                pass
                    threading.Thread(target=_bg_warmup, daemon=True).start()

                if relight_changed_only:
                    msg = f"光影重建模型已切换为 {CURRENT_RELIGHT_MODEL}"
                elif not status.get("session_initialized"):
                    msg = f"AI 抠图已配置为 {status.get('device_mode')}，模型将在首次使用时加载"
                elif status.get("is_gpu_active"):
                    msg = "AI 抠图设备设置已应用"
                else:
                    msg = f"AI 推理已切换为 {status.get('cpu_usage_percent')}% 占用（自动分配 {status.get('threads')} / {max_t} 线程）"
                self._json({
                    "status": "ok",
                    "success": True,
                    "message": msg,
                    **status,
                })
            except Exception as exc:
                self._json({"success": False, "error": str(exc)}, 500)
            return

        if self.path == "/glasses":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                img_data = data.get("input") or data.get("image") or data.get("data")
                if not img_data:
                    self._json({"success": False, "has_glasses": False, "error": "Missing image/input"}, 400)
                    return

                img = None
                if isinstance(img_data, str) and os.path.isfile(img_data):
                    img = cv_read_image(img_data)
                elif isinstance(img_data, str) and (img_data.startswith("data:") or len(img_data) > 500):
                    raw_b64 = img_data.split(",", 1)[1] if "," in img_data else img_data
                    nparr = np.frombuffer(base64.b64decode(raw_b64), np.uint8)
                    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

                if img is None:
                    self._json({"success": False, "has_glasses": False, "error": "Failed to read image"}, 400)
                    return

                with BEAUTY_LOCK:
                    if BEAUTY_ENGINE is None:
                        BEAUTY_ENGINE = BeautyEngine()
                    result = BEAUTY_ENGINE.detect_glasses(img)
                self._json(result, 200 if result.get("success") else 500)
            except Exception as exc:
                self._json({"success": False, "has_glasses": False, "error": str(exc)}, 500)
            return

        if self.path == "/beauty":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                with BEAUTY_LOCK:
                    if BEAUTY_ENGINE is None:
                        BEAUTY_ENGINE = BeautyEngine()
                    result = BEAUTY_ENGINE.process_image(
                        input_path=data.get("input"),
                        output_path=data.get("output"),
                        eye=float(data.get("eye", 15)),
                        slim=float(data.get("slim", 15)),
                        smooth=float(data.get("smooth", 30)),
                        white=float(data.get("white", 25)),
                        rosy=float(data.get("rosy", 20)),
                        clarity=float(data.get("clarity", 15)),
                        preview=bool(data.get("preview", False)),
                        preview_max=int(data.get("preview_max", 960)),
                    )
                self._json(result, 200 if result.get("success") else 500)
            except Exception as exc:
                self._json({"success": False, "error": str(exc)}, 500)
            return

        if self.path == "/faceswap":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                with GPU_LOCK, FACESWAP_LOCK:
                    with MANAGER_LOCK:
                        # Release resident matting GPU sessions (~4.5-5.5 GiB) before running FaceSwap
                        # so 8 GB GPUs do not spill into WDDM shared memory or OOM.
                        if MANAGER.release_gpu_sessions():
                            print("[MattingService] Released inactive matting GPU sessions for FaceSwap.")
                        device_status = MANAGER.get_device_status()
                        device_mode = device_status.get("device_mode") or device_status.get("device") or "auto"
                        prefer_cpu = (device_mode == "cpu")
                        configured_threads = int(device_status.get("threads") or 8)
                    if FACESWAP_ENGINE is None and FaceSwapEngine is not None:
                        FACESWAP_ENGINE = FaceSwapEngine(prefer_cpu=prefer_cpu, device_mode=device_mode, threads=configured_threads)
                    
                    if FACESWAP_ENGINE is None:
                        result = {"success": False, "error": "AI 换脸引擎组件未就绪"}
                    else:
                        fidelity = float(data.get("fidelity", 0.92))
                        mode = str(data.get("mode", "neural"))
                        result = FACESWAP_ENGINE.swap(
                            source_path=data.get("source") or data.get("input"),
                            target_path=data.get("target") or data.get("template"),
                            output_path=data.get("output"),
                            fidelity=fidelity,
                            mode=mode
                        )
                print(f"[MattingService] /faceswap finished (device={device_mode}, success={result.get('success')}, duration={result.get('duration')}s)")
                self._json(result, 200 if result.get("success") else 500)
            except Exception as exc:
                self._json({"success": False, "error": str(exc)}, 500)
            return

        if self.path == "/align":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                img_data = data.get("image") or data.get("data")
                if not img_data:
                    self._json({"status": "error", "error": "Missing image data"}, 400)
                    return

                # Decode base64 data URL or raw path
                if isinstance(img_data, str) and (img_data.startswith("data:") or len(img_data) > 500):
                    if "," in img_data:
                        img_data = img_data.split(",", 1)[1]
                    raw_bytes = base64.b64decode(img_data)
                    nparr = np.frombuffer(raw_bytes, np.uint8)
                    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
                elif isinstance(img_data, str) and os.path.isfile(img_data):
                    img = cv_read_image(img_data)
                else:
                    img = None

                if img is None:
                    self._json({"status": "error", "error": "Failed to decode image"}, 400)
                    return

                with BEAUTY_LOCK:
                    if BEAUTY_ENGINE is None:
                        BEAUTY_ENGINE = BeautyEngine()
                    landmarks_list = BEAUTY_ENGINE.get_landmarks(img)

                if not landmarks_list:
                    self._json({
                        "status": "ok",
                        "detected": False,
                        "aligned": False,
                        "message": "请走入取景框中",
                        "reason": "no_face"
                    })
                    return

                # Pick primary face by maximum bounding box area
                primary_pts = None
                max_area = 0.0
                for pts in landmarks_list:
                    x_min, x_max = float(pts[:, 0].min()), float(pts[:, 0].max())
                    y_min, y_max = float(pts[:, 1].min()), float(pts[:, 1].max())
                    area = (x_max - x_min) * (y_max - y_min)
                    if area > max_area:
                        max_area = area
                        primary_pts = pts

                pts = primary_pts
                x_min, x_max = float(pts[:, 0].min()), float(pts[:, 0].max())
                y_min, y_max = float(pts[:, 1].min()), float(pts[:, 1].max())
                face_w = x_max - x_min
                face_h = y_max - y_min
                center_x = (x_min + x_max) / 2.0
                center_y = (y_min + y_max) / 2.0

                nose = pts[1]
                left_cheek = pts[234]
                right_cheek = pts[454]
                left_eye = pts[33]
                right_eye = pts[263]

                d_left = abs(nose[0] - left_cheek[0])
                d_right = abs(right_cheek[0] - nose[0])
                yaw_diff = abs(d_left - d_right) / (d_left + d_right + 1e-4)
                tilt = abs(right_eye[1] - left_eye[1]) / (abs(right_eye[0] - left_eye[0]) + 1e-4)

                is_size_ok = bool(face_w >= 0.10 and face_h >= 0.10)
                is_centered = bool((0.25 <= center_x <= 0.75) and (0.15 <= center_y <= 0.85))
                is_yaw_ok = bool(yaw_diff <= 0.18)
                is_tilt_ok = bool(tilt <= 0.15)

                aligned = bool(is_size_ok and is_centered and is_yaw_ok and is_tilt_ok)

                # Keep the live browser preview payload small while exposing the
                # same MediaPipe landmarks used by the high-resolution beauty pass.
                contour_indices = [
                    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
                    397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
                    172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
                ]

                def build_face_payload(face_points):
                    def point(index):
                        value = face_points[index]
                        return [round(float(value[0]), 5), round(float(value[1]), 5)]

                    # These polygons are excluded from live skin retouching in
                    # the browser. Keeping the landmark indices here makes the
                    # realtime mask match the same face model used for tracking.
                    protected_indices = [
                        [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
                        [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
                        [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
                        [336, 296, 334, 293, 300, 276, 283, 282, 295, 285],
                        [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
                    ]

                    def eye_box(outer_a, outer_b, upper, lower, iris):
                        a = face_points[outer_a]
                        b = face_points[outer_b]
                        u = face_points[upper]
                        l = face_points[lower]
                        return {
                            "center": [round(float(face_points[iris][0]), 5), round(float(face_points[iris][1]), 5)],
                            "width": round(float(abs(b[0] - a[0])), 5),
                            "height": round(float(max(abs(l[1] - u[1]), 0.012)), 5),
                        }

                    face_x_min = float(face_points[:, 0].min())
                    face_x_max = float(face_points[:, 0].max())
                    face_y_min = float(face_points[:, 1].min())
                    face_y_max = float(face_points[:, 1].max())
                    return {
                        "contour": [point(index) for index in contour_indices],
                        "protect": [[point(index) for index in polygon] for polygon in protected_indices],
                        "bounds": {
                            "center": [round(float((face_x_min + face_x_max) / 2.0), 5), round(float((face_y_min + face_y_max) / 2.0), 5)],
                            "size": [round(float(face_x_max - face_x_min), 5), round(float(face_y_max - face_y_min), 5)],
                        },
                        "eyes": {
                            "left": eye_box(33, 133, 159, 145, 468),
                            "right": eye_box(263, 362, 386, 374, 473),
                        },
                        "jaw": {
                            "left": point(172),
                            "right": point(397),
                            "chin": point(152),
                        },
                        "nose": [point(index) for index in [168, 6, 197, 195, 5, 4, 1]],
                        "nose_base": [point(index) for index in [98, 2, 327]],
                    }

                face_payloads = [build_face_payload(face_points) for face_points in landmarks_list]

                if not is_size_ok:
                    msg = "请靠近镜头一点"
                    reason = "face_too_small"
                elif not is_centered:
                    msg = "请移至画面中心"
                    reason = "off_center"
                elif not is_yaw_ok:
                    msg = "请正对镜头 · 避免侧脸"
                    reason = "yaw_asymmetry"
                elif not is_tilt_ok:
                    msg = "请端正头部 · 避免歪头"
                    reason = "head_tilted"
                else:
                    msg = "正脸已对正 · 可以拍照"
                    reason = "ok"

                self._json({
                    "status": "ok",
                    "detected": True,
                    "aligned": aligned,
                    "message": msg,
                    "reason": reason,
                    "yaw_diff": round(float(yaw_diff), 4),
                    "tilt": round(float(tilt), 4),
                    "center": [round(float(center_x), 3), round(float(center_y), 3)],
                    "size": [round(float(face_w), 3), round(float(face_h), 3)],
                    "faces": face_payloads,
                })
            except Exception as exc:
                self._json({"status": "error", "error": str(exc)}, 500)
            return

        if self.path != "/process":
            self._json({"error": "Not Found"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            t0 = time.time()
            with GPU_LOCK:
                with FACESWAP_LOCK:
                    if FACESWAP_ENGINE is not None:
                        FACESWAP_ENGINE = None
                        gc.collect()
                        print("[MattingService] Released inactive FaceSwap GPU sessions for matting.")
                with MANAGER_LOCK:
                    req_relight = bool(data.get("relight", False))
                    req_relight_model = str(data.get("relight_model", "dpr_lightweight")).strip().lower()
                    cutout_cb = (
                        MANAGER.release_gpu_sessions
                        if (req_relight and req_relight_model in ("ic_light", "lbm_relighting"))
                        else None
                    )
                    result = process_with_manager(
                        MANAGER,
                        data.get("input"),
                        data.get("output"),
                        data.get("template"),
                        data.get("engine", MANAGER.default_engine),
                        bool(data.get("auto_fallback", True)),
                        template_scale=float(data.get("template_scale", 1.0)),
                        offset_x=float(data.get("offset_x", 0.0)),
                        offset_y=float(data.get("offset_y", 0.0)),
                        person_scale=float(data.get("person_scale", 1.0)),
                        person_offset_x=float(data.get("person_offset_x", 0.0)),
                        person_offset_y=float(data.get("person_offset_y", 0.0)),
                        harmonize=bool(data.get("harmonize", True)),
                        relight=req_relight,
                        relight_model=req_relight_model,
                        on_cutout_ready=cutout_cb,
                        dof_mode=str(data.get("dof_mode", "off")),
                        detail_mode=str(data.get("detail_mode", "auto")),
                        min_output_width=int(data.get("min_output_width", 2560)),
                        min_output_height=int(data.get("min_output_height", 1440)),
                    )
            dur = round((time.time() - t0) * 1000, 1)
            relight_info = result.get("relight") or {}
            relight_tag = f", relight={relight_info.get('relight_used', 'none')}" if req_relight else ""
            print(f"[MattingService] /process finished in {dur}ms (engine={result.get('used_engine')}, cache={result.get('cache', False)}{relight_tag})")
            self._json(result, 200 if result.get("success") else 500)
        except Exception as exc:
            import traceback
            traceback.print_exc()
            self._json({"success": False, "error": str(exc)}, 500)

    def log_message(self, fmt, *args):
        pass


class RembgHTTPServer(ThreadingHTTPServer):
    # Do not let a second instance silently share the port on Windows.
    allow_reuse_address = False
    daemon_threads = True


def run():
    print(f"[MattingService] Running on http://{HOST}:{PORT} with SOTA BiRefNet & RMBG-2.0 engines ...")
    try:
        server = RembgHTTPServer((HOST, PORT), RembgHandler)
    except OSError as exc:
        print(f"[MattingService] Cannot bind port {PORT}: {exc}. Exiting.")
        sys.exit(1)

    def _initial_warmup():
        global WARM, WARMUP_ERROR
        time.sleep(0.5)
        with GPU_LOCK, FACESWAP_LOCK, MANAGER_LOCK:
            if FACESWAP_ENGINE is not None:
                WARM = True
                return
            try:
                t_w = time.perf_counter()
                if not MANAGER.warmup(MANAGER.default_engine):
                    raise RuntimeError(f"Cannot warm {MANAGER.default_engine}")
                resolved = MANAGER.resolve_engine_name(MANAGER.default_engine)
                mode_tag = "CPU" if MANAGER.device_mode == "cpu" else "GPU"
                print(f"[MattingService] Warmup complete in {(time.perf_counter() - t_w)*1000:.0f}ms ({mode_tag}, engine={resolved}).")
            except Exception as exc:
                WARMUP_ERROR = str(exc)
                print(f"[MattingService] Warmup failed: {exc}")
            finally:
                # Readiness must not hang forever if a model is missing; the
                # first request will report the concrete model error instead.
                WARM = True
    threading.Thread(target=_initial_warmup, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run()
