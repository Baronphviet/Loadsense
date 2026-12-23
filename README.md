# LoadSense — Nền tảng Kiểm thử Tự hành & Hiệu năng Web/API Tích hợp AI

**LoadSense** là nền tảng kiểm thử tự hành (Autonomous Browser & API Testing) kết hợp kiểm thử tải/hiệu năng **Zero-Code**, kiến trúc **Boundary – Control – Entity (BCE)**, vận hành theo luồng **Agent-First TestSprite v4** (Tài liệu cố định + Test Agent tương tác trực tiếp với trình duyệt Playwright Chromium).

> **Tích hợp AI bên thứ ba (NVIDIA Cloud AI / OpenAI-compatible):** LoadSense sử dụng API LLM chuẩn OpenAI (mặc định **NVIDIA Cloud AI — NVIDIA Nemotron**, hỗ trợ cấu hình trung lập qua `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_SECONDS` hoặc fallback `NVIDIA_*`) cho Project Agent Chat, Dynamic Test Planner, Smart Mock-Data, AI Bottleneck/Run Synthesizer và Doc Assistant.

---

## Tính năng chính

### 1. Không gian làm việc Agent-First (TestSprite v4 Workflow)
- **Workspace phân cấp rõ ràng:** `Bắt đầu` (checklist hướng dẫn), `Tổng quan` (Home), `Tất cả Dự án`, `Lịch sử Chạy`, `Cài đặt`, `Dự án gần đây` và `Tài liệu` (Help Center 22 bài viết kèm trợ lý AI `Ctrl+K`).
- **Tạo dự án từ Draft không cần URL trước (`+ Dự án mới`):** Người mới có thể hỏi Agent về nghiệp vụ/kịch bản test trước khi nhập URL, hoặc dán URL ứng dụng (`http://localhost:<PORT>`, URL SPA có `#/`, URL staging/public), gắn GitHub Repository (Public/PAT mã hóa AES-256-GCM trong Secret Vault), PRD/OpenAPI và tài khoản RBAC (`SecretCard`).
- **Khung Tài liệu Cố định (`ProjectDocsPanel`):** Luôn đồng bộ hướng dẫn theo từng giai đoạn của dự án (`DRAFT` → `EXPLORED` → `PLAN_PROPOSED` → `READY` → `HAS_RUNS`) ngay cạnh khung Chat.
- **Split-Pane Workspace:**
  - **Cột trái (`ProjectAgentChat`):** Chat hội thoại, khám phá ứng dụng, thay thế/tinh chỉnh kế hoạch (`MODIFY_PLAN_BY_CHAT`), đính kèm nguồn ngữ cảnh (`Sources`), bảng Markdown và thanh tiến trình trực tiếp (`.sticky-run-bar`).
  - **Cột phải (Tab cố định & Tài nguyên):** 4 tab cố định của Agent (`Tài liệu`, `Thiết lập`, `Khám phá`, `Kế hoạch`) kết hợp tab tài nguyên mở kèm (`Sources`, `Test Cases`, `Test Runs`, `Insights`).

### 2. Autonomous Playwright Browser Agent & Rà soát 6 Miền (`pw_worker.mjs` + `vulnerability_auditor.py`)
- **Khám phá & Thực thi trình duyệt thật (Chromium):** Thu thập DOM hiển thị (`isTrulyVisible`, tự loại input ẩn framework), ưu tiên selector `:visible`, tự đóng banner cản đường, hỗ trợ SPA routing (`#/` và `waitForURL`), đồng thời khử trùng lặp route sau redirect.
- **Sinh mã Playwright sạch:** Tự động sinh test script `@playwright/test` chuẩn cú pháp (hỗ trợ `expect`, `toHaveURL(new RegExp(...))`, thoát chuỗi an toàn).
- **Rà soát bằng chứng đa miền (`FindingEvidencePanel`):** Kiểm tra HTTP 4xx/5xx, Soft-200 error page, Console/Runtime JS exceptions, CORS/Cookie/Security headers, `X-Powered-By` (gộp theo host), tràn khung ngang/nút thiếu `aria-label` (A11y), tốc độ phản hồi/API gọi lặp, đồng thời lọc bỏ nhiễu chặn tài nguyên từ inspector/bên thứ 3.
- **Bản đồ hành động (`AgentActionGraph`) & Báo cáo AI (`AiRunReportPanel`):** Hiển thị cây điều hướng đa route từ `step_events` & `finalUrl`, gom cụm nguyên nhân gốc (`Root-Cause Issue Clusters`), ma trận độ phủ Use Case, chỉ số `qualityScore` / `Release Readiness` và xuất báo cáo HTML / In PDF.

