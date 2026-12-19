# @kqstone/perio-chart

牙周检查表 React UI 组件库：检查表格子、录入工作台、识别对照、模板列表与坐标微调编辑器。组件本身纯前端无后端依赖，通过 props 与回调接入任意病例系统或调试台。

## 安装

```bash
pnpm add @kqstone/perio-chart
# 或 npm install @kqstone/perio-chart
```

Peer dependencies：`react@^19.0.0`、`react-dom@^19.0.0`、`antd@^6.0.0`、`@ant-design/icons@^6.0.0`。

## 快速上手

在应用入口引入组件样式，并确保外层包裹 Ant Design 的 `<App>`（工作台和模板编辑器内部通过 `App.useApp()` 弹出提示）：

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
            console.log('saved chart', data);
          }}
        />
      </AntdApp>
    </ConfigProvider>
  );
}
```

## 主要导出

- **核心组件**
  - `PerioChartWorkspace`：带统计摘要（BOP / PCR / PD>=4mm）、保存、图片识别、识别记录回溯与对照弹窗的完整工作台
  - `PerioChartBoard`：32 颗牙四象限交互检查表网格
  - `ToothColumn`：单牙位列组件（PD、BOP、菌斑 Plq、REC、根分叉 Furc、松动度 Mob、牙型）
  - `PerioRecognizeCompare`：原件预览与识别草稿左右对照组件
- **模板编辑组件**
  - `PerioTemplatesPage`：模板管理列表页
  - `PerioTemplateEditor`：支持 ROI 框拖拽、行高与列坐标钉选/插值微调、试识别的编辑器
- **数据与布局工具**
  - `buildChartData`、`createDefaultChartData`、`createDefaultToothData`、`mergeChartFillEmpty`、`chartHasMeaningfulData`、`isBlankTooth`、`normalizePlaque`、`plaqueBuccal`、`plaqueLingual`、`groupUncertainByTooth`
  - `normalizeLayout`、`mapLayout`、`setRoiBox`、`unlockRoi`、`pinColumn`、`pinRow`、`setRowHeight`、`resizeRowFromTop`、`setRowDetect`、`unpinAll`、`columnBounds`

## 本地开发与调试

```bash
pnpm install
pnpm dev:playground  # 启动 playground (http://127.0.0.1:3020)
pnpm dev:web         # 启动患者工作台前端
pnpm dev:server      # 启动工作台本地 SQLite API
pnpm typecheck       # TypeScript 类型检查
pnpm lint            # ESLint 检查
pnpm test            # 运行单元测试与 Antd 6 契约检查
pnpm build           # tsup 构建 packages/perio-chart/dist/
```

## 仓库结构（monorepo）

- `packages/perio-chart`：npm 包 `@kqstone/perio-chart` 本体
- `apps/web`：患者工作台（前端 + 本地 SQLite API 服务）
- `apps/desktop`：Electron 桌面端（复用 web 构建产物与服务，独立 npm 安装）
- `apps/mobile`：Capacitor 安卓小工具
- `apps/playground`：组件调试页
- `apps/website`：官网（Docker 部署时 `/` 为官网、`/app/` 为工作台）

## Docker 部署（多用户）

单镜像内含前端、后端与 PostgreSQL，只暴露一个 HTTP 端口（默认 8080）：

```bash
docker run -d --name perio-chart \
  -p 8080:8080 \
  -v perio-data:/data \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_EMAIL=admin@example.com \
  -e ADMIN_PASSWORD='change-me-please' \
  ghcr.io/kqstone/perio-chart:latest
```

或使用仓库根目录的 `docker-compose.yml`：先 `cp example.env .env` 并修改其中的密码等变量，再 `docker compose up -d`。`POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` 设置内置 PostgreSQL 的库名、用户名与密码，仅在数据卷首次初始化时生效。浏览器打开 `http://<主机>:8080` 是官网，点「进入工作台」或直接打开 `http://<主机>:8080/app/` 注册、登录使用；每个用户只能看到自己的患者数据，管理员在「用户管理」里审批/启停用账号。

- **首个管理员**：`ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` 仅在用户表为空时创建管理员，创建后可删除。忘记密码时在容器内重置：`docker exec perio-chart node server/cli/bootstrap-admin.mjs --username admin --email admin@example.com --password '新密码'`。
- **注册审批**：默认新注册不需审批、注册即用。管理员可在「用户管理」里打开「新注册需审批」或关闭「开放注册」，即时生效；也可用环境变量 `PERIO_REQUIRE_APPROVAL=true` / `PERIO_ALLOW_REGISTER=false` 设置首次默认值。
- **数据卷**：`/data` 卷保存全部数据（PostgreSQL 数据在 `/data/pg`，备份在 `/data/backups`），升级镜像时保留该卷即可。PostgreSQL 只监听容器内 127.0.0.1，不对外暴露。
- **备份**：`docker exec perio-chart perio-backup` 生成 `pg_dump` 备份到 `/data/backups/`。
- **公网 HTTPS**：容器本身只提供 HTTP。局域网 / Tailscale 内可直接用；公网域名访问请在前面加一层反向代理做 TLS，例如 Caddy 一行：`perio.example.com { reverse_proxy 127.0.0.1:8080 }`。
- **镜像标签**：`main` 推送发布 `edge` 与 `sha-<short>`，`v*` tag 发布语义版本与 `latest`（amd64 + arm64）。

桌面端不受影响：仍为本地 SQLite 单用户、无登录。
