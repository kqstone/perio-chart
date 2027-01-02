# @kqstone/perio-chart

牙周检查表 React 组件：全口 32 颗牙、每牙六个位点的 PD、GM、BOP、PI、MOB、FURC，以及可选的角化组织宽度 KTW（种植体对应 KMW）与溢脓 SUP 录入，行标签悬停显示英文全称。组件是纯前端的，不联网、没有账号体系，数据存到哪里由宿主应用决定。

完整项目（Docker 网页版、Windows 一体服务端与桌面版、安卓版）见仓库根 [README.md](../../README.md)（[English](../../README.en.md)）：https://github.com/kqstone/perio-chart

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

## 多语言（i18n）

包内置中英双语字典，零新依赖（不用 i18next）。语言由宿主决定并传入：包不读 `localStorage`、不探测浏览器语言，也不保存用户选择。不传任何参数时默认中文（`'zh'`），与旧版渲染完全一致，原有接口不变。

### 方式一：组件 prop（单个组件）

`PerioChartWorkspace`、`PerioChartBoard`、`PerioRecognizeCompare`、`ToothColumn` 都接受可选 prop `locale?: 'zh' | 'en'` 和 `messages?: Partial<PerioMessages>`（覆盖个别文案）：

```tsx
<PerioChartWorkspace
  locale="en"
  messages={{ toothTypeCrown: 'Crown Restoration' }} // 只覆盖这一条，其余用英文
  initialChartData={buildChartData()}
  onSave={onSave}
/>
```

文案合并顺序：中文兜底 → `locale` 对应字典 → `messages` 覆盖。`messages` 建议定义在组件外或用 `useMemo` 保持引用稳定，避免无谓重渲染。

### 方式二：Provider（多个组件统一语言）

页面里有多个本包组件时，用 `PerioI18nProvider` 包一层，内部组件自动继承，不必逐个传 prop：

```tsx
import { PerioI18nProvider, PerioChartBoard, PerioRecognizeCompare } from '@kqstone/perio-chart';

<PerioI18nProvider locale={lang} messages={customMessages}>
  <PerioChartBoard chartData={data} onToothChange={onToothChange} />
  <PerioRecognizeCompare /* ... */ />
</PerioI18nProvider>
```

组件自身的 `locale` / `messages` prop 优先于 Provider：不传时完整继承 Provider；传了任一 prop 时按 prop 重新合并（只传 `messages` 沿用 Provider 的语言、只传 `locale` 切换语言），Provider 的覆盖文案不再叠加。

宿主自己的组件可读当前语言与文案：

```tsx
import { usePerioI18n, getToothTypeLabel } from '@kqstone/perio-chart';

const { locale, messages, toothTypeLabel } = usePerioI18n(); // 须在 PerioI18nProvider 内；无 Provider 时返回中文默认
getToothTypeLabel('crown', 'en'); // 'Crown'，不依赖 React 上下文
```

### 导出清单

| 导出 | 说明 |
|---|---|
| `PerioLocale`（类型） | `'zh' \| 'en'` |
| `PerioMessages`（类型） | 全部文案键（牙齿类型、颊/舌/腭侧、近中/正中/远中、触摸键盘、工作台保存/识别文案等） |
| `PERIO_MESSAGES` | 内置字典 `{ zh, en }`，可取来做宿主自己的合并 |
| `PerioI18nProvider` | `{ locale?, messages?, children }`，`locale` 默认 `'zh'` |
| `usePerioI18n()` | 返回 `PerioI18nValue`：`{ locale, messages, toothTypeLabel(type) }` |
| `resolvePerioMessages(locale?, overrides?)` | 按上述合并顺序得到完整文案表 |
| `getToothTypeLabel(type, locale?, overrides?)` | 单个牙齿类型标签 |

牙齿类型标签：天然牙 / Natural、种植体 / Implant、冠修复 / Crown、桥体 / Pontic、活动义齿 / Removable、缺失 / Missing。仅显示文案变化，数据里的类型 key（`natural` / `implant` / `crown` / `bridge` / `removable` / `missing`）、二维码与 DSL 均不变。

### 范围与注意

