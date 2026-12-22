
// Voice interaction phase 1 (M1): streaming intent protocol, L0 dictionary,
// L1 deterministic parser, dialogue state machine and transaction engine.
// Pure logic only — no ASR/audio/UI. Host feeds partial/final transcripts.
import { buildChartData, createDefaultChartData, isMolar } from './types';
import type { ChartData, ToothData, ToothType } from './types';

export type VoiceMetric = 'PD' | 'GM' | 'BOP' | 'PI' | 'MOB' | 'FURC';
export type VoiceSide = 'buccal' | 'lingual';
export type VoiceDirection = 'distalToMesial' | 'mesialToDistal';
export type VoiceSessionState = 'WAKE_LISTENING' | 'ACTIVE' | 'PAUSED' | 'ENDED';
export type VoiceCommitState = 'PROVISIONAL' | 'COMMITTED' | 'NEEDS_CONFIRM' | 'ROLLED_BACK';

export interface VoiceCursor {
  fdi: number;
  side: VoiceSide;
  /** Storage index: buccal MB=0,B=1,DB=2; lingual ML=0,L/P=1,DL=2. */
  siteIndex: number;
  metric: VoiceMetric;
  direction: VoiceDirection;
}

export type VoiceIntent =
  | { type: 'WAKE' }
  | { type: 'PAUSE' } | { type: 'RESUME' } | { type: 'END_SESSION' }
  | { type: 'UNDO' } | { type: 'REDO' }
  | { type: 'SET_CONTEXT'; metric?: VoiceMetric; side?: VoiceSide; fdi?: number; quadrant?: number; direction?: VoiceDirection }
  | { type: 'FILL_SEQUENCE'; values: number[] }
  | { type: 'FILL_DEFAULT'; value: number; exceptTeeth?: number[] }
  | { type: 'CORRECT_LAST'; value: number }
  | { type: 'CORRECT_TARGET'; fdi: number; side?: VoiceSide; metric?: VoiceMetric; values: number[] }
  | { type: 'MARK_TOOTH_TYPE'; fdi: number; toothType: ToothType }
  | { type: 'QUERY'; fdi: number; side?: VoiceSide; metric: VoiceMetric }
  | { type: 'IGNORE'; reason: 'chitchat' | 'unparsed' };

export interface VoiceProtocolEvent {
  schemaVersion: 1;
  sessionId: string;
  utteranceId: number;
  revision: number;
  commitState: VoiceCommitState;
  kind: 'PARTIAL_INTENT' | 'FINAL_INTENT' | 'ROLLBACK' | 'QUERY_ANSWER' | 'STATE';
  intents: VoiceIntent[];
  answer?: string;
  state: VoiceSessionState;
  cursor: VoiceCursor;
}

/** Hotwords for ASR (sherpa-onnx) — term + boost weight. */
export const VOICE_HOTWORDS: Array<{ text: string; weight: number }> = [
  '小周小周', '探诊深度', '牙龈退缩', '探诊出血', '菌斑', '松动度', '根分叉',
  '颊侧', '舌侧', '腭侧', '近中', '远中', '右上', '左上', '右下', '左下',
  '撤销', '暂停', '继续', '结束录入', '阳性', '阴性', '种植体', '缺牙',
].map((text) => ({ text, weight: text === '小周小周' ? 3 : 2 }));

/** L0 homophone / ASR-error corrections observed in clinic samples. */
export const VOICE_HOMOPHONES: Record<string, string> = {
  '夹侧': '颊侧', '加侧': '颊侧', '额侧': '腭侧', '蛇侧': '舌侧', '手册': '舌侧',
  '进中': '近中', '远终': '远中', '军班': '菌斑', '均班': '菌斑', '菌班': '菌斑',
  '送动度': '松动度', '生动度': '松动度', '松动毒': '松动度',
  '根本差': '根分叉', '根分差': '根分叉', '跟分叉': '根分叉',
  '太冷初写': '探诊出血', '探针出血': '探诊出血', '探诊出雪': '探诊出血',
  '牙银退缩': '牙龈退缩', '牙龈退宿': '牙龈退缩', '小洲小洲': '小周小周', '车销': '撤销', '撤消': '撤销', '二堵': '二度', '一堵': '一度',
};

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export function normalizeVoiceText(raw: string): string {
  let t = (raw || '').replace(/[\s，。,.、；;：:！!？?·…—\-~～]/g, '');
  for (const [wrong, right] of Object.entries(VOICE_HOMOPHONES)) t = t.split(wrong).join(right);
  t = t.replace(/负号/g, '负').replace(/减/g, '负');
  return t;
}

