"""Multi-language static code analyzer extracting structured QA knowledge from repository files.

Extracts:
- Backend endpoints (Spring Boot, FastAPI/Flask, Express/Fastify, NestJS, Next.js App/Pages API, Django/DRF)
- Auth / RBAC guards per endpoint/file
- Validation constraints & business rule hints
- Frontend routes, API calls, and resilient UI test selectors (data-testid, aria-label, name, placeholder)
- Data models / DB tables (Prisma, SQL/Flyway, JPA, SQLAlchemy/Mongoose)
- Existing test files
"""
from __future__ import annotations

import re
from typing import Any

# Noise / binary / secret path exclusions (enforced before indexing or analyzing)
EXCLUDED_DIR_PARTS = frozenset({
    ".git",
    "node_modules",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "target",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    "vendor",
    "coverage",
    ".gradle",
    ".idea",
    ".vscode",
    "bin",
    "obj",
    ".pytest_cache",
    ".mypy_cache",
    ".turbo",
})

SECRET_FILE_RE = re.compile(
    r"(^|/)\.env(\.[^/]+)?$"
    r"|\.(pem|key|p12|pfx|jks|keystore|crt)$"
    r"|(^|/)(id_rsa|id_ed25519|credentials(\.[^/]+)?|secrets?\.(json|ya?ml|toml|env))$",
    re.IGNORECASE,
)

TEXT_EXTS = frozenset({
    ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
    ".java", ".kt", ".go", ".cs", ".rb", ".php", ".rs",
    ".vue", ".svelte", ".html", ".sql", ".prisma",
    ".md", ".txt", ".json", ".yaml", ".yml", ".toml", ".xml", ".graphql", ".gql",
})

SOURCE_EXTS = frozenset({
    ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
    ".java", ".kt", ".go", ".cs", ".rb", ".php", ".rs", ".vue", ".svelte",
})

TEST_PATH_RE = re.compile(
    r"(^|/)(tests?|__tests__|spec|e2e|cypress|playwright)/|\.(test|spec)\.(ts|tsx|js|jsx|mjs|py|java)$|_test\.(py|go)$",
    re.IGNORECASE,
)

# --- Endpoint regexes ---
_SPRING_CLASS_MAP_RE = re.compile(r'@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?(?:\{\s*)?["\']([^"\']+)["\']')
_SPRING_METHOD_MAP_RE = re.compile(
    r'@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?(?:\{\s*)?(?:["\']([^"\']*)["\'])?'
)
_FASTAPI_ROUTE_RE = re.compile(
    r'@\w+\.(get|post|put|patch|delete|head|options)\(\s*["\']([^"\']+)["\']',
    re.IGNORECASE,
)
_EXPRESS_ROUTE_RE = re.compile(
    r'\b(?:app|router|route|fastify)\.(get|post|put|patch|delete)\(\s*["\'](/[^"\']*)["\']',
    re.IGNORECASE,
)
_NEST_CTRL_RE = re.compile(r'@Controller\(\s*(?:["\']([^"\']*)["\'])?\s*\)')
_NEST_METHOD_RE = re.compile(r'@(Get|Post|Put|Patch|Delete)\(\s*(?:["\']([^"\']*)["\'])?\s*\)')
_DJANGO_PATH_RE = re.compile(r'\b(?:re_)?path\(\s*r?["\']([^"\']+)["\']\s*,\s*([A-Za-z0-9_.]+)')
_NEXT_EXPORT_METHOD_RE = re.compile(r'\bexport\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(')
_REACT_ROUTE_RE = re.compile(r'<Route\b[^>]*\bpath\s*=\s*["\']([^"\']+)["\']')
_FETCH_CALL_RE = re.compile(
    r'(?:fetch|axios\.(?:get|post|put|patch|delete)|api(?:\.\w+)?)\s*\(\s*[`"\']((?:https?://[^`"\'\s]+)?/[^`"\'\s?]+)',
    re.IGNORECASE,
)