- 覆盖范围：检查表录入标签与牙位图行标签、指标悬停全称、牙齿类型选择面板、触摸键盘、工作台的保存/图片识别文案、识别对照。纸质表模板管理（`PerioTemplatesPage` / `PerioTemplateEditor`）暂未接入，仍为中文。
- 指标标签与 hover 全称已纳入 `PerioMessages`（共 19 个键）：`pdLabel` / `pdTitle`、`gmLabel` / `gmTitle`、`bopLabel` / `bopTitle`、`piLabel` / `piTitle`、`mobLabel` / `mobTitle`、`furcLabel` / `furcTitle`、`calLabel` / `calTitle`、`ktwLabel` / `ktwTitle` / `kmwTitle`、`supLabel` / `supTitle`。缩写默认中英一致（`PD` / `GM` / `BOP` / `PI` / `MOB` / `FURC` / `CAL` / `KTW` / `SUP`；种植体 KTW 录入标签固定显示 `KMW`），可通过 `messages` 覆盖（如 `{ pdLabel: 'Pocket' }`）。中文 hover 默认显示「中文全称（英文全称）」，英文 hover 显示英文全称：
  - `pdTitle`：探诊深度（Probing Depth） / Probing Depth
  - `gmTitle`：龈缘位置（Gingival Margin） / Gingival Margin
  - `bopTitle`：探诊出血（Bleeding on Probing） / Bleeding on Probing
  - `piTitle`：菌斑指数（Plaque Index） / Plaque Index
  - `mobTitle`：松动度（Mobility） / Mobility
  - `furcTitle`：根分叉病变（Furcation Involvement） / Furcation Involvement
  - `calTitle`：临床附着水平（Clinical Attachment Level） / Clinical Attachment Level
  - `ktwTitle`：角化组织宽度（Keratinized Tissue Width） / Keratinized Tissue Width；`kmwTitle`（种植体）：角化黏膜宽度（Keratinized Mucosa Width, KMW） / Keratinized Mucosa Width (KMW)
  - `supTitle`：溢脓（Suppuration） / Suppuration
- 牙位图行标签按侧别走字典：颊侧（`buccal`）→ 颊侧 / Buccal，上颌内侧（`palatal`）→ 腭侧 / Palatal，下颌内侧（`lingual`）→ 舌侧 / Lingual。
- 触摸键盘位点标签在英文下以空格分隔侧别与位点（如 `16 Buccal Mesial PD`），中文保持无空格（如 `16 颊侧近中 PD`）。
- 检查表上方的 `Right` / `Left` 表头整行已删除（整表、单牙、仅牙位图均不再显示）；字典中的 `right` / `left` 键保留以维持兼容。
- Ant Design 自身组件（日期选择、分页等）的语言由宿主的 `ConfigProvider locale` 控制，与本包 `locale` 互不影响，英文界面需两边都设置（如 `antd/locale/en_US`）。
- 第三种语言暂无内置字典：以 `'en'` 为基底，通过 `messages` 传入全部键的译文即可（键清单见 `PerioMessages` 类型），未传的键回落英文/中文。

## 2.0.0 变更（破坏性）

- **PD / GM 数值边界收窄与边界常量导出**：
  - `PD` 上限由 `20` 收窄为 **`19`**（合法范围 `0..19` mm）；`GM` 上限由 `20` 收窄为 **`19`**（合法范围 `-19..19` mm）。
  - `MOB` 为 `0..3`、`FURC` 为 `0..4`（支持 IV 度）、`KTW` 为 `0..15`。
  - 根入口新增导出常量：`PD_MIN`、`PD_MAX`、`GM_MIN`、`GM_MAX`、`MOB_MIN`、`MOB_MAX`、`FURC_MIN`、`FURC_MAX`。
  - `ToothColumn` 快捷键/输入、触摸键盘 `touchDigitValue` 与二维码编码 `encodeChartQrPayload` 均统一按 `PD 0–19`、`GM -19–19` 限幅。