### 3. Kiểm thử Tải & Hiệu năng Zero-Code (Load Testing Lab)
- **Kiểu tải đa dạng (`loadProfile`):** `CONSTANT`, `RAMP_UP`, `STEP_STRESS`, `SPIKE` (1–300 VUs, 1–600s, tối đa 500 RPS/test) và **Scenario Chaining** (0–3 bước trích xuất biến `{{var}}`).
- **Smart Mock-Data:** Sinh dữ liệu giả lập từ JSON Schema qua AI, kiểm định lại bằng `core-engine` và xoay vòng payload khi chạy.
- **Giám sát Realtime & Early Anomaly Detection:** STOMP WebSocket + REST incremental polling (`afterElapsed`), tính `p50`/`p95`/`p99`/`max`, `intervalP95Ms`, `intervalErrorRate`, `errorBreakdown` và tự động dừng bảo vệ khi vượt ngưỡng bất thường.

---

## Chạy nhanh bằng Docker Compose (Hỗ trợ test `localhost`)

Yêu cầu **Docker + Docker Compose**. Trên Linux, `core-engine`, `ai-service` và `frontend` chạy ở chế độ `network_mode: host` (cùng PostgreSQL publish tại `127.0.0.1:5432`) giúp **Core Engine** và **Playwright Browser Agent** kết nối trực tiếp tới mọi ứng dụng đang chạy trên `localhost` / `127.0.0.1` của máy host (ví dụ Vite `:5173`, Next.js `:3001`, FastAPI `:8000`...) mà không bị chặn bởi firewall bridge Docker.

1. Sao chép và cấu hình biến môi trường:
   ```bash
   cp .env.example .env
   ```
   Đặt `NVIDIA_API_KEY` (hoặc `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`), `AI_SERVICE_TOKEN` ngẫu nhiên và mật khẩu DB/JWT riêng nếu triển khai ngoài môi trường phát triển.
2. Build và khởi chạy toàn bộ stack:
   ```bash
   docker compose --env-file .env -f infra/docker-compose.yml up --build -d
   ```
3. Các địa chỉ mặc định:
   - **Giao diện LoadSense:** `http://localhost:3000`
   - **Core Engine API / Health:** `http://localhost:8080/api/health`
   - **Target Demo nội bộ (kiểm thử nhanh):** `http://localhost:8080/demo/echo` (hỗ trợ `delayMs=0..1000`, `status=200|201|400|500`)
   - **AI Service nội bộ:** `http://127.0.0.1:18000` (tách khỏi cổng `:8000` để không đụng dev server của người dùng)
   - **PostgreSQL:** `127.0.0.1:5432` (database mặc định `loadsense`)

Dừng hệ thống nhưng **giữ nguyên dữ liệu lịch sử & dự án** (tuyệt đối không thêm `-v` nếu cần giữ DB):
```bash
docker compose --env-file .env -f infra/docker-compose.yml down
```

---

## Phát triển cục bộ & Kiểm thử tự động

Yêu cầu: **JDK 17**, **Maven 3.9+**, **Node 20/22 LTS**, **pnpm**, **Python 3.10+**.

```bash
# 1. Cú pháp Playwright worker & Kiểm thử Frontend
node --check ai-service/app/pw_worker.mjs
cd frontend && corepack enable && pnpm install --frozen-lockfile
pnpm lint && pnpm build && node --test src/reportModel.test.js

# 2. Kiểm thử Core Engine (Java 17 / Spring Boot + Flyway V1–V11)
mvn -B -f core-engine/pom.xml test

# 3. Kiểm thử AI Service (Python unittest)
cd ai-service && python3 -m unittest discover -s tests -v
```

Benchmark tải & độ trễ STOMP (`scripts/benchmark.mjs`):
```bash
BASE_URL=http://localhost:8080 node scripts/benchmark.mjs
```

---

## Kiến trúc & Bảo mật

```mermaid
flowchart LR
  UI[Frontend React / Vite / Chart.js] -->|REST + JWT| Boundary[Boundary: REST Controllers]
  UI -->|STOMP + JWT| WS[WebSocket Boundary]
  Boundary --> Control[Control: Services / Load Engine]
  Control --> Entity[Entity: JPA / PostgreSQL + Flyway V1-V11]
  Control -->|Java HttpClient / TargetPolicy| Target[Target App - localhost hoặc Public URL]
  Control -->|REST / NDJSON Stream| AI[AI Service: FastAPI + Playwright pw_worker]
  AI -->|Chromium| Target
```

- **Chống SSRF & Quản lý Host (`TargetPolicy`):** Phân biệt `allowedHosts` (cho phép `localhost`, `127.0.0.1`, `host.docker.internal` cấu hình sẵn trong môi trường local) với host public bên ngoài (bắt buộc phân giải về IP công khai hợp lệ, chặn IP nội bộ/metadata `169.254.*`). Cho phép URL SPA chứa `#/` fragment.
- **Bảo mật Secret Vault:** GitHub PAT và mật khẩu tài khoản test RBAC được mã hóa AES-256-GCM và tuyệt đối không gửi ra trình duyệt hoặc đưa vào log/báo cáo AI.
- Xem chi tiết thêm tại [docs/architecture.md](docs/architecture.md), [docs/api.md](docs/api.md), [docs/openapi.json](docs/openapi.json), [docs/requirements.md](docs/requirements.md) và [docs/validation.md](docs/validation.md).
