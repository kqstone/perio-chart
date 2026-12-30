/**
 * Desensitized synthetic PerioDSL 2.0 core examples shared between the
 * `/dsl` & `/dsl/en` website pages and the live CI anti-drift test.
 * All examples use pure deterministic core syntax (no extensions, no PII).
 */
export interface DslPageExample {
  readonly id: string;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly descZh: string;
  readonly descEn: string;
  /** Optional synthetic baseline DSL executed before `dsl` in live tests. */
  readonly baseDsl?: string;
  readonly dsl: string;
}

export const DSL_PAGE_EXAMPLES: readonly DslPageExample[] = [
  {
    id: 'healthy-full',
    titleZh: '1. 健康全口（虚拟示例）',
    titleEn: '1. Healthy full mouth (synthetic example)',
    descZh: '标记四颗智齿缺失，其余牙位套用 preset normal，并设置默认 KTW。',
    descEn: 'Marks third molars missing, applies preset normal to remaining teeth, and sets default KTW.',
    dsl: '@perio 2\n18,28,38,48 missing\npreset normal\ndefault ktw=4',
  },
  {
    id: 'localized-severe',
    titleZh: '2. 局部重度位点（虚拟示例）',
    titleEn: '2. Localized deep sites (synthetic example)',
    descZh: '显式录入四颗第一磨牙的六位点指标，其余牙位由 preset normal 补齐。',
    descEn: 'Explicitly records six-site metrics for four first molars and fills remaining teeth with preset normal.',
    dsl: [
      '@perio 2',
      '18,28 missing',
      '16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2',
      '26 pd=637/536 gm=102/101 bop=+-+/+-- sup=- mob=1 furc=2/0,1 ktw=3',
      '36 pd=636/535 gm=101/001 bop=--+/--+ sup=- mob=1 furc=2/1 ktw=2',
      '46 pd=847/636 gm=212/101 bop=+/+-+ sup=+--/- mob=2 furc=3/2 ktw=1',
      'preset normal',
    ].join('\n'),
  },
  {
    id: 'maintenance-delta',
    titleZh: '3. 维护复查相对增减（虚拟示例）',
    titleEn: '3. Maintenance review deltas (synthetic example)',
    descZh: '在允许覆盖模式下使用相对增减语法记录探诊深度变化。',
    descEn: 'Uses relative delta updates under allow-override mode against an existing baseline chart.',
    baseDsl: [
      '@perio 2',
      '16 pd=636/535 bop=+-+/+-+ sup=--+/- mob=1',
      '27 pd=536/435 bop=--+ sup=-',
      '46 pd=747/636 bop=+/+ sup=+ mob=2',
    ].join('\n'),
    dsl: [
      '@mode ovr',
      '16 pd=425/324 bop=--+/- sup=- mob=0',
      '46 pd.prox-=2 bop=--+/- sup=- mob=1',
      '27 pd.db=7 bop.db=+ sup.db=+',
    ].join('\n'),
  },
  {
    id: 'bop-exceptions',
    titleZh: '4. BOP 例外清单（虚拟示例）',
    titleEn: '4. BOP exception list (synthetic example)',
    descZh: '先列阳性位点，再用 default bop=- 为其余位点批量设阴性。',
    descEn: 'Lists positive bleeding sites explicitly, then applies default bop=- for the rest.',
    dsl: 'bop + 16.mb,db,ml 26.db 36.db,dl 46.mb,bc,db\ndefault bop=-',
  },
  {
    id: 'correction-unexamined',
    titleZh: '5. 录错纠正与退回未查（虚拟示例）',
    titleEn: '5. Explicit correction and reset to unexamined (synthetic example)',
    descZh: '用 @ovr 显式修正单牙指标，并将单侧 BOP 退回未查态 _。',
    descEn: 'Corrects individual sites explicitly via @ovr and resets a single-side BOP entry to unexamined _.',
    dsl: '@ovr 17 pd.b=455\n@ovr 16 furc.ml=2\n@ovr 14 bop.l=_',
  },
];
