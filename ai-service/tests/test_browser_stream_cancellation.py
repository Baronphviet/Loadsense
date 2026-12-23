import asyncio
import signal
from threading import Event
import unittest
from unittest.mock import Mock, patch

from app.playwright_bridge import PlaywrightCancellation, browser_ndjson, run_playwright


class BrowserStreamCancellationTest(unittest.TestCase):
    def test_disconnect_cancels_worker_while_waiting_for_first_event(self):
        worker_started = Event()
        worker_released = Event()
        worker_closed = Event()
        process = Mock(pid=123)

        def events(cancellation):
            cancellation.attach(process)
            try:
                worker_started.set()
                if worker_released.wait(2):
                    yield {"type": "LATE_EVENT"}
            finally:
                cancellation.detach()
                worker_closed.set()

        async def disconnected():
            return worker_started.is_set()

        async def verify_disconnection():
            output = await asyncio.wait_for(self._collect(browser_ndjson(events, disconnected)), timeout=1)
            self.assertEqual(output, [])
            async with asyncio.timeout(1):
                while not worker_closed.is_set():
                    await asyncio.sleep(0.01)

        loop = asyncio.new_event_loop()
        self.addCleanup(loop.close)
        with patch("app.playwright_bridge.os.killpg", side_effect=lambda *_: worker_released.set()) as terminate:
            loop.run_until_complete(verify_disconnection())
            terminate.assert_called_once_with(process.pid, signal.SIGTERM)

    def test_cancelled_worker_is_not_spawned(self):
        cancellation = PlaywrightCancellation()
        cancellation.cancel()
        with patch("app.playwright_bridge.subprocess.Popen") as spawn:
            self.assertEqual(list(run_playwright({"action": "observe"}, cancellation=cancellation)), [])
            spawn.assert_not_called()

    @staticmethod
    async def _collect(stream):
        return [event async for event in stream]
