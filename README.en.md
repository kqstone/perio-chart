<p align="center">
  <img src="apps/website/public/logo.svg" alt="PerioChart logo" width="96" />
</p>

<h1 align="center">PerioChart</h1>

<p align="center">
  <a href="README.md">中文</a> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@kqstone/perio-chart"><img src="https://img.shields.io/npm/v/@kqstone/perio-chart" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  <a href="https://github.com/kqstone/perio-chart/actions/workflows/ci.yml"><img src="https://github.com/kqstone/perio-chart/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
</p>

<p align="center">
  <a href="https://periochart.gingiva.top:18443"><strong>Live Demo</strong></a> ·
  <a href="https://periochart.gingiva.top:18443/docs"><strong>Developer Docs</strong></a> ·
  <a href="https://periochart.gingiva.top:18443/dsl/en">PerioDSL 2.0</a> ·
  <a href="https://periochart.gingiva.top:18443/plugin">Browser Extension</a>
</p>

A periodontal charting tool. It records probing depth (PD), gingival margin (GM), bleeding on probing (BOP), plaque index (PI), mobility (MOB) and furcation involvement (FURC) at six sites per tooth for the full dentition, plus optional keratinized tissue width (KTW, displayed as KMW for implants) and suppuration (SUP). It then works out per-exam statistics and a PRA reference stratification. Repeat exams appear in a dual-column trends view, and everything prints on one A4 page. The npm component package is at 2.1.0 (including the `/dsl` and `/package` subpaths with built-in PerioDSL 2.0).

The repo ships in a few forms; pick the one that fits:

- **Web version (self-hosted with Docker)** — multi-user, with registration and login. Each user sees only their own patients. Meant for a department or a few people sharing one server.
- **Windows all-in-one server** — one Windows machine acts as the server (front end, back end and SQLite in a single install); other machines on the local network register and log in from a browser, no Docker needed. See [apps/windows-server/README.md](apps/windows-server/README.md) (Chinese).
- **Desktop version (Windows client)** — single machine, data in a local SQLite file, no account needed; it can also log in to a self-hosted server and sync both ways. See [apps/desktop/README.md](apps/desktop/README.md) (Chinese).
- **Android version** — charting on a phone, with offline voice dictation. Speech recognition runs on the device; turning the transcript into chart entries needs an LLM API you configure yourself (see below). See [apps/mobile/README.md](apps/mobile/README.md) (Chinese).
- **npm package `@kqstone/perio-chart`** — embed the chart components in your own record system. Storage and accounts are up to the host app; the components make no network requests and have no account system of their own. See [packages/perio-chart/README.md](packages/perio-chart/README.md).
- **Browser extension** — from a page on a controlled intranet, one click opens the local desktop app with the patient carried over. Public copy is on the website's extension page; internal notes are in [apps/browser-extension/README.md](apps/browser-extension/README.md) (Chinese).

![Periodontal chart with six-site PD, GM and BOP recordings](apps/website/public/chart.png)

*Screenshots show a fictional case.*

## Promo video

<p align="center">
  <a href="https://periochart.gingiva.top:18443/#promo">
    <img src="apps/website/public/videos/promo-poster.jpg" alt="PerioChart 2.0 promo video (48s, live cursor-follow entry, upbeat music and Chinese captions)" width="760" />
  </a>
</p>

<p align="center">
  ▶ <a href="https://periochart.gingiva.top:18443/#promo"><strong>Watch on the website (48s · captions &amp; upbeat BGM)</strong></a> ·
  <a href="apps/website/public/videos/promo.mp4">Repo MP4 file</a> ·
  <a href="https://periochart.gingiva.top:18443/#videos">10-chapter tutorial</a>
</p>

*GitHub Markdown does not inline-play repo-relative `.mp4` files — click the poster or links above to watch. All visuals show a fictional, de-identified case.*

## Features