- **`.perio` 档案包子路径导出 `@kqstone/perio-chart/package`**：纯文本分块封包编解码（临床正文 PerioDSL 明文、5 个隐私键可选口令加密 PBKDF2+AES-256-GCM、SHA-256 校验和、合并视图只存引用），与 `@meta cigs=/hba1c=` 快照键配套。
- **PerioDSL 2.0 子路径导出 `@kqstone/perio-chart/dsl`**：
  - 核心引擎（临床确定性内核）：提供手写有限状态词法器、递归下降解析器（`strict`/`lenient` 双模式）、确定性执行器、Flat / Compact Canonical 往返幂等序列化器与结构化诊断（含行列定位、`expected`/`actual`/`fixSuggestion`）。支持 `@perio 2`、`@meta`（仅非隐私表元信息，含 PII 键直接阻断）、`@scope`（`SCOPE_CONFLICT`）、`@mode`（`MODE_CONFLICT`）、`skip`、`default`、`preset normal`（默认 `pd=212`、`gm=-2,-1,-2`，不含 `ktw`）、牙位主体句、例外清单（不自动补阴性）与覆盖全部 8 项指标的 `seq`（`@m2d`/`@d2m`/`@flow`；降序牙段省略方向 `strict` 报错、`lenient` 告警）。**已彻底移除旧字段别名**（`strict` 与 `lenient` 均报 `LEGACY_ALIAS_REJECTED`），**不含任何 `eval`/`new Function`/具体扩展代码**；输入硬上限 64KB / 1000 行 / 2000 语句 / 5000 补丁。
  - 统一扩展接口 v1：核心仅预留 `DslExtension`、`DslExtensionManifest`、`DSL_EXTENSION_API_VERSION`、`KNOWN_DSL_EXTENSION_CAPABILITIES` 与 `@ext.<id>` 通用命名空间钩子，支持覆盖全部 8 项指标的值/相对增减/默认钩子、自定义命名空间语句、只读质控诊断与宿主 A/B 自动补全；所有扩展返回值均经核心强制二次边界校验（禁止 clamp），多扩展冲突报 `EXTENSION_CONFLICT`，序列化器永远输出 100% 标准核心 DSL。可选扩展以签名的 `.pdslx` 特殊包经应用内验签后按次通过 `options.extensions` 挂载。
- **BOP / SUP / PI 未检查态与 `null` 统一**：
  - 所有未录入 / 未检查状态统一使用 `null`（输入侧仍保留 `?` 兼容老数据，运行态由 `buildChartData` / `normalize*` 统一归一为 `null`，不再 `delete` 属性）。
  - `ToothData.bleeding_buccal` / `bleeding_lingual` 与 `suppuration_buccal` / `suppuration_lingual` 统一为**单侧牙面级** `BoolTriple | null`（`[boolean, boolean, boolean] | null`）。`null` 为未检查，数组为已检查（全 `false` 为阴性）。编辑一侧不再连带初始化对侧。
  - `ToothData.plaque` 保持**位点级** 4 位点 `[近中, 颊正中, 远中, 舌正中]`，改为 `PlaqueQuad | null`（每位点 `boolean | null`：`null` 未查 / `false` 阴性 / `true` 阳性）。
  - `normalizePlaque` 不再把空字符串 / 缺省 / 缺位填充为 `false`，改为保留 `null`；`normalizeBoolTriple` / `normalizeBleedingTriple` / `normalizeSuppurationTriple` 返回 `BoolTriple | null`（不再返回 `undefined`）。
  - 新增导出：`BoolSiteValue`、`BoolTriple`、`PlaqueQuad`、`normalizeBoolTriple`、`normalizeBleedingTriple`、`hasToothBopData`、`hasBopData`、`hasToothPiData`、`hasPiData`、`computeBopStats`、`computePiStats`、`mergeBoolSide`、`mergePlaqueQuad` 及相关统计/合并类型。
  - `encodeChartQrPayload` 一律输出 `PC1:` **v4**；`decodeChartQrPayload` 兼容 v1 / v2 / v3 / v4（解 v1–v3 时保留旧版 BOP/PI 布尔数组语义，解 v4 时严格区分 `null` 与 `false`）。
  - **所有指标单击仅聚焦、不录入**：鼠标单击 `BOP` / `SUP` / `PI` / `MOB` / `FURC` / `PD` / `GM` / `KTW` 均只聚焦格子并关闭触摸键盘，不直接改值；键盘 `Space`/`Enter`/轻点 `Ctrl` 切换布尔格，数字键录入数值/分级，`Backspace`/`Delete` 清空（`BOP`/`SUP` 清空整侧，`PI` 等清空当前位点）。触摸/笔点击仍聚焦并打开触摸键盘。
  - 触摸键盘：`bop` / `sup` 提供「整侧未查」与单侧 `Backspace`/`Delete` 清空；`supNoAndNext` 改为「本侧无溢脓并下一侧」；`pi` 提供按位点「清空（置 `null`）」。

## 1.0.0 变更（破坏性）

