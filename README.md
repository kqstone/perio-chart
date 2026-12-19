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
