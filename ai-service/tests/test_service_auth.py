import asyncio
import json
import os
import unittest
from unittest.mock import patch

from starlette.requests import Request
from starlette.responses import Response

from app.main import authenticate


def make_request(token=None):
    headers = [] if token is None else [(b"x-ai-service-token", token.encode())]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/browser-agent/run",
        "raw_path": b"/browser-agent/run",
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 18000),
    }
    return Request(scope)


class ServiceAuthTest(unittest.TestCase):
    def run_auth(self, configured_token, request_token):
        response_calls = []

        async def call_next(_request):
            response_calls.append(True)
            return Response(status_code=202)

        with patch.dict(os.environ, {"AI_SERVICE_TOKEN": configured_token}, clear=False):
            response = asyncio.run(authenticate(make_request(request_token), call_next))
        return response, response_calls

    def test_missing_and_wrong_request_tokens_are_rejected_with_code(self):
        for supplied in (None, "wrong-test-token"):
            response, forwarded = self.run_auth("shared-test-token", supplied)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(json.loads(response.body)["detail"]["code"], "AI_UNAUTHORIZED")
            self.assertFalse(forwarded)

    def test_correct_request_token_reaches_route(self):
        response, forwarded = self.run_auth("shared-test-token", "shared-test-token")
        self.assertEqual(response.status_code, 202)
        self.assertTrue(forwarded)

    def test_missing_service_token_is_reported_as_configuration_error(self):
        response, forwarded = self.run_auth("", "shared-test-token")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(json.loads(response.body)["detail"]["code"], "AI_AUTH_MISCONFIGURED")
        self.assertFalse(forwarded)


if __name__ == "__main__":
    unittest.main()