- `PerioItem` 扩展为 `'pd' | 'gm' | 'bop' | 'pi' | 'mob' | 'furc' | 'ktw' | 'sup'`；使用 `Record<PerioItem, T>` 或详尽 `switch` 的 TypeScript 消费方须补齐 `ktw` / `sup`。
- 新增 `DEFAULT_PERIO_ITEMS`（6 项，不含 `ktw`/`sup`）；`normalizeVisibleItems()` 空值回落 `DEFAULT_PERIO_ITEMS` 以保持存量表与 A4 打印零回归。配合 `autoRevealDataItems(items, chartData)` 在检测到 KTW/SUP 数据时自动显现。
- `ToothData` 新增可选 snake_case 字段：`keratinized_tissue_width?: number | null`（颊侧每牙 1 值，整数 `0..15` mm，`null` 未录与 `0` 真零严格区分；`< 2` 警示、`0` 加粗、`>= 2` 正常色）、`suppuration_buccal?: [boolean, boolean, boolean]`、`suppuration_lingual?: [boolean, boolean, boolean]`（缺省 `undefined` 为未检查，全 `false` 为已查阴性）。缺牙清空 KTW/SUP；种植体保留 KTW（显示 KMW）与 SUP，仍只清 FURC。SUP 阳性为黄色菱形，与菌斑 PI 的橙色圆点区分；同一位点 BOP 与 SUP 双阳时，黄色菱形缩小叠加在红色 BOP 圆中间。牙位图上 KTW 不显示数字：颊侧以粉色虚线表示膜龈联合位置，按屏幕序（右侧远中→中央→近中）以颊侧中央位点为精确锚点（`dMid = GMmid + KTW`，GM 空按 `0`/CEJ），两侧位点吸收一半 GM 差收敛并限幅不越过对应 GM（`dSide = max(GMside, dMid + 0.5 × (GMside − GMmid))`），再以单调三次平滑曲线串联采样，且每个采样点对 GM 线性插值做下限限幅（整条曲线不冠于 GM 线）；相邻牙段尾连段首，未录/缺牙/桥体/活动义齿断开，舌/腭侧不画。
- QR 编码器（`encodeChartQrPayload`）一律输出 `PC1:` **v3**；解码器兼容 v1 / v2 / v3（解 v1/v2 时 KTW 未录、SUP 未检查）。
- 新增纯函数导出：`KTW_MIN`、`KTW_MAX`、`normalizeKtw`、`normalizeSuppurationTriple`、`hasToothKtwData`、`hasToothSupData`、`hasKtwData`、`hasSupData`、`calcAttachedGingiva`、`computeKtwStats`、`computeSupStats`、`KTW_CONFLICT_REVIEW_DIFF`、`mergeKtwValue`、`mergeSupSide`、`isDefaultVisibleItems`、`autoRevealDataItems`。
- i18n `PerioMessages` 新增 `ktwLabel`/`ktwTitle`/`kmwTitle`/`supLabel`/`supTitle` 等键（中英同步）。

## 主要导出

- 组件：`PerioChartWorkspace`（带统计摘要、保存、图片识别对照的完整工作台）、`PerioChartBoard`（检查表网格）、`ToothColumn`（单牙位列）、`PerioRecognizeCompare`（识别结果对照）、`PerioTemplatesPage` / `PerioTemplateEditor`（纸质表识别模板管理与坐标微调）。
- 数据工具：`buildChartData`、`createDefaultChartData`、`mergeChartFillEmpty`、`chartHasMeaningfulData` 等，以及 `BuildChartDataOptions` / `ChartData` / `ToothData` 类型。
- 二维码编解码：`encodeChartQrPayload`、`decodeChartQrPayload`、`summarizeChart`。
- 撤销/重做：`useChartHistory`（快照栈，上限 50 步；同位点连续修改按 `coalesceKey` 合并，扫码/语音批量改用 `transaction: true` 算一步；宿主把 data 与自有输入一起打包成快照，`undo()`/`redo()` 返回快照由宿主应用）。`PerioChartWorkspace` 可选 prop `syncChartData` 供宿主在撤销/导入后同步数据不重挂载。
- 多语言：`PerioI18nProvider`、`usePerioI18n`、`PERIO_MESSAGES`、`resolvePerioMessages`、`getToothTypeLabel` 及 `PerioLocale` / `PerioMessages` 类型（见上文「多语言」）。
- 录入顺序与游标：`EntryOrderProvider`、`useEntryOrder`、`ENTRY_ORDER_PRESETS`、`buildEntrySequence`、`DEFAULT_ENTRY_ORDER` 等。
- 牙位图与严重度：`ToothSvg`、`buildQuadrantDepthLines`、`getPdSeverity`、`pdSeverityCellStyle` 等。
- 模板布局工具：`normalizeLayout`、`mapLayout`、`pinColumn`、`setRowHeight` 等。

完整清单以仓库的 `packages/perio-chart/src/index.ts` 为准。PRA、统计趋势、患者管理在仓库的 `apps/web` 里，不在这个包内。