# --- Security / RBAC / Validation ---
_AUTH_GUARD_RE = re.compile(
    r'(@PreAuthorize\([^)\n]{1,120}\)'
    r'|@Secured\([^)\n]{1,80}\)'
    r'|@UseGuards\([^)\n]{1,80}\)'
    r'|@Roles\([^)\n]{1,80}\)'
    r'|@permission_classes\([^)\n]{1,80}\)'
    r'|IsAuthenticated|IsAdminUser|requireAuth|requireAdmin|authenticateJWT|verifyToken|Depends\([^)\n]{1,60}(?:auth|user|admin|role)[^)\n]{0,40}\)'
    r'|hasRole\([^)\n]{1,40}\)'
    r'|role\s*===?\s*["\'][a-zA-Z_]+["\'])',
    re.IGNORECASE,
)
_VALIDATION_RE = re.compile(
    r'(@(?:NotNull|NotBlank|NotEmpty|Min|Max|Size|Email|Pattern|Valid)\b[^\n]{0,80}'
    r'|Field\([^)\n]*(?:min_length|max_length|ge|le|gt|lt|pattern)[^)\n]{0,60}\)'
    r'|\.(?:min|max|email|regex|required|positive|nonempty)\([^)\n]{0,40}\)'
    r'|(?:minLength|maxLength|required)\s*[:=]\s*[\{"\']?[^\s,}]{1,20})',
    re.IGNORECASE,
)

# --- UI Selectors ---
_TEST_ID_RE = re.compile(r'data-testid\s*=\s*["\']([^"\']{1,80})["\']')
_ARIA_LABEL_RE = re.compile(r'aria-label\s*=\s*["\']([^"\']{1,80})["\']')
_INPUT_NAME_RE = re.compile(r'<(?:input|select|textarea)\b[^>]*\bname\s*=\s*["\']([^"\']{1,60})["\']', re.IGNORECASE)

# --- Models / Tables ---
_PRISMA_MODEL_RE = re.compile(r'^\s*model\s+([A-Z][A-Za-z0-9_]*)\s*\{', re.MULTILINE)
_SQL_TABLE_RE = re.compile(r'CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?', re.IGNORECASE)
_JPA_ENTITY_RE = re.compile(r'@Table\s*\(\s*name\s*=\s*["\']([^"\']+)["\']|@Entity\b[\s\S]{0,120}?\bclass\s+([A-Z][A-Za-z0-9_]*)')


def is_excluded_path(path: str) -> bool:
    """Return True if path belongs to noise/vendor dirs or sensitive secret files."""
    norm = (path or "").replace("\\", "/").lstrip("/")
    if not norm or ".." in norm.split("/"):
        return True
    parts = norm.split("/")
    if any(part in EXCLUDED_DIR_PARTS for part in parts[:-1]):
        return True
    if SECRET_FILE_RE.search(norm):
        return True
    return False


def is_text_indexable(path: str) -> bool:
    """Return True for supported source/config/doc text files."""
    norm = (path or "").replace("\\", "/").lower()
    fname = norm.rsplit("/", 1)[-1]
    if fname in {"package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "poetry.lock", "pipfile.lock", "cargo.lock", "composer.lock", "gemfile.lock", "gradle.lockfile"}:
        return False
    if fname.endswith((".min.js", ".min.css", ".map")) or ".generated." in fname or fname.endswith(("_generated.py", ".pb.go", ".pb.ts")):
        return False
    if fname in ("dockerfile", "makefile", "procfile", "readme", "license"):
        return True
    dot = fname.rfind(".")
    if dot < 0:
        return False
    return fname[dot:] in TEXT_EXTS


def _join_route(prefix: str, subpath: str) -> str:
    p = (prefix or "").strip()
    s = (subpath or "").strip()
    if not p and not s:
        return "/"
    if not p:
        return s if s.startswith("/") else "/" + s
    if not s or s == "/":
        return p if p.startswith("/") else "/" + p
    return (p.rstrip("/") + "/" + s.lstrip("/")).replace("//", "/")


def _line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, max(0, offset)) + 1


