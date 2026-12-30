import { useState } from 'react';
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
import { DSL_PAGE_EXAMPLES } from './dslExamples';

function formatRange(min: number, max: number): string {
  return `${min}..${max}`;
}

export function DslPage({ pathname = '/dsl' }: { pathname?: string }) {
  const en = /\/en\/?$/.test(pathname);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1600);
  };

  const legacyPairs = Object.entries(LEGACY_FIELD_ALIASES)
    .map(([oldName, newName]) => `${oldName} → ${newName}`)
    .join(', ');

  const fieldRows: Array<[string, string, string, string]> = [
    ['PD', en ? 'Probing depth (mm)' : '探诊深度（mm）', formatRange(PD_LIMITS.minMm, PD_LIMITS.maxMm), '536 / 536/435'],
    ['GM', en ? 'Gingival margin (mm)' : '龈缘位置（mm）', formatRange(GM_SIGN_CONTRACT.minMm, GM_SIGN_CONTRACT.maxMm), '-2,-1,-2 / 0,0,0'],
    ['BOP', en ? 'Bleeding on probing' : '探诊出血', '+ / - / _', '+-+/--+'],
    ['SUP', en ? 'Suppuration' : '溢脓', '+ / - / _', '--+/-'],
    ['PI', en ? 'Plaque (4-site [M,B,D,L])' : '菌斑（四位点 [M,B,D,L]）', '+ / - / _', '+-_-'],
    ['MOB', en ? 'Mobility grade' : '松动度', formatRange(MOB_LIMITS.min, MOB_LIMITS.max), '0 / 1 / 2 / 3'],
    ['FURC', en ? 'Furcation involvement' : '根分叉', formatRange(FURC_LIMITS.min, FURC_LIMITS.max), '2/1,_'],
    ['KTW', en ? 'Keratinized tissue width (mm)' : '角化组织宽度（mm）', formatRange(KTW_LIMITS.minMm, KTW_LIMITS.maxMm), '2 / 4'],
    ['TYPE', en ? 'Tooth type / missing' : '牙型/缺失', 'natural / implant / crown / bridge / removable / missing', '18,28 missing'],
  ];

  const normalPd = NORMAL_DEFAULTS.pd.join('');
  const normalGm = NORMAL_DEFAULTS.gm.join(',');

  return (
    <>
      <header>
        <div className="nav">
          <a className="logo" href="/" style={{ color: 'inherit', textDecoration: 'none' }}>
            <img src="/logo.svg" alt="" />
            PerioChart 牙周检查表
          </a>
          <div className="sp" />
          <a href="/#features">{en ? 'Features' : '功能特点'}</a>
          <a href="/#videos">{en ? 'Guide' : '使用指导'}</a>
          <a href="/#editions">{en ? 'Downloads' : '下载使用'}</a>
          <a href="/dsl">DSL</a>
          <a href="/plugin">{en ? 'Plugin' : '插件'}</a>
          <a href="/faq">FAQ</a>
          <a className="btn" href="/app/">
            {en ? 'Open workbench' : '进入工作台'}
          </a>
        </div>
      </header>

      <main>
        <section id="dsl">
          <div className="dsl-lang" aria-label={en ? 'Language' : '语言切换'}>
            <a href="/dsl" className={!en ? 'active' : ''}>中文</a>
            <a href="/dsl/en" className={en ? 'active' : ''}>English</a>
          </div>

          {/* 1. Hero */}
          <div className="kicker">PERIODSL {DSL_MAJOR_VERSION}.0</div>
          <h2>
            {en
              ? `PerioDSL ${DSL_MAJOR_VERSION}.0 — Deterministic Periodontal Chart Language`
              : `PerioDSL ${DSL_MAJOR_VERSION}.0 — 牙周检查表紧凑文本语言`}
          </h2>
          <p className="lead">
            {en
              ? 'A deterministic, lossless, compact recording text format built into PerioChart core across web, desktop, and mobile. It is a recording and statistics tool, not a medical device.'
              : '面向牙周检查表的确定性、无损、紧凑文本语言。核心解析与序列化能力随各端发版内置，开箱即用；本工具仅用于检查数据记录与统计汇总，不构成医疗器械。'}
          </p>

          {/* 2. Three user scenarios */}
          <div className="grid plugin-grid">
            <div className="card">
              <i>1</i>
              <h3>{en ? 'Rapid keyboard entry' : '牙周专科医生快录'}</h3>
              <p>
                {en
                  ? 'Write full-mouth baselines, follow-up deltas, exception lists, and explicit overrides with atomic validation and full undo.'
                  : '用几行紧凑文本完成全口快录、复查相对增减、例外清单与显式纠错，支持原子校验与撤销。'}
              </p>
            </div>
            <div className="card">
              <i>2</i>
              <h3>{en ? 'Compact AI / LLM I/O' : 'AI / LLM 读写协作'}</h3>
              <p>
                {en
                  ? 'Compact Canonical format serializes a full 32-tooth desensitized chart in far fewer tokens than verbose JSON, with structured error codes.'
                  : 'Compact Canonical 序列化完整 32 牙脱敏检查表体积远小于 JSON，报错带行号列号与修复建议，便于结构化校验。'}
              </p>
            </div>
            <div className="card">
              <i>3</i>
              <h3>{en ? 'Unified voice pipeline' : '语音录入统一落表'}</h3>
              <p>
                {en
                  ? 'Sequential readouts and corrections compile down to the exact same deterministic semantics and audit log.'
                  : '顺序报数与纠错指令统一收敛到同一确定性临床数据语义与审计留痕流程。'}
              </p>
            </div>
          </div>

          {/* 3. Semantic red lines */}
          <div className="plugin-note">
            <h3>{en ? 'Data semantics & safety rules' : '数据语义红线'}</h3>
            <ul>
              <li>
                {en
                  ? 'Blank (_) is NOT zero (0): unrecorded/unexamined sites stay null.'
                  : '空（_）≠ 实测 0：未录入/未查位点保持 null，绝不静默转为 0。'}
              </li>
              <li>
                {en
                  ? `Sign contract (${GM_SIGN_CONTRACT.formula}): positive GM = apical recession, negative GM = coronal hyperplasia/coverage, range ${GM_SIGN_CONTRACT.minMm}..${GM_SIGN_CONTRACT.maxMm} mm.`
                  : `符号契约（${GM_SIGN_CONTRACT.formula}）：${GM_SIGN_CONTRACT.positiveLabel}；${GM_SIGN_CONTRACT.negativeLabel}；${GM_SIGN_CONTRACT.zeroLabel}（${GM_SIGN_CONTRACT.minMm}..${GM_SIGN_CONTRACT.maxMm} mm）。`}
              </li>
              <li>
                {en
                  ? 'BOP/SUP keep single-side unexamined state; PI uses 4-site [M, B, D, L] tri-state (+ / - / _).'
                  : 'BOP / SUP 保留单侧未查态；PI 采用四位点 [M, B, D, L] 三态（+ / - / _）。'}
              </li>
              <li>
                {en
                  ? 'Explicit tooth statements always use anatomical [M, C, D] order; sequential streams require explicit @d2m / @m2d.'
                  : '显式牙位语句固定使用解剖序 [M, C, D]；seq 顺序流须显式标注 @d2m 或 @m2d 防止左右写反。'}
              </li>
              <li>
                {en
                  ? 'No implicit negative backfill, no silent clamping on out-of-range numbers, and no PII allowed in @meta.'
                  : '不自动补阴性、越界数值直接报错不 clamp、禁止在 @meta 写入姓名/身份证/电话等个人隐私字段。'}
              </li>
              <li>
                {en
                  ? `Preset normal baseline: PD=${normalPd}, GM=${normalGm} (KTW excluded). Security limits: max ${DEFAULT_DSL_LIMITS.maxBytes} bytes, ${DEFAULT_DSL_LIMITS.maxLines} lines, ${DEFAULT_DSL_LIMITS.maxStatements} statements, ${DEFAULT_DSL_LIMITS.maxPatchOps} patch ops.`
                  : `preset normal 默认值：PD=${normalPd}、GM=${normalGm}（不含 KTW）。安全上限：单次最多 ${DEFAULT_DSL_LIMITS.maxBytes} 字节、${DEFAULT_DSL_LIMITS.maxLines} 行、${DEFAULT_DSL_LIMITS.maxStatements} 条语句、${DEFAULT_DSL_LIMITS.maxPatchOps} 处写入操作。`}
              </li>
            </ul>
          </div>

          {/* 4. Syntax handbook & 5 live-verified examples */}
          <div className="plugin-dev" id="dsl-syntax">
            <div className="kicker">SYNTAX REFERENCE</div>
            <h2>{en ? 'Fields & Examples' : '字段规格与示例'}</h2>
            <p className="lead">
              {en
                ? `Canonical field list (${ALL_PERIO_DSL_FIELDS.length} fields). Removed legacy aliases are rejected with replacement hints: ${legacyPairs}.`
                : `唯一规范字段列表（共 ${ALL_PERIO_DSL_FIELDS.length} 项）。已移除的旧别名在所有模式下报错并提示新名：${legacyPairs}。`}
            </p>

            <div className="dsl-table-wrap">
              <table className="plugin-table">
                <thead>
                  <tr>
                    <th>{en ? 'Field' : '字段'}</th>
                    <th>{en ? 'Meaning' : '含义'}</th>
                    <th>{en ? 'Allowed range' : '合法值域'}</th>
                    <th>{en ? 'Example' : '写法示例'}</th>
                  </tr>
                </thead>
                <tbody>
                  {fieldRows.map(([code, label, range, example]) => (
                    <tr key={code}>
                      <td><code>{code}</code></td>
                      <td>{label}</td>
                      <td><code>{range}</code></td>
                      <td><code>{example}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>{en ? 'Synthetic examples (all live-verified in CI)' : '虚拟脱敏示例（CI 严格模式活体校验）'}</h3>
            <p className="lead">
              {en
                ? 'Every example below uses pure core syntax and synthetic placeholder numbers — no real patient data.'
                : '以下示例均为纯核心确定性语法与虚拟占位数值，不含任何真实患者信息。'}
            </p>

            {DSL_PAGE_EXAMPLES.map((ex) => (
              <div key={ex.id}>
                <div className="dsl-example-head">
                  <h3>{en ? ex.titleEn : ex.titleZh}</h3>
                  <button
                    type="button"
                    className="dsl-copy-btn"
                    onClick={() => handleCopy(ex.id, ex.dsl)}
                  >
                    {copiedId === ex.id ? (en ? 'Copied' : '已复制') : (en ? 'Copy' : '复制示例')}
                  </button>
                </div>
                <p>{en ? ex.descEn : ex.descZh}</p>
                <pre>{ex.dsl}</pre>
              </div>
            ))}
          </div>

          {/* 5. Extension mechanism & strong risk alert */}
          <div className="plugin-alert" role="alert" style={{ marginTop: 28 }}>
            <h3>
              {en
                ? '⚠ Optional DSL Extensions — Non-Clinical Notice'
                : '⚠ 可选 DSL 扩展包 — 非临床强风险提示'}
            </h3>
            <p>
              {en ? (
                <>
                  Optional DSL extension packages (<code>.pdslx</code>) are{' '}
                  <b>strictly for teaching, demonstration, simulation, and testing</b>. They are NOT
                  real clinical measurement tools, and generated or simulated values must never be
                  passed off as real patient records.
                </>
              ) : (
                <>
                  可选 DSL 扩展包（<code>.pdslx</code>）<b>仅供教学、演示、模拟或个人测试使用</b>，
                  不是临床测量工具。扩展生成或模拟的数值<b>不是真实患者检查记录</b>，严禁冒充真实病历。
                </>
              )}
            </p>
            <ul>
              <li>
                {en
                  ? 'Signed package format: .pdslx archive verified with Ed25519 signatures and SHA-256 file hashes inside a zero-capability WebAssembly or pure declarative sandbox.'
                  : '签名封装：.pdslx 归档采用 Ed25519 非对称签名与文件级 SHA-256 校验，运行于零能力 WebAssembly 沙箱或纯声明式规则引擎。'}
              </li>
              <li>
                {en
                  ? 'Web / Server: only administrators may upload/download, enable, and authorize extensions in /admin/ (default per-user allowlist, optional site-wide). Admins remain isolated from the workbench and patient data. Clinicians confirm informed consent once on first use.'
                  : 'Web / Server 端：仅管理员可在 /admin/ 上传/下载、开启并授权扩展（默认按用户白名单，可切换全站）。管理员仍不能进入工作台或查看患者数据；工作台用户首次使用前须勾选一次知情同意。'}
              </li>
              <li>
                {en
                  ? 'Desktop / Mobile: users may import or download verified .pdslx packages inside Settings and enable them after single-checkbox informed consent. Desktop enablement/consent is isolated per local account.'
                  : 'Desktop / Mobile 端：用户可在设置内自行离线导入或下载 .pdslx 扩展包，勾选一次风险告知与知情同意后开启；桌面端启用态与同意记录按本地账号严格隔离。'}
              </li>
              <li>
                {en
                  ? 'Auditability: extension usage records are written solely to audit metadata (extensions_used / synthetic_data). Core serialization always emits 100% standard deterministic PerioDSL 2.0 text.'
                  : '审计留痕：扩展使用记录仅随审计元数据留痕（extensions_used / synthetic_data）；导出/序列化永远产出 100% 标准确定性 PerioDSL 2.0 文本，不依赖任何扩展。'}
              </li>
            </ul>
          </div>

          {/* 6. Developer quickstart (core only, zero extension names) */}
          <div className="plugin-dev" id="dsl-dev" style={{ marginTop: 28 }}>
            <div className="kicker">DEVELOPER API</div>
            <h2>{en ? 'Core Package Integration' : '开发者接入（仅核心）'}</h2>
            <p className="lead">
              {en
                ? 'Install `@kqstone/perio-chart` and import the deterministic `/dsl` subpath directly.'
                : '安装 @kqstone/perio-chart 并导入确定性 /dsl 子路径（核心不含任何扩展实现）。'}
            </p>
            <pre>{`import {
  applyPerioDsl,
  parsePerioDsl,
  serializeChartToDsl,
} from '@kqstone/perio-chart/dsl';

const result = applyPerioDsl('@perio 2\\n18,28 missing\\npreset normal', {
  mode: 'strict',
  policy: 'keep-only',
});

if (result.applied) {
  const canonical = serializeChartToDsl(result.chartData, { compact: true });
  console.log(canonical);
}`}</pre>
          </div>

          {/* 7. DSL FAQ */}
          <div style={{ marginTop: 28 }}>
            <div className="kicker">DSL FAQ</div>
            <h2>{en ? 'Frequently Asked Questions' : 'DSL 常见问题'}</h2>
            <div className="faq-list">
              <details className="faq-item" open>
                <summary>{en ? 'Why do legacy aliases fail?' : '为什么旧别名（如 REC / PLQ / TM）会报错？'}</summary>
                <div className="faq-answer">
                  {en
                    ? 'PerioDSL 2.0 enforces one canonical uppercase name per metric to eliminate ambiguity and prevent silent misinterpretation. Errors always point to the exact replacement.'
                    : 'PerioDSL 2.0 为每项指标只保留唯一规范大写名称，避免多套缩写混用造成歧义；报错信息会自动提示对应新名称。'}
                </div>
              </details>
              <details className="faq-item">
                <summary>{en ? 'Why are unmentioned sites not auto-filled as negative?' : '为什么未提及位点不会自动补阴性？'}</summary>
                <div className="faq-answer">
                  {en
                    ? 'Unexamined is clinically distinct from examined-and-negative. Unless you explicitly declare a default rule or preset, omitted sites remain null.'
                    : '「未查」与「查过为阴性」在记录含义上完全不同。除非显式写出 default 或 preset 规则，未提及位点一律保持 null。'}
                </div>
              </details>
              <details className="faq-item">
                <summary>{en ? 'How do offline intranet deployments install extensions?' : '纯内网环境如何安装扩展包？'}</summary>
                <div className="faq-answer">
                  {en
                    ? 'Administrators upload the signed .pdslx file in /admin/. The server verifies the Ed25519 signature offline and serves it from the same origin, with zero outbound internet required.'
                    : '管理员可在 /admin/ 离线上传已签名的 .pdslx 文件，服务端本地完成 Ed25519 验签后经同源接口分发给授权用户，全程零外网依赖。'}
                </div>
              </details>
              <details className="faq-item">
                <summary>{en ? 'Does serialization depend on installed extensions?' : '导出的 DSL 文本是否依赖已安装的扩展？'}</summary>
                <div className="faq-answer">
                  {en
                    ? 'No. `serializeChartToDsl` always outputs standard deterministic PerioDSL 2.0 text that parses cleanly on any terminal without extensions.'
                    : '不依赖。serializeChartToDsl 永远只输出 100% 标准、确定性的 PerioDSL 2.0 文本，在未安装任何扩展的终端均可无损读取。'}
                </div>
              </details>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/dsl">DSL</a>
          <a href="/plugin">{en ? 'Plugin' : '插件'}</a>
          <a href="/faq">FAQ</a>
          <a href="/terms">{en ? 'Terms' : '用户协议'}</a>
          <a href="/privacy">{en ? 'Privacy' : '隐私政策'}</a>
          <div className="sp" />
          <span>periochart.gingiva.top</span>
        </div>
      </footer>
    </>
  );
}