未记录的 MOB/FURC 保持空白（`null`），和明确录的 0 区分，宿主存数据时请保留这个区别。界面缩写与数据字段对应：GM 存 `recession_buccal/lingual`、PI 存 `plaque`、MOB 存 `mobility`、FURC 存 `furcation_buccal/lingual`，字段名不变。`PerioChartBoard` 可选 prop `showCalRow`（默认关）显示推导行 CAL（= PD + GM，任一为空留空），供打印页使用，录入界面不显示。`buildChartData(data, { legacyZeroBlank })` 可显式指定 PD/GM 中 `0` 的含义：`true` 强制按旧格式把 `0` 迁为 `null`，`false` 强制按新格式保留所有 `0`（`null` 仍为未录入），不传时保持自动判别（满口无 `null` 时按旧格式迁移）。

## License

MIT

---

# @kqstone/perio-chart (English)

React components for periodontal charting: probing depth (PD), gingival margin (GM), bleeding on probing (BOP), plaque index (PI), mobility (MOB), furcation involvement (FURC), plus optional keratinized tissue width KTW (KMW for implants) and suppuration (SUP) at six sites per tooth; hovering a row label shows its English full name, full mouth. The components are front-end only — no network calls, no accounts. Where the data goes is up to the host app.

The full project (Docker web app, Windows all-in-one server and desktop client, Android) lives in the repo root [README.en.md](../../README.en.md) ([中文](../../README.md)): https://github.com/kqstone/perio-chart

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

## Internationalization (i18n)

Built-in Chinese/English dictionaries, no new dependency (no i18next). The host owns the language choice: the package never reads `localStorage`, never sniffs the browser language, and does not persist the selection. With no props the UI defaults to Chinese (`'zh'`), rendering exactly as before; existing APIs are unchanged.

### Option 1: component props (single component)

`PerioChartWorkspace`, `PerioChartBoard`, `PerioRecognizeCompare` and `ToothColumn` all accept optional `locale?: 'zh' | 'en'` and `messages?: Partial<PerioMessages>` (per-string overrides):

```tsx
<PerioChartWorkspace
  locale="en"
  messages={{ toothTypeCrown: 'Crown Restoration' }} // overrides one string, rest stay English
  initialChartData={buildChartData()}
  onSave={onSave}
/>
```

Merge order: Chinese fallback → the `locale` dictionary → `messages` overrides. Define `messages` outside the component or memoize it to keep the reference stable.

### Option 2: provider (one language for several components)

Wrap the page in `PerioI18nProvider` and inner components inherit it — no per-component props needed:

```tsx
import { PerioI18nProvider, PerioChartBoard, PerioRecognizeCompare } from '@kqstone/perio-chart';

<PerioI18nProvider locale={lang} messages={customMessages}>
  <PerioChartBoard chartData={data} onToothChange={onToothChange} />
  <PerioRecognizeCompare /* ... */ />
</PerioI18nProvider>
```

A component's own `locale` / `messages` props win over the provider: pass neither to inherit fully; pass either to re-merge from the props (`messages` alone keeps the provider's language, `locale` alone switches language), without stacking the provider's overrides.

Host components can read the current language and strings:

```tsx
import { usePerioI18n, getToothTypeLabel } from '@kqstone/perio-chart';

const { locale, messages, toothTypeLabel } = usePerioI18n(); // inside PerioI18nProvider; Chinese defaults without one
getToothTypeLabel('crown', 'en'); // 'Crown', no React context needed
```

### Exports

| Export | Description |
|---|---|
| `PerioLocale` (type) | `'zh' \| 'en'` |
| `PerioMessages` (type) | All message keys (tooth types, buccal/lingual/palatal, mesial/middle/distal, touch keypad, workspace save/recognition copy, …) |
| `PERIO_MESSAGES` | Built-in dictionaries `{ zh, en }` for host-side merging |
| `PerioI18nProvider` | `{ locale?, messages?, children }`, `locale` defaults to `'zh'` |
| `usePerioI18n()` | Returns `PerioI18nValue`: `{ locale, messages, toothTypeLabel(type) }` |
| `resolvePerioMessages(locale?, overrides?)` | Full message table using the merge order above |
| `getToothTypeLabel(type, locale?, overrides?)` | A single tooth-type label |

Tooth-type labels: 天然牙 / Natural, 种植体 / Implant, 冠修复 / Crown, 桥体 / Pontic, 活动义齿 / Removable, 缺失 / Missing. Display copy only — the stored type keys (`natural` / `implant` / `crown` / `bridge` / `removable` / `missing`), QR payloads and the DSL are unchanged.

