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

<p align="center">
  <a href="https://periochart.gingiva.top:18443"><strong>在线 Demo</strong></a> ·
  <a href="https://periochart.gingiva.top:18443/docs"><strong>开发文档</strong></a> ·
  <a href="https://periochart.gingiva.top:18443/dsl">PerioDSL 2.0</a> ·
  <a href="https://periochart.gingiva.top:18443/plugin">插件说明</a>
</p>

记录全口牙周检查的工具：每颗牙六个位点的探诊深度（PD）、龈缘位置（GM）、探诊出血（BOP）、菌斑（PI）、松动度（MOB）和根分叉（FURC），另有可选的角化组织宽度（KTW，种植体显示标签为 KMW）与溢脓（SUP）。录完自动算当次统计和 PRA 参考分层，历次检查支持双栏趋势对比，A4 一页打印。npm 组件包已发布 2.0.0（含 `/dsl` 子路径，内置 PerioDSL 2.0 确定性标准）。

同一个仓库里有几种用法，按需要选：

- **网页版（Docker 自部署）**：多用户，注册登录，各看各的患者数据。适合科室或几个人共用一台服务器。
- **Windows 一体服务端**：一台 Windows 电脑装上作服务器，前后端一体、SQLite 数据库，院内其他电脑用浏览器访问注册登录，不用 Docker。见 [apps/windows-server/README.md](apps/windows-server/README.md)。
- **桌面版（Windows 客户端）**：单机使用，数据存在本机 SQLite，不用注册；也可以登录自部署服务器，与服务器双向同步。见 [apps/desktop/README.md](apps/desktop/README.md)。
- **安卓版**：手机上录入，支持离线语音口述填表（语音转文字在本机，口述内容转成表格需要自己配置一个 LLM API，见下文）。见 [apps/mobile/README.md](apps/mobile/README.md)。
- **npm 组件包 `@kqstone/perio-chart`**：把检查表组件嵌进自己的病例系统，数据存哪、账号怎么做由宿主决定，组件本身不联网、没有账号体系。见 [packages/perio-chart/README.md](packages/perio-chart/README.md)。
- **浏览器插件**：在受控内网页面里一键唤起本机桌面版并带入患者信息。公开说明见官网插件页，内部说明见 [apps/browser-extension/README.md](apps/browser-extension/README.md)。

![牙周检查表：全口六位点 PD、GM、BOP 等记录](apps/website/public/chart.png)

*截图为虚拟病例，下同。*

## 宣传视频

<p align="center">
  <a href="https://periochart.gingiva.top:18443/#promo">
    <img src="apps/website/public/videos/promo-poster.jpg" alt="PerioChart 2.0 宣传片（48 秒，含实时游标跟随、轻快配乐与中文字幕）" width="760" />
  </a>
</p>

<p align="center">
  ▶ <a href="https://periochart.gingiva.top:18443/#promo"><strong>在官网观看宣传片（48 秒 · 含字幕与轻快配乐）</strong></a> ·
  <a href="apps/website/public/videos/promo.mp4">仓库 MP4 文件</a> ·
  <a href="https://periochart.gingiva.top:18443/#videos">10 章使用指导视频</a>
</p>

*GitHub Markdown 不支持直接内联播放仓库相对路径 `.mp4`，点击封面或上方链接即可播放；视频画面均为虚拟脱敏示例。*

## 功能