def detect_frameworks(file_paths: list[str], file_texts: dict[str, str]) -> list[str]:
    joined_paths = "\n".join(file_paths).lower()
    config_blobs = []
    for k, v in file_texts.items():
        low = k.lower().rsplit("/", 1)[-1]
        if low in ("package.json", "pom.xml", "build.gradle", "requirements.txt", "pyproject.toml", "go.mod", "composer.json"):
            config_blobs.append(v[:16000].lower())
    joined_configs = "\n".join(config_blobs)

    checks = [
        ("Next.js", '"next"' in joined_configs or "next.config" in joined_paths),
        ("React", '"react"' in joined_configs or ".tsx" in joined_paths or ".jsx" in joined_paths),
        ("Vue", '"vue"' in joined_configs or ".vue" in joined_paths),
        ("Vite", '"vite"' in joined_configs or "vite.config" in joined_paths),
        ("NestJS", "@nestjs/" in joined_configs or ".controller.ts" in joined_paths),
        ("Spring Boot", "spring-boot" in joined_configs or "@restcontroller" in "\n".join(v[:2000].lower() for k, v in file_texts.items() if k.endswith(".java"))),
        ("FastAPI", "fastapi" in joined_configs),
        ("Flask", "flask" in joined_configs),
        ("Django", "django" in joined_configs or "urls.py" in joined_paths),
        ("Express", '"express"' in joined_configs),
        ("Prisma", "schema.prisma" in joined_paths or '"@prisma/client"' in joined_configs),
        ("PostgreSQL", "postgres" in joined_configs or "psycopg" in joined_configs or "pg" in joined_configs and "package.json" in joined_configs),
        ("Playwright", "playwright" in joined_configs),
    ]
    return [name for name, hit in checks if hit]