### Scope and notes

- Covered: chart entry and tooth-chart row labels, index hover tooltips, the tooth-type picker, the touch keypad, workspace save/image-recognition copy, and recognition comparison. Paper-chart template management (`PerioTemplatesPage` / `PerioTemplateEditor`) is not localized yet and stays Chinese.
- Index labels and hover titles are configurable via 19 keys in `PerioMessages`: `pdLabel` / `pdTitle`, `gmLabel` / `gmTitle`, `bopLabel` / `bopTitle`, `piLabel` / `piTitle`, `mobLabel` / `mobTitle`, `furcLabel` / `furcTitle`, `calLabel` / `calTitle`, `ktwLabel` / `ktwTitle` / `kmwTitle`, and `supLabel` / `supTitle`. Abbreviations default to `PD` / `GM` / `BOP` / `PI` / `MOB` / `FURC` / `CAL` / `KTW` / `SUP` in both locales (the KTW entry label for implants is fixed as `KMW`) and can be overridden via `messages` (e.g. `{ pdLabel: 'Pocket' }`). Chinese hover titles default to `中文全称（English Full Name）`, and English hover titles show the English full name:
  - `pdTitle`: 探诊深度（Probing Depth） / Probing Depth
  - `gmTitle`: 龈缘位置（Gingival Margin） / Gingival Margin
  - `bopTitle`: 探诊出血（Bleeding on Probing） / Bleeding on Probing
  - `piTitle`: 菌斑指数（Plaque Index） / Plaque Index
  - `mobTitle`: 松动度（Mobility） / Mobility
  - `furcTitle`: 根分叉病变（Furcation Involvement） / Furcation Involvement
  - `calTitle`: 临床附着水平（Clinical Attachment Level） / Clinical Attachment Level
  - `ktwTitle`: 角化组织宽度（Keratinized Tissue Width） / Keratinized Tissue Width; `kmwTitle` (implants): 角化黏膜宽度（Keratinized Mucosa Width, KMW） / Keratinized Mucosa Width (KMW)
  - `supTitle`: 溢脓（Suppuration） / Suppuration
- Tooth-chart row labels follow the dictionary by side: buccal → 颊侧 / Buccal, upper inner → 腭侧 / Palatal, lower inner → 舌侧 / Lingual.
- Touch keypad site labels use a space between side and site in English (e.g. `16 Buccal Mesial PD`) and no space in Chinese (e.g. `16 颊侧近中 PD`).
- The `Right` / `Left` header row above the chart board has been removed (for full board, single-tooth, and `chartOnly` views). The `right` / `left` message keys remain for compatibility.
- Ant Design's own components (date pickers, pagination, …) follow the host's `ConfigProvider locale`, independent of this package's `locale`; an English UI needs both (e.g. `antd/locale/en_US`).
- No built-in third language: start from `'en'` and pass a full translation through `messages` (keys are listed in the `PerioMessages` type); omitted keys fall back to English/Chinese.

## Breaking changes in 2.0.0

- **Narrowed PD / GM bounds and exported limit constants**:
  - `PD` upper bound narrowed from `20` to **`19`** (valid range `0..19` mm); `GM` upper bound narrowed from `20` to **`19`** (valid range `-19..19` mm).
  - `MOB` is `0..3`, `FURC` is `0..4` (including grade IV), and `KTW` is `0..15`.
  - Root entry exports `PD_MIN`, `PD_MAX`, `GM_MIN`, `GM_MAX`, `MOB_MIN`, `MOB_MAX`, `FURC_MIN`, `FURC_MAX`.
  - `ToothColumn` entry/shortcuts, `touchDigitValue`, and `encodeChartQrPayload` all clamp to `PD 0–19` and `GM -19–19`.
