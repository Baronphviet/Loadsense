"""Environment-driven multi-provider LLM Gateway configuration."""
from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_NVIDIA_MODEL = "nvidia/nemotron-3-ultra-550b-a55b"
DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
DEFAULT_GEMINI_PLANNER_MODEL = "gemini-2.5-pro"
DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"

DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-5"
DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1"

SUPPORTED_PROVIDERS = frozenset({"nvidia", "gemini", "openai", "anthropic"})


def _parse_bool(raw: str | None, default: bool = False) -> bool:
    if raw is None or not str(raw).strip():
        return default
    val = str(raw).strip().lower()
    if val in ("1", "true", "yes", "on", "enabled"):
        return True
    if val in ("0", "false", "no", "off", "disabled"):
        return False
    return default


@dataclass(frozen=True)
class TierConfig:
    """Resolved provider/model/thinking config for one agent tier."""

    tier: str
    provider: str
    model: str
    api_key: str
    base_url: str
    timeout_s: float
    enable_thinking: bool
    thinking_budget: int
    reasoning_effort: str


def _infer_default_provider() -> str:
    explicit = (os.getenv("LLM_PROVIDER") or "").strip().lower()
    if explicit in SUPPORTED_PROVIDERS:
        return explicit
    base_url = (os.getenv("LLM_BASE_URL") or "").strip().lower()
    if "generativelanguage.googleapis.com" in base_url:
        return "gemini"
    if "api.anthropic.com" in base_url:
        return "anthropic"
    if "api.openai.com" in base_url:
        return "openai"

    has_nvidia = bool((os.getenv("NVIDIA_API_KEY") or "").strip())
    has_generic = bool((os.getenv("LLM_API_KEY") or "").strip())
    has_gemini = bool((os.getenv("GEMINI_API_KEY") or "").strip())
    has_openai = bool((os.getenv("OPENAI_API_KEY") or "").strip())
    has_anthropic = bool((os.getenv("ANTHROPIC_API_KEY") or "").strip())

    if has_gemini and not has_generic and not has_nvidia:
        return "gemini"
    if has_anthropic and not has_generic and not has_nvidia:
        return "anthropic"
    if has_openai and not has_generic and not has_nvidia:
        return "openai"
    return "nvidia"


def _provider_api_key(provider: str) -> str:
    if provider == "gemini":
        return (os.getenv("GEMINI_API_KEY") or os.getenv("LLM_API_KEY") or "").strip()
    if provider == "openai":
        return (os.getenv("OPENAI_API_KEY") or os.getenv("LLM_API_KEY") or "").strip()
    if provider == "anthropic":
        return (os.getenv("ANTHROPIC_API_KEY") or os.getenv("LLM_API_KEY") or "").strip()
    return (os.getenv("LLM_API_KEY") or os.getenv("NVIDIA_API_KEY") or "").strip()


def _provider_base_url(provider: str) -> str:
    if provider == "gemini":
        return (os.getenv("GEMINI_BASE_URL") or os.getenv("LLM_BASE_URL") or DEFAULT_GEMINI_BASE_URL).rstrip("/")
    if provider == "openai":
        return (os.getenv("OPENAI_BASE_URL") or os.getenv("LLM_BASE_URL") or DEFAULT_OPENAI_BASE_URL).rstrip("/")
    if provider == "anthropic":
        return (os.getenv("ANTHROPIC_BASE_URL") or os.getenv("LLM_BASE_URL") or DEFAULT_ANTHROPIC_BASE_URL).rstrip("/")
    return (os.getenv("LLM_BASE_URL") or os.getenv("NVIDIA_BASE_URL") or DEFAULT_NVIDIA_BASE_URL).rstrip("/")


def _provider_default_model(provider: str, tier: str) -> str:
    t = (tier or "planner").strip().lower()
    if provider == "gemini":
        generic = (os.getenv("GEMINI_MODEL") or os.getenv("LLM_MODEL") or "").strip()
        if t == "planner":
            return (os.getenv("GEMINI_PLANNER_MODEL") or generic or DEFAULT_GEMINI_PLANNER_MODEL).strip()
        return (generic or DEFAULT_GEMINI_MODEL).strip()
    if provider == "openai":
        return (os.getenv("OPENAI_MODEL") or os.getenv("LLM_MODEL") or DEFAULT_OPENAI_MODEL).strip()
    if provider == "anthropic":
        return (os.getenv("ANTHROPIC_MODEL") or os.getenv("LLM_MODEL") or DEFAULT_ANTHROPIC_MODEL).strip()
    return (os.getenv("LLM_MODEL") or os.getenv("NVIDIA_MODEL") or DEFAULT_NVIDIA_MODEL).strip()


@dataclass(frozen=True)
class GatewayConfig:
    """Resolved gateway settings read dynamically from environment."""

    default_provider: str
    default_timeout_s: float
    global_enable_thinking: bool
    thinking_budget: int
    reasoning_effort: str
    max_budget_usd: float | None

    @classmethod
    def from_env(cls) -> GatewayConfig:
        timeout_s = float(os.getenv("LLM_TIMEOUT_SECONDS") or os.getenv("NVIDIA_TIMEOUT_SECONDS") or "90")
        raw_budget = (os.getenv("LLM_THINKING_BUDGET") or "").strip()
        thinking_budget = int(raw_budget) if raw_budget.isdigit() else 2048
        raw_max_usd = (os.getenv("LLM_MAX_BUDGET_USD") or "").strip()
        try:
            max_usd = float(raw_max_usd) if raw_max_usd else None
        except ValueError:
            max_usd = None
        return cls(
            default_provider=_infer_default_provider(),
            default_timeout_s=timeout_s,
            global_enable_thinking=_parse_bool(os.getenv("LLM_ENABLE_THINKING"), default=False),
            thinking_budget=max(0, min(16384, thinking_budget)),
            reasoning_effort=(os.getenv("LLM_REASONING_EFFORT") or "medium").strip().lower(),
            max_budget_usd=max_usd,
        )

    def resolve_tier(self, tier: str = "planner") -> TierConfig:
        t = (tier or "planner").strip().lower()
        t_env = t.upper()

        provider = (os.getenv(f"LLM_{t_env}_PROVIDER") or self.default_provider).strip().lower()
        if provider not in SUPPORTED_PROVIDERS:
            provider = self.default_provider

        if t == "vision":
            model_name = (os.getenv("LLM_VISION_MODEL") or "").strip()
        else:
            tier_override = (os.getenv(f"LLM_{t_env}_MODEL") or "").strip()
            if not tier_override and t == "fast":
                tier_override = (os.getenv("LLM_FAST_MODEL") or "").strip()
            elif not tier_override and t == "planner":
                tier_override = (os.getenv("LLM_PLANNER_MODEL") or "").strip()
            model_name = tier_override or _provider_default_model(provider, t)

        raw_tier_thinking = os.getenv(f"LLM_{t_env}_ENABLE_THINKING")
        enable_thinking = _parse_bool(raw_tier_thinking, default=self.global_enable_thinking)
        return TierConfig(
            tier=t,
            provider=provider,
            model=model_name,
            api_key=_provider_api_key(provider),
            base_url=_provider_base_url(provider),
            timeout_s=self.default_timeout_s,
            enable_thinking=enable_thinking,
            thinking_budget=self.thinking_budget,
            reasoning_effort=self.reasoning_effort,
        )

    def is_any_configured(self) -> bool:
        return any(_provider_api_key(p) for p in SUPPORTED_PROVIDERS)