/** Extract spoken numbers: 三二三->[3,2,3], 十一->[11], 负二->[-2], 一度->[1]. */
export function extractVoiceNumbers(text: string): number[] {
  const t = normalizeVoiceText(text);
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '负' && (DIGITS[t[i + 1]] !== undefined || /\d/.test(t[i + 1] || ''))) {
      const n = extractVoiceNumbers(t.slice(i + 1, i + 4));
      if (n.length) { out.push(-n[0]); i += String(Math.abs(n[0])).length; continue; }
    }
    if (ch === '十') {
      const prev = out.length && t[i - 1] in DIGITS ? out.pop()! : 1;
      const next = DIGITS[t[i + 1]];
      out.push(prev * 10 + (next ?? 0));
      if (next !== undefined) i++;
      continue;
    }
    if (ch in DIGITS) { out.push(DIGITS[ch]); continue; }
    if (/\d/.test(ch)) {
      let j = i; while (j < t.length && /\d/.test(t[j])) j++;
      const s = t.slice(i, j);
      // Long digit runs are site-by-site dictation, not one big number.
      if (s.length >= 3) for (const d of s) out.push(Number(d));
      else out.push(Number(s));
      i = j - 1;
    }
  }
  return out;
}

const QUADRANT: Record<string, number> = { 右上: 1, 左上: 2, 左下: 3, 右下: 4 };
export function parseToothRef(text: string): number | undefined {
  const t = normalizeVoiceText(text);
  const q = t.match(/(右上|左上|左下|右下)([一二三四五六七八1-8])/);
  if (q) return QUADRANT[q[1]] * 10 + (DIGITS[q[2]] ?? Number(q[2]));
  const fdi = t.match(/(?:^|[^\d])([1-4])([1-8])(?:[^\d]|$)/);
  if (fdi) return Number(fdi[1]) * 10 + Number(fdi[2]);
  return undefined;
}

function parseMetric(t: string): VoiceMetric | undefined {
  if (/探诊深度|袋深|牙周袋/.test(t)) return 'PD';
  if (/牙龈退缩|龈缘|退缩/.test(t)) return 'GM';
  if (/探诊出血|出血/.test(t)) return 'BOP';
  if (/菌斑/.test(t)) return 'PI';
  if (/松动/.test(t)) return 'MOB';
  if (/根分叉/.test(t)) return 'FURC';
  return undefined;
}
function parseSide(t: string): VoiceSide | undefined {
  if (/舌侧|腭侧/.test(t)) return 'lingual';
  if (/颊侧|唇侧/.test(t)) return 'buccal';
  return undefined;
}

const CHITCHAT = /张大嘴|嘴巴张开|含口水|吐口水|别动|疼不疼|咬住|漱口/;