- Full dentition, six sites per tooth: PD (0–19 mm), GM (-19–19 mm), BOP, PI, MOB (0–3), FURC (0–4), and tooth type (missing, implant, etc.); hovering a row label shows its English full name. An entry cursor highlights the active tooth column and metric row with customizable entry order. Blank is never zero: unrecorded/unexamined states use `null`, strictly distinct from an explicitly recorded `0` or examined-negative. Display-to-field mapping (field names unchanged): GM is stored in `recession_buccal/lingual`, PI in `plaque`, MOB in `mobility`, FURC in `furcation_buccal/lingual`.
- Optional KTW and SUP: KTW (keratinized tissue width, displayed as KMW for implants) is one buccal value per tooth, 0–15 mm, with unrecorded (`null`) strictly distinct from a measured 0; ≥2 mm renders in the normal color, 1 mm in amber, 0 in bold red. On the tooth chart a pink dashed buccal line marks the mucogingival junction (with no number shown): the central site is an exact anchor at `GMmid + KTW` (blank GM counts as 0), side sites converge using half the GM difference clamped at their own GM (`max(GMside, dMid + 0.5 × (GMside − GMmid))`), and consecutive knots are joined by a sampled monotone cubic smooth curve floor-clamped against the linearly interpolated GM line so the curve never crosses coronal to GM. Right quadrants mirror distal→center→mesial, adjacent teeth connect segment-end to segment-start, and the line breaks at unrecorded/missing/bridge/removable teeth. SUP (suppuration) is a single-side three-site boolean: absent/`null` means unexamined, all-negative means examined and negative, and the two are never conflated. A positive SUP is a yellow diamond, distinct from the orange plaque dot; a site positive for both BOP and SUP shows the yellow mark over the red circle. BOP shares the single-side unexamined semantics, and PI keeps per-site 4-site unexamined semantics.
- Default entry items: a new chart still shows the original six items (PD, GM, BOP, PI, MOB, FURC) by default — KTW/SUP do not appear unless a chart already has KTW/SUP data, in which case those rows reveal themselves. The settings page has eight checkboxes for the default entry items applied to new charts; each chart can also be adjusted on its own from the entry-items control at the top right, affecting that chart only.
- PerioDSL 2.0 and signed extensions (`@kqstone/perio-chart/dsl`): the core ships zero extension content, exposing only the unified v1 extension interface and `@ext.<id>` namespace hooks, with `strict`/`lenient` parsing, Flat/Compact Canonical round-trip serialization, and structured diagnostics; `preset normal` defaults to `PD 2,1,2` and `GM -2,-1,-2` (excluding KTW) and rejects legacy aliases. Optional extensions are signed `.pdslx` packages loaded from an in-app extension catalog UI (NAS mirror first with GitHub fallback) supporting enable/disable/uninstall with consent audit, plus offline file import and URL download. Web/Server deployments are admin-managed; desktop/mobile users may opt in with enhanced disclosure and informed consent.
- New charts: choosing "new" carries over only the tooth types (missing, implant, etc.) from the most recent exam, with all measurements blank; choosing "copy" duplicates the whole chart, unchanged.
- Per-exam statistics: BOP %, sites with PD ≥ 4 mm / ≥ 5 mm / ≥ 6 mm, plaque control record (PCR), missing-tooth count, and a simplified PSR by sextant (six 0–4 sextant scores and the highest sextant only — no total score, no risk grade). When KTW/SUP data exists, KTW mean, counts of teeth <2 mm and =0, coverage, and the SUP positive rate are shown as well.
- PRA reference stratification (Lang & Tonetti 2003): six parameters graded low/moderate/high against the literature thresholds, an overall reference grade and the literature-suggested recall interval. Bone loss percentage, smoking and systemic factors are recorded per exam, so an old result does not change when newer values are entered. If those three are missing, the result is only partial.
- This is a recording and statistics tool for periodontal examination data. It is not a medical device and does not provide diagnosis or treatment. Statistics and the PRA reference stratification are not diagnostic or treatment advice; clinical decisions remain with the treating professional. Terms and privacy policy for the web version are at `/terms/en` and `/privacy/en` on the website.
- Trends across exams (dual-column view): a compact top metric strip summarizes indicator changes (BOP/SUP positive rates, PCR, PD mean and deep-site counts, KTW mean, and more), the left column switches exam dates, and the right read-only tooth chart highlights a clicked tooth for per-tooth comparison.
- Merged exams: several exams of one patient can be multi-selected into a merged view (the definition is stored in the database and derived on read). Site conflicts default to the most severe value and can be overridden item by item; printing and trends count only the merged item, not the source exams again. A merged view can be exported as a QR snapshot but cannot be imported by scanning.
- Printing (print layout v4): chart, statistics and PRA on a single A4 portrait page, the chart scaled up to fill the page — PRA radar on the left, the six indicators centered on the right, missing-tooth and PSR statistics stacked at the right (PSR as 3×2), plain white, one page. Empty patient fields print as "unknown" rather than being hidden. The printout adds a derived CAL row (= PD + GM, blank when either side is blank); entry UIs do not show CAL. On the desktop, printing uses a single pdfjs-rendered preview dialog with printer, copies, page range, color/black-and-white, duplex and paper size all in that one dialog; the PDF is never written to disk, and the print audit callback records exactly what was printed.
- QR exchange: a chart can be encoded as a QR code, scanned in on a phone, or read on the desktop with a USB barcode scanner in keyboard-wedge mode. The current encoder emits `PC1:` v4 (extending v3 with explicit unexamined state for BOP/PI); the decoder accepts v1 / v2 / v3 / v4.
- Import/export: exports default to `.perio` archive packages (plain-text blocks with readable PerioDSL clinical body; the five PII fields name/record no./phone/ID card/birth date are passphrase-encrypted by default via PBKDF2+AES-256-GCM, optional gzip, SHA-256 checksum; JSON export is retired). Import accepts `.perio`/`.perio.gz`, single-chart `.perio`, patient JSON v1–v4, multiple files, and `periochart.flat.v3`. Repeat exams of the same patient are clustered automatically, imported PD=0 is treated as unrecorded, and a record-number clash prompts to overwrite or renumber instead of silently overwriting. Exam snapshots carry cigarettes/day and HbA1c (`@meta cigs=/hba1c=`, legacy tiers still readable).
- Auto-fill: when only part of the chart was dictated or entered, unmentioned sites can be filled with default values. Two separate switches control unmentioned teeth and unmentioned sites on mentioned teeth. It only fills blanks and never overwrites recorded values.
- Android voice entry: offline Chinese speech recognition (SenseVoice; the model is downloaded in the app), transcribed once on release with no live preview, then converted into **PerioDSL 2.0** chart entries by an LLM (Compact Canonical read context by default, supporting `preset normal` with `PD 2,1,2` / `GM -2,-1,-2`, `seq @d2m/@m2d` across all 8 metrics, KTW/SUP, and relative adjustments; legacy aliases rejected). You supply an OpenAI-compatible endpoint and API key in the settings; without one, entry is by touch and typed text only.
- Desktop login sync & SSO: the desktop app can log in to a self-hosted server (Docker or the Windows all-in-one server) and sync patients and charts both ways, incrementally; without login it is purely local. Sync must be enabled on the server side (see below), and optional SSO login is supported while keeping local login available.
- Admin and backups: admin accounts can only enter the standalone admin console at `/admin/` and cannot log in to the workbench (mutually exclusive roles, enforced server-side). The console manages users, the extension catalog, registration and sync settings, and data backup/restore (automatic backups, a selectable backup folder, upload/download, verified restore with an automatic pre-restore backup).

