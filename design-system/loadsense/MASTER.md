# LoadSense Design System — Harmonious Monochrome (Bright & Dark Mode)

## 1. Visual Philosophy
- **Style:** Minimalism & Swiss Style / Harmonious Monochrome (inspired by TestSprite Studio, Vercel, Linear).
- **Zero AI Clutter:** No pastel mint gradients, no heavy drop shadows, no decorative emojis (`✦`, `⚡`, `🤖`, `🐢`, `🚀`).
- **Grid & Borders:** Architectural `1px solid var(--border-hairline)` separation, technical `4px–6px` border radius, crisp whitespace.
- **Typography:** `Inter` / `IBM Plex Sans` for UI copy (`line-height: 1.55`), `JetBrains Mono` (`font-variant-numeric: tabular-nums`) for URLs, HTTP status codes, latencies, throughput, and Test Case IDs.

## 2. Monochrome Polarity Tokens

| Token | Bright Mode (`light`) | Dark Mode (`dark`) | Purpose |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FFFFFF` | `#0C0C0E` | Primary background canvas |
| `--bg-subtle` | `#F8F8FA` | `#131316` | Sidebar, secondary panes, code blocks |
| `--bg-muted` | `#F1F1F4` | `#1C1C21` | Hover surfaces, badges, segmented tracks |
| `--bg-inverse` | `#141417` | `#EDEDEF` | Primary CTA buttons & active pills |
| `--fg-primary` | `#141417` | `#EDEDEF` | Primary headings and body text (>15:1 contrast) |
| `--fg-secondary` | `#52525B` | `#A1A1AA` | Secondary labels and descriptions (>7:1 contrast) |
| `--fg-tertiary` | `#71717A` | `#71717A` | Timestamps and subtle metadata |
| `--fg-on-inverse` | `#FFFFFF` | `#0C0C0E` | Text inside primary CTA buttons |
| `--border-hairline` | `#E6E6EB` | `#242429` | 1px structural borders |
| `--border-strong` | `#141417` | `#EDEDEF` | Keyboard focus ring & active borders |

## 3. Semantic Status Accents (Strictly Functional)
- `--status-pass`: `#15803D` (light) / `#4ADE80` (dark)
- `--status-fail`: `#B91C1C` (light) / `#F87171` (dark)
- `--status-warn`: `#B45309` (light) / `#FBBF24` (dark)

## 4. Accessibility & Interaction Rules
- Minimum `4.5:1` text contrast in both Bright and Dark modes.
- Visible `2px solid var(--border-strong)` keyboard focus outline (`outline-offset: 2px`).
- Strictly use `1.5px`-stroke SVG icons from `frontend/src/components/Icons.jsx`.
- Respect `@media (prefers-reduced-motion: reduce)`.
- Responsive targets verified at `1440px`, `1024px`, `768px`, and `390px` with zero horizontal scroll.
