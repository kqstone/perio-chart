<p align="center">
  <img src="apps/website/public/logo.svg" alt="PerioChart logo" width="96" />
</p>

<h1 align="center">PerioChart 牙周检查表</h1>

<p align="center">
  <a href="README.md">中文</a> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@kqstone/perio-chart"><img src="https://img.shields.io/npm/v/@kqstone/perio-chart" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  <a href="https://github.com/kqstone/perio-chart/actions/workflows/ci.yml"><img src="https://github.com/kqstone/perio-chart/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
</p>

记录全口牙周检查的工具：每颗牙六个位点的探诊深度（PD）、龈缘位置（GM）、探诊出血（BOP）、菌斑（PI）、松动度（MOB）和根分叉（FURC），录完自动算当次统计和 PRA 参考分层，历次检查可以看趋势，A4 一页打印。

同一个仓库里有几种用法，按需要选：

- **网页版（Docker 自部署）**：多用户，注册登录，各看各的患者数据。适合科室或几个人共用一台服务器。
- **桌面版（Windows）**：单机使用，数据存在本机 SQLite，不用注册。
- **安卓版**：手机上录入，支持离线语音口述填表（语音转文字在本机，口述内容转成表格需要自己配置一个 LLM API，见下文）。
- **npm 组件包 `@kqstone/perio-chart`**：把检查表组件嵌进自己的病例系统，数据存哪、账号怎么做由宿主决定，组件本身不联网、没有账号体系。

![牙周检查表：全口六位点 PD、GM、BOP 等记录](apps/website/public/chart.png)

*截图为虚拟病例，下同。*

## 功能

- 全口 32 颗牙、每牙六位点录入：PD、GM、BOP、PI、MOB、FURC、牙型（缺失、种植等），行标签悬停显示英文全称。未记录的 MOB/FURC 保持空白，和明确录的 0 区分。界面缩写与数据字段的对应：GM 存 `recession_buccal/lingual`、PI 存 `plaque`、MOB 存 `mobility`、FURC 存 `furcation_buccal/lingual`，字段名不变。
- 当次统计：BOP%、PD≥4mm 位点数、PD≥6mm 位点数、菌斑检出率（PCR）。
- PRA 参考分层（Lang & Tonetti 2003）：六个参数按文献阈值分低/中/高，给出风险因素参考分层和文献建议的复查间隔参考。骨吸收百分比、吸烟、全身因素按每次检查单独记录，历史结果不随后来修改而变化；这三项没填时只能算出一部分。
- 本工具是牙周检查数据的记录与统计工具，不是医疗器械，不提供诊断或治疗服务。统计与 PRA 参考分层不构成诊断或治疗建议，临床决策由医生结合检查判断。网页版用户协议与隐私政策见官网 `/terms`、`/privacy`。
- 历次检查趋势：同一患者多次检查的四项指标变化。
- A4 纵向一页打印：检查表、统计和 PRA 在同一页，患者信息空字段打印为「未知」。打印时另显示推导行 CAL（= PD + GM，任一为空则留空），录入界面不显示 CAL。
- 二维码交换：检查表生成二维码，手机扫码带入；桌面端支持 USB 扫码枪（键盘模式）直接读入。
- 自动填：口述或只录了部分位点时，未提及的位点可按规则补默认值，两个开关分别控制「未提及的牙」和「提及的牙未提及的位点」，只填空位、不覆盖已录数据。
- 安卓语音录入：离线中文识别（模型需在应用内下载，流式预览约 199MB、高精度整句约 240MB），识别文字再由 LLM 转成填表指令。LLM 要自己在设置里填 OpenAI 兼容接口的地址和 API Key，不配就只能用手录和文字输入。

![PRA 参考分层雷达图（虚拟病例）](apps/website/public/pra-radar.png)

![历次检查指标变化趋势](apps/website/public/stats.png)

## 快速开始

### Docker 自部署（网页版）

三服务：`db`（PostgreSQL）、`api`（FastAPI + account-kit）、`web`（nginx 托管官网与工作台并反代 API），只有 web 暴露一个 HTTP 端口（默认 8080）：

```bash
git clone https://github.com/kqstone/perio-chart.git
cd perio-chart
cp example.env .env   # 改掉里面的密码
docker compose up -d
```

浏览器打开 `http://<主机>:8080` 是官网，点「进入工作台」或直接打开 `http://<主机>:8080/app/` 注册、登录使用。每个用户只能看到自己的患者数据。

几个要注意的点：