![PRA reference stratification radar chart (fictional case)](apps/website/public/pra-radar.png)

![Dual-column indicator trends workbench and per-tooth comparison (fictional case)](apps/website/public/stats-trends.png)

## Getting started

### Docker (web version)

Three services — `db` (PostgreSQL), `api` (FastAPI + account-kit) and `web` (nginx serving the website and workbench, proxying the API). Only `web` exposes an HTTP port (8080 by default):

```bash
git clone https://github.com/kqstone/perio-chart.git
cd perio-chart
cp example.env .env   # change the passwords in it
docker compose up -d
```

Open `http://<host>:8080` for the website, then follow the link to the workbench, or go straight to `http://<host>:8080/app/` to register and log in. Each user only sees their own patients.

Things worth knowing:

- **First admin**: `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` in `.env` are only used to create an admin while none exists; you can remove those lines afterwards. `JWT_SECRET` / `SECRET_KEY` are required — set them to random strings. Admins can only enter the `/admin/` console and cannot log in to the workbench; register a separate regular account for charting.
- **Registration codes**: on by default (`PERIO_REQUIRE_EMAIL_CODE=true`), sent via the `SMTP_*` settings in `.env`. For an intranet deployment without outbound mail, set `PERIO_REQUIRE_EMAIL_CODE=false`: registration then needs no code and no SMTP, the email address is still required but unverified, and forgotten passwords are reset by an admin instead of by email.
- **Registration approval**: by default new accounts work immediately. An admin can switch to approval-required or close registration in the `/admin/` console, effective right away. `PERIO_REQUIRE_APPROVAL` / `PERIO_ALLOW_REGISTER` only set the initial defaults.
- **Desktop sync**: `SYNC_ENABLED` defaults to off in the root `example.env`; set `SYNC_ENABLED=true` in `.env` and restart the api to let desktop apps log in and sync. The Windows all-in-one server's bundled `example.env` defaults it on.
- **Database variables**: `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` only take effect when the data volume is first initialized. Editing `.env` later does not change the database account.
- **Data and backups**: data lives in the `perio-db` volume; keep it when upgrading. The api container runs database migrations on start (two Alembic chains: account-kit and business tables). Admins can back up and restore from `/admin/` (in Docker the backup directory is the `./backups` mount in `docker-compose.yml` — create it before first start). Manual backup also works: `docker exec perio-chart-db pg_dump -U perio perio > backup.sql`. PostgreSQL is only on the compose network.
- **HTTPS**: the container serves plain HTTP. That is fine on a LAN or over Tailscale. For a public domain, put a reverse proxy in front for TLS, e.g. Caddy: `perio.example.com { reverse_proxy 127.0.0.1:8080 }`.
- **Image tags**: two images, `ghcr.io/kqstone/perio-chart-api` and `ghcr.io/kqstone/perio-chart-web`. Pushes to `main` publish `latest` and `sha-<short>` (amd64 + arm64); a `v*` tag publishes only the npm package and produces no Docker image, and there are no semver image tags. The bundled `docker-compose.yml` uses `latest`; pin a `sha-<short>` tag for a fixed version.

