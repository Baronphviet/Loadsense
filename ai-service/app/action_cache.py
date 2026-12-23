"""Hybrid Action Locator Cache (inspired by vostride/agent-qa cache/classify.ts & Stagehand).

Replays previously verified semantic descriptors with ZERO LLM calls.
Strict provenance rule: steps reading/setting secrets or filling sensitive fields
are NEVER cached.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

SECRET_TEMPLATE_RE = re.compile(r"\{\{secret:[A-Za-z0-9_.-]+\}\}")
REDACTED_MARKER_RE = re.compile(r"\[secret:[A-Za-z0-9_.-]+\]")
SENSITIVE_FIELD_RE = re.compile(r"pass|mat\s*khau|pwd|token|secret|otp|pin|cvv", re.IGNORECASE)
CACHEABLE_KINDS = frozenset({"click", "fill", "select", "press"})


def normalize_route_key(raw_url: str) -> str:
    try:
        parsed = urlparse(str(raw_url or ""))
        if parsed.scheme and parsed.netloc:
            path = (parsed.path or "/").rstrip("/") or "/"
            return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{path}"
    except Exception:
        pass
    return str(raw_url or "/").split("#")[0].split("?")[0].rstrip("/") or "/"


def classify_step_cacheability(step: dict[str, Any]) -> tuple[bool, str]:
    """Return ``(cacheable, reason)``. Sensitive or secret-bearing steps are never cached."""
    if not isinstance(step, dict):
        return False, "invalid step object"
    kind = str(step.get("kind") or "").lower()
    if kind not in CACHEABLE_KINDS:
        return False, f"step kind '{kind}' is not a cacheable interactive action"
    if step.get("setsVariable") or step.get("envSets"):
        return False, "step sets live runtime variable(s)"
    serialized = json.dumps(
        {k: step.get(k) for k in ("label", "intent", "value", "selector", "fallbackText", "descriptor")},
        ensure_ascii=False,
    )
    if SECRET_TEMPLATE_RE.search(serialized):
        return False, "step contains live {{secret:*}} template"
    if REDACTED_MARKER_RE.search(serialized):
        return False, "step contains redacted [secret:*] marker"
    if kind == "fill":
        field_hint = " ".join(
            str(step.get(k) or "") for k in ("selector", "label", "fallbackText")
        )
        desc = step.get("descriptor") or {}
        if isinstance(desc, dict):
            field_hint += " " + " ".join(str(desc.get(k) or "") for k in ("name", "label", "placeholder", "type"))
        if SENSITIVE_FIELD_RE.search(field_hint):
            return False, "step fills a sensitive credential field"
    return True, "ok"


def step_intent_hash(step: dict[str, Any]) -> str:
    """Stable short digest representing what the step intends to interact with."""
    desc = step.get("descriptor") if isinstance(step.get("descriptor"), dict) else {}
    parts = [
        str(step.get("kind") or "").lower().strip(),
        str(step.get("intent") or step.get("label") or "").lower().strip(),
        str(desc.get("role") or "").lower().strip(),
        str(desc.get("name") or desc.get("label") or "").lower().strip(),
        str(step.get("fallbackText") or "").lower().strip(),
        str(step.get("selector") or "").strip(),
    ]
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()
    return digest[:16]


class ActionLocatorCache:
    """Thread-safe in-memory locator cache with optional preload & export for DB persistence."""

    def __init__(self, initial_entries: list[dict[str, Any]] | None = None) -> None:
        self._lock = threading.Lock()
        self._store: dict[tuple[str, str, str], dict[str, Any]] = {}
        self._updated_keys: set[tuple[str, str, str]] = set()
        self.hits = 0
        self.misses = 0
        self.skipped_non_cacheable = 0

        for entry in initial_entries or []:
            if not isinstance(entry, dict):
                continue
            route_key = normalize_route_key(entry.get("routeKey") or entry.get("route_key") or "/")
            role = str(entry.get("roleName") or entry.get("role") or "guest").strip().lower()
            ih = str(entry.get("intentHash") or entry.get("intent_hash") or "").strip()
            desc = entry.get("descriptor")
            if ih and isinstance(desc, dict) and desc:
                self._store[(route_key, role, ih)] = {
                    "routeKey": route_key,
                    "roleName": role,
                    "intentHash": ih,
                    "intentText": str(entry.get("intentText") or "")[:200],
                    "descriptor": dict(desc),
                    "hitCount": int(entry.get("hitCount") or 0),
                    "missCount": int(entry.get("missCount") or 0),
                    "lastVerifiedAt": entry.get("lastVerifiedAt"),
                }

    def lookup(self, route_url: str, role: str, step: dict[str, Any]) -> dict[str, Any] | None:
        cacheable, _ = classify_step_cacheability(step)
        if not cacheable:
            with self._lock:
                self.skipped_non_cacheable += 1
            return None
        key = (normalize_route_key(route_url), str(role or "guest").strip().lower(), step_intent_hash(step))
        with self._lock:
            entry = self._store.get(key)
            if entry is not None:
                self.hits += 1
                entry["hitCount"] = int(entry.get("hitCount") or 0) + 1
                return dict(entry["descriptor"])
            self.misses += 1
            return None

    def record_verified(self, route_url: str, role: str, step: dict[str, Any], descriptor: dict[str, Any]) -> bool:
        """Store or update a verified semantic descriptor for future 0-token replay."""
        cacheable, _ = classify_step_cacheability(step)
        if not cacheable or not isinstance(descriptor, dict) or not descriptor:
            return False
        route_key = normalize_route_key(route_url)
        role_key = str(role or "guest").strip().lower()
        ih = step_intent_hash(step)
        key = (route_key, role_key, ih)
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            existing = self._store.get(key)
            self._store[key] = {
                "routeKey": route_key,
                "roleName": role_key,
                "intentHash": ih,
                "intentText": str(step.get("intent") or step.get("label") or "")[:200],
                "descriptor": dict(descriptor),
                "hitCount": int(existing["hitCount"]) if existing else 0,
                "missCount": int(existing["missCount"]) if existing else 0,
                "lastVerifiedAt": now_iso,
            }
            self._updated_keys.add(key)
        return True

    def record_miss(self, route_url: str, role: str, step: dict[str, Any]) -> None:
        key = (normalize_route_key(route_url), str(role or "guest").strip().lower(), step_intent_hash(step))
        with self._lock:
            entry = self._store.get(key)
            if entry is not None:
                entry["missCount"] = int(entry.get("missCount") or 0) + 1
                self._updated_keys.add(key)

    def export_updates(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(self._store[k]) for k in self._updated_keys if k in self._store]

    def stats(self) -> dict[str, Any]:
        with self._lock:
            total = self.hits + self.misses
            rate = round((self.hits / total) * 100.0, 1) if total > 0 else 0.0
            return {
                "hits": self.hits,
                "misses": self.misses,
                "skippedNonCacheable": self.skipped_non_cacheable,
                "hitRate": rate,
                "entriesCount": len(self._store),
            }
