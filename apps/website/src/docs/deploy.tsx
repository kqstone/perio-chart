import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function DeployDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">DEPLOYMENT &amp; MULTI-PLATFORM BUILD</div>
      <h1>自部署与多端开发构建</h1>
      <p className="docs-lead">
        汇总 Docker Compose 网页版、Windows 一体服务端、Electron 桌面端、Capacitor 安卓端与组件调试页的部署及构建命令。
      </p>

      <h2 id="docker">1. Docker Compose 自部署（三服务）</h2>
      <p>
        包含 <code>db</code>（PostgreSQL）、<code>api</code>（FastAPI + account-kit）、
        <code>web</code>（nginx 托管官网 <code>/</code> 与工作台 <code>/app/</code> 并反代 API）。仅 <code>web</code>{' '}
        对外暴露一个 HTTP 端口（默认 8080）。
      </p>
      <CodeBlock
        label="bash"
        code={`git clone https://github.com/kqstone/perio-chart.git
cd perio-chart
cp example.env .env   # 修改密码、JWT_SECRET、SECRET_KEY 等
mkdir -p backups      # /admin/ 备份挂载目录
docker compose up -d`}
      />
      <ul>
        <li>
          <b>镜像标签</b>：<code>ghcr.io/kqstone/perio-chart-api</code> 与 <code>ghcr.io/kqstone/perio-chart-web</code>。
          推送 <code>main</code> 发布 <code>latest</code> 和 <code>sha-&lt;short&gt;</code>（amd64 + arm64）；
          <code>v*</code> tag 只发 npm 包不产镜像。
        </li>
        <li>
          <b>HTTPS 反代</b>：容器仅提供 HTTP；公网域名请在前面挂 TLS 反代（如 Caddy）：
          <code>perio.example.com &#123; reverse_proxy 127.0.0.1:8080 &#125;</code>。
        </li>
        <li>
          <b>数据与备份</b>：数据在 <code>perio-db</code> 卷，api 启动自动跑双 Alembic 迁移链（<code>auth</code> 与 <code>public</code>）；
          管理员可在 <code>/admin/</code> 自动/手动备份与校验恢复，也可执行{' '}
          <code>docker exec perio-chart-db pg_dump -U perio perio &gt; backup.sql</code>。
        </li>
      </ul>

      <h2 id="env">2. 常用环境变量分组</h2>
      <DocsTable
        caption="apps/api 主要环境变量"
        headers={['分组', '变量名']}
        rows={[
          ['数据库', <code>DATABASE_URL (优先) / POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD</code>],
          ['密钥与首管', <code>JWT_SECRET, SECRET_KEY, BOOTSTRAP_ADMIN_USERNAME, BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD</code>],
          ['注册开关', <code>PERIO_ALLOW_REGISTER, PERIO_REQUIRE_APPROVAL, PERIO_REQUIRE_EMAIL_CODE (内网无 SMTP 可设 false)</code>],
          ['邮件 SMTP', <code>SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_TLS</code>],
          ['下载与备份', <code>DOWNLOAD_PATH, PERIO_BACKUP_DIR, PERIO_BACKUP_ALLOWED_DIRS</code>],
          ['公网与 CORS', <code>PUBLIC_BASE_URL, CORS_ORIGINS</code>],
          ['SSO (需全填)', <code>SSO_ENABLED, SSO_ISSUER, SSO_CLIENT_ID, SSO_CLIENT_SECRET, SSO_REDIRECT_URI</code>],
          ['扩展自定义公钥', <code>PERIO_EXTRA_EXT_PUBKEYS</code>],
          ['一体服务端', <code>PERIO_STANDALONE, PERIO_DATA_DIR, PERIO_HOST, PERIO_PORT, PERIO_WEB_DIST, PERIO_WEBSITE_DIST, AUTH_STATE_BACKEND</code>],
        ]}
      />

      <h2 id="api-local">3. 后端源码本地运行（apps/api）</h2>
      <CodeBlock
        label="bash"
        code={`# PostgreSQL 开发模式
cd apps/api
cp ../../example.env .env
uv sync
uv run alembic -c alembic-account.ini upgrade head
uv run alembic upgrade head
uv run python -m app.cli bootstrap-admin
uv run uvicorn app.main:app --reload --port 8000

# 无 PostgreSQL 的独立 SQLite 模式
uv run python -m app.standalone --data-dir /tmp/perio-data --port 8080`}
      />

      <h2 id="desktop">4. 桌面端（apps/desktop · Electron）</h2>
      <p>
        桌面端复用 <code>apps/web/dist</code> 构建产物，使用独立 <code>npm</code> 安装，不在 pnpm workspace 内。
      </p>
      <CodeBlock
        label="bash"
        code={`pnpm install
pnpm build:web
cd apps/desktop
npm ci
npm start                  # 本地运行 Electron
npm run build              # electron-builder --win 产出安装包到 release/

# 无需 Electron GUI 的 Node 层测试（仓库根运行）
node --test "apps/desktop/tests/*.test.mjs"`}
      />

      <h2 id="mobile">5. 安卓端（apps/mobile · Capacitor）</h2>
      <CodeBlock
        label="bash"
        code={`pnpm --filter @kqstone/perio-chart-mobile run dev       # 127.0.0.1:5175
pnpm --filter @kqstone/perio-chart-mobile run build
pnpm --filter @kqstone/perio-chart-mobile run cap:sync  # 构建并同步 Android 工程
pnpm --filter @kqstone/perio-chart-mobile run typecheck

# 构建 Release APK（需 Android SDK / JDK）
cd apps/mobile/android
./gradlew assembleRelease`}
      />
      <p>
        语音转写（SenseVoice）在本机离线完成，模型在应用内下载；将口述转为 PerioDSL 2.0 需用户自行配置 OpenAI 兼容 API 与 Key。
      </p>

      <h2 id="playground-win">6. 组件调试页与 Windows 一体服务端</h2>
      <ul>
        <li>
          <b>组件调试页</b>：<code>pnpm dev:playground</code>（<code>http://127.0.0.1:3020</code>），
          via vite alias 直连 <code>packages/perio-chart/src</code>，仅使用模拟数据。
        </li>
        <li>
          <b>Windows 一体服务端</b>：源码与打包脚本在{' '}
          <a
            href="https://github.com/kqstone/perio-chart/blob/main/apps/windows-server/README.md"
            target="_blank"
            rel="noreferrer"
          >
            apps/windows-server/README.md
          </a>
          （PyInstaller + WinSW 服务 + SQLite，默认开启 <code>SYNC_ENABLED=true</code>）。
        </li>
        <li>
          <b>统一 Release 包</b>：每次更新 <code>main</code> 会自动产出 <code>bundle-*</code> 正式版到{' '}
          <a href="https://github.com/kqstone/perio-chart/releases" target="_blank" rel="noreferrer">
            GitHub Releases
          </a>
          （含 Docker 部署文件、Windows Server/Client 安装包与 Android APK）。
        </li>
      </ul>
    </article>
  );
}
