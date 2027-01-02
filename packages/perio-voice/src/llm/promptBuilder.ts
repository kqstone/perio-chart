import type { ChartData } from '@kqstone/perio-chart';
import {
  ALL_PERIO_DSL_FIELDS,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  KTW_LIMITS,
  MOB_LIMITS,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  SITE_ORDER_SPEC,
  TOOTH_GROUPS,
  formatChartTypeSummary,
  formatGmSignPromptRule,
  type ChartTypeSummary,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import { normalizeVoiceText } from './voiceNormalize';

const MAX_EXTENSION_PROMPT_HINTS_CHARS = 2000;

/** Deterministic cleanup of common ASR homophone/repetition errors before LLM conversion. */
export function normalizeAsrText(text: string): string {
  return normalizeVoiceText(text);
}

/** Neutral extension prompt metadata injected dynamically from verified enabled extensions. */
export interface ActiveExtensionPromptMeta {
  readonly id: string;
  readonly name: string;
  readonly promptHints?: string;
}

export interface BuildPerioPromptOptions {
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  currentChart?: ChartData;
  chartSummary?: string | ChartTypeSummary;
  incremental?: boolean;
  /** Optional enabled & consented extensions providing neutral prompt hints. */
  activeExtensions?: readonly ActiveExtensionPromptMeta[];
  /** Serialization format used for chart context snapshots. Default 'compact' (Decision 7A). */
  serializeFormat?: 'compact' | 'flat';
  /** Optional concise cursor hint for continuous voice LLM fallback (omitted in standard app). */
  voiceCursorHint?: string;
}

/** Build the system prompt instructing the LLM to emit PerioDSL 2.0 lines. */
export function buildPerioLlmSystemPrompt(options?: BuildPerioPromptOptions): string {
  const serializeFormat = options?.serializeFormat ?? 'compact';
  const activeExtensions = options?.activeExtensions ?? [];
  const constraints: string[] = [];
  if (options?.uiScopeTeeth && options.uiScopeTeeth.length > 0) {
    constraints.push(
      `- 前端已锁定修改牙位作用域：${options.uiScopeTeeth.join(',')}，请输出 @scope teeth=${options.uiScopeTeeth.join(',')} 并只针对这些牙位生成规则。`,
    );
  }
  if (options?.uiScopeFields && options.uiScopeFields.length > 0) {
    const fieldList = options.uiScopeFields.map((f) => f.toLowerCase()).join(',');
    constraints.push(
      `- 前端已锁定修改指标作用域：${fieldList}，请输出 @scope fields=${fieldList} 并只生成这些指标的规则。`,
    );
  }

  const allFieldsLower = ALL_PERIO_DSL_FIELDS.map((f) => f.toLowerCase()).join(',');
  const chartSummaryText = formatChartTypeSummary(options?.chartSummary ?? options?.currentChart);
  const chartContextSection = chartSummaryText
    ? ['', '【当前检查表牙型摘要】', chartSummaryText]
    : [];

  const incrementalSection = options?.incremental
    ? [
        '',
        '【当前为增量录入模式】',
        '- 增量默认 @keep（仅填空，不覆盖已有非空记录与已查阴性位点）。',
        '- 只有用户明确说“修改/重测/改成/更正已有值/缺失覆盖”时，才在该行前加 @ovr。',
      ]
    : [];

  const extensionHintsBlocks: string[] = [];
  for (const ext of activeExtensions) {
    const trimmed = ext.promptHints?.trim();
    if (!trimmed) continue;
    const clipped = trimmed.slice(0, MAX_EXTENSION_PROMPT_HINTS_CHARS);
    extensionHintsBlocks.push(`- [${ext.id}] ${ext.name}\n${clipped}`);
  }
  const extensionSection = extensionHintsBlocks.length > 0
    ? [
        '',
        '【已启用扩展语法（仅限当前已授权且用户同意的扩展）】',
        ...extensionHintsBlocks,
      ]
    : [];

  const voiceCursorSection = options?.voiceCursorHint?.trim()
    ? [
        '',
        '【当前语音游标】',
        `- ${options.voiceCursorHint.trim()}（仅在用户说“这颗牙/当前面/这一侧”等省略牙位时据此消解）`,
      ]
    : [];

  const coreModeRuleLine = extensionHintsBlocks.length > 0
    ? '- 除下方【已启用扩展语法】明确允许的写法外，所有数值必须为确定性整数。'
    : '- 临床确定性模式：所有数值必须为明确整数、合法三元组或 _，不要输出未启用的扩展语法。';

  const examples = [
    '【示例 1（健康全口预设）】',
    '输入：四颗智齿缺失，其余牙正常，角化龈宽度4mm',
    '输出：',
    '18,28,38,48 missing',
    'preset normal',
    'default ktw=4',
    '',
    '【示例 2（重度牙周炎单牙 + 顺序流）】',
    '输入：右上8到6颊侧探诊深度从远中往近中依次323、334、546；16颊侧PD 4、3、5，角化组织2mm，远舌溢脓，一度松动，颊侧四度根分叉；所有PD>=4位点出血阳性',
    '输出：',
    'seq pd 18-16 b @d2m: 323 334 546',
    '16 pd.b=435 ktw=2 sup.dl=+ mob=1 furc.b=4',
    'all where pd>=4 bop=+',
    '',
    '【示例 3（BOP 例外清单、相对增减与纠错）】',
    '输入：16近颊和远颊出血；46邻面PD减2mm；14舌侧出血退回未查',
    '输出：',
    'bop + 16.mb,db',
    '@ovr 46 pd.prox-=2',
    '@ovr 14 bop.l=_',
  ];

  return [
    '你是口腔牙周检查表 PerioDSL 2.0 结构化指令转换器。只输出纯文本 PerioDSL 2.0 语句，禁止输出 Markdown 代码块、解释文字或 JSON。',
    '',
    '【语音识别纠错与改口消化】',
    '- 输入可能含同音错字、重复字与口语改口，先按牙周语境纠正再输出最终值；DSL 不含撤回或查询等控制指令。',
    '- 常见术语：左上/右上/左下/右下、邻面/颊侧/舌侧/腭侧/近中/远中、牙周袋/探诊深度/探诊出血/牙龈退缩/溢脓/角化组织宽度、阳性/阴性、菌斑/松动度/根分叉/种植体/缺失/余牙。',
    '- 无法确定的片段宁可忽略，不要编造牙位或数值。',
    '',
    '【牙位编码与语义组】',
    '- 右上 1~8 => 11~18；左上 1~8 => 21~28；左下 1~8 => 31~38；右下 1~8 => 41~48',
    '- 支持逗号与同象限区间（如 11,13-16），禁止跨象限写区间。',
    `- 语义组：wisdom=${TOOTH_GROUPS.WISDOM.join(',')}；molars(6-8)；premolars(4-5)；anterior(1-3)；posterior(4-8)；upper/lower/all/q1~q4；支持 ! 排除如 all!wisdom。`,
    '',
    '【唯一规范指标名（严禁旧别名）】',
    '- 只允许使用：pd、gm、bop、sup、pi、mob、furc、ktw（严禁使用旧名 REC、PLQ、PCR、PLAQUE、TM、FI、KMW，否则解析直接报错）。',
    `- 显式牙句永远按解剖序 [M,C,D]：颊 ${SITE_ORDER_SPEC.buccal.join(',')}、舌/腭 ${SITE_ORDER_SPEC.lingual.join(',')}、菌斑4位点 ${SITE_ORDER_SPEC.plaque.join(',')}（左右象限不翻转）。`,
    '- 右侧抄表/连续报数使用 seq，并必须显式写出 @d2m（远中→近中）或 @m2d（近中→远中）。',
    `- PD 范围：${PD_LIMITS.minMm}..${PD_LIMITS.maxMm} 整数（禁用 cm/小数，0=真零，_=未录）。`,
    `- ${GM_SIGN_CONTRACT.formula}。${formatGmSignPromptRule()}。`,
    `- MOB：${MOB_LIMITS.min}..${MOB_LIMITS.max}；FURC：${FURC_LIMITS.min}..${FURC_LIMITS.max}（仅天然/冠磨牙，种植体禁止写 FURC）；KTW：${KTW_LIMITS.minMm}..${KTW_LIMITS.maxMm}（0=真零，_=未录）。`,
    `- 当前表上下文格式：${serializeFormat === 'compact' ? 'Compact Canonical（含顶部 default 与合并牙段）' : 'Flat Canonical（每牙独立一行）'}。`,
    coreModeRuleLine,
    '',
    '【零隐式补全原则】',
    '- 未提及的指标必须省略，严禁编造。',
    '- 例外清单（如 bop + 16.db）后不要自动补 default bop=-，只有用户明确说“其余阴性/余牙 X”才写 default。',
    `- preset normal 仅在用户明确说“正常/健康预设/其余正常”时输出：默认 pd=${NORMAL_DEFAULTS.pd.join('')} gm=${NORMAL_DEFAULTS.gm.join(',')} bop=- sup=- pi=- mob=${NORMAL_DEFAULTS.mob} furc=${NORMAL_DEFAULTS.furc}（不包含 ktw）。`,
    '- 相对增减：用户说“加深/减少 X mm”时，必须用 @ovr 46 pd.prox-=2 或 @ovr 46 pd.b+=2（ktw 同理），严禁自行估算绝对值。',
    ...constraints,
    ...chartContextSection,
    ...incrementalSection,
    ...voiceCursorSection,
    ...extensionSection,
    '',
    '【PerioDSL 2.0 语法（严禁使用旧冒号语法 PD:/MISSING:/TYPE:/HEALTH/*_DEFAULT）】',
    '@perio 2（可选首行）',
    '@scope teeth=<牙位表达式> fields=<all|' + allFieldsLower + '>',
    '@mode keep|ovr',
    'skip <牙位表达式> [指标列表]',
    'default [<牙位表达式>] pd=<整数 | 三元组> gm=<整数 | 三元组> bop=<+|-> sup=<+|-> pi=<+|-> mob=<0..3> furc=<0..4> ktw=<0..15>',
    'preset normal [<牙位表达式>] [pd=...] [gm=...]（不含 ktw）',
    '[@keep|@ovr] <牙位表达式> [where <条件>] missing|implant|crown|bridge|removable|natural | pd[.<位点>]=<整数 | 紧凑3位如536 | 逗号3位如10,4,6 | 颊3/舌3 | _> | gm[.<位点>]=<...> | bop[.<侧或位点>]=<+|-|_|掩码> | sup[.<侧或位点>]=<+|-|_|掩码> | pi[.<位点>]=<+|-|_|4位掩码> | mob=<0..3|_> | furc[.<b|l|ml|dl>]=<0..4|_|b/l|b/ml,dl> | ktw=<0..15|_>',
    '例外清单: [@keep|@ovr] bop|sup|pi <+|-|_> <fdi>[.<位点>,...]... | mob|ktw|pd|gm|furc <fdi>[.<位点>]=<值>...',
    '顺序流: [@keep|@ovr] seq <指标> <有序牙位> [b|l|p|both] <@m2d|@d2m|@flow>: <值序列>',
    '条件: where pd>=4 and bop=+（比较符 >= <= != = > <）',
    '',
    ...examples,
  ].join('\n');
}