- 全口 32 颗牙、每牙六位点录入：PD（0–19 mm）、GM（-19–19 mm）、BOP、PI、MOB（0–3）、FURC（0–4）、牙型（缺失、种植等），行标签悬停显示英文全称。录入游标实时高亮整牙列与当前指标行，支持自定义录入走位顺序。空不等于 0：未录入/未检查状态统一为 `null`，与明确录入的 `0` 或已查阴性严格区分。界面缩写与数据字段的对应：GM 存 `recession_buccal/lingual`、PI 存 `plaque`、MOB 存 `mobility`、FURC 存 `furcation_buccal/lingual`，字段名不变。
- 可选指标 KTW 与 SUP：KTW（角化组织宽度，种植体显示标签为 KMW）为颊侧每牙一个值，0–15 mm，未录（`null`）与录得 0 严格区分；≥2 mm 正常色、1 mm 琥珀色、0 加粗红色。牙位图上以粉色虚线表示膜龈联合位置（仅颊侧，不显示数字）：以颊侧中央为精确锚点（`GMmid + KTW`，GM 空按 0），两侧位点按各自 GM 吸收一半差值收敛并限幅不越过对应 GM（`max(GMside, dMid + 0.5 × (GMside − GMmid))`），再以单调三次平滑曲线串联采样，采样点对 GM 线性插值做下限限幅，确保整条曲线任何位置都不冠于 GM 线；右侧按远中→中央→近中镜像，相邻牙段尾连段首，未录/缺牙/桥体/活动义齿处断开。SUP（溢脓）为单侧三点布尔：缺省/空为未检查（`null`），全为阴性是已查阴性，两者不混；阳性为黄色菱形，与菌斑的橙色圆点区分，同一位点 BOP 与 SUP 双阳时红圆叠黄标。BOP 同为单侧未检查态语义，PI 为位点级四位点未检查态语义。
- 默认录入指标：新建检查表默认仍是原六项（PD、GM、BOP、PI、MOB、FURC），KTW/SUP 不默认出现；已有 KTW/SUP 数据的表会自动显现对应行。设置页可勾选八项默认录入指标，建表时套用；每张表也可在右上角「录入指标」里单独改，只影响该表。
- PerioDSL 2.0 与签名扩展机制（`@kqstone/perio-chart/dsl`）：核心零扩展内容，仅提供统一扩展接口 v1 与 `@ext.<id>` 命名空间钩子，内置 `strict`/`lenient` 双模式解析、Flat/Compact Canonical 往返序列化与结构化诊断；`preset normal` 默认 `PD 2,1,2`、`GM -2,-1,-2`（不含 KTW），禁用旧别名。可选扩展采用签名 `.pdslx` 包，经应用内扩展目录界面自动加载可安装/更新列表（NAS 镜像优先，失败回退 GitHub），支持启用/停用/卸载并保留同意审计，同时保留离线文件导入与 URL 下载；Web/Server 端由管理员统一管控，桌面/移动端可自行开启（含加强提示与知情同意）。
- 新建检查表：选「新建」只带入最近一次的牙齿类型（缺失、种植等），各项指标空白；选「复制」整表复制，行为不变。
- 当次统计：BOP%、PD≥4mm / ≥5mm / ≥6mm 位点数、菌斑检出率（PCR）、缺失牙数、简化 PSR 六分区（只报六分区 0–4 与最高分区，不做总分或风险等级）；有 KTW/SUP 数据时另出 KTW 均值、<2mm 与 =0 牙数、覆盖率和 SUP 阳性率等。
- PRA 参考分层（Lang & Tonetti 2003）：六个参数按文献阈值分低/中/高，给出风险因素参考分层和文献建议的复查间隔参考。骨吸收百分比、吸烟、全身因素按每次检查单独记录，历史结果不随后来修改而变化；这三项没填时只能算出一部分。
- 本工具是牙周检查数据的记录与统计工具，不是医疗器械，不提供诊断或治疗服务。统计与 PRA 参考分层不构成诊断或治疗建议，临床决策由医生结合检查判断。网页版用户协议与隐私政策见官网 `/terms`、`/privacy`。
- 历次检查趋势（指标变化双栏）：顶部精简指标带汇总历次变化（含 BOP/SUP 阳性率、PCR、PD 均值与深袋位点数、KTW 均值等），左侧切换检查日期，右侧只读牙位图点选单牙即可高亮游标框并展开单牙历次对比。
- 合并检查：同一患者的多次检查可多选合并成一张合并视图（落库保存定义，读时派生），位点冲突默认取最严重值、可逐项改；打印与趋势只计算合并项，不重复计入被合并的源检查。合并视图可导出二维码快照，不支持扫码导入。
- A4 纵向一页打印（打印布局 v4）：检查表等比放大填满 A4，统计与 PRA 在同一页——PRA 蛛网图在左、六项指标在右居中，缺失牙与 PSR 统计在右侧上下排布（PSR 为 3×2），纯白底一页。患者信息空字段打印为「未知」。打印时另显示推导行 CAL（= PD + GM，任一为空则留空），录入界面不显示 CAL。桌面版打印走 pdfjs 自绘预览的单弹窗，打印机、份数、页码范围、彩色/黑白、双面、纸张都在同一弹窗里控制，PDF 不落盘，打印审计回调按实际打印精准记录。
- 二维码交换：检查表生成二维码，手机扫码带入；桌面端支持 USB 扫码枪（键盘模式）直接读入。现行编码器输出 `PC1:` v4（在 v3 上补齐 BOP/PI 未检查态语义），解码兼容 v1 / v2 / v3 / v4。
- 导入导出：默认导出 `.perio` 档案包（纯文本分块、临床正文为 PerioDSL 明文可读，姓名/病历号/电话/身份证号/出生日期 5 个隐私键默认口令加密 PBKDF2+AES-256-GCM，可选 gzip，带 SHA-256 校验和；JSON 导出已下线）。导入兼容 `.perio`/`.perio.gz`、单表 `.perio`、患者 JSON v1–v4、多文件与 `periochart.flat.v3`，同一患者的多次检查自动聚类，导入数据里 PD=0 按未录入处理；撞病历号时弹窗选择覆盖或改号，不静默覆盖。检查快照含吸烟支数与 HbA1c（`@meta cigs=/hba1c=`，兼容旧三档/两档）。
- 自动填：口述或只录了部分位点时，未提及的位点可按规则补默认值，两个开关分别控制「未提及的牙」和「提及的牙未提及的位点」，只填空位、不覆盖已录数据。
- 安卓语音录入：离线中文识别（SenseVoice，模型在应用内下载），松手后一次转写、无实时预览，再由 LLM 转成 **PerioDSL 2.0** 填表指令（默认 Compact Canonical 读表上下文，支持 `preset normal`（`PD 2,1,2`、`GM -2,-1,-2`）、全 8 项指标 `seq @d2m/@m2d`、KTW/SUP 与相对增减，禁用旧别名）。LLM 要自己在设置里填 OpenAI 兼容接口的地址和 API Key，不配就只能用手录和文字输入。
- 桌面登录同步与 SSO：桌面版可登录自部署服务器（Docker 版或 Windows 一体服务端），患者与检查表双向增量同步；不登录时纯本地使用。服务器侧需开启同步开关，并支持可选 SSO 登录（保留本地登录）。
- 管理员与备份：管理员账号只能进独立管理界面 `/admin/`、不能登录工作台（角色互斥，服务端强制）。管理界面可管用户、扩展目录、注册与同步设置，并做数据备份与恢复（自动备份、选备份文件夹、上传/下载、校验后恢复，恢复前自动备份）。