/** L1 deterministic parser: one utterance -> intents (no chart access). */
export function parseVoiceUtterance(raw: string): VoiceIntent[] {
  const t = normalizeVoiceText(raw);
  if (!t) return [];
  const intents: VoiceIntent[] = [];
  if (t.includes('小周小周')) intents.push({ type: 'WAKE' });
  if (/结束录入|结束$|休息吧/.test(t) && !/没结束/.test(t)) { intents.push({ type: 'END_SESSION' }); return intents; }
  if (/暂停|稍等/.test(t)) { intents.push({ type: 'PAUSE' }); return intents; }
  if (/继续录|继续$/.test(t)) intents.push({ type: 'RESUME' });
  if (/撤销|撤回|不对重来/.test(t)) { intents.push({ type: 'UNDO' }); return intents; }
  if (/重做|恢复刚才/.test(t)) { intents.push({ type: 'REDO' }); return intents; }
  if (CHITCHAT.test(t) && extractVoiceNumbers(t).length === 0) return [{ type: 'IGNORE', reason: 'chitchat' }];

  const metric = parseMetric(t);
  const side = parseSide(t);
  const fdi = parseToothRef(t);
  const numbers = extractVoiceNumbers(t.replace(/(右上|左上|左下|右下)[一二三四五六七八1-8]/g, ''));

  // Query: 左下六舌侧袋深多少 / 右上七根分叉多少
  if (/多少|几度|读一下|刚才/.test(t) && fdi && metric) {
    intents.push({ type: 'QUERY', fdi, side, metric });
    return intents;
  }
  // Correction of last value: 不对是四 / 最后一个改五
  if (/(不对是|最后一个改|改成|改为)/.test(t) && numbers.length && !fdi) {
    intents.push({ type: 'CORRECT_LAST', value: numbers[numbers.length - 1] });
    return intents;
  }
  // Targeted correction: 左下五舌侧改负一
  if (fdi && /(改|不对)/.test(t) && numbers.length) {
    intents.push({ type: 'CORRECT_TARGET', fdi, side, metric, values: numbers });
    return intents;
  }
  // Missing / implant declaration: 右上八缺牙, 左上六种植体
  if (fdi && /缺牙|缺失/.test(t)) intents.push({ type: 'MARK_TOOTH_TYPE', fdi, toothType: 'missing' });
  else if (fdi && /种植体|种植牙/.test(t)) intents.push({ type: 'MARK_TOOTH_TYPE', fdi, toothType: 'implant' });

  // Exception default: 其他都是零 / 其余都是一度 / 菌斑其余阳性
  const def = t.match(/(?:其他|其余|余下|剩下)(?:的)?(?:都)?(?:是|为)?(阳性|阴性|负?[零一二三四五六七八九\d])/);
  const direction: VoiceDirection | undefined = /远中往近中|远中到近中|从远中/.test(t)
    ? 'distalToMesial' : /近中往远中|近中到远中|从近中/.test(t) ? 'mesialToDistal' : undefined;

  if (metric || side || fdi || direction) {
    const quad = t.match(/(右上|左上|左下|右下)/);
    intents.push({ type: 'SET_CONTEXT', metric, side, fdi, quadrant: quad ? QUADRANT[quad[1]] : undefined, direction });
  }
  if (def) {
    const v = def[1] === '阳性' ? 1 : def[1] === '阴性' ? 0 : extractVoiceNumbers(def[1])[0] ?? 0;
    intents.push({ type: 'FILL_DEFAULT', value: v });
    return intents;
  }
  // Fill sequence: strip context words, remaining numbers are values.
  const valueText = t
    .replace(/小周小周|开始录|开始|现在到|从|往|近中|远中|颊侧|唇侧|舌侧|腭侧/g, '')
    .replace(/探诊深度|牙龈退缩|探诊出血|菌斑|松动度|根分叉|出血|退缩/g, '')
    .replace(/(右上|左上|左下|右下)[一二三四五六七八1-8](?=颊|舌|腭|唇|探|牙|菌|松|根|改|缺|种)/g, '')
    .replace(/(右上|左上|左下|右下)/g, '')
    .replace(/阳性/g, '一').replace(/阴性/g, '零').replace(/度/g, '');
  const values = extractVoiceNumbers(valueText);
  if (values.length) intents.push({ type: 'FILL_SEQUENCE', values });
  return intents.length ? intents : [{ type: 'IGNORE', reason: 'unparsed' }];
}

/** Snake route stages from the plan §1.2. */
export const VOICE_ROUTE: Array<{ teeth: number[]; side: VoiceSide; direction: VoiceDirection }> = [
  { teeth: [18, 17, 16, 15, 14, 13, 12, 11], side: 'buccal', direction: 'distalToMesial' },
  { teeth: [21, 22, 23, 24, 25, 26, 27, 28], side: 'buccal', direction: 'mesialToDistal' },
  { teeth: [28, 27, 26, 25, 24, 23, 22, 21], side: 'lingual', direction: 'distalToMesial' },
  { teeth: [11, 12, 13, 14, 15, 16, 17, 18], side: 'lingual', direction: 'mesialToDistal' },
  { teeth: [38, 37, 36, 35, 34, 33, 32, 31], side: 'buccal', direction: 'distalToMesial' },
  { teeth: [41, 42, 43, 44, 45, 46, 47, 48], side: 'buccal', direction: 'mesialToDistal' },
  { teeth: [48, 47, 46, 45, 44, 43, 42, 41], side: 'lingual', direction: 'distalToMesial' },
  { teeth: [31, 32, 33, 34, 35, 36, 37, 38], side: 'lingual', direction: 'mesialToDistal' },
];