- **PerioDSL 2.0 subpath export `@kqstone/perio-chart/dsl`**:
  - Core engine (clinical deterministic core): hand-written finite-state lexer, recursive-descent parser (`strict`/`lenient` modes), deterministic executor, lossless Flat & Compact Canonical serializers, and structured diagnostics (`line`, `column`, `expected`, `actual`, `fixSuggestion`). Supports `@perio 2`, non-PII `@meta` (blocks PII keys), `@scope` (`SCOPE_CONFLICT`), `@mode` (`MODE_CONFLICT`), `skip`, `default`, `preset normal` (`pd=212`, `gm=-2,-1,-2`, excludes `ktw`), tooth statements, exception lists (no implicit negative fill), and `seq` across all 8 metrics (`@m2d`/`@d2m`/`@flow`; descending range without direction errors in `strict` and warns in `lenient`). **All legacy field aliases are rejected in both modes** (`LEGACY_ALIAS_REJECTED`). **Zero `eval`/`new Function`/extension-specific code**; bounded to 64KB / 1000 lines / 2000 statements / 5000 patches.
  - Unified Extension API v1: the core exposes only neutral extension contracts (`DslExtension`, `DslExtensionManifest`, `DSL_EXTENSION_API_VERSION`, `KNOWN_DSL_EXTENSION_CAPABILITIES`) and `@ext.<id>` namespaced statements supporting value/delta/default hooks across all 8 metrics, custom statements, read-only post-validation diagnostics, and autofill providers. Extension return values are strictly re-validated by core bounds (no clamping), multi-extension claims fail with `EXTENSION_CONFLICT`, and serializers always emit standard core DSL. Signed `.pdslx` packages are verified by the host and attached per call via `options.extensions`.
- **Unexamined state for BOP / SUP / PI and `null` unification**:
  - Runtime, default, storage, sync, and export representations now use explicit `null` for unrecorded/unexamined states (optional `?` remains for legacy inputs; `buildChartData` / `normalize*` normalize `undefined` to `null` instead of deleting keys).
  - `ToothData.bleeding_buccal` / `bleeding_lingual` and `suppuration_buccal` / `suppuration_lingual` are strictly **single-side** `BoolTriple | null` (`[boolean, boolean, boolean] | null`). Editing one side never initializes the opposite side.
  - `ToothData.plaque` stays **per-site** across 4 sites `[M, B, D, L]` as `PlaqueQuad | null` (each site is `boolean | null`).
  - `normalizePlaque` preserves `null` for missing/blank entries instead of coercing to `false`; `normalizeBoolTriple` / `normalizeBleedingTriple` / `normalizeSuppurationTriple` return `BoolTriple | null` (not `undefined`).
  - New exports: `BoolSiteValue`, `BoolTriple`, `PlaqueQuad`, `normalizeBoolTriple`, `normalizeBleedingTriple`, `hasToothBopData`, `hasBopData`, `hasToothPiData`, `hasPiData`, `computeBopStats`, `computePiStats`, `mergeBoolSide`, `mergePlaqueQuad`, and related stats/merge types.
  - `encodeChartQrPayload` always emits `PC1:` **v4**; `decodeChartQrPayload` stays compatible with v1 / v2 / v3 / v4 (v1–v3 keep legacy false-filled BOP/PI arrays; v4 roundtrips `null` vs `false` losslessly).
  - **Single click focuses only across all metrics**: mouse clicks on `BOP` / `SUP` / `PI` / `MOB` / `FURC` / `PD` / `GM` / `KTW` only focus the cell and close the touch keypad without mutating values. Use keyboard (`Space`/`Enter`/tap `Ctrl` for boolean dots, digits for numeric/grade cells, `Backspace`/`Delete` to clear — whole side for `BOP`/`SUP`, single site for `PI`/numeric/grade); touch/pen taps still focus and open the touch keypad.
  - Touch keypad: `bop` / `sup` support resetting a single side to `null` (also via `Backspace`/`Delete`), `supNoAndNext` marks only the current side negative and moves to the next side, and `pi` clears a single site to `null`.

## Breaking changes in 1.0.0

