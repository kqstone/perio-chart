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

A periodontal charting tool. It records probing depth (PD), gingival margin (GM), bleeding on probing (BOP), plaque index (PI), mobility (MOB) and furcation involvement (FURC) at six sites per tooth for the full dentition, then works out per-exam statistics and a PRA reference stratification. Repeat exams show up as trends, and everything prints on one A4 page.

The repo ships in a few forms; pick the one that fits:

- **Web version (self-hosted with Docker)** — multi-user, with registration and login. Each user sees only their own patients. Meant for a department or a few people sharing one server.
- **Desktop version (Windows)** — single machine, data in a local SQLite file, no account.
- **Android version** — charting on a phone, with offline voice dictation. Speech recognition runs on the device; turning the transcript into chart entries needs an LLM API you configure yourself (see below).
- **npm package `@kqstone/perio-chart`** — embed the chart components in your own record system. Storage and accounts are up to the host app; the components make no network requests and have no account system of their own.

![Periodontal chart with six-site PD, GM and BOP recordings](apps/website/public/chart.png)

*Screenshots show a fictional case.*

## Features

- Full dentition, six sites per tooth: PD, GM, BOP, PI, MOB, FURC and tooth type (missing, implant, etc.); hovering a row label shows its English full name. An unrecorded MOB/FURC stays blank, distinct from an explicitly recorded 0. Display-to-field mapping (field names unchanged): GM is stored in `recession_buccal/lingual`, PI in `plaque`, MOB in `mobility`, FURC in `furcation_buccal/lingual`.
- Per-exam statistics: BOP %, sites with PD ≥ 4 mm, sites with PD ≥ 6 mm, and plaque control record (PCR).
- PRA reference stratification (Lang & Tonetti 2003): six parameters graded low/moderate/high against the literature thresholds, an overall reference grade and the literature-suggested recall interval. Bone loss percentage, smoking and systemic factors are recorded per exam, so an old result does not change when newer values are entered. If those three are missing, the result is only partial.
- This is a recording and statistics tool for periodontal examination data. It is not a medical device and does not provide diagnosis or treatment. Statistics and the PRA reference stratification are not diagnostic or treatment advice; clinical decisions remain with the treating professional. Terms and privacy policy for the web version are at `/terms/en` and `/privacy/en` on the website.
- Trends across exams: the four indicators above, charted over a patient's visits.
- Printing: chart, statistics and PRA on a single A4 portrait page. Empty patient fields print as "unknown" rather than being hidden. The printout adds a derived CAL row (= PD + GM, blank when either side is blank); entry UIs do not show CAL.
- QR exchange: a chart can be encoded as a QR code, scanned in on a phone, or read on the desktop with a USB barcode scanner in keyboard-wedge mode.
- Auto-fill: when only part of the chart was dictated or entered, unmentioned sites can be filled with default values. Two separate switches control unmentioned teeth and unmentioned sites on mentioned teeth. It only fills blanks and never overwrites recorded values.
- Android voice entry: offline Chinese speech recognition (models are downloaded in the app, roughly 199 MB for the streaming preview model and 240 MB for the full-sentence model). The transcript is converted into chart entries by an LLM. You supply an OpenAI-compatible endpoint and API key in the settings; without one, entry is by touch and typed text only.

![PRA reference stratification radar chart (fictional case)](apps/website/public/pra-radar.png)

![Indicator trends across exams](apps/website/public/stats.png)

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

- **First admin**: `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` in `.env` are only used to create an admin while none exists; you can remove those lines afterwards. `JWT_SECRET` / `SECRET_KEY` are required — set them to random strings.
- **Registration codes**: registration needs an email code, sent via the `SMTP_*` settings in `.env`. Without SMTP the app still starts and existing users can log in, but self-registration cannot receive codes.
- **Registration approval**: by default new accounts work immediately. An admin can switch to approval-required or close registration in the user management page, effective right away. `PERIO_REQUIRE_APPROVAL` / `PERIO_ALLOW_REGISTER` only set the initial defaults.
- **Database variables**: `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` only take effect when the data volume is first initialized. Editing `.env` later does not change the database account.
- **Data and backups**: data lives in the `perio-db` volume; keep it when upgrading. The api container runs database migrations on start (two Alembic chains: account-kit and business tables). Manual backup: `docker exec perio-chart-db pg_dump -U perio perio > backup.sql`. PostgreSQL is only on the compose network.
- **HTTPS**: the container serves plain HTTP. That is fine on a LAN or over Tailscale. For a public domain, put a reverse proxy in front for TLS, e.g. Caddy: `perio.example.com { reverse_proxy 127.0.0.1:8080 }`.
- **Image tags**: two images, `ghcr.io/kqstone/perio-chart-api` and `ghcr.io/kqstone/perio-chart-web`. Pushes to `main` publish `latest` and `sha-<short>`; a `v*` tag publishes the semver version and `latest` (amd64 + arm64). The bundled `docker-compose.yml` uses `latest`, matching the publishing side; pin a semver or `sha-<short>` tag for a fixed version.


### Desktop and Android downloads

Installers are on the [Releases](https://github.com/kqstone/perio-chart/releases) page as separate prereleases (`desktop-v*` and `mobile-v*`); take the newest of each:

- Windows: `perio-chart-desktop-*-setup.exe`. The installer is not code-signed, so Windows may show a SmartScreen prompt on first run. Data stays on the local machine; single user, no login.
- Android: `perio-chart-mobile-*.apk`, install directly. The offline speech models and the LLM API are configured in the app settings (see Features).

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

Main exports (the full list is in `packages/perio-chart/src/index.ts`):

- Components: `PerioChartWorkspace` (entry workspace with summary statistics, save, and recognition review), `PerioChartBoard` (the 32-tooth chart grid), `ToothColumn` (one tooth), `PerioRecognizeCompare` (recognition result review), `PerioTemplatesPage` / `PerioTemplateEditor` (paper-form recognition templates and coordinate adjustment).
- Data helpers: `buildChartData`, `createDefaultChartData`, `mergeChartFillEmpty`, `chartHasMeaningfulData`, and the `BuildChartDataOptions` / `ChartData` / `ToothData` types. `buildChartData(data, { legacyZeroBlank })` lets callers explicitly control PD/GM `0` handling: `true` forces legacy migration (`0` → `null`), `false` preserves all `0` values (`null` stays blank), and omitting it keeps auto-detection.
- QR codec: `encodeChartQrPayload`, `decodeChartQrPayload`, `summarizeChart`.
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

- `packages/perio-chart` — the npm package
- `apps/web` — patient workbench frontend (shared by the desktop and Docker builds)
- `apps/api` — FastAPI backend (account-kit accounts + business API + Alembic migrations)
- `apps/website` — the website (in the Docker deployment, `/` is the website and `/app/` is the workbench)
- `apps/desktop` — Electron desktop app; reuses the web build, has its own npm install and is not part of the pnpm workspace
- `apps/mobile` — Capacitor Android app
- `apps/playground` — component playground

## Data and privacy

Desktop data is a SQLite file on your machine. Docker data is in a volume on your own server. Android data stays on the phone. The npm components make no network requests. The one place content leaves the device is the LLM endpoint you configure yourself for Android voice entry — dictated text is sent to that endpoint, so choose it accordingly. Speech recognition itself runs on the device.

## License

[MIT](LICENSE)
