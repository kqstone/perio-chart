import {
  ALL_PERIO_DSL_FIELDS,
  DEFAULT_DSL_LIMITS,
  DSL_MAJOR_VERSION,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  KTW_LIMITS,
  LEGACY_FIELD_ALIASES,
  MOB_LIMITS,
  NORMAL_DEFAULTS,
  PD_LIMITS,
} from '@kqstone/perio-chart/dsl';
import { DSL_PAGE_EXAMPLES } from '../dslExamples';
import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function DslDoc() {
  const legacyPairs = Object.entries(LEGACY_FIELD_ALIASES)
    .map(([oldName, newName]) => `${oldName} → ${newName}`)
    .join(', ');

  return (
    <article className="docs-article">
      <div className="kicker left">PERIODSL {DSL_MAJOR_VERSION}.0 CORE</div>
      <h1>PerioDSL {DSL_MAJOR_VERSION}.0 核心参考</h1>
      <p className="docs-lead">
        面向牙周检查表的确定性、无损、紧凑文本语言（<code>@kqstone/perio-chart/dsl</code>）。核心零 React / DOM /
        LLM / ASR / <code>eval</code> / 扩展实现，可在浏览器、Node.js 与 Worker 中直接运行。
        面向非开发者的双语速查页见 <a href="/dsl">/dsl</a>（<a href="/dsl/en">English</a>）。
      </p>

      <div className="plugin-note docs-callout">
        <h3>数据语义红线</h3>
        <ul>
          <li>
            <b>空（<code>_</code>）≠ 实测 <code>0</code></b>：未录入/未查位点保持 <code>null</code>，绝不静默转为 0。
          </li>
          <li>
            <b>符号契约（{GM_SIGN_CONTRACT.formula}）</b>：{GM_SIGN_CONTRACT.positiveLabel}；
            {GM_SIGN_CONTRACT.negativeLabel}；{GM_SIGN_CONTRACT.zeroLabel}（{GM_SIGN_CONTRACT.minMm}..
            {GM_SIGN_CONTRACT.maxMm} mm）。
          </li>
          <li>
            <b>未查态语义</b>：BOP / SUP 保留单侧未查态；PI 采用四位点 <code>[M, B, D, L]</code> 三态（<code>+ / - / _</code>）。
          </li>
          <li>
            <b>位点序与方向</b>：显式牙位语句固定解剖序 <code>[M, C, D]</code>；<code>seq</code> 顺序流须显式标注{' '}
            <code>@d2m</code> / <code>@m2d</code> / <code>@flow</code>。
          </li>
          <li>
            <b>禁用旧别名与 PII</b>：已移除别名在 <code>strict</code> 与 <code>lenient</code> 模式下均报错（
            <code>LEGACY_ALIAS_REJECTED</code>）：<code>{legacyPairs}</code>。禁止在 <code>@meta</code> 写入姓名/身份证/电话等 PII 键。
          </li>
          <li>
            <b>预设与安全硬上限</b>：<code>preset normal</code> 默认 <code>PD={NORMAL_DEFAULTS.pd.join('')}</code>、
            <code>GM={NORMAL_DEFAULTS.gm.join(',')}</code>（不含 KTW）。默认上限：
            {DEFAULT_DSL_LIMITS.maxBytes} 字节 / {DEFAULT_DSL_LIMITS.maxLines} 行 /{' '}
            {DEFAULT_DSL_LIMITS.maxStatements} 条语句 / {DEFAULT_DSL_LIMITS.maxPatchOps} 处补丁。
          </li>
        </ul>
      </div>

      <h2 id="fields">1. 规范字段表（共 {ALL_PERIO_DSL_FIELDS.length} 项）</h2>
      <DocsTable
        caption="PerioDSL 2.0 规范字段规格"
        headers={['字段', '含义', '合法值域', '示例']}
        rows={[
          [<code>PD</code>, '探诊深度（mm）', <code>{`${PD_LIMITS.minMm}..${PD_LIMITS.maxMm}`}</code>, <code>536 / 536/435</code>],
          [<code>GM</code>, '龈缘位置（mm）', <code>{`${GM_SIGN_CONTRACT.minMm}..${GM_SIGN_CONTRACT.maxMm}`}</code>, <code>-2,-1,-2 / 0,0,0</code>],
          [<code>BOP</code>, '探诊出血（单侧三点）', <code>+ / - / _</code>, <code>+-+/--+</code>],
          [<code>SUP</code>, '溢脓（单侧三点）', <code>+ / - / _</code>, <code>--+/-</code>],
          [<code>PI</code>, '菌斑（四位点 [M,B,D,L]）', <code>+ / - / _</code>, <code>+-_-</code>],
          [<code>MOB</code>, '松动度', <code>{`${MOB_LIMITS.min}..${MOB_LIMITS.max}`}</code>, <code>0 / 1 / 2 / 3</code>],
          [<code>FURC</code>, '根分叉病变', <code>{`${FURC_LIMITS.min}..${FURC_LIMITS.max}`}</code>, <code>2/1,_</code>],
          [<code>KTW</code>, '角化组织宽度（mm，种植体显示 KMW）', <code>{`${KTW_LIMITS.minMm}..${KTW_LIMITS.maxMm}`}</code>, <code>2 / 4</code>],
          [<code>TYPE</code>, '牙型/缺失', <code>natural / implant / crown / bridge / removable / missing</code>, <code>18,28 missing</code>],
        ]}
      />

      <h2 id="syntax-overview">2. 核心语法速查</h2>
      <DocsTable
        caption="PerioDSL 2.0 核心语句"
        headers={['语句', '用途', '关键规则']}
        rows={[
          [<code>@perio 2</code>, '版本声明头', '建议首行显式标注'],
          [<code>@meta key=val</code>, '非隐私表元信息', '支持 date/bl/smoking/cigs/systemic/hba1c/items；含 PII 键直接阻断'],
          [<code>@scope ...</code>, '限制本次可写牙位/字段', '不能突破宿主 uiScopeTeeth/uiScopeFields；越界报 SCOPE_CONFLICT'],
          [<code>@mode keep|ovr</code>, '写入策略声明', 'keep 不覆盖已录值；与宿主 policy=keep-only 冲突报 MODE_CONFLICT'],
          [<code>preset normal</code>, '套用正常牙基线', `PD=${NORMAL_DEFAULTS.pd.join('')}、GM=${NORMAL_DEFAULTS.gm.join(',')}（不含 KTW）`],
          [<code>default ...</code>, '给未指定牙位设置默认值', '例如 default bop=- 或 default ktw=4'],
          [<code>skip ...</code>, '显式跳过牙位或字段', '避免默认填充误改指定位置'],
          [<code>seq @d2m|@m2d|@flow</code>, '顺序流批量录入', '覆盖全部 8 项指标；降序牙段省略方向时 strict 报错、lenient 告警'],
          [<code>@ovr ...</code>, '单行显式覆盖', '适合纠错与将单侧 BOP/SUP 退回未查 _'],
          [<code>@ext.&lt;id|alias&gt; ...</code>, '扩展命名空间钩子', '核心不内置具体扩展；详见 /docs/extensions'],
        ]}
      />

      <h2 id="api">3. 引擎 API</h2>
      <CodeBlock
        label="ts"
        code={`import {
  lexPerioDsl,
  parsePerioDsl,
  applyPerioDsl,
  serializeChartToDsl,
  formatDiagnosticsForRepair,
} from '@kqstone/perio-chart/dsl';

// 1. 解析与执行（原子提交：atomic 默认 true，有 error 即不落表）
const result = applyPerioDsl('@perio 2\\n18,28 missing\\npreset normal', {
  mode: 'strict',           // 'strict' | 'lenient'
  policy: 'keep-only',      // 'allow-ovr' | 'keep-only'
  baseChart: existingChart, // 可选基线
  extensions: [],           // 可选：宿主验签后按次挂载的 DslExtension[]
});

if (!result.applied) {
  // 生成带行列号、expected/actual、fixSuggestion 的修复文本（可用于提示或 LLM 纠错）
  console.error(formatDiagnosticsForRepair(result.diagnostics));
} else {
  // 2. 序列化：Flat 或 Compact Canonical（永远产出 100% 标准核心 DSL）
  const compactDsl = serializeChartToDsl(result.chartData, {
    compact: true,
    meta: result.meta,
  });
  console.log(compactDsl, result.patches.length);
}`}
      />
      <p>
        主要辅助导出：<code>lexPerioDsl</code>、<code>parsePerioDsl</code>、<code>parseToothSpec</code>、
        <code>parseFieldScopeSpec</code>、<code>applyPerioDsl</code>、<code>serializeChartToDsl</code>、
        <code>serializeKtwSupToDsl</code>、<code>compressTeethDisplayOrder</code>、<code>formatDiagnosticsForRepair</code>、
        <code>extractChartTypeSummary</code>、<code>cloneChartData</code>、<code>isChartEmpty</code>、<code>normalizeGmValue</code>。
      </p>

      <h2 id="diagnostics">4. 结构化诊断（DslDiagnostic）</h2>
      <p>
        每条诊断包含 <code>code</code>、<code>severity</code>（<code>error | warning | info</code>）、
        <code>line / column / endColumn</code>、可选 <code>tooth / field / extensionId</code>、
        <code>expected / actual / message / fixSuggestion</code>。常见错误码分组：
      </p>
      <DocsTable
        caption="常见 PerioDSL 2.0 诊断码"
        headers={['分组', '诊断码', '触发场景']}
        rows={[
          ['输入与语法', <code>INPUT_LIMIT_EXCEEDED, UNSUPPORTED_DSL_VERSION, SYNTAX_ERROR, LEGACY_ALIAS_REJECTED</code>, '超安全上限、版本不符、语法错误或使用了旧别名'],
          ['隐私与元信息', <code>PII_FIELD_FORBIDDEN, UNKNOWN_META_KEY, INVALID_META_VALUE, META_CONFLICT</code>, '@meta 出现姓名/身份证/电话等 PII 键或值非法'],
          ['牙位与值域', <code>INVALID_TOOTH, CROSS_QUADRANT_RANGE, VALUE_OUT_OF_RANGE, NON_INTEGER_VALUE, CM_SCALE_BLOCKED</code>, '非法 FDI、跨象限区间、数值越界（绝不静默 clamp）'],
          ['临床约束', <code>IMPLANT_FURC_BLOCKED, SINGLE_ROOT_FURC_BLOCKED, FURC_ENTRANCE_MISMATCH, NON_PROBABLE_IGNORED</code>, '种植体/单根牙录根分叉、入口不匹配、缺牙/桥体忽略探诊'],
          ['范围与策略', <code>OUT_OF_SCOPE, SCOPE_CONFLICT, MODE_CONFLICT, SKIP_BLOCKED, DELTA_NO_BASE</code>, '越出 @scope/uiScope、keep 策略拒绝覆盖、相对增减无基线值'],
          ['顺序流', <code>SEQ_DIRECTION_REQUIRED, SEQ_DIRECTION_IMPLICIT, SEQ_LENGTH_MISMATCH</code>, 'seq 缺少显式方向或长度与牙位不匹配'],
          ['扩展钩子', <code>EXTENSION_NOT_INSTALLED, EXTENSION_DISABLED, EXTENSION_INCOMPATIBLE, EXTENSION_CONFLICT, EXTENSION_VALUE_OUT_OF_RANGE</code>, '扩展未安装/未启用/版本不兼容/多扩展抢占冲突/返回值越界'],
        ]}
      />

      <h2 id="examples">5. 虚拟脱敏示例（CI strict 校验通过）</h2>
      {DSL_PAGE_EXAMPLES.map((ex) => (
        <div key={ex.id} className="docs-example">
          <h3>{ex.titleZh}</h3>
          <p>{ex.descZh}</p>
          <CodeBlock code={ex.dsl} label="PerioDSL 2.0" />
        </div>
      ))}
    </article>
  );
}
