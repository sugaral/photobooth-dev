#!/usr/bin/env python3
"""Small local reverse proxy for the PHP built-in server.

Windows PHP's built-in server is single-process: one slow AI request blocks
every other request (including the camera UI and the 25 ms face tracker). This
gateway starts N PHP workers and forwards each HTTP request to a free worker,
so a long inference only occupies one worker while the kiosk UI stays alive.

It is intentionally dependency-free (stdlib only), listens on loopback, and is
owned by local-services.ps1 / photobooth_kiosk.py.
"""

from __future__ import annotations

import argparse
import http.client
import os
import queue
import signal
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY_BYTES = 80 * 1024 * 1024
HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
    "expect",
}


def wait_port(port: int, timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                return True
        except OSError:
            time.sleep(0.08)
    return False


class WorkerPool:
    def __init__(self, php: str, root: str, router: str, count: int, log_dir: str):
        self.php = php
        self.root = root
        self.router = router
        self.count = max(1, int(count))
        self.log_dir = log_dir
        self.processes: list[subprocess.Popen] = []
        self.ports: list[int] = []
        self.available: queue.Queue[int] = queue.Queue()
        self.lock = threading.Lock()
        self.running = True

    def _free_port(self) -> int:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            return int(sock.getsockname()[1])

    def _start_one(self, index: int) -> tuple[subprocess.Popen, int]:
        port = self._free_port()
        return self._spawn_on(index, port), port

    def _spawn_on(self, index: int, port: int) -> subprocess.Popen:
        log_path = os.path.join(self.log_dir, f"php-worker-{index + 1}.log")
        try:
            if os.path.isfile(log_path) and os.path.getsize(log_path) > 5 * 1024 * 1024:
                os.replace(log_path, log_path + ".1")
        except OSError:
            pass
        log = open(log_path, "ab", buffering=0)
        creationflags = 0x08000000 if sys.platform == "win32" else 0
        upload_tmp = os.path.join(self.root, "data", "tmp")
        os.makedirs(upload_tmp, exist_ok=True)
        cmd = [
            self.php,
            "-d", "max_execution_time=300",
            "-d", "max_input_time=300",
            "-d", "memory_limit=512M",
            "-d", "upload_max_filesize=64M",
            "-d", "post_max_size=64M",
            "-d", f"upload_tmp_dir={upload_tmp}",
            "-S", f"127.0.0.1:{port}",
            "-t", self.root,
            self.router,
        ]
        return subprocess.Popen(
            cmd,
            cwd=self.root,
            creationflags=creationflags,
            stdout=log,
            stderr=log,
        )

    def _watch(self) -> None:
        while self.running:
            for index, proc in enumerate(list(self.processes)):
                if proc.poll() is None:
                    continue
                port = self.ports[index]
                try:
                    replacement = self._spawn_on(index, port)
                    if wait_port(port, timeout=8):
                        self.processes[index] = replacement
                    else:
                        replacement.terminate()
                except Exception:
                    pass
            time.sleep(2)

    def start(self) -> None:
        for index in range(self.count):
            proc, port = self._start_one(index)
            self.processes.append(proc)
            self.ports.append(port)
        for index, port in enumerate(self.ports):
            if not wait_port(port, timeout=25):
                raise RuntimeError(f"PHP worker {index + 1} did not start on port {port}")
            self.available.put(port)
        threading.Thread(target=self._watch, daemon=True).start()

    def acquire(self, timeout: float = 300.0) -> int:
        return self.available.get(timeout=timeout)

    def release(self, port: int) -> None:
        self.available.put(port)

    def stop(self) -> None:
        self.running = False
        for proc in self.processes:
            try:
                if proc.poll() is None:
                    proc.terminate()
            except Exception:
                pass
        for proc in self.processes:
            try:
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


class GatewayHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PhotoboothGateway/1.0"
    sys_version = ""

    def log_message(self, fmt, *args):
        # Keep the access log small; worker logs hold application errors.
        return

    def _read_body(self) -> bytes | None:
        length = self.headers.get("Content-Length")
        if length:
            try:
                size = int(length)
            except ValueError:
                self.send_error(400, "Invalid Content-Length")
                return None
            if size < 0 or size > MAX_BODY_BYTES:
                self.send_error(413, "Request body too large")
                return None
            return self.rfile.read(size) if size else b""
        if (self.headers.get("Transfer-Encoding") or "").lower() == "chunked":
            chunks = []
            total = 0
            while True:
                line = self.rfile.readline(128)
                if not line:
                    break
                try:
                    size = int(line.split(b";", 1)[0].strip(), 16)
                except ValueError:
                    self.send_error(400, "Invalid chunk")
                    return None
                if size == 0:
                    self.rfile.readline(128)
                    break
                total += size
                if total > MAX_BODY_BYTES:
                    self.send_error(413, "Request body too large")
                    return None
                chunks.append(self.rfile.read(size))
                self.rfile.readline(128)
            return b"".join(chunks)
        return b""

    def _proxy(self) -> None:
        pool: WorkerPool = self.server.pool  # type: ignore[attr-defined]
        body = self._read_body()
        if body is None:
            self.close_connection = True
            return
        port = pool.acquire()
        connection = None
        try:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=300)
            headers = {}
            for name, value in self.headers.items():
                if name.lower() not in HOP_HEADERS:
                    headers[name] = value
            headers["X-Forwarded-For"] = self.client_address[0]
            headers["X-Forwarded-Proto"] = "https" if self.headers.get("X-Forwarded-Proto") == "https" else "http"
            headers["Connection"] = "close"
            connection.request(self.command, self.path, body=body, headers=headers)
            response = connection.getresponse()
            self.send_response(response.status, response.reason)
            for name, value in response.getheaders():
                if name.lower() in {"connection", "keep-alive", "transfer-encoding", "date", "server", "host"}:
                    continue
                self.send_header(name, value)
            self.send_header("Connection", "close")
            self.end_headers()
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            try:
                self.send_error(502, "PHP worker unavailable")
            except Exception:
                pass
        finally:
            if connection is not None:
                try:
                    connection.close()
                except Exception:
                    pass
            pool.release(port)
            self.close_connection = True

    do_GET = _proxy
    do_POST = _proxy
    do_PUT = _proxy
    do_PATCH = _proxy
    do_DELETE = _proxy
    do_HEAD = _proxy
    do_OPTIONS = _proxy


class GatewayServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, pool: WorkerPool):
        self.pool = pool
        super().__init__(address, handler)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--php", required=True)
    parser.add_argument("--root", required=True)
    parser.add_argument("--router", default="scripts/local-router.php")
    parser.add_argument("--log-dir", default="")
    args = parser.parse_args()

    root = os.path.abspath(args.root)
    log_dir = args.log_dir or os.path.join(root, "var", "log")
    os.makedirs(log_dir, exist_ok=True)
    gateway_log = os.path.join(log_dir, "gateway.log")

    def log(message: str) -> None:
        line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n"
        try:
            with open(gateway_log, "a", encoding="utf-8") as handle:
                handle.write(line)
        except Exception:
            pass

    pool = WorkerPool(args.php, root, args.router, args.workers, log_dir)
    try:
        pool.start()
    except Exception as error:
        log(f"worker startup failed: {error}")
        pool.stop()
        return 1

    server = GatewayServer((args.host, args.port), GatewayHandler, pool)
    log(f"listening on {args.host}:{args.port} with {len(pool.ports)} PHP workers")

    def shutdown(_signum=None, _frame=None):
        pool.stop()
        threading.Thread(target=server.shutdown, daemon=True).start()

    try:
        signal.signal(signal.SIGTERM, shutdown)
        signal.signal(signal.SIGINT, shutdown)
    except Exception:
        pass

    try:
        server.serve_forever(poll_interval=0.2)
    finally:
        pool.stop()
        server.server_close()
        log("stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
