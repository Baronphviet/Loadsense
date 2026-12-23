"""Tests for Loadsense V2 Phase 2: Multi-Provider LLM Gateway (Google Gemini priority, NVIDIA thinking, OpenAI, Anthropic)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.llm import LLMGateway, LLMMessage, ToolDefinition
from app.model import NvidiaModel, TokenTracker


class V2LlmGatewayTest(unittest.TestCase):
    @patch.dict("os.environ", {"GEMINI_API_KEY": "gm-secret-key"}, clear=True)
    @patch("app.model.requests.post")
    def test_gemini_auto_selected_header_auth_thinking_json_and_usage(self, post):
        resp_mock = Mock(status_code=200)
        resp_mock.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [
                        {"text": "Checking requirements carefully...", "thought": True},
                        {"text": '{"ok": true, "provider": "gemini"}'},
                    ]
                },
                "finishReason": "STOP",
            }],
            "usageMetadata": {
                "promptTokenCount": 120,
                "candidatesTokenCount": 30,
                "thoughtsTokenCount": 50,
                "totalTokenCount": 200,
            },
        }
        post.return_value = resp_mock

        model = NvidiaModel()
        tracker = TokenTracker(max_calls=10)
        self.assertTrue(model.is_configured())
        self.assertEqual(model.provider_name("planner"), "gemini")
        self.assertEqual(model.model_name("planner"), "gemini-2.5-pro")
        self.assertEqual(model.model_name("fast"), "gemini-2.5-flash")

        with patch.dict("os.environ", {"LLM_ENABLE_THINKING": "true", "LLM_THINKING_BUDGET": "1024"}):
            out = model.generate("Analyze", {"k": "v"}, {"type": "object"}, tier="fast", tracker=tracker)

        self.assertEqual(out, {"ok": True, "provider": "gemini"})
        called_url = post.call_args.args[0]
        called_headers = post.call_args.kwargs["headers"]
        called_json = post.call_args.kwargs["json"]
        # API key MUST be in x-goog-api-key header, NEVER in URL query string
        self.assertNotIn("gm-secret-key", called_url)
        self.assertIn("/models/gemini-2.5-flash:generateContent", called_url)
        self.assertEqual(called_headers["x-goog-api-key"], "gm-secret-key")
        self.assertEqual(called_json["generationConfig"]["responseMimeType"], "application/json")
        self.assertEqual(called_json["generationConfig"]["thinkingConfig"], {"thinkingBudget": 1024})
        self.assertEqual(tracker.prompt_tokens, 120)
        self.assertEqual(tracker.completion_tokens, 80)  # candidates + thoughts
        self.assertEqual(tracker.total_tokens, 200)

    @patch.dict("os.environ", {"GEMINI_API_KEY": "gm-secret-key", "LLM_ENABLE_THINKING": "false"}, clear=True)
    @patch("app.model.requests.post")
    def test_gemini_tool_calling_and_thought_extraction(self, post):
        resp_mock = Mock(status_code=200)
        resp_mock.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [
                        {"text": "I should click submit", "thought": True},
                        {"functionCall": {"name": "click_element", "args": {"ref": "e3"}}},
                    ]
                },
                "finishReason": "STOP",
            }],
            "usageMetadata": {"promptTokenCount": 50, "candidatesTokenCount": 15, "totalTokenCount": 65},
        }
        post.return_value = resp_mock

        tools = [ToolDefinition(name="click_element", description="Click ref", parameters={"type": "object", "properties": {"ref": {"type": "string"}}})]
        model = NvidiaModel()
        res = model.chat_with_tools(
            [LLMMessage(role="system", content="You are a QA agent"), LLMMessage(role="user", content="Click submit")],
            tools=tools,
            tier="fast",
            tool_choice="auto",
        )
        self.assertEqual(res.provider, "gemini")
        self.assertEqual(res.reasoning_trace, "I should click submit")
        self.assertEqual(len(res.tool_calls), 1)
        self.assertEqual(res.tool_calls[0].name, "click_element")
        self.assertEqual(res.tool_calls[0].arguments, {"ref": "e3"})
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["tools"][0]["functionDeclarations"][0]["name"], "click_element")
        self.assertEqual(sent["generationConfig"]["thinkingConfig"], {"thinkingBudget": 0})
        self.assertEqual(sent["toolConfig"]["functionCallingConfig"]["mode"], "AUTO")

    @patch.dict("os.environ", {"NVIDIA_API_KEY": "nv-key", "LLM_ENABLE_THINKING": "true"}, clear=True)
    @patch("app.model.requests.post")
    def test_nvidia_respects_enable_thinking_and_parses_tool_calls(self, post):
        resp_mock = Mock(status_code=200)
        resp_mock.json.return_value = {
            "choices": [{
                "message": {
                    "content": "<think>Step by step</think>",
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "observe_page", "arguments": '{"includeScreenshot": true}'},
                    }],
                },
                "finish_reason": "tool_calls",
            }],
            "usage": {"prompt_tokens": 40, "completion_tokens": 20, "total_tokens": 60},
        }
        post.return_value = resp_mock

        model = NvidiaModel()
        self.assertTrue(model.thinking_enabled("planner"))
        res = model.chat_with_tools(
            [LLMMessage(role="user", content="Observe")],
            tools=[ToolDefinition(name="observe_page", description="Observe DOM")],
            tier="planner",
        )
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["chat_template_kwargs"], {"enable_thinking": True})
        self.assertEqual(res.reasoning_trace, "Step by step")
        self.assertEqual(res.tool_calls[0].name, "observe_page")
        self.assertEqual(res.tool_calls[0].arguments, {"includeScreenshot": True})

    @patch.dict("os.environ", {"LLM_PROVIDER": "openai", "OPENAI_API_KEY": "oa-key", "OPENAI_MODEL": "o3-mini"}, clear=True)
    def test_openai_provider_payload(self):
        mock_post = Mock(return_value=Mock(
            status_code=200,
            json=lambda: {"choices": [{"message": {"content": '{"done": true}'}}], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}},
        ))
        gw = LLMGateway(post_fn=mock_post)
        resp = gw.complete([LLMMessage(role="user", content="Hi")], expect_json=True, tier="planner")
        self.assertEqual(resp.parsed_json, {"done": True})
        self.assertEqual(mock_post.call_args.kwargs["json"]["reasoning_effort"], "medium")
        self.assertNotIn("temperature", mock_post.call_args.kwargs["json"])

    @patch.dict("os.environ", {"LLM_PROVIDER": "anthropic", "ANTHROPIC_API_KEY": "ant-key", "LLM_ENABLE_THINKING": "true"}, clear=True)
    def test_anthropic_provider_payload_and_tool_use(self):
        mock_post = Mock(return_value=Mock(
            status_code=200,
            json=lambda: {
                "content": [
                    {"type": "thinking", "thinking": "Plan carefully"},
                    {"type": "tool_use", "id": "tu_1", "name": "fill", "input": {"ref": "e2", "value": "abc"}},
                ],
                "usage": {"input_tokens": 25, "output_tokens": 12},
                "stop_reason": "tool_use",
            },
        ))
        gw = LLMGateway(post_fn=mock_post)
        resp = gw.complete(
            [LLMMessage(role="system", content="QA"), LLMMessage(role="user", content="Fill")],
            tools=[ToolDefinition(name="fill", description="Fill input")],
            tier="planner",
        )
        self.assertEqual(resp.provider, "anthropic")
        self.assertEqual(resp.reasoning_trace, "Plan carefully")
        self.assertEqual(resp.tool_calls[0].name, "fill")
        self.assertEqual(mock_post.call_args.kwargs["headers"]["x-api-key"], "ant-key")
        self.assertEqual(mock_post.call_args.kwargs["json"]["thinking"]["type"], "enabled")


if __name__ == "__main__":
    unittest.main()
