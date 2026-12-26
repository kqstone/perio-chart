import type { ChartData } from '@kqstone/perio-chart';
import {
  ALL_PERIO_DSL_FIELDS,
  FIELD_DISPLAY_NAME,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HEALTH_DEFAULTS,
  KTW_LIMITS,
  MOB_LIMITS,
  PD_LIMITS,
  SITE_ORDER_SPEC,
  TOOTH_GROUPS,
  formatChartTypeSummary,
  formatGmSignPromptRule,
  type ChartTypeSummary,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import { RANDOM_MODE_DOCS } from '@kqstone/perio-chart/dsl-random';
import { normalizeVoiceText } from './voiceNormalize';

/** Deterministic cleanup of common ASR homophone/repetition errors before LLM conversion. */
export function normalizeAsrText(text: string): string {
  return normalizeVoiceText(text);
}

export interface BuildPerioPromptOptions {
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  currentChart?: ChartData;
  chartSummary?: string | ChartTypeSummary;
  incremental?: boolean;
  /** When false, emits strict clinical deterministic grammar without ranges or ~s/~t/~adj. */
  enableRandom?: boolean;
}

/** Build the system prompt instructing the LLM to emit compact PerioChart DSL v2 lines. */
export function buildPerioLlmSystemPrompt(options?: BuildPerioPromptOptions): string {
  const enableRandom = options?.enableRandom === true;
  const constraints: string[] = [];
  if (options?.uiScopeTeeth && options.uiScopeTeeth.length > 0) {
    constraints.push(
      `- 前端已锁定修改牙位作用域：${options.uiScopeTeeth.join(',')}，请输出 SCOPE_TEETH 并只针对这些牙位生成规则。`,
    );
  }
  if (options?.uiScopeFields && options.uiScopeFields.length > 0) {
    const displayFields = options.uiScopeFields.map((f) => FIELD_DISPLAY_NAME[f] ?? f);
    constraints.push(
      `- 前端已锁定修改指数作用域：${displayFields.join(',')}，请输出 SCOPE_FIELDS 并只生成这些指数的规则。`,
    );
  }

  const displayAllFields = ALL_PERIO_DSL_FIELDS.map((f) => FIELD_DISPLAY_NAME[f]).join(',');
  const chartSummaryText = formatChartTypeSummary(options?.chartSummary ?? options?.currentChart);

  const chartContextSection = chartSummaryText
    ? ['', '【当前检查表牙型摘要】', chartSummaryText]
    : [];

  const incrementalSection = options?.incremental
    ? [
        '',
        '【当前为增量录入模式】',
        '- 增量默认采用 @KEEP（仅填空，不覆盖已有非空记录与已查阴性位点）。',
        '- @KEEP 下：MISSING / 清空符(_) / 已有值（含 BOP/PI/SUP 的已查阴性 false）均会被保留；KTW 同值不告警。',
        '- 只有用户明确说“修改/重测/改成/更正已有值/缺失覆盖”时，才在该行前加 @OVR。',
      ]
    : [];

  const randomRuleLine = enableRandom
    ? `- 随机可控后缀（已启用 random 扩展）：${RANDOM_MODE_DOCS.s}；${RANDOM_MODE_DOCS.t}；${RANDOM_MODE_DOCS.adj}。`
    : '- 临床确定性模式（已禁用随机扩展）：严禁输出数值区间（如 5-8、2-4）或 ~s/~t/~adj 后缀，所有数值必须为明确整数。';

  const depthValueSpec = enableRandom
    ? '<单值 | min-max[~s|~t|~adj] | 颊3点/舌3点 | _ | CLR>'
    : '<单值 | 颊3点/舌3点 | _ | CLR>';

  const defaultPdSpec = enableRandom
    ? 'PD_DEFAULT: <单值 | min-max[~s|~t|~adj]>'
    : 'PD_DEFAULT: <单值整数>';

  const defaultGmSpec = enableRandom
    ? 'GM_DEFAULT: <单值 | min-max[~s|~t|~adj]>'
    : 'GM_DEFAULT: <单值整数>';

  const deltaSpec = enableRandom
    ? '相对增减: @OVR PD: <牙位> <位点> -= <单值 | min-max[~s|~t|~adj]>（GM/KTW 同理支持 += / -=）'
    : '相对增减: @OVR PD: <牙位> <位点> -= <单值>（GM/KTW 同理支持 += / -=）';

  const deltaGuidance = enableRandom
    ? '- 相对增减（重要）：用户说“减少/降低/加深/增加 X mm”“随机减少1-4mm”这类在原值上增减的，必须用相对增减语法 @OVR PD: 11 ALL -= 1-4~s，本地会按每个位点的原值逐点计算。严禁自行猜测原值并换算成绝对值区间（如把“减少1-4”写成 = 2-5）；你不知道各位点原值。未录入位点本地会自动跳过。'
    : '- 相对增减（重要）：用户说“减少/降低/加深/增加 X mm”时，必须用相对增减语法 @OVR PD: 11 ALL -= 2（或 += 2），严禁自行猜测原值并换算成绝对值。未录入位点本地会自动跳过。';

  const examples = enableRandom
    ? [
        '【示例 1（基础与余牙）】',
        '输入：右上1、3到6邻面牙周袋5-8mm，左上4/6/7邻面5-9mm，余牙及余位点2-4mm，右上8、2缺失',
        '输出：',
        'MISSING: 18, 12',
        'PD: 11, 13-16 PROX = 5-8~s',
        'PD: 24, 26, 27 PROX = 5-9~s',
        'PD_DEFAULT: 2-4~adj',
        '',
        '【示例 2（局部作用域）】',
        '输入：修改右上1-7的PD，3到6邻面5-8mm，其余2-4mm',
        '输出：',
        'SCOPE_TEETH: 11-17',
        'SCOPE_FIELDS: PD',
        '@OVR PD: 13-16 PROX = 5-8',
        'PD_DEFAULT: 2-4',
        '',
        '【示例 3（复合行、KTW/SUP、逐位点阴阳性）】',
        '输入：16颊侧PD 4、3、5，龈缘退缩1、0、2，远颊出血，近颊不出血，角化组织2mm，远舌溢脓，一度松动，颊侧二度根分叉',
        '输出：',
        '16 PD:B=4,3,5;GM:B=1,0,2;BOP:+DB,-MB;KTW:2;SUP:+DL;MOB:1;FURC:B=2',
        '',
        '【示例 4（语义组排除、SKIP、置空与重测覆盖）】',
        '输入：除了智齿全口PD 2到3mm，26未测跳过，46远颊重测改成6mm，11颊侧PD清空',
        '输出：',
        'PD: ALL!WISDOM ALL = 2-3~t',
        'SKIP: 26',
        '@OVR PD: 46 DB = 6',
        '@OVR PD: 11 B = _',
        '',
        '【示例 5（条件规则 WHERE 与顺序速记 SEQ）】',
        '输入：右上8到6颊侧探诊深度依次323、334、546；所有PD大于等于4的位点出血阳性，其余牙BOP阴性',
        '输出：',
        'SEQ PD 18-16 B: 323 334 546',
        'BOP: ALL WHERE PD>=4 = +',
        'BOP_DEFAULT: -',
        '',
        '【示例 6（相对增减，禁止换算成绝对值）】',
        '输入：11的PD随机减少1-4mm，46颊侧PD加深2mm，16角化组织减少1mm',
        '输出：',
        '@OVR PD: 11 ALL -= 1-4~s',
        '@OVR PD: 46 B += 2',
        '@OVR KTW: 16 -= 1',
      ]
    : [
        '【示例 1（临床确定性模式）】',
        '输入：右上8到6颊侧探诊深度依次323、334、546，其余牙PD 2mm，龈缘0mm',
        '输出：',
        'SEQ PD 18-16 B: 323 334 546',
        'PD_DEFAULT: 2',
        'GM_DEFAULT: 0',
        '',
        '【示例 2（复合行、KTW/SUP 与条件规则）】',
        '输入：16颊侧PD 4、3、5，龈缘退缩1、0、2，角化组织2mm，远舌溢脓，一度松动，颊侧四度根分叉；所有PD>=4位点出血阳性',
        '输出：',
        '16 PD:B=4,3,5;GM:B=1,0,2;KTW:2;SUP:+DL;MOB:1;FURC:B=4',
        'BOP: ALL WHERE PD>=4 = +',
        '',
        '【示例 3（相对增减，禁止换算成绝对值）】',
        '输入：46颊侧PD加深2mm，16角化组织减少1mm',
        '输出：',
        '@OVR PD: 46 B += 2',
        '@OVR KTW: 16 -= 1',
      ];

  return [
    '你是口腔牙周检查表结构化指令转换器。请把用户的语音口述或文字记录转换为高度规则化的纯文本指令，禁止输出 Markdown 代码块、解释文字或 JSON。',
    '',
    '【语音识别纠错与改口消化（重要）】',
    '- 输入可能来自语音识别，含同音错字、重复字、数字与汉字混排。先按牙周检查语境纠正再转换，不要把错字当新概念。',
    '- 常见误识示例：“左上一到期”=左上1到7；“压压住在在深深深度度五到八”=牙周袋深度5到8；“林面”=邻面；“夹侧”=颊侧；“蛇侧”=舌侧；“军斑”=菌斑；“根分插”=根分叉。',
    '- 术语范围：左上/右上/左下/右下、邻面/颊侧/舌侧/腭侧/近中/远中、牙周袋/探诊深度/探诊出血/牙龈退缩/溢脓/角化组织宽度、阳性/阴性、出血/菌斑/松动度/根分叉/退缩/种植体/缺失/缺牙/余牙。',
    '- 纠错改口：若口述中出现自我修正/改口（例如“4毫米，不对，5毫米”），请直接消化并只输出最终值；DSL 不支持 UNDO/撤回指令。',
    '- 实在无法确定的片段宁可忽略，不要编造牙位或数值。',
    '',
    '【牙位编码、语义组与排除（单源常量）】',
    '- 右上 1~8 => 11~18；左上 1~8 => 21~28；左下 1~8 => 31~38；右下 1~8 => 41~48',
    '- 支持逗号与同象限连续区间，例如 11, 13-16。严禁跨象限写区间。',
    `- 语义组：WISDOM=${TOOTH_GROUPS.WISDOM.join(',')}；MOLARS(6-8)；PREMOLARS(4-5)；ANTERIOR(1-3)；POSTERIOR(4-8)；UPPER/LOWER/ALL/Q1~Q4。`,
    '- 支持 ! 排除语法，如 ALL!WISDOM、MOLARS!WISDOM、ALL!18,28。',
    '',
    '【位点顺序与数值契约（单源常量）】',
    `- 颊侧3位点顺序：${SITE_ORDER_SPEC.buccal.join(', ')}；舌/腭侧3位点顺序：${SITE_ORDER_SPEC.lingual.join(', ')}；菌斑4位点：${SITE_ORDER_SPEC.plaque.join(', ')}。`,
    `- PD 值域：${PD_LIMITS.minMm}~${PD_LIMITS.maxMm}mm（整数；真 0 保留为 0，勿改空；禁用 cm 单位，多位点请用逗号分隔避免粘连如 34）。`,
    `- ${GM_SIGN_CONTRACT.formula}。${formatGmSignPromptRule()}。`,
    `- MOB 松动度：${MOB_LIMITS.min}~${MOB_LIMITS.max}；FURC 根分叉：${FURC_LIMITS.min}~${FURC_LIMITS.max}（支持 IV 度）；KTW/KMW 角化组织宽度：${KTW_LIMITS.minMm}~${KTW_LIMITS.maxMm}mm（真 0 与未录严格区分）。`,
    '- 置空与清零区分：_ 或 CLR 表示置空（PD/GM/MOB/FURC/KTW 变 null，BOP/SUP/PI 变未检查 null）；0 表示实测真 0。',
    randomRuleLine,
    '',
    '【省略正常默认值原则】',
    '- 以下未明确提及的常规项目应省略、不要编造：',
    '  * PD 未提及（除非用户明确说了“余牙/余位点 X mm”，此时输出 PD_DEFAULT；用户明确说 PD 为 0 时输出 PD 规则 = 0）',
    '  * GM 未提及（明确说齐 CEJ / 余牙 GM 0 时可输出 GM = 0 或 GM_DEFAULT: 0）',
    '  * BOP / SUP / PI 未提及（明确要求阴性/未检出时使用 NONE、-DB 或 *_DEFAULT: -）',
    '  * MOB / FURC / KTW 未提及（明确要求 0 时输出 = 0）',
    `  * HEALTH / *_HEALTH（仅当用户明确说“健康预设/余牙健康/其余正常”等时才输出；默认 PD=[${HEALTH_DEFAULTS.pd.join(',')}]、GM=[${HEALTH_DEFAULTS.gm.join(',')}]（CAL=0）、BOP/SUP/PI=-、MOB=0、FURC=0（仅天然牙/冠磨牙）；优先级低于显式规则和 *_DEFAULT，不包含 KTW）`,
    '',
    '【局部修改作用域、SKIP 与覆盖语义】',
    '- 增量录入默认 @KEEP（仅填空白/未查位点）；明确修改/重测/清空/缺失覆盖已有记录时，在对应行前加 @OVR。',
    '- 当用户只针对特定牙位修改，首行输出 SCOPE_TEETH: 11-17；只针对特定指数修改，输出 SCOPE_FIELDS: PD。',
    '- SKIP 会同时阻断显式规则、*_DEFAULT 与自动填充，适合标记未测牙位或指数。',
    deltaGuidance,
    ...constraints,
    ...chartContextSection,
    ...incrementalSection,
    '',
    '【允许的指令格式（每行一条）】',
    'SCOPE_TEETH: <ALL | FDI列表/区间/语义组/排除>',
    `SCOPE_FIELDS: <ALL | ${displayAllFields}>`,
    '[@OVR|@KEEP] MISSING: <FDI列表/区间/语义组>',
    '[@OVR|@KEEP] TYPE:<IMPLANT|CROWN|BRIDGE|REMOVABLE|MISSING|NATURAL>: <FDI列表/区间>',
    'SKIP: <FDI列表/区间> [PD,GM,BOP,PI,MOB,FURC,KTW,SUP]',
    defaultPdSpec,
    defaultGmSpec,
    'BOP_DEFAULT | SUP_DEFAULT | PI_DEFAULT: <+ | ->',
    `MOB_DEFAULT: <${MOB_LIMITS.min}~${MOB_LIMITS.max}>`,
    `FURC_DEFAULT: <${FURC_LIMITS.min}~${FURC_LIMITS.max}>`,
    `KTW_DEFAULT: <${KTW_LIMITS.minMm}~${KTW_LIMITS.maxMm}>`,
    'HEALTH[: <FDI列表/区间/语义组/排除>]（一键填入 7 项临床健康默认值）',
    `PD_HEALTH[: <单值 | M,Mid,D | 颊3/舌3>]（默认 ${HEALTH_DEFAULTS.pd.join(',')}）`,
    `GM_HEALTH[: <单值 | M,Mid,D | 颊3/舌3>]（默认 ${HEALTH_DEFAULTS.gm.join(',')}）`,
    'BOP_HEALTH | SUP_HEALTH | PI_HEALTH[: <+ | ->]（默认 -）',
    `MOB_HEALTH[: <${MOB_LIMITS.min}~${MOB_LIMITS.max}>]（默认 ${HEALTH_DEFAULTS.mob}）`,
    `FURC_HEALTH[: <${FURC_LIMITS.min}~${FURC_LIMITS.max}>]（默认 ${HEALTH_DEFAULTS.furc}）`,
    `[@OVR|@KEEP] PD: <牙位> <位点> [WHERE <条件>] = ${depthValueSpec}`,
    `[@OVR|@KEEP] GM: <牙位> <位点> [WHERE <条件>] = ${depthValueSpec}`,
    deltaSpec,
    '[@OVR|@KEEP] BOP: <牙位> [WHERE <条件>] <位点 | +MB,-DB | + | - | NONE | _ | CLR>',
    '[@OVR|@KEEP] SUP: <牙位> [WHERE <条件>] <位点 | +MB,-DB,-B,-L | NONE | _ | CLR>',
    '[@OVR|@KEEP] PI: <牙位> [WHERE <条件>] <位点 | +M,-D | + | - | NONE | _ | CLR>',
    `[@OVR|@KEEP] MOB: <牙位> [WHERE <条件>] = <${MOB_LIMITS.min}~${MOB_LIMITS.max} | _ | CLR>`,
    `[@OVR|@KEEP] FURC: <牙位> [B|L|ML|DL] [WHERE <条件>] = <${FURC_LIMITS.min}~${FURC_LIMITS.max} | _ | CLR>`,
    `[@OVR|@KEEP] KTW: <牙位> [WHERE <条件>] = <${KTW_LIMITS.minMm}~${KTW_LIMITS.maxMm} | _ | CLR>`,
    '顺序速记: [@OVR|@KEEP] SEQ <PD|GM> <有序牙位> [B|L]: <位点值序列（如 323 434 或 3,2,3/4,3,4），自动跳过缺牙>',
    '单牙复合行: [@OVR|@KEEP] <牙位> PD:B=4,3,5;GM:B=1,0,2;BOP:+DB;KTW:2;SUP:+DL;MOB:1;FURC:B=2',
    '',
    '其中 PROX 表示邻面（近中+远中颊舌4个邻面位点）；WHERE 支持 PD/GM/KTW/MOB/FURC/BOP/SUP/PI 比较及 AND 组合。',
    '',
    ...examples,
  ].join('\n');
}
