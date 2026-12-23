"""Run the fixed guest browser check without an agent or model."""
import json
import subprocess

from fastapi import HTTPException
from pydantic import BaseModel, Field, HttpUrl

from .pw_bridge import PW_WORKER_PATH


class BrowserCheckRequest(BaseModel):
    url: HttpUrl
    expectedText: str | None = Field(default=None, min_length=1, max_length=300)


def capture_browser_check(request: BrowserCheckRequest) -> dict:
    try:
        process = subprocess.run(
            ["node", str(PW_WORKER_PATH)],
            input=json.dumps({"action": "browser_check", **request.model_dump(mode="json")}) + "\n",
            text=True, capture_output=True, timeout=32, check=True,
        )
        result = json.loads(process.stdout)
        if result.get("ok"):
            return result
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    raise HTTPException(502, detail={
        "code": "BROWSER_UNAVAILABLE",
        "message": "Playwright không thể hoàn tất ghi nhận trang.",
    })