- **首个管理员**：`.env` 里的 `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` 只在尚无管理员时用来创建管理员，创建后可以删掉这三行。`JWT_SECRET` / `SECRET_KEY` 必填，改成随机长串。
- **注册验证码**：默认开启（`PERIO_REQUIRE_EMAIL_CODE=true`），需在 `.env` 里配置 `SMTP_*` 发送验证码。内网自部署若无外网发信，在 `.env` 里设 `PERIO_REQUIRE_EMAIL_CODE=false` 关闭：注册不再需要验证码、无需配置 SMTP，邮箱仍必填、只是不验证；忘记密码无法邮箱重置，由管理员在后台重置密码。
- **注册审批**：默认新注册不需审批、注册即用。管理员可在独立管理界面 `/admin/` 里改成需审批或关闭开放注册，改完即时生效（管理员账号只能进管理界面、不能登录工作台）；`PERIO_REQUIRE_APPROVAL` / `PERIO_ALLOW_REGISTER` 只是首次启动的默认值。
- **数据库变量**：`POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` 只在数据卷首次初始化时生效，之后改 `.env` 不会改库里的账号。
- **数据与备份**：数据在 `perio-db` 卷里，升级镜像保留该卷即可；api 启动时自动跑数据库迁移（account-kit 与业务表两条 Alembic 链）。手动备份：`docker exec perio-chart-db pg_dump -U perio perio > backup.sql`。PostgreSQL 只在 compose 内网，不对外。
- **HTTPS**：容器本身只提供 HTTP。局域网或 Tailscale 内可以直接用；要挂公网域名，在前面加一层反向代理做 TLS，例如 Caddy：`perio.example.com { reverse_proxy 127.0.0.1:8080 }`。
- **镜像标签**：两个镜像 `ghcr.io/kqstone/perio-chart-api` 与 `ghcr.io/kqstone/perio-chart-web`。`main` 分支推送发布 `latest` 和 `sha-<short>`，打 `v*` tag 时发布语义版本和 `latest`（amd64 + arm64）。`docker-compose.yml` 默认用 `latest`，与发布侧一致；需要固定版本时改用语义版本或 `sha-<short>`。


### 桌面版 / 安卓版下载

每次 `main` 更新都会自动打一个统一预发布（`bundle-*`）到 [Releases](https://github.com/kqstone/perio-chart/releases)，取最新一个，里面齐全：

- `docker-compose.yml` + `example.env`：Docker 部署文件。
- Windows 服务端：`PerioChart-Server-Setup-*.exe`，前后端一体，装完 IP 访问注册登录。
- Windows 客户端：`perio-chart-client-*-setup.exe`。安装包没有代码签名，首次运行 Windows 可能弹 SmartScreen 提示，确认来源后继续即可。
- Android：`perio-chart-mobile-*.apk`，直接安装。语音录入的离线模型和 LLM API 在应用设置里配（见上文功能说明）。

某个包本次没改动时，统一包里带的是上一版的同一安装包（release 说明与 `release-manifest.json` 里标了 rebuilt / copied）。

### npm 包接入

```bash
pnpm add @kqstone/perio-chart
# 或 npm install @kqstone/perio-chart
```

Peer dependencies：`react@^19.0.0`、`react-dom@^19.0.0`、`antd@^6.0.0`、`@ant-design/icons@^6.0.0`。

在应用入口引入组件样式，并确保外层包裹 Ant Design 的 `<App>`（工作台内部通过 `App.useApp()` 弹出提示）：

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
            // data 是整张检查表，存到你自己的后端
            console.log('saved chart', data);
          }}
        />
      </AntdApp>
    </ConfigProvider>
  );
}
```

主要导出（完整清单以 `packages/perio-chart/src/index.ts` 为准）：

- 组件：`PerioChartWorkspace`（带统计摘要、保存、图片识别对照的完整工作台）、`PerioChartBoard`（32 颗牙检查表网格）、`ToothColumn`（单牙位列）、`PerioRecognizeCompare`（识别结果对照）、`PerioTemplatesPage` / `PerioTemplateEditor`（纸质表识别模板管理与坐标微调）。
- 数据工具：`buildChartData`、`createDefaultChartData`、`mergeChartFillEmpty`、`chartHasMeaningfulData` 等，以及 `BuildChartDataOptions` / `ChartData` / `ToothData` 类型。`buildChartData(data, { legacyZeroBlank })` 支持显式指定 PD/GM 中 `0` 的含义：`true` 强制旧格式迁移（`0` → `null`），`false` 强制新格式保留 `0`（`null` 仍为未录入），不传则保持自动判别。
- 二维码编解码：`encodeChartQrPayload`、`decodeChartQrPayload`、`summarizeChart`。
- 模板布局工具：`normalizeLayout`、`mapLayout`、`pinColumn`、`setRowHeight` 等。

注意 PRA、统计趋势、患者管理这些在 `apps/web` 里，不在 npm 包内。包里只有检查表本身和相关工具。

## 本地开发

需要 Node 和 pnpm（仓库锁定 `pnpm@10.34.10`）。

```bash
pnpm install
pnpm dev:web         # 患者工作台前端（http://127.0.0.1:5174）
pnpm dev:api         # FastAPI 后端（需本地 PostgreSQL，见 apps/api/README.md）
pnpm dev:website     # 官网（http://127.0.0.1:3030）
pnpm dev:playground  # 组件调试页（http://127.0.0.1:3020）
pnpm typecheck
pnpm lint
pnpm test
pnpm build           # 构建 npm 包到 packages/perio-chart/dist/
```

仓库结构（monorepo）：

- `packages/perio-chart`：npm 包本体
- `apps/web`：患者工作台前端（桌面版和 Docker 版共用）
- `apps/api`：FastAPI 后端（account-kit 账号 + 业务 API + Alembic 迁移）
- `apps/website`：官网（Docker 部署时 `/` 是官网、`/app/` 是工作台）
- `apps/desktop`：Electron 桌面端，复用 web 构建产物，独立 npm 安装、不在 pnpm workspace 里
- `apps/mobile`：Capacitor 安卓版
- `apps/playground`：组件调试页

## 数据与隐私

桌面版数据在本机 SQLite 文件里；Docker 版在你自己服务器的数据卷里；安卓版存在手机本地。npm 组件不发任何网络请求。唯一会把内容发出去的是安卓语音录入里你自己配置的 LLM 接口——口述文字会发到那个接口，配之前想清楚。离线语音识别本身在本机完成。

## License

[MIT](LICENSE)