![PRA 参考分层雷达图（虚拟病例）](apps/website/public/pra-radar.png)

![指标变化双栏工作台与单牙历次对比（虚拟病例）](apps/website/public/stats-trends.png)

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

- **首个管理员**：`.env` 里的 `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` 只在尚无管理员时用来创建管理员，创建后可以删掉这三行。`JWT_SECRET` / `SECRET_KEY` 必填，改成随机长串。管理员只能进 `/admin/` 管理界面、不能登录工作台，要录数据另注册普通账号。
- **注册验证码**：默认开启（`PERIO_REQUIRE_EMAIL_CODE=true`），需在 `.env` 里配置 `SMTP_*` 发送验证码。内网自部署若无外网发信，在 `.env` 里设 `PERIO_REQUIRE_EMAIL_CODE=false` 关闭：注册不再需要验证码、无需配置 SMTP，邮箱仍必填、只是不验证；忘记密码无法邮箱重置，由管理员在后台重置密码。
- **注册审批**：默认新注册不需审批、注册即用。管理员可在独立管理界面 `/admin/` 里改成需审批或关闭开放注册，改完即时生效；`PERIO_REQUIRE_APPROVAL` / `PERIO_ALLOW_REGISTER` 只是首次启动的默认值。
- **桌面同步**：根目录 `example.env` 里 `SYNC_ENABLED` 默认关闭；要让桌面版登录同步，在 `.env` 里设 `SYNC_ENABLED=true` 后重启 api。Windows 一体服务端随包 `example.env` 默认开启。
- **数据库变量**：`POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` 只在数据卷首次初始化时生效，之后改 `.env` 不会改库里的账号。
- **数据与备份**：数据在 `perio-db` 卷里，升级镜像保留该卷即可；api 启动时自动跑数据库迁移（account-kit 与业务表两条 Alembic 链）。管理员可在 `/admin/` 里做备份与恢复（Docker 版备份目录为 compose 挂载的 `./backups`，见 `docker-compose.yml` 注释，首次启动前先建好该目录）；也可手动备份：`docker exec perio-chart-db pg_dump -U perio perio > backup.sql`。PostgreSQL 只在 compose 内网，不对外。
- **HTTPS**：容器本身只提供 HTTP。局域网或 Tailscale 内可以直接用；要挂公网域名，在前面加一层反向代理做 TLS，例如 Caddy：`perio.example.com { reverse_proxy 127.0.0.1:8080 }`。
- **镜像标签**：两个镜像 `ghcr.io/kqstone/perio-chart-api` 与 `ghcr.io/kqstone/perio-chart-web`。`main` 分支推送发布 `latest` 和 `sha-<short>`（amd64 + arm64）；打 `v*` tag 只发布 npm 包、不产出 Docker 镜像，也没有语义版本镜像标签。`docker-compose.yml` 默认用 `latest`；需要固定版本时改用 `sha-<short>`。

