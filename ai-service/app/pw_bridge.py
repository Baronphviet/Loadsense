"""Bidirectional JSON-RPC bridge for persistent Playwright interactive sessions.

Keeps ``pw_worker.mjs`` alive with stdin open so the Python orchestrator can:
- Run deterministic steps at full speed with zero LLM calls.
- Receive fresh ARIA snapshots & interactive element tables immediately on grounding miss.
- Dispatch bounded self-healing reground calls without restarting Chromium.
"""
from __future__ import annotations

import json
import os
import queue
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Any

PW_WORKER_PATH = Path(__file__).resolve().parent / "pw_worker.mjs"


class PlaywrightBridgeError(RuntimeError):
    """Raised when the persistent Playwright worker encounters a fatal transport/session error."""


class PlaywrightSessionBridge:
    """Thread-safe JSON-RPC client speaking NDJSON to ``pw_worker.mjs`` in interactive_session mode."""

    def __init__(self, *, worker_path: Path | None = None, startup_timeout_s: float = 25.0) -> None:
        self._worker_path = worker_path or PW_WORKER_PATH
        self._startup_timeout_s = startup_timeout_s
        self._proc: subprocess.Popen[str] | None = None
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[str, queue.Queue[dict[str, Any]]] = {}
        self._reader_thread: threading.Thread | None = None
        self._closed = False
        self._stderr_tail: list[str] = []
        self._stderr_thread: threading.Thread | None = None

    def start(self) -> None:
        if self._proc is not None:
            return
        env = dict(os.environ)
        if not env.get("CHROME_EXECUTABLE") and Path("/usr/bin/google-chrome").exists():
            env["CHROME_EXECUTABLE"] = "/usr/bin/google-chrome"
        self._proc = subprocess.Popen(
            ["node", str(self._worker_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            env=env,
        )
        self._closed = False
        self._reader_thread = threading.Thread(target=self._read_stdout_loop, name="pw-bridge-stdout", daemon=True)
        self._reader_thread.start()
        self._stderr_thread = threading.Thread(target=self._read_stderr_loop, name="pw-bridge-stderr", daemon=True)
        self._stderr_thread.start()

        ack = self.call("interactive_session", {}, timeout_s=self._startup_timeout_s)
        if not ack.get("ok"):
            err = ack.get("error") or self._format_stderr() or "Không thể khởi động phiên Playwright interactive"
            self.close()
            raise PlaywrightBridgeError(err)

    def _read_stderr_loop(self) -> None:
        if not self._proc or not self._proc.stderr:
            return
        try:
            for line in self._proc.stderr:
                txt = line.strip()
                if txt:
                    self._stderr_tail.append(txt[:400])
                    if len(self._stderr_tail) > 20:
                        self._stderr_tail.pop(0)
        except Exception:
            pass

    def _format_stderr(self) -> str:
        return " | ".join(self._stderr_tail[-3:])

    def _fail_all_pending(self, reason: str) -> None:
        with self._pending_lock:
            pending_items = list(self._pending.values())
            self._pending.clear()
        for q in pending_items:
            q.put({"ok": False, "error": reason})

    def _read_stdout_loop(self) -> None:
        proc = self._proc
        if not proc or not proc.stdout:
            return
        try:
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                req_id = msg.get("reqId")
                if req_id is None:
                    continue
                with self._pending_lock:
                    waiter = self._pending.pop(str(req_id), None)
                if waiter is not None:
                    waiter.put(msg)
        except Exception as exc:
            self._fail_all_pending(f"Playwright bridge read error: {exc}")
        finally:
            self._fail_all_pending(self._format_stderr() or "Playwright worker closed unexpectedly")

    def call(self, action: str, params: dict[str, Any] | None = None, *, timeout_s: float = 45.0) -> dict[str, Any]:
        if self._closed or self._proc is None or self._proc.stdin is None:
            raise PlaywrightBridgeError("PlaywrightSessionBridge is not running")
        req_id = uuid.uuid4().hex[:12]
        waiter: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=1)
        with self._pending_lock:
            self._pending[req_id] = waiter
        payload = {"reqId": req_id, "action": action, **(params or {})}
        try:
            with self._write_lock:
                self._proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                self._proc.stdin.flush()
        except Exception as exc:
            with self._pending_lock:
                self._pending.pop(req_id, None)
            raise PlaywrightBridgeError(f"Failed to send '{action}' to Playwright worker: {exc}") from exc

        try:
            return waiter.get(timeout=timeout_s)
        except queue.Empty:
            with self._pending_lock:
                self._pending.pop(req_id, None)
            raise PlaywrightBridgeError(f"Timeout ({timeout_s}s) waiting for Playwright action '{action}'") from None

    def close(self) -> None:
        if self._closed:
            return
        proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                self.call("shutdown", {}, timeout_s=5.0)
            except Exception:
                pass
        self._closed = True
        if proc is not None:
            try:
                if proc.stdin and not proc.stdin.closed:
                    proc.stdin.close()
            except Exception:
                pass
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                        proc.wait(timeout=3)
                    except Exception:
                        pass
            for stream in (proc.stdout, proc.stderr):
                try:
                    if stream and not stream.closed:
                        stream.close()
                except Exception:
                    pass
        self._proc = None
        self._fail_all_pending("PlaywrightSessionBridge closed")

    def __enter__(self) -> PlaywrightSessionBridge:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()
