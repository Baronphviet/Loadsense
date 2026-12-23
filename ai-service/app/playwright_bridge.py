"""Transport for the Playwright worker subprocess."""
import asyncio
import json
import os
import signal
import subprocess
from pathlib import Path
from threading import Lock
from typing import Any, Iterator

PW_WORKER_PATH = Path(__file__).resolve().parent / "pw_worker.mjs"


class PlaywrightCancellation:
    def __init__(self):
        self.cancelled = False
        self._lock = Lock()
        self._process = None

    def attach(self, process):
        with self._lock:
            self._process = process
            if self.cancelled:
                self._terminate()

    def detach(self):
        with self._lock:
            self._process = None

    def cancel(self):
        with self._lock:
            self.cancelled = True
            self._terminate()

    def _terminate(self):
        if self._process is None:
            return
        try:
            os.killpg(self._process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass


async def browser_ndjson(events_factory, disconnected):
    cancellation = PlaywrightCancellation()
    events = events_factory(cancellation)
    eof = object()
    pending = None
    try:
        while not await disconnected():
            pending = asyncio.create_task(asyncio.to_thread(next, events, eof))
            while not pending.done():
                await asyncio.wait({pending}, timeout=0.1)
                if await disconnected():
                    return
            event = pending.result()
            if event is eof:
                return
            yield json.dumps(event, ensure_ascii=False) + "\n"
    finally:
        cancellation.cancel()

        async def close_events():
            if pending is not None:
                await asyncio.gather(pending, return_exceptions=True)
            await asyncio.to_thread(events.close)

        asyncio.create_task(close_events())


def run_playwright(
    cmd: dict[str, Any], timeout_s: int = 180, cancellation: PlaywrightCancellation | None = None,
) -> Iterator[dict[str, Any]]:
    """Executes Chromium automation via Playwright Node bridge (supports host Chrome + Docker)."""
    if cancellation is not None and cancellation.cancelled:
        return
    env = dict(os.environ)
    if not env.get("CHROME_EXECUTABLE") and Path("/usr/bin/google-chrome").exists():
        env["CHROME_EXECUTABLE"] = "/usr/bin/google-chrome"
    proc = subprocess.Popen(
        ["node", str(PW_WORKER_PATH)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
        start_new_session=cancellation is not None,
    )
    if cancellation is not None:
        cancellation.attach(proc)
    try:
        if cancellation is not None and cancellation.cancelled:
            return
        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.write(json.dumps(cmd, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        proc.stdin.close()
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue
    finally:
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            if pipe is not None and not pipe.closed:
                try:
                    pipe.close()
                except BrokenPipeError:
                    pass
        try:
            proc.wait(timeout=timeout_s)
        finally:
            if cancellation is not None:
                cancellation.detach()