### Desktop and Android downloads

Every `main` update automatically publishes one unified bundle release (`bundle-*`, marked as GitHub Latest, not a prerelease) on the [Releases](https://github.com/kqstone/perio-chart/releases) page; take the newest one — it contains everything:

- `docker-compose.yml` + `example.env` — the Docker deployment files.
- Windows server: `PerioChart-Server-Setup-*.exe`, the all-in-one install; after setup, register and log in over the local network by IP.
- Windows client: `perio-chart-client-*-setup.exe`. The installer is not code-signed, so Windows may show a SmartScreen prompt on first run; continue once you have confirmed the source.
- Android: `perio-chart-mobile-*.apk`, install directly. The offline speech model and the LLM API are configured in the app settings (see Features).

When a package did not change in a given update, the bundle carries the previous build of that installer (marked rebuilt / copied in the release notes and `release-manifest.json`).

### Using the npm package

```bash
pnpm add @kqstone/perio-chart
# or: npm install @kqstone/perio-chart
```

Peer dependencies: `react@^19.0.0`, `react-dom@^19.0.0`, `antd@^6.0.0`, `@ant-design/icons@^6.0.0`.

Import the component styles at your app entry, and wrap the tree in Ant Design's `<App>` (the workspace shows messages through `App.useApp()`):

```tsx
import { App as AntdApp, ConfigProvider } from 'antd';
import { PerioChartWorkspace, buildChartData } from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';

export function App() {
  return (
    <ConfigProvider>
      <AntdApp>
        <PerioChartWorkspace
          initialChartData={buildChartData()}
          onSave={async (data) => {
            // data is the whole chart; store it in your own backend
            console.log('saved chart', data);
          }}
        />
      </AntdApp>
    </ConfigProvider>
  );
}
```

Main exports (see [packages/perio-chart/README.md](packages/perio-chart/README.md) and `packages/perio-chart/src/index.ts` for the full list):

- Components: `PerioChartWorkspace` (entry workspace with summary statistics, save, and recognition review), `PerioChartBoard` (the 32-tooth chart grid), `ToothColumn` (one tooth), `PerioRecognizeCompare` (recognition result review), `PerioTemplatesPage` / `PerioTemplateEditor` (paper-form recognition templates and coordinate adjustment).
- Data helpers: `buildChartData`, `createDefaultChartData`, `mergeChartFillEmpty`, `chartHasMeaningfulData`, and the `BuildChartDataOptions` / `ChartData` / `ToothData` types. `buildChartData(data, { legacyZeroBlank })` lets callers explicitly control PD/GM `0` handling: `true` forces legacy migration (`0` → `null`), `false` preserves all `0` values (`null` stays blank), and omitting it keeps auto-detection.
- Metrics & bounds (2.0.0): `PD_MIN` / `PD_MAX` (0–19), `GM_MIN` / `GM_MAX` (-19–19), `MOB_MIN` / `MOB_MAX` (0–3), `FURC_MIN` / `FURC_MAX` (0–4), `KTW_MIN` / `KTW_MAX` (0–15); `DEFAULT_PERIO_ITEMS` (default six), `normalizeVisibleItems`, `autoRevealDataItems`, `computeBopStats`, `computePiStats`, `computeKtwStats`, `computeSupStats`, and friends.
- Subpath `@kqstone/perio-chart/dsl`: deterministic PerioDSL 2.0 core engine and unified extension API v1 (zero bundled extension content).
- QR codec: `encodeChartQrPayload` (emits `PC1:` v4), `decodeChartQrPayload` (accepts v1–v4), `summarizeChart`.
- Entry order & cursor: `EntryOrderProvider`, `useEntryOrder`, `ENTRY_ORDER_PRESETS`, `buildEntrySequence`, and friends.
- Template layout helpers: `normalizeLayout`, `mapLayout`, `pinColumn`, `setRowHeight`, and friends.

Note that PRA, trend charts and patient management live in `apps/web`, not in the npm package. The package is the chart itself plus its helpers.

## Local development

You need Node and pnpm (the repo pins `pnpm@10.34.10`).

```bash
pnpm install
pnpm dev:web         # patient workbench frontend (http://127.0.0.1:5174)
pnpm dev:api         # FastAPI backend (needs local PostgreSQL, see apps/api/README.md)
pnpm dev:website     # website (http://127.0.0.1:3030)
pnpm dev:playground  # component playground (http://127.0.0.1:3020)
pnpm typecheck
pnpm lint
pnpm test
pnpm build           # build the npm package into packages/perio-chart/dist/
```

Repository layout (monorepo):

- [`packages/perio-chart`](packages/perio-chart/README.md) — the npm package
- [`apps/web`](apps/web/README.md) — patient workbench frontend (shared by the desktop and Docker builds)
- [`apps/api`](apps/api/README.md) — FastAPI backend (account-kit accounts + business API + Alembic migrations)
- [`apps/website`](apps/website/README.md) — the website (Scheme B revamp, 48s promo video, 10-chapter tutorial, `/docs` developer documentation center, `/dsl` page; in Docker, `/` is the website and `/app/` is the workbench)
- [`apps/desktop`](apps/desktop/README.md) — Electron desktop app; reuses the web build, has its own npm install and is not part of the pnpm workspace
- [`apps/mobile`](apps/mobile/README.md) — Capacitor Android app
- [`apps/windows-server`](apps/windows-server/README.md) — Windows all-in-one server (SQLite + WinSW service)
- [`apps/browser-extension`](apps/browser-extension/README.md) — browser extension (internal notes)
- [`apps/playground`](apps/playground/README.md) — component playground

## Data and privacy

Desktop data is a SQLite file on your machine. Docker data is in a volume on your own server. The Windows all-in-one server keeps data in its local data directory. Android data stays on the phone. The npm components make no network requests. When the desktop app syncs, data travels only between the desktop and a server you deployed yourself; the browser extension passes patient details to the desktop app over a local protocol and uploads nothing. The one place content goes to a third party is the LLM endpoint you configure yourself for Android voice entry — dictated text is sent to that endpoint, so choose it accordingly. Speech recognition itself runs on the device.

## License

[MIT](LICENSE)