### 桌面版 / 安卓版下载

每次 `main` 更新都会自动打一个统一 bundle 正式版（`bundle-*`，标为 GitHub Latest、非预发布）到 [Releases](https://github.com/kqstone/perio-chart/releases)，取最新一个，里面齐全：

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

主要导出（完整清单以 [packages/perio-chart/README.md](packages/perio-chart/README.md) 与 `packages/perio-chart/src/index.ts` 为准）：

- 组件：`PerioChartWorkspace`（带统计摘要、保存、图片识别对照的完整工作台）、`PerioChartBoard`（32 颗牙检查表网格）、`ToothColumn`（单牙位列）、`PerioRecognizeCompare`（识别结果对照）、`PerioTemplatesPage` / `PerioTemplateEditor`（纸质表识别模板管理与坐标微调）。
- 数据工具：`buildChartData`、`createDefaultChartData`、`mergeChartFillEmpty`、`chartHasMeaningfulData` 等，以及 `BuildChartDataOptions` / `ChartData` / `ToothData` 类型。`buildChartData(data, { legacyZeroBlank })` 支持显式指定 PD/GM 中 `0` 的含义：`true` 强制旧格式迁移（`0` → `null`），`false` 强制新格式保留 `0`（`null` 仍为未录入），不传则保持自动判别。
- 指标与边界（2.0.0）：`PD_MIN` / `PD_MAX`（0–19）、`GM_MIN` / `GM_MAX`（-19–19）、`MOB_MIN` / `MOB_MAX`（0–3）、`FURC_MIN` / `FURC_MAX`（0–4）、`KTW_MIN` / `KTW_MAX`（0–15）；`DEFAULT_PERIO_ITEMS`（默认六项）、`normalizeVisibleItems`、`autoRevealDataItems`、`computeBopStats`、`computePiStats`、`computeKtwStats`、`computeSupStats` 等。
- 子路径 `@kqstone/perio-chart/dsl`：PerioDSL 2.0 确定性核心引擎与统一扩展接口 v1（无具体扩展内容）。
- 二维码编解码：`encodeChartQrPayload`（输出 `PC1:` v4）、`decodeChartQrPayload`（兼容 v1–v4）、`summarizeChart`。
- 录入顺序与游标：`EntryOrderProvider`、`useEntryOrder`、`ENTRY_ORDER_PRESETS`、`buildEntrySequence` 等。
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

- [`packages/perio-chart`](packages/perio-chart/README.md)：npm 包本体
- [`apps/web`](apps/web/README.md)：患者工作台前端（桌面版和 Docker 版共用）
- [`apps/api`](apps/api/README.md)：FastAPI 后端（account-kit 账号 + 业务 API + Alembic 迁移）
- [`apps/website`](apps/website/README.md)：官网（方案 B 改版、48 秒宣传片、10 章使用指导视频、`/docs` 开发文档中心、`/dsl` 独立页；Docker 部署时 `/` 是官网、`/app/` 是工作台）
- [`apps/desktop`](apps/desktop/README.md)：Electron 桌面端，复用 web 构建产物，独立 npm 安装、不在 pnpm workspace 里
- [`apps/mobile`](apps/mobile/README.md)：Capacitor 安卓版
- [`apps/windows-server`](apps/windows-server/README.md)：Windows 前后端一体服务端（SQLite + WinSW 服务）
- [`apps/browser-extension`](apps/browser-extension/README.md)：浏览器插件（内部说明）
- [`apps/playground`](apps/playground/README.md)：组件调试页

## 数据与隐私

桌面版数据在本机 SQLite 文件里；Docker 版在你自己服务器的数据卷里；Windows 一体服务端在服务器本机数据目录里；安卓版存在手机本地。npm 组件不发任何网络请求。桌面版登录同步时，数据只在桌面版与你自己部署的服务器之间传输；插件只经本机协议把患者信息传给桌面版，不上传服务器。唯一会把内容发到第三方的是安卓语音录入里你自己配置的 LLM 接口——口述文字会发到那个接口，配之前想清楚。离线语音识别本身在本机完成。

## License

[MIT](LICENSE)