- `PerioItem` is now `'pd' | 'gm' | 'bop' | 'pi' | 'mob' | 'furc' | 'ktw' | 'sup'`. TypeScript consumers using `Record<PerioItem, T>` or exhaustive `switch` statements must handle `ktw` and `sup`.
- Added `DEFAULT_PERIO_ITEMS` (6 items, excluding `ktw`/`sup`). `normalizeVisibleItems()` now falls back to `DEFAULT_PERIO_ITEMS` so existing charts without `visible_items` keep zero layout/print regression. Use `autoRevealDataItems(items, chartData)` to automatically surface `ktw`/`sup` when data is present.
- `ToothData` adds optional snake_case fields: `keratinized_tissue_width?: number | null` (buccal single value, integer `0..15` mm; `null` unrecorded vs `0` measured zero; `< 2` warning, `0` bold emphasis, `>= 2` normal) and `suppuration_buccal?: [boolean, boolean, boolean]`, `suppuration_lingual?: [boolean, boolean, boolean]` (`undefined` = unexamined, all `false` = examined negative). Missing teeth clear KTW/SUP; implants keep KTW (labeled KMW) and SUP while still clearing FURC only. Positive SUP is a yellow diamond, distinct from the orange plaque (PI) dot; when a site is co-positive for BOP and SUP, a smaller yellow diamond overlays the center of the red BOP circle. On the tooth chart KTW shows no number: the pink dashed buccal line marks the mucogingival junction in screen order (distal→center→mesial on right quadrants), anchored exactly at the buccal central site (`dMid = GMmid + KTW`, blank GM counts as `0`/CEJ), with side sites converging by half the GM difference clamped at their own GM (`dSide = max(GMside, dMid + 0.5 × (GMside − GMmid))`), joined by a sampled monotone cubic smooth curve floor-clamped against the linearly interpolated GM line so it never crosses coronal to GM. Adjacent recorded teeth connect segment-end to segment-start, breaking at unrecorded, missing, bridge, or removable teeth, and nothing is drawn on the lingual/palatal side.
- `encodeChartQrPayload` now always emits `PC1:` **v3**; `decodeChartQrPayload` supports v1 / v2 / v3 (v1/v2 decode with KTW `null` and SUP `undefined`).
- New exported helpers: `KTW_MIN`, `KTW_MAX`, `normalizeKtw`, `normalizeSuppurationTriple`, `hasToothKtwData`, `hasToothSupData`, `hasKtwData`, `hasSupData`, `calcAttachedGingiva`, `computeKtwStats`, `computeSupStats`, `KTW_CONFLICT_REVIEW_DIFF`, `mergeKtwValue`, `mergeSupSide`, `isDefaultVisibleItems`, `autoRevealDataItems`.
- `PerioMessages` adds `ktwLabel`/`ktwTitle`/`kmwTitle`/`supLabel`/`supTitle` and related keys in both `zh` and `en`.

## Main exports

- Components: `PerioChartWorkspace` (full workspace with summary stats, save, and image-recognition comparison), `PerioChartBoard` (chart grid), `ToothColumn` (single tooth), `PerioRecognizeCompare`, `PerioTemplatesPage` / `PerioTemplateEditor` (paper-chart recognition templates).
- Data helpers: `buildChartData`, `createDefaultChartData`, `mergeChartFillEmpty`, `chartHasMeaningfulData`, and the `BuildChartDataOptions` / `ChartData` / `ToothData` types.
- QR codec: `encodeChartQrPayload`, `decodeChartQrPayload`, `summarizeChart`.
- Undo/redo: `useChartHistory` (snapshot stack, 50 steps; same-site edits merge by `coalesceKey`, batch changes such as QR/voice import use `transaction: true` as one step; the host bundles chart data with its own inputs and applies snapshots returned by `undo()`/`redo()`). The optional `syncChartData` prop on `PerioChartWorkspace` lets the host push data back after undo/import without remounting.
- i18n: `PerioI18nProvider`, `usePerioI18n`, `PERIO_MESSAGES`, `resolvePerioMessages`, `getToothTypeLabel`, and the `PerioLocale` / `PerioMessages` types (see "Internationalization" above).
- Entry order & cursor: `EntryOrderProvider`, `useEntryOrder`, `ENTRY_ORDER_PRESETS`, `buildEntrySequence`, `DEFAULT_ENTRY_ORDER`, etc.
- Tooth SVG & severity helpers: `ToothSvg`, `buildQuadrantDepthLines`, `getPdSeverity`, `pdSeverityCellStyle`, etc.
- Template layout helpers: `normalizeLayout`, `mapLayout`, `pinColumn`, `setRowHeight`, etc.

See `packages/perio-chart/src/index.ts` in the repo for the full list. PRA, trend charts and patient management live in the repo's `apps/web`, not in this package.

Unrecorded MOB/FURC values stay blank (`null`), distinct from an explicitly recorded 0. Keep that distinction when persisting data. Display-to-field mapping (field names unchanged): GM is stored in `recession_buccal/lingual`, PI in `plaque`, MOB in `mobility`, FURC in `furcation_buccal/lingual`. The optional `showCalRow` prop on `PerioChartBoard` (default off) shows the derived CAL row (= PD + GM, blank when either side is blank) for print sheets; entry UIs do not show CAL. `buildChartData(data, { legacyZeroBlank })` accepts an explicit format option for PD/GM `0` values: `true` forces legacy migration (`0` → `null`), `false` preserves all `0` values (`null` stays blank), and omitting it keeps auto-detection (no `null` sites triggers legacy migration).

## License

MIT
