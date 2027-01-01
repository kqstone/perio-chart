import {
  FURC_MAX,
  FURC_MIN,
  GM_MAX,
  GM_MIN,
  KTW_MAX,
  KTW_MIN,
  MOB_MAX,
  MOB_MIN,
  PD_MAX,
  PD_MIN,
} from '@kqstone/perio-chart';
import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function NpmDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">NPM PACKAGE · @KQSTONE/PERIO-CHART</div>
      <h1>@kqstone/perio-chart 与 .perio 档案包</h1>
      <p className="docs-lead">
        纯前端牙周检查表 React 组件包（当前 <code>v2.0.0</code>，MIT）。不联网、无账号体系、数据存储由宿主决定；
        并提供 <code>/dsl</code>（PerioDSL 2.0 核心）、<code>/package</code>（<code>.perio</code> 档案包）和{' '}
        <code>/css</code> 子路径导出。
      </p>

      <h2 id="install">1. 安装与子路径导出</h2>
      <CodeBlock
        label="bash"
        code={`pnpm add @kqstone/perio-chart
# 或 npm install @kqstone/perio-chart`}
      />
      <p>
        Peer dependencies：<code>react@^19.0.0</code>、<code>react-dom@^19.0.0</code>、<code>antd@^6.0.0</code>、
        <code>@ant-design/icons@^6.0.0</code>。直接依赖仅含 <code>fflate</code>。
      </p>

      <DocsTable
        caption="package.json 导出子路径"
        headers={['子路径', '内容', '典型用途']}
        rows={[
          [<code>@kqstone/perio-chart</code>, 'React 组件、类型、数据/统计/合并/QR/录入顺序/模板工具', '嵌入宿主病例系统'],
          [<code>@kqstone/perio-chart/dsl</code>, 'PerioDSL 2.0 纯确定性核心引擎与扩展接口 v1', '无 React/DOM，可在 Node/Worker 运行'],
          [<code>@kqstone/perio-chart/package</code>, '.perio 档案包编解码、隐私加密、gzip、审计 DSL 补丁', '与 DSL 核心严格解耦'],
          [<code>@kqstone/perio-chart/css</code>, '组件样式表（别名 @kqstone/perio-chart/styles.css）', '应用入口引入一次'],
        ]}
      />

      <h2 id="quickstart">2. 最小接入示例</h2>
      <p>
        在入口引入样式表，并确保外层包裹 Ant Design 的 <code>&lt;App&gt;</code>（工作台内部通过{' '}
        <code>App.useApp()</code> 弹出提示）：
      </p>
      <CodeBlock
        label="tsx"
        code={`import { App as AntdApp, ConfigProvider } from 'antd';
import { PerioChartWorkspace, buildChartData } from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';

export function App() {
  return (
    <ConfigProvider>
      <AntdApp>
        <PerioChartWorkspace
          initialChartData={buildChartData()}
          onSave={async (data) => {
            // data 是整张检查表，存到宿主后端或本地数据库
            console.log('saved chart', data);
          }}
        />
      </AntdApp>
    </ConfigProvider>
  );
}
`}
      />

      <h2 id="exports">3. 主要导出总表</h2>
      <DocsTable
        caption="@kqstone/perio-chart 主要导出清单"
        headers={['分类', '代表导出', '说明']}
        rows={[
          [
            'UI 组件',
            <code>PerioChartWorkspace, PerioChartBoard, ToothColumn, ToothSvg, PerioRecognizeCompare, PerioTemplatesPage, PerioTemplateEditor</code>,
            '完整工作台、32 牙网格、单牙位列、牙位图、识别对照及纸质模板坐标编辑器；PerioChartBoard 可选 showCalRow（默认关，供打印页显示 CAL）',
          ],
          [
            '边界与常量',
            <code>PD_MIN..PD_MAX, GM_MIN..GM_MAX, MOB_MIN..MOB_MAX, FURC_MIN..FURC_MAX, KTW_MIN..KTW_MAX</code>,
            `当前值域：PD ${PD_MIN}..${PD_MAX}、GM ${GM_MIN}..${GM_MAX}、MOB ${MOB_MIN}..${MOB_MAX}、FURC ${FURC_MIN}..${FURC_MAX}、KTW ${KTW_MIN}..${KTW_MAX}`,
          ],
          [
            '数据与归一化',
            <code>buildChartData, createDefaultChartData, mergeChartFillEmpty, chartHasMeaningfulData, normalizeBoolTriple, normalizeBleedingTriple, normalizeSuppurationTriple, normalizePlaque, normalizeKtw</code>,
            'buildChartData(data, { legacyZeroBlank }) 支持显式指定旧格式 0→null 迁移或保留全部实测 0',
          ],
          [
            '可见指标与检测',
            <code>ALL_PERIO_ITEMS, DEFAULT_PERIO_ITEMS, normalizeVisibleItems, autoRevealDataItems, isDefaultVisibleItems, hasBopData, hasPiData, hasKtwData, hasSupData</code>,
            'DEFAULT_PERIO_ITEMS 默认 6 项（不含 ktw/sup）；autoRevealDataItems 在有数据时自动显现',
          ],
          [
            '统计与合并规则',
            <code>computeBopStats, computePiStats, computeKtwStats, computeSupStats, mergeBoolSide, mergePlaqueQuad, mergeKtwValue, mergeSupSide, calcAttachedGingiva</code>,
            '严格区分未查（null）与阴性（false）；供宿主当次统计与合并视图复用',
          ],
          [
            '录入顺序与游标',
            <code>EntryOrderProvider, useEntryOrder, ENTRY_ORDER_PRESETS, buildEntrySequence, DEFAULT_ENTRY_ORDER, findAdjacentEntry</code>,
            '支持按指标/按颌/按象限/按牙、蛇形折返或同向重置、跳过已填格与游标高亮',
          ],
          [
            '撤销 / 重做',
            <code>useChartHistory, ChartHistoryController</code>,
            '快照栈上限 50 步；coalesceKey 合并同位点连续修改，transaction: true 整批合并为一步；配合 syncChartData prop 同步不重挂载',
          ],
          [
            '二维码编解码',
            <code>QR_PAYLOAD_PREFIX, encodeChartQrPayload, decodeChartQrPayload, summarizeChart</code>,
            '编码器输出 PC1: v4（无损区分 null 与 false）；解码器兼容 v1–v4',
          ],
          [
            '严重度与牙位图',
            <code>getPdSeverity, getPdSeverityLevel, pdSeverityCellStyle, buildQuadrantDepthLines, TOOTH_SVG_SPECS</code>,
            'PD 颜色分级与颊/舌侧牙位图深度曲线（含粉色虚线膜龈联合曲线 KTW/KMW）',
          ],
          [
            '模板布局工具',
            <code>normalizeLayout, mapLayout, pinColumn, pinRow, setRowHeight, setRoiBox, unlockRoi</code>,
            '纸质表识别坐标与 ROI 管理（目前仍为中文界面）',
          ],
        ]}
      />
      <p>
        完整导出以仓库{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/packages/perio-chart/src/index.ts"
          target="_blank"
          rel="noreferrer"
        >
          packages/perio-chart/src/index.ts
        </a>{' '}
        为准。PRA 参考分层、双栏趋势、合并检查落库与患者管理位于 <code>apps/web</code>，不在 npm 包内。
      </p>

      <h2 id="i18n">4. 多语言（i18n）</h2>
      <p>
        包内置中英双语字典（零额外依赖），默认中文（<code>'zh'</code>），不读 <code>localStorage</code>、不探测浏览器语言。
        合并顺序：中文兜底 → <code>locale</code> 字典 → <code>messages</code> 覆盖。
      </p>
      <CodeBlock
        label="tsx"
        code={`import { PerioI18nProvider, PerioChartBoard, getToothTypeLabel } from '@kqstone/perio-chart';

// 方式一：Provider 统一语言（组件自身 locale / messages prop 优先）
<PerioI18nProvider locale="en" messages={{ toothTypeCrown: 'Crown Restoration' }}>
  <PerioChartBoard chartData={data} onToothChange={onToothChange} />
</PerioI18nProvider>

// 方式二：脱离 React 上下文取标签
getToothTypeLabel('crown', 'en'); // 'Crown'`}
      />
      <ul>
        <li>
          指标标签与悬停全称共 19 个键：<code>pdLabel/pdTitle</code>、<code>gmLabel/gmTitle</code>、
          <code>bopLabel/bopTitle</code>、<code>piLabel/piTitle</code>、<code>mobLabel/mobTitle</code>、
          <code>furcLabel/furcTitle</code>、<code>calLabel/calTitle</code>、<code>ktwLabel/ktwTitle/kmwTitle</code>、
          <code>supLabel/supTitle</code>（种植体 KTW 录入标签固定显示 <code>KMW</code>）。
        </li>
        <li>
          Ant Design 自身组件语言由宿主的 <code>ConfigProvider locale</code> 控制，英文界面需两边同时设置（如{' '}
          <code>antd/locale/en_US</code>）。
        </li>
        <li>
          检查表上方旧的 <code>Right / Left</code> 表头整行已移除；字典内 <code>right / left</code> 键仅保留兼容。
        </li>
      </ul>

      <h2 id="breaking">5. 破坏性变更摘要（2.0.0 &amp; 1.0.0）</h2>
      <ul>
        <li>
          <b>2.0.0 — 数值边界收窄</b>：PD 上限由 20 收窄为 <code>19</code>（<code>0..19</code>），GM 收窄为{' '}
          <code>-19..19</code>；新增导出 <code>PD_MIN/MAX</code>、<code>GM_MIN/MAX</code>、<code>MOB_MIN/MAX</code>、
          <code>FURC_MIN/MAX</code>。
        </li>
        <li>
          <b>2.0.0 — BOP/SUP/PI 未检查态与 null 统一</b>：<code>bleeding_buccal/lingual</code> 与{' '}
          <code>suppuration_buccal/lingual</code> 为单侧 <code>BoolTriple | null</code>（编辑一侧不连带初始化对侧）；
          <code>plaque</code> 为四位点 <code>PlaqueQuad | null</code>；<code>normalizePlaque</code> 不再把空位填充为{' '}
          <code>false</code>；QR 输出升至 <code>PC1: v4</code>。
        </li>
        <li>
          <b>2.0.0 — 单击仅聚焦</b>：鼠标单击任意指标格均只聚焦并关闭触摸键盘，不直接改值；用键盘{' '}
          <code>Space/Enter/Ctrl</code> 或数字键录入，<code>Backspace/Delete</code> 清空（BOP/SUP 清整侧，PI 清单点）。
        </li>
        <li>
          <b>2.0.0 — 新增子路径</b>：新增 <code>@kqstone/perio-chart/dsl</code>（PerioDSL 2.0 确定性核心）与{' '}
          <code>@kqstone/perio-chart/package</code>（<code>.perio</code> 档案包）。
        </li>
        <li>
          <b>1.0.0 — 新增 KTW / SUP</b>：<code>PerioItem</code> 扩展至 8 项（详尽 <code>switch</code> 需补齐{' '}
          <code>ktw/sup</code>）；缺牙清 KTW/SUP，种植体保留 KTW（显示 KMW）与 SUP、仅清 FURC；默认{' '}
          <code>visible_items</code> 回落原 6 项。
        </li>
      </ul>

      <h2 id="perio-package">6. .perio 档案包（@kqstone/perio-chart/package）</h2>
      <p>
        为保持 DSL 核心零加密/压缩依赖，<code>.perio</code> 档案封包独立放在{' '}
        <code>@kqstone/perio-chart/package</code> 子路径中。特点：纯文本分块、临床正文为 PerioDSL 2.0 明文可读、
        5 个隐私键（姓名、病历号、电话、身份证号、出生日期）默认口令加密（PBKDF2 + AES-256-GCM）、可选 gzip、
        带 SHA-256 校验和；合并视图只存引用定义不重复存数据。
      </p>
      <DocsTable
        caption=".perio 档案包子路径主要导出"
        headers={['分类', '导出符号']}
        rows={[
          ['编解码与格式嗅探', <code>encodePerioPackage, decodePerioPackage, encodeSingleChartPerio, decodeSingleChartPerio, sniffPerioFormat</code>],
          ['隐私加密与校验', <code>PII_ENCRYPTED_FIELDS, ENC_VALUE_PREFIX, PiiDecryptError, sha256HexBytes, sha256HexText, DEFAULT_KDF_ITERATIONS</code>],
          ['gzip 安全压缩', <code>gzipPerioText, gunzipPerioBytes, isGzipBytes, GzipSecurityError</code>],
          ['审计 DSL 补丁', <code>generateAuditDslPatch, generateAuditDslPatchAsync, replayAuditDslPatches</code>],
        ]}
      />
      <CodeBlock
        label="ts"
        code={`import { encodePerioPackage, decodePerioPackage, sniffPerioFormat } from '@kqstone/perio-chart/package';

// 嗅探输入格式（.perio / .perio.gz / 单表 .perio / JSON v1–v4 / flat.v3）
const kind = sniffPerioFormat(bytes);

// 导出患者档案包（可选 gzip 与隐私口令加密）
const { text, sha256 } = await encodePerioPackage(pkg, {
  passphrase: 'your-export-passphrase',
});

// 解码并校验
const decoded = await decodePerioPackage(text, {
  passphrase: 'your-export-passphrase',
});`}
      />
    </article>
  );
}