const siteOrder = (d: VoiceDirection) => (d === 'distalToMesial' ? [2, 1, 0] : [0, 1, 2]);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Tx { chart: ChartData; cursor: VoiceCursor; label: string }

export class VoiceSessionEngine {
  chart: ChartData;
  cursor: VoiceCursor = { fdi: 18, side: 'buccal', siteIndex: 2, metric: 'PD', direction: 'distalToMesial' };
  state: VoiceSessionState = 'WAKE_LISTENING';
  readonly sessionId: string;
  private utteranceSeq = 0;
  private undoStack: Tx[] = [];
  private redoStack: Tx[] = [];
  private lastWrites: Array<{ fdi: number; side: VoiceSide; siteIndex: number; metric: VoiceMetric }> = [];

  constructor(chart?: ChartData, sessionId = 'voice-session') {
    this.chart = chart ? buildChartData(clone(chart), { legacyZeroBlank: false }) : createDefaultChartData();
    this.sessionId = sessionId;
  }

  private tooth(fdi: number): ToothData { return this.chart[String(fdi)]; }
  private skippable(fdi: number, metric: VoiceMetric): boolean {
    const t = this.tooth(fdi);
    if (!t || t.tooth_type === 'missing') return true;
    if (metric === 'FURC' && (t.tooth_type === 'implant' || !isMolar(fdi))) return true;
    return false;
  }

  private stageIndex(): number {
    const i = VOICE_ROUTE.findIndex((s) => s.side === this.cursor.side && s.teeth.includes(this.cursor.fdi)
      && s.direction === this.cursor.direction);
    return i >= 0 ? i : 0;
  }

  /** Move cursor to next writable site, skipping missing teeth. */
  advance(): void {
    const order = siteOrder(this.cursor.direction);
    const pos = order.indexOf(this.cursor.siteIndex);
    if (this.cursor.metric !== 'MOB' && this.cursor.metric !== 'FURC' && pos < 2) {
      this.cursor.siteIndex = order[pos + 1];
      return;
    }
    let stage = this.stageIndex();
    for (let guard = 0; guard < 64; guard++) {
      const route = VOICE_ROUTE[stage];
      const ti = route.teeth.indexOf(this.cursor.fdi);
      const next = route.teeth.slice(ti + 1).find((f) => !this.skippable(f, this.cursor.metric));
      if (next !== undefined) {
        this.cursor = { ...this.cursor, fdi: next, side: route.side, direction: route.direction, siteIndex: siteOrder(route.direction)[0] };
        return;
      }
      stage = (stage + 1) % VOICE_ROUTE.length;
      const first = VOICE_ROUTE[stage].teeth.find((f) => !this.skippable(f, this.cursor.metric));
      if (first !== undefined) {
        const r = VOICE_ROUTE[stage];
        this.cursor = { ...this.cursor, fdi: first, side: r.side, direction: r.direction, siteIndex: siteOrder(r.direction)[0] };
        return;
      }
    }
  }