def analyze_repository(file_texts: dict[str, str], all_paths: list[str]) -> dict[str, Any]:
    """Analyze repository text files into structured QA context."""
    endpoints: list[dict[str, Any]] = []
    seen_ep: set[tuple[str, str]] = set()
    frontend_routes: list[dict[str, Any]] = []
    seen_fe_routes: set[str] = set()
    frontend_api_calls: list[str] = []
    auth_indicators: list[str] = []
    rbac_guards: list[str] = []
    validation_hints: list[str] = []
    ui_selectors: list[dict[str, str]] = []
    seen_selectors: set[tuple[str, str]] = set()
    data_models: list[str] = []
    existing_tests: list[str] = []
    openapi_files: list[str] = []

    def _add_endpoint(method: str, path: str, fpath: str, line: int, guard: str | None = None) -> None:
        m = method.upper()
        if m == "REQUEST":
            m = "ANY"
        clean_path = (path or "/").strip()
        if not clean_path.startswith("/"):
            clean_path = "/" + clean_path
        key = (m, clean_path)
        if key in seen_ep or len(endpoints) >= 120:
            return
        seen_ep.add(key)
        endpoints.append({
            "method": m,
            "path": clean_path,
            "file": fpath,
            "line": line,
            "authGuard": guard or None,
        })

    for path in all_paths:
        low = path.lower()
        if TEST_PATH_RE.search(path) and len(existing_tests) < 60:
            existing_tests.append(path)
        if re.search(r"(openapi|swagger)\.(ya?ml|json)$", low):
            openapi_files.append(path)
        # Next.js App Router pages
        m_next_page = re.search(r"(?:^|/)app/(.+?)/page\.(tsx|jsx|ts|js)$", path)
        if m_next_page:
            route = "/" + re.sub(r"\([^)]+\)/?", "", m_next_page.group(1)).strip("/")
            route = route if route != "/" else "/"
            if route not in seen_fe_routes and len(frontend_routes) < 60:
                seen_fe_routes.add(route)
                frontend_routes.append({"route": route, "file": path, "kind": "next-app"})
        elif re.search(r"(?:^|/)app/page\.(tsx|jsx|ts|js)$", path):
            if "/" not in seen_fe_routes:
                seen_fe_routes.add("/")
                frontend_routes.append({"route": "/", "file": path, "kind": "next-app"})
        # Next.js Pages Router
        m_pages = re.search(r"(?:^|/)pages/(.+?)\.(tsx|jsx|ts|js)$", path)
        if m_pages and not path.startswith("pages/api/") and "/pages/api/" not in path:
            raw_r = m_pages.group(1)
            if not raw_r.startswith("_"):
                route = "/" + re.sub(r"/?index$", "", raw_r).strip("/")
                if route not in seen_fe_routes and len(frontend_routes) < 60:
                    seen_fe_routes.add(route)
                    frontend_routes.append({"route": route, "file": path, "kind": "next-pages"})

    for fpath, text in file_texts.items():
        if not text:
            continue
        low_path = fpath.lower()
        dot = low_path.rfind(".")
        ext = low_path[dot:] if dot >= 0 else ""

        # File-level auth indicator
        file_guards = [m.group(0).strip() for m in _AUTH_GUARD_RE.finditer(text)]
        first_guard = file_guards[0][:80] if file_guards else None
        if file_guards and fpath not in auth_indicators and len(auth_indicators) < 30:
            auth_indicators.append(fpath)
        for g in file_guards[:5]:
            entry = f"{fpath}: {g[:90]}"
            if entry not in rbac_guards and len(rbac_guards) < 40:
                rbac_guards.append(entry)

        # Validation hints
        for vm in _VALIDATION_RE.finditer(text):
            snippet = f"{fpath}:{_line_of(text, vm.start())} {vm.group(0).strip()[:80]}"
            if snippet not in validation_hints and len(validation_hints) < 40:
                validation_hints.append(snippet)

        # Next.js App Router API route.ts
        m_next_api = re.search(r"(?:^|/)app/(api/.*)/route\.(ts|js|tsx|jsx)$", fpath)
        if m_next_api:
            api_path = "/" + m_next_api.group(1).strip("/")
            methods = [mm.group(1) for mm in _NEXT_EXPORT_METHOD_RE.finditer(text)] or ["ANY"]
            for method in methods:
                _add_endpoint(method, api_path, fpath, 1, first_guard)

        # Next.js Pages API route
        m_pages_api = re.search(r"(?:^|/)pages/(api/.*)\.(ts|js|tsx|jsx)$", fpath)
        if m_pages_api:
            api_path = "/" + re.sub(r"/?index$", "", m_pages_api.group(1)).strip("/")
            _add_endpoint("ANY", api_path, fpath, 1, first_guard)

        # Spring Boot Controllers
        if ext in (".java", ".kt"):
            cm = _SPRING_CLASS_MAP_RE.search(text)
            class_prefix = cm.group(1) if cm else ""
            for mm in _SPRING_METHOD_MAP_RE.finditer(text):
                verb = mm.group(1).upper()
                sub = mm.group(2) or ""
                if verb == "REQUEST" and not sub and mm.start() == (cm.start() if cm else -1):
                    continue
                line_no = _line_of(text, mm.start())
                local_ctx = text[max(0, mm.start() - 200):mm.end() + 200]
                local_guard = _AUTH_GUARD_RE.search(local_ctx)
                _add_endpoint(
                    verb,
                    _join_route(class_prefix, sub),
                    fpath,
                    line_no,
                    local_guard.group(0)[:80] if local_guard else first_guard,
                )
            for em in _JPA_ENTITY_RE.finditer(text):
                name = em.group(1) or em.group(2)
                if name and name not in data_models and len(data_models) < 40:
                    data_models.append(name)

        # FastAPI / Flask
        if ext == ".py":
            prefix_m = re.search(r'APIRouter\([^)]*prefix\s*=\s*["\']([^"\']+)["\']', text)
            prefix = prefix_m.group(1) if prefix_m else ""
            for fm in _FASTAPI_ROUTE_RE.finditer(text):
                line_no = _line_of(text, fm.start())
                local_ctx = text[fm.start():fm.end() + 240]
                local_guard = _AUTH_GUARD_RE.search(local_ctx)
                _add_endpoint(
                    fm.group(1),
                    _join_route(prefix, fm.group(2)),
                    fpath,
                    line_no,
                    local_guard.group(0)[:80] if local_guard else first_guard,
                )
            if low_path.endswith("urls.py"):
                for dm in _DJANGO_PATH_RE.finditer(text):
                    _add_endpoint("ANY", "/" + dm.group(1).lstrip("/"), fpath, _line_of(text, dm.start()), first_guard)

        # Express / Fastify / NestJS
        if ext in (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"):
            for em in _EXPRESS_ROUTE_RE.finditer(text):
                line_no = _line_of(text, em.start())
                local_ctx = text[em.start():em.end() + 180]
                local_guard = _AUTH_GUARD_RE.search(local_ctx)
                _add_endpoint(
                    em.group(1),
                    em.group(2),
                    fpath,
                    line_no,
                    local_guard.group(0)[:80] if local_guard else first_guard,
                )
            nc = _NEST_CTRL_RE.search(text)
            if nc:
                ctrl_prefix = nc.group(1) or ""
                for nm in _NEST_METHOD_RE.finditer(text):
                    line_no = _line_of(text, nm.start())
                    local_ctx = text[max(0, nm.start() - 180):nm.end() + 180]
                    local_guard = _AUTH_GUARD_RE.search(local_ctx)
                    _add_endpoint(
                        nm.group(1),
                        _join_route(ctrl_prefix, nm.group(2) or ""),
                        fpath,
                        line_no,
                        local_guard.group(0)[:80] if local_guard else first_guard,
                    )
            for rr in _REACT_ROUTE_RE.finditer(text):
                rpath = rr.group(1)
                if rpath and rpath not in seen_fe_routes and len(frontend_routes) < 60:
                    seen_fe_routes.add(rpath)
                    frontend_routes.append({"route": rpath, "file": fpath, "kind": "react-router"})
            for fc in _FETCH_CALL_RE.finditer(text):
                call_url = fc.group(1)
                if call_url.startswith("/api/") or "/api/" in call_url:
                    if call_url not in frontend_api_calls and len(frontend_api_calls) < 50:
                        frontend_api_calls.append(call_url)

        # UI selectors for resilient Playwright tests
        if ext in (".jsx", ".tsx", ".vue", ".svelte", ".html"):
            for tid in _TEST_ID_RE.finditer(text):
                val = tid.group(1)
                key = ("testId", val)
                if key not in seen_selectors and len(ui_selectors) < 80:
                    seen_selectors.add(key)
                    ui_selectors.append({"kind": "testId", "value": val, "file": fpath})
            for al in _ARIA_LABEL_RE.finditer(text):
                val = al.group(1)
                key = ("ariaLabel", val)
                if key not in seen_selectors and len(ui_selectors) < 80:
                    seen_selectors.add(key)
                    ui_selectors.append({"kind": "ariaLabel", "value": val, "file": fpath})
            for nm in _INPUT_NAME_RE.finditer(text):
                val = nm.group(1)
                key = ("name", val)
                if key not in seen_selectors and len(ui_selectors) < 80:
                    seen_selectors.add(key)
                    ui_selectors.append({"kind": "name", "value": val, "file": fpath})

        # Prisma / SQL models
        if low_path.endswith(".prisma"):
            for pm in _PRISMA_MODEL_RE.finditer(text):
                if pm.group(1) not in data_models and len(data_models) < 40:
                    data_models.append(pm.group(1))
        elif ext == ".sql":
            for sm in _SQL_TABLE_RE.finditer(text):
                if sm.group(1) not in data_models and len(data_models) < 40:
                    data_models.append(sm.group(1))

    frameworks = detect_frameworks(all_paths, file_texts)
    readme_text = next(
        (v for k, v in file_texts.items() if k.lower().rsplit("/", 1)[-1] in ("readme.md", "readme.txt")),
        "",
    )
    detected_apis = [f"{ep['method']} {ep['path']}" for ep in endpoints]
    detected_routes = [r["route"] for r in frontend_routes]

    return {
        "frameworks": frameworks,
        "endpoints": endpoints,
        "detectedApis": detected_apis[:80],
        "frontendRoutes": frontend_routes,
        "detectedRoutes": detected_routes[:60],
        "frontendApiCalls": frontend_api_calls,
        "authIndicators": auth_indicators,
        "rbacGuards": rbac_guards,
        "validationHints": validation_hints,
        "uiSelectors": ui_selectors,
        "dataModels": data_models,
        "existingTests": existing_tests,
        "openapiFiles": openapi_files,
        "readmeExcerpt": readme_text[:3000],
    }
