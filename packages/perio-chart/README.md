# @kqstone/perio-chart

牙周检查表 React 组件：全口 32 颗牙、每牙六个位点的 PD、GM、BOP、PI、MOB 和 FURC 录入，行标签悬停显示英文全称。组件是纯前端的，不联网、没有账号体系，数据存到哪里由宿主应用决定。

完整项目（Docker 网页版、Windows 桌面版、安卓版）见仓库：https://github.com/kqstone/perio-chart

本包是检查数据的记录组件，不是医疗器械，不提供诊断或治疗功能；宿主应用中的统计与参考分层不构成诊断或治疗建议。

![牙周检查表](https://raw.githubusercontent.com/kqstone/perio-chart/main/apps/website/public/chart.png)

*截图为虚拟病例。*

## 安装

```bash
pnpm add @kqstone/perio-chart
# 或 npm install @kqstone/perio-chart
```

Peer dependencies：`react@^19.0.0`、`react-dom@^19.0.0`、`antd@^6.0.0`、`@ant-design/icons@^6.0.0`。

## 用法

引入组件样式，外层包一层 Ant Design 的 `<App>`（工作台内部用 `App.useApp()` 弹提示）：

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

## 主要导出

- 组件：`PerioChartWorkspace`（带统计摘要、保存、图片识别对照的完整工作台）、`PerioChartBoard`（检查表网格）、`ToothColumn`（单牙位列）、`PerioRecognizeCompare`（识别结果对照）、`PerioTemplatesPage` / `PerioTemplateEditor`（纸质表识别模板管理与坐标微调）。
- 数据工具：`buildChartData`、`createDefaultChartData`、`mergeChartFillEmpty`、`chartHasMeaningfulData` 等，以及 `BuildChartDataOptions` / `ChartData` / `ToothData` 类型。
- 二维码编解码：`encodeChartQrPayload`、`decodeChartQrPayload`、`summarizeChart`。
- 撤销/重做：`useChartHistory`（快照栈，上限 50 步；同位点连续修改按 `coalesceKey` 合并，扫码/语音批量改用 `transaction: true` 算一步；宿主把 data 与自有输入一起打包成快照，`undo()`/`redo()` 返回快照由宿主应用）。`PerioChartWorkspace` 可选 prop `syncChartData` 供宿主在撤销/导入后同步数据不重挂载。
- 模板布局工具：`normalizeLayout`、`mapLayout`、`pinColumn`、`setRowHeight` 等。

完整清单以仓库的 `packages/perio-chart/src/index.ts` 为准。PRA、统计趋势、患者管理在仓库的 `apps/web` 里，不在这个包内。

未记录的 MOB/FURC 保持空白（`null`），和明确录的 0 区分，宿主存数据时请保留这个区别。界面缩写与数据字段对应：GM 存 `recession_buccal/lingual`、PI 存 `plaque`、MOB 存 `mobility`、FURC 存 `furcation_buccal/lingual`，字段名不变。`PerioChartBoard` 可选 prop `showCalRow`（默认关）显示推导行 CAL（= PD + GM，任一为空留空），供打印页使用，录入界面不显示。`buildChartData(data, { legacyZeroBlank })` 可显式指定 PD/GM 中 `0` 的含义：`true` 强制按旧格式把 `0` 迁为 `null`，`false` 强制按新格式保留所有 `0`（`null` 仍为未录入），不传时保持自动判别（满口无 `null` 时按旧格式迁移）。

## License

MIT

---

# @kqstone/perio-chart (English)

React components for periodontal charting: probing depth (PD), gingival margin (GM), bleeding on probing (BOP), plaque index (PI), mobility (MOB) and furcation involvement (FURC) at six sites per tooth; hovering a row label shows its English full name, full mouth. The components are front-end only — no network calls, no accounts. Where the data goes is up to the host app.

The full project (Docker web app, Windows desktop, Android) lives in the repo: https://github.com/kqstone/perio-chart

This package is a data-recording component. It is not a medical device and provides no diagnosis or treatment functionality; statistics and reference stratification in a host app are not diagnostic or treatment advice.

## Install

```bash
pnpm add @kqstone/perio-chart
# or: npm install @kqstone/perio-chart
```

Peer dependencies: `react@^19.0.0`, `react-dom@^19.0.0`, `antd@^6.0.0`, `@ant-design/icons@^6.0.0`.

## Usage

Import the stylesheet and wrap the chart in Ant Design's `<App>` (the workspace uses `App.useApp()` for messages):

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

## Main exports

- Components: `PerioChartWorkspace` (full workspace with summary stats, save, and image-recognition comparison), `PerioChartBoard` (chart grid), `ToothColumn` (single tooth), `PerioRecognizeCompare`, `PerioTemplatesPage` / `PerioTemplateEditor` (paper-chart recognition templates).
- Data helpers: `buildChartData`, `createDefaultChartData`, `mergeChartFillEmpty`, `chartHasMeaningfulData`, and the `BuildChartDataOptions` / `ChartData` / `ToothData` types.
- QR codec: `encodeChartQrPayload`, `decodeChartQrPayload`, `summarizeChart`.
- Undo/redo: `useChartHistory` (snapshot stack, 50 steps; same-site edits merge by `coalesceKey`, batch changes such as QR/voice import use `transaction: true` as one step; the host bundles chart data with its own inputs and applies snapshots returned by `undo()`/`redo()`). The optional `syncChartData` prop on `PerioChartWorkspace` lets the host push data back after undo/import without remounting.
- Template layout helpers: `normalizeLayout`, `mapLayout`, `pinColumn`, `setRowHeight`, etc.

See `packages/perio-chart/src/index.ts` in the repo for the full list. PRA, trend charts and patient management live in the repo's `apps/web`, not in this package.

Unrecorded MOB/FURC values stay blank (`null`), distinct from an explicitly recorded 0. Keep that distinction when persisting data. Display-to-field mapping (field names unchanged): GM is stored in `recession_buccal/lingual`, PI in `plaque`, MOB in `mobility`, FURC in `furcation_buccal/lingual`. The optional `showCalRow` prop on `PerioChartBoard` (default off) shows the derived CAL row (= PD + GM, blank when either side is blank) for print sheets; entry UIs do not show CAL. `buildChartData(data, { legacyZeroBlank })` accepts an explicit format option for PD/GM `0` values: `true` forces legacy migration (`0` → `null`), `false` preserves all `0` values (`null` stays blank), and omitting it keeps auto-detection (no `null` sites triggers legacy migration).

## License

MIT