  private writeValue(fdi: number, side: VoiceSide, siteIndex: number, metric: VoiceMetric, value: number): void {
    const t = this.tooth(fdi);
    if (!t) return;
    if (metric === 'PD') t[side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual'][siteIndex] = value;
    else if (metric === 'GM') t[side === 'buccal' ? 'recession_buccal' : 'recession_lingual'][siteIndex] = value;
    else if (metric === 'BOP') t[side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual'][siteIndex] = value !== 0;
    else if (metric === 'PI') {
      const plaque = [...(t.plaque ?? [false, false, false, false])] as [boolean, boolean, boolean, boolean];
      plaque[side === 'buccal' ? siteIndex : 3] = value !== 0;
      t.plaque = plaque;
    } else if (metric === 'MOB') t.mobility = value;
    else if (metric === 'FURC') {
      if (side === 'buccal') t.furcation_buccal = [value];
      else t.furcation_lingual = fdi >= 11 && fdi <= 28 ? [value, t.furcation_lingual?.[1] ?? null] : [value];
    }
    this.lastWrites.push({ fdi, side, siteIndex, metric });
  }

  query(fdi: number, side: VoiceSide | undefined, metric: VoiceMetric): string {
    const t = this.tooth(fdi);
    const quad = ['', '右上', '左上', '左下', '右下'][Math.floor(fdi / 10)];
    const name = `${quad}${'零一二三四五六七八'[fdi % 10]}`;
    if (!t) return `${name}无记录`;
    if (metric === 'MOB') return `${name}松动度${t.mobility ?? '未录入'}度`;
    if (metric === 'FURC') {
      const v = [...(t.furcation_buccal ?? []), ...(t.furcation_lingual ?? [])].filter((x) => x != null);
      return `${name}根分叉${v.length ? v.join('、') + '度' : '未录入'}`;
    }
    const s = side ?? 'buccal';
    const arr = metric === 'PD' ? t[s === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual']
      : metric === 'GM' ? t[s === 'buccal' ? 'recession_buccal' : 'recession_lingual']
      : metric === 'BOP' ? t[s === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual'].map((b) => (b ? 1 : 0))
      : [t.plaque?.[0], t.plaque?.[1], t.plaque?.[2]].map((b) => (b ? 1 : 0));
    const label = { PD: '探诊深度', GM: '牙龈退缩', BOP: '探诊出血', PI: '菌斑' }[metric as string] ?? metric;
    return `${name}${s === 'buccal' ? '颊侧' : '舌腭侧'}${label}${arr.map((v) => v ?? '空').join('、')}`;
  }

  private apply(intent: VoiceIntent): string | undefined {
    switch (intent.type) {
      case 'WAKE': if (this.state !== 'ENDED') this.state = 'ACTIVE'; break;
      case 'PAUSE': this.state = 'PAUSED'; break;
      case 'RESUME': this.state = 'ACTIVE'; break;
      case 'END_SESSION': this.state = 'ENDED'; break;
      case 'SET_CONTEXT': {
        if (intent.metric) this.cursor.metric = intent.metric;
        if (intent.side) this.cursor.side = intent.side;
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.fdi) this.cursor.fdi = intent.fdi;
        else if (intent.side || intent.metric) {
          // Jump to route stage start for the new side/metric context.
          const stage = VOICE_ROUTE.find((s) => s.side === this.cursor.side
            && Math.floor(s.teeth[0] / 10) === (intent.quadrant ?? Math.floor(this.cursor.fdi / 10))) ?? VOICE_ROUTE[0];
          const first = stage.teeth.find((f) => !this.skippable(f, this.cursor.metric));
          if (first !== undefined && (intent.side || intent.quadrant)) {
            this.cursor = { ...this.cursor, fdi: first, direction: stage.direction, siteIndex: siteOrder(stage.direction)[0] };
          }
        }
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.fdi || intent.direction) this.cursor.siteIndex = siteOrder(this.cursor.direction)[0];
        while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
        break;
      }
      case 'MARK_TOOTH_TYPE': {
        const t = this.tooth(intent.fdi);
        if (t) {
          t.tooth_type = intent.toothType;
          if (intent.toothType === 'implant') { t.furcation_buccal = null; t.furcation_lingual = null; }
        }
        break;
      }
      case 'FILL_SEQUENCE':
        for (const v of intent.values) {
          while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
          this.writeValue(this.cursor.fdi, this.cursor.side, this.cursor.siteIndex, this.cursor.metric, v);
          this.advance();
        }
        break;
      case 'FILL_DEFAULT': {
        // Fill remaining teeth of current route stage with the default value.
        const route = VOICE_ROUTE[this.stageIndex()];
        const start = route.teeth.indexOf(this.cursor.fdi);
        for (const fdi of route.teeth.slice(Math.max(start, 0))) {
          if (this.skippable(fdi, this.cursor.metric)) continue;
          if (this.cursor.metric === 'MOB' || this.cursor.metric === 'FURC') {
            this.writeValue(fdi, this.cursor.side, 0, this.cursor.metric, intent.value);
          } else {
            for (const si of [0, 1, 2]) this.writeValue(fdi, this.cursor.side, si, this.cursor.metric, intent.value);
          }
        }
        break;
      }
      case 'CORRECT_LAST': {
        const last = this.lastWrites[this.lastWrites.length - 1];
        if (last) this.writeValue(last.fdi, last.side, last.siteIndex, last.metric, intent.value);
        break;
      }
      case 'CORRECT_TARGET': {
        const metric = intent.metric ?? this.cursor.metric;
        const side = intent.side ?? this.cursor.side;
        intent.values.forEach((v, i) => this.writeValue(intent.fdi, side, Math.min(i, 2), metric, v));
        break;
      }
      case 'QUERY': return this.query(intent.fdi, intent.side, intent.metric);
      default: break;
    }
    return undefined;
  }

  /** Partial transcript: provisional chart preview (边报边填), committed chart untouched. */
  previewPartial(text: string): { chart: ChartData; event: VoiceProtocolEvent } {
    const event = this.feedPartial(text);
    if (this.state !== 'ACTIVE') return { chart: clone(this.chart), event };
    const ghost = new VoiceSessionEngine(this.chart, this.sessionId);
    ghost.cursor = clone(this.cursor); ghost.state = this.state;
    ghost.feedFinal(text);
    return { chart: ghost.chart, event: { ...event, cursor: clone(ghost.cursor) } };
  }

  /** Partial transcript: provisional intents only, chart untouched. */
  feedPartial(text: string): VoiceProtocolEvent {
    const intents = parseVoiceUtterance(text);
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq + 1,
      revision: 1, commitState: 'PROVISIONAL', kind: 'PARTIAL_INTENT',
      intents, state: this.state, cursor: clone(this.cursor),
    };
  }

  /** Final transcript: commit as one undoable transaction. */
  feedFinal(text: string): VoiceProtocolEvent {
    const intents = parseVoiceUtterance(text);
    this.utteranceSeq++;
    let answer: string | undefined;
    let kind: VoiceProtocolEvent['kind'] = 'FINAL_INTENT';
    const isUndoRedo = intents.some((i) => i.type === 'UNDO' || i.type === 'REDO');
    // Wake gate: before 小周小周 (or after 结束) dictation/chitchat fills nothing.
    if ((this.state === 'WAKE_LISTENING' || this.state === 'ENDED')
      && !intents.some((i) => i.type === 'WAKE')) {
      return {
        schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
        commitState: 'ROLLED_BACK', kind: 'STATE', intents: [{ type: 'IGNORE', reason: 'chitchat' }],
        state: this.state, cursor: clone(this.cursor),
      };
    }
    if (this.state === 'PAUSED' && !intents.some((i) => i.type === 'RESUME' || i.type === 'WAKE' || i.type === 'END_SESSION')) {
      return {
        schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
        commitState: 'ROLLED_BACK', kind: 'STATE', intents: [{ type: 'IGNORE', reason: 'chitchat' }],
        state: this.state, cursor: clone(this.cursor),
      };
    }
    if (isUndoRedo) {
      const undo = intents.some((i) => i.type === 'UNDO');
      const from = undo ? this.undoStack : this.redoStack;
      const to = undo ? this.redoStack : this.undoStack;
      const tx = from.pop();
      if (tx) {
        to.push({ chart: clone(this.chart), cursor: clone(this.cursor), label: text });
        this.chart = tx.chart; this.cursor = tx.cursor;
      }
      kind = 'ROLLBACK';
    } else {
      const writes = intents.some((i) => ['FILL_SEQUENCE', 'FILL_DEFAULT', 'CORRECT_LAST', 'CORRECT_TARGET', 'MARK_TOOTH_TYPE'].includes(i.type));
      if (writes) {
        this.undoStack.push({ chart: clone(this.chart), cursor: clone(this.cursor), label: text });
        this.redoStack = [];
      }
      for (const intent of intents) answer = this.apply(intent) ?? answer;
      if (answer) kind = 'QUERY_ANSWER';
    }
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
      commitState: 'COMMITTED', kind, intents, answer, state: this.state, cursor: clone(this.cursor),
    };
  }
}
