
// Voice interaction phase 1 (M1): streaming intent protocol, L0 dictionary,
// L1 deterministic parser, dialogue state machine and transaction engine.
// Pure logic only — no ASR/audio/UI. Host feeds partial/final transcripts.
import {
  PD_MAX,
  buildChartData,
  createDefaultChartData,
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizePlaque,
} from '@kqstone/perio-chart';
import type { ChartData, ToothData, ToothFieldValue, ToothType } from '@kqstone/perio-chart';
import {
  ALL_FDI_TEETH,
  DSL_MAJOR_VERSION,
  applyPerioDsl,
  serializeChartToDsl,
  type ChartPatchOp,
  type DslDiagnostic,
  type DslExtension,
  type SerializeDslOptions,
} from '@kqstone/perio-chart/dsl';
import {
  applyVoiceOpsViaDsl,
  type VoiceDslAuditEntry,
  type VoiceDslSiteWrite,
  type VoiceDslWriteOp,
} from './voiceDslBridge';
import {
  VOICE_CONFIRM_MAX_PAUSE_MS,
  VOICE_CONFIRM_TIMEOUT_MS,
  assessVoiceWriteRisk,
  detectLowConfidenceSignal,
  matchCancelCommand,
  matchConfirmCommand,
  patchCellKey,
  type VoiceConfirmOutcome,
  type VoiceLowConfReason,
  type VoicePendingAction,
  type VoiceRiskFinding,
  type VoiceRiskLevel,
} from './voiceRisk';

export type VoiceMetric = 'PD' | 'GM' | 'BOP' | 'PI' | 'MOB' | 'FURC' | 'KTW' | 'SUP';
export type VoiceSide = 'buccal' | 'lingual';
export type VoiceDirection = 'distalToMesial' | 'mesialToDistal';
export type VoiceSessionState = 'STANDBY' | 'ACTIVE' | 'PAUSED';
/** Host connection directive derived from a state transition: connect the
 *  cloud ASR on entering ACTIVE, disconnect it (stop uploading audio, local
 *  wake-word watch only) on entering PAUSED/STANDBY. */
export type VoiceConnectionAction = 'connect' | 'disconnect' | 'none';
export type VoiceCommitState = 'PROVISIONAL' | 'COMMITTED' | 'NEEDS_CONFIRM' | 'ROLLED_BACK';
/** Why the session is PAUSED: spoken 暂停 vs 30s without effective audio
 *  input (user ruling 2026-12-28). UI wording differs; resume path is the
 *  same （小周继续/小周小周/button, cloud reconnects, cursor kept). */
export type VoicePauseReason = 'manual' | 'auto';
/** Continuous ACTIVE dictation with no effective audio input for this long
 *  auto-pauses: cloud disconnects (stop quota burn), local wake watch only. */
export const VOICE_AUTO_PAUSE_MS = 30_000;
/** RMS at/above this counts as speech activity and resets the auto-pause
 *  timer. Matches the native silence-endpoint VAD threshold
 *  (SherpaAsrPlugin VAD_SPEECH_RMS); pure silence / low ambient noise below
 *  it does not reset. Recognized text (partial/final) also resets, as an
 *  auxiliary signal — audio activity is primary so speaking without any
 *  recognized text never false-pauses. */
export const VOICE_ACTIVITY_RMS_THRESHOLD = 0.015;

export interface VoiceCursor {
  fdi: number;
  side: VoiceSide;
  /** Storage index: buccal MB=0,B=1,DB=2; lingual ML=0,L/P=1,DL=2. */
  siteIndex: number;
  metric: VoiceMetric;
  direction: VoiceDirection;
}

export interface SetVoiceCursorInput {
  fdi?: number;
  metric?: VoiceMetric;
  side?: VoiceSide;
  siteIndex?: number;
  direction?: VoiceDirection;
}

export interface VoicePreviewResult {
  chart: ChartData;
  cursor: VoiceCursor;
  lastWrite?: VoiceDslSiteWrite;
}

export type VoiceIntent =
  | { type: 'WAKE' }
  | { type: 'PAUSE' } | { type: 'RESUME' } | { type: 'END_SESSION' }
  /** 30s without effective audio input while ACTIVE (host/native timer). */
  | { type: 'AUTO_PAUSE' }
  | { type: 'UNDO' } | { type: 'REDO' }
  | { type: 'SET_CONTEXT'; metric?: VoiceMetric; side?: VoiceSide; fdi?: number; quadrant?: number; direction?: VoiceDirection; jaw?: 'upper' | 'lower'; planTail?: boolean; holdListTeeth?: boolean }
  | { type: 'FILL_SEQUENCE'; values: number[] }
  /** Cross-utterance tooth list before 缺失/种植体 arrives (e.g. 右上七八左上68 | 右下678 | 左下六八缺失). */
  | { type: 'PENDING_TOOTH_LIST'; teeth: number[]; trailingQuadrant?: number }
  /** Range fill announced without values yet (e.g. 右上一到右上五腭侧出血都是 | 101). */
  | { type: 'PENDING_RANGE_FILL'; teeth: number[]; side?: VoiceSide; metric?: VoiceMetric }
  /** Apply the same group of values to every tooth in a named range. */
  | { type: 'FILL_RANGE'; teeth: number[]; side?: VoiceSide; metric?: VoiceMetric; values: number[] }
  /** Cross-utterance all-default head (e.g. 上颌牙腭侧所有的 | 都是零). */
  | { type: 'PENDING_ALL_DEFAULT'; jaw?: 'upper' | 'lower'; side?: VoiceSide; metric?: VoiceMetric }
  /** Declare exception-list default polarity (e.g. 只报没有菌斑的地方 -> false). */
  | { type: 'SET_LIST_POLARITY'; metric: 'BOP' | 'PI' | 'SUP'; polarity: boolean }
  /** Exception-list continuation writing multiple teeth at the remembered side/site. */
  | { type: 'SET_LIST_TEETH'; metric: 'BOP' | 'PI' | 'SUP'; teeth: number[]; side?: VoiceSide; siteIndex?: number; value: boolean }
  /** Exception-list tooth collected while polarity/metric word arrives later (e.g. 只有左上的 | 5 | 右上6 | 菌斑阳性). */
  | { type: 'PENDING_LIST_TEETH'; teeth: number[] }
  /** Exception-list entry (BOP/PI/SUP): one named site written positive (or
   *  negative when explicitly spoken 阴性). Unreported sites stay null;
   *  finishing the list （报完/切指标/结束） fills nothing — only an explicit
   *  其他位点阴性-style sentence defaults them (user ruling 2026-12-27). */
  | { type: 'SET_LIST_SITE'; metric: 'BOP' | 'PI' | 'SUP'; fdi: number; side: VoiceSide; siteIndex: number; value: boolean }
  /** MOB exception-list entry: one named tooth with its mobility degree. */
  | { type: 'SET_MOB_TOOTH'; fdi: number; value: number }
  /** Valued exception-list entry (PD/GM named site, FURC/KTW named tooth).
   *  Every metric supports both list and sequential dictation (user ruling
   *  2026-12-27); the sentence shape decides. PD/GM/KTW have no default
   *  fill; FURC fills 0 only on explicit 其他牙零度. Writing a
   *  list entry does not move the sequential cursor, so switching back to
   *  sequential dictation resumes where the route left off. */
  | { type: 'SET_LIST_VALUE'; metric: 'PD' | 'GM' | 'FURC' | 'KTW'; fdi: number; side: VoiceSide; siteIndex: number; value: number }
  /** Explicit list default （其他位点/位置/牙阴性、其他牙零度…): unreported
   *  sites/teeth of a BOP/PI/SUP/MOB/FURC exception list fill negative/0,
   *  reported values preserved, missing teeth stay null. Never implicit:
   *  报完/录完/没了/switching metric/结束 fill nothing. */
  | { type: 'FILL_LIST_DEFAULT'; metric: VoiceMetric }
  | { type: 'FILL_DEFAULT'; value: number; exceptTeeth?: number[]; jaw?: 'upper' | 'lower' }
  | { type: 'CORRECT_LAST'; value: number }
  | { type: 'CORRECT_LAST_GROUP'; side?: VoiceSide; metric?: VoiceMetric; values: number[] }
  | { type: 'CORRECT_TARGET'; fdi: number; side?: VoiceSide; metric?: VoiceMetric; values: number[] }
  /** Correction announced without values yet (17录错了 / 录错了): engine holds
   *  it for exactly the next final utterance, which may carry 应该是455. */
  | { type: 'PENDING_CORRECTION'; fdi?: number; side?: VoiceSide; metric?: VoiceMetric; fillAtCursor?: boolean }
  | { type: 'MARK_TOOTH_TYPE'; fdi: number; toothType: ToothType }
  | { type: 'CLEAR_TOOTH'; fdi?: number }
  | { type: 'CLEAR_ALL' }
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
  connectionAction: VoiceConnectionAction;
  /** Set when state is PAUSED: manual （说暂停） vs auto (30s idle). */
  pauseReason?: VoicePauseReason;
  cursor: VoiceCursor;
  /** PerioDSL 2.0 text compiled for data-write intents (undefined for control/query — Decision 4A). */
  dslText?: string;
  /** Fine-grained patches produced by the PerioDSL 2.0 executor. */
  dslPatches?: ChartPatchOp[];
  /** Diagnostics returned by the PerioDSL 2.0 parser/executor (strict mode). */
  dslDiagnostics?: DslDiagnostic[];
  /** M3 risk grading level for data-write events. */
  riskLevel?: VoiceRiskLevel;
  /** M3 risk findings (medium warnings or high-risk confirmation triggers). */
  riskFindings?: VoiceRiskFinding[];
  /** Active pending confirmation/clarification action (if NEEDS_CONFIRM). */
  pendingAction?: VoicePendingAction | null;
  /** Outcome when resolving a pending confirmation. */
  confirmOutcome?: VoiceConfirmOutcome;
  /** True when blocked by read-only hard gate. */
  readOnlyBlocked?: boolean;
  /** Origin of the write event. */
  source?: 'voice_rule' | 'voice_llm' | 'voice_system';
  /** Extension IDs participating in an LLM/external DSL write. */
  extensionsUsed?: readonly string[];
  /** Low-confidence signal code detected for rule parsing / DSL rejection. */
  lowConfReason?: VoiceLowConfReason;
}

/** Hotwords for ASR (sherpa-onnx) — term + boost weight. */
export const VOICE_HOTWORDS: Array<{ text: string; weight: number }> = [
  '小周小周', '探诊深度', '牙龈退缩', '探诊出血', '菌斑', '松动度', '根分叉', '角化龈宽度', '溢脓',
  '颊侧', '舌侧', '腭侧', '近中', '远中', '右上', '左上', '右下', '左下',
  '撤销', '暂停', '小周继续', '继续', '结束录入', '阳性', '阴性', '种植体', '缺牙',
].map((text) => ({ text, weight: text === '小周小周' ? 3 : 2 }));

/** L0 homophone / ASR-error corrections observed in clinic samples. */
export const VOICE_HOMOPHONES: Record<string, string> = {
  '夹侧': '颊侧', '加侧': '颊侧', '额侧': '腭侧', '蛇侧': '舌侧', '手册': '舌侧',
  '进中': '近中', '远终': '远中', '军班': '菌斑', '均班': '菌斑', '菌班': '菌斑',
  '送动度': '松动度', '生动度': '松动度', '松动毒': '松动度',
  '根本差': '根分叉', '根分差': '根分叉', '跟分叉': '根分叉',
  '太冷初写': '探诊出血', '探针出血': '探诊出血', '探诊出雪': '探诊出血',
  '牙银退缩': '牙龈退缩', '牙龈退宿': '牙龈退缩', '小洲小洲': '小周小周', '车销': '撤销', '撤消': '撤销', '二堵': '二度', '一堵': '一度',
  // SenseVoice segment-pass errors observed 2026-12-22 sample recordings.
  '舌测': '舌侧', '颊测': '颊侧', '根本擦': '根分叉', '根分擦': '根分叉',
  '牙椎带': '牙周袋', '牙周带': '牙周袋', '下骨': '下五', '上骨': '上五',
  '上期': '上七', '下期': '下七', '缺十': '缺失', '缺是': '缺失',
  '假侧': '颊侧', '夹车': '颊侧', '额车': '腭侧', '种子体': '种植体',
  '又上': '右上', '太能出血': '探诊出血', '牙龈园': '牙龈缘', '均斑': '菌斑',
  '鸟椎': '牙周', '牙椎': '牙周',
  // Bailian Paraformer-realtime-v2 errors observed 2026-12-27 clinic samples.
  '手侧': '舌侧', '甲员': '牙龈缘', '甲阴员': '牙龈缘', '根门差': '根分叉',
  '跟本差': '根分叉', '牙住袋': '牙周袋', '压住在': '牙周袋',
  // Bailian KTW/SUP sample 2026-12-27: 溢脓位点 heard as 一溢脓的喂点,
  // 颊侧远中/近中 swallowed to 远家/近价, 近中 heard as 镜中.
  '喂点': '位点', '镜中': '近中', '溢浓': '溢脓', '义脓': '溢脓',
  '角化银': '角化龈', '叫化龈': '角化龈',
  // Additional low-risk clinic homophones observed across samples.
  '根分叉并变': '根分叉病变', '角侧': '颊侧', '没有去办': '没有菌斑',
  '亚洲爱深度': '探诊深度', '仙祭探诊深度': '探诊深度', '鸟椎的深度': '探诊深度',
};

/** Full four-char wake word, homophone-tolerant （小洲小洲 etc. via L0
 *  normalization). A bare 小周 is not enough outside ACTIVE dictation, so
 *  chitchat mentioning 小周 cannot false-wake from standby/pause. */
export function isWakeWord(raw: string): boolean {
  return normalizeVoiceText(raw)
    .replace(/[洲州粥]/g, '周')
    .includes('小周小周');
}

/** Pause-resume phrase 小周继续， homophone-tolerant （小洲继续 etc.).
 *  User ruling 2026-12-27: a bare 继续 must not resume from PAUSED —
 *  it is too common in chitchat and false-triggers; only the prefixed
 *  phrase (or the wake word) reconnects. STANDBY does not admit it. */
export function isResumeWord(raw: string): boolean {
  return normalizeVoiceText(raw)
    .replace(/[洲州粥]/g, '周')
    .includes('小周继续');
}

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const NONZERO_DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export interface ExtractVoiceNumbersOptions {
  metric?: VoiceMetric;
  /** Remaining sites on the current tooth (1..3); disambiguates unseparated Arabic runs of length >= 3 in PD/GM. */
  remainingSites?: number;
}

/**
 * Shared homophone / contextual corrections, used by both the parser
 * (normalizeVoiceText, punctuation stripped) and the display layer
 * (normalizeVoiceTranscript, punctuation kept) so what the user reads
 * matches what the parser understood.
 */
function applyVoiceCorrections(input: string): string {
  let t = input;
  for (const [wrong, right] of Object.entries(VOICE_HOMOPHONES)) t = t.split(wrong).join(right);
  // Contextual Bailian Paraformer corrections (2026-12-27 samples). Kept
  // narrow so ordinary words survive: each rule needs a charting context.
  t = t
    // 探诊深度 heard as 聊斋带深度 / 聊周带深度 / 要注待深度.
    .replace(/(聊斋|聊周|要注待)(带|的)?深度/g, '探诊深度')
    // 牙龈缘的位置 heard as 牙龈炎的位置 (牙龈炎 alone is a real term, keep it).
    .replace(/牙龈炎(?=的位置|位置)/g, '牙龈缘')
    // 七 heard as 漆/切 only in tooth references: 左上漆颊侧, 左上切舌侧.
    .replace(/(右上|左上|右下|左下)(漆|切)/g, '$1七')
    .replace(/(漆|切)(?=颊侧|舌侧|腭侧)/g, '七')
    // 三一三 heard as English "Send 13" (digit context only; tolerate space for display path).
    .replace(/send\s*(?=\d)/gi, '三')
    // 一零一 heard as English "Yling I." in Bailian BOP sample.
    .replace(/^\s*yling\s*[i1l]([。.]?)\s*$/gi, '101$1')
    // KTW/SUP & BOP/PI/FURC samples: 七 heard as 期/气/起, 五 as 午/物/卧/骨,
    // 一 as 移, only in tooth references.
    .replace(/(右上|左上|右下|左下)(期|气|起)/g, '$1七')
    .replace(/(右上|左上|右下|左下)(午|物|卧|骨)/g, '$1五')
    .replace(/(右上|左上|右下|左下)移/g, '$1一')
    // 假设/角色 heard for 颊侧 only before site words.
    .replace(/(假设|角色)(?=中央|近中|远中)/g, '颊侧')
    // Keep display layer readable when ASR inserts a comma inside 舌，侧.
    .replace(/(舌|颊|腭)[，,]侧/g, '$1侧')
    // 颊侧远中/近中 compressed or swallowed: 颊远中 / 右上7远家 / 右上6近价.
    .replace(/颊(远中|近中|中央)/g, '颊侧$1')
    .replace(/远家/g, '颊侧远中')
    .replace(/近价/g, '颊侧近中')
    // 报一溢脓的位点 / 现在录Yong: stray 一 / English token for 溢脓.
    .replace(/(报|录)一溢脓/g, '$1溢脓')
    .replace(/yong/gi, '溢脓')
    // Bare English digit tokens from Paraformer: Wu. = 五, Yi. = 一.
    // Trailing punctuation tolerated for the display path.
    .replace(/^wu([。.]?)$/i, '五$1')
    .replace(/^yi([。.]?)$/i, '一$1');
  return t;
}

/** Parser normalization: corrections + punctuation stripped + sign words. */
export function normalizeVoiceText(raw: string): string {
  // SenseVoice ITN emits ASCII negatives (0-2-1); keep the sign before stripping punctuation.
  let t = (raw || '').replace(/[-−](\d)/g, '负$1');
  t = t.replace(/[\s，。,.、；;：:！!？?·…—\-~～]/g, '');
  t = applyVoiceCorrections(t);
  t = t.replace(/负号/g, '负').replace(/减/g, '负');
  return t;
}

/**
 * Display calibration for streaming ASR text: same homophone/contextual
 * corrections the parser applies, but punctuation, spacing and digits are
 * kept readable （左上午的额侧。 -> 左上五的腭侧。). Display only — hosts
 * still feed the raw transcript to the engine, which calibrates internally.
 */
export function normalizeVoiceTranscript(raw: string): string {
  return applyVoiceCorrections((raw || '').trim());
}

/**
 * Parser normalization preserving separators (whitespace/punctuation collapsed to
 * single spaces) so multi-digit Arabic numbers like "10 12 9" or "10,12,9" and
 * Chinese values like "三，十二，四" never fuse before tokenization.
 */
function normalizeVoiceKeepingSeparators(raw: string): string {
  let t = (raw || '')
    // Expand English ASR "Send 13" into separate digit tokens before applyVoiceCorrections.
    .replace(/send\s*(\d+)/gi, (_m, d: string) => `三 ${[...d].join(' ')}`)
    // Preserve ASCII negative signs with a leading space boundary.
    .replace(/[-−](\d)/g, ' 负$1');
  t = applyVoiceCorrections(t);
  t = t.replace(/负号/g, '负').replace(/减/g, '负');
  t = t.replace(/[\s，。,.、；;：:！!？?·…—\-~～]+/g, ' ').trim();
  // Re-attach 负 to an immediately following separated numeral (e.g. "负 12" / "负，十二").
  t = t.replace(/负\s+(?=[零〇一二两三四五六七八九十\d])/g, '负');
  return t;
}

/** Remaining sites on the current tooth in walking order (1..3). */
function computeRemainingSites(siteIndex?: number, direction?: VoiceDirection): number {
  if (siteIndex === undefined || siteIndex < 0 || siteIndex > 2) return 3;
  const order = direction === 'mesialToDistal' ? [0, 1, 2] : [2, 1, 0];
  const pos = order.indexOf(siteIndex);
  return pos >= 0 ? 3 - pos : 3;
}

/**
 * Cursor-aware partitioner for unseparated unsigned Arabic runs of length >= 3
 * in PD/GM dictation, where single values are in 0..19 (PD) or -19..19 (GM).
 */
function partitionArabicRunForDepth(
  digits: string,
  metric: 'PD' | 'GM',
  remainingSites: number,
): number[] {
  const target = Math.max(1, Math.min(3, Math.round(remainingSites)));
  const len = digits.length;
  if (len === target) return [...digits].map(Number);

  if (len > target && len <= 2 * target) {
    const partitions: number[][] = [];
    const backtrack = (pos: number, acc: number[]) => {
      if (pos === len) {
        if (acc.length === target) partitions.push([...acc]);
        return;
      }
      const leftDigits = len - pos;
      const leftSlots = target - acc.length;
      if (leftSlots <= 0 || leftDigits < leftSlots || leftDigits > 2 * leftSlots) return;
      // Left-to-right greedy ordering: explore 2-digit teen (10..19) first, then 1-digit (0..9).
      if (
        leftDigits >= 2 &&
        digits[pos] === '1' &&
        Number(digits.slice(pos, pos + 2)) <= PD_MAX
      ) {
        acc.push(Number(digits.slice(pos, pos + 2)));
        backtrack(pos + 2, acc);
        acc.pop();
      }
      acc.push(Number(digits[pos]));
      backtrack(pos + 1, acc);
      acc.pop();
    };
    backtrack(0, []);

    if (len % 3 !== 0 || target !== 3) {
      if (partitions.length === 1) return partitions[0];
      if (partitions.length > 1) {
        if (metric === 'PD') {
          let best = partitions[0];
          let bestZeros = best.filter((v) => v === 0).length;
          for (let i = 1; i < partitions.length; i++) {
            const z = partitions[i].filter((v) => v === 0).length;
            if (z < bestZeros) { best = partitions[i]; bestZeros = z; }
          }
          return best;
        }
        return partitions[0];
      }
      return [...digits].map(Number);
    }

    if (len === 6 && target === 3) {
      if (partitions.length === 1 && metric === 'PD' && partitions[0].includes(10)) {
        return partitions[0];
      }
      return [...digits].map(Number);
    }
  }

  return [...digits].map(Number);
}

/**
 * Extract spoken numbers while preserving separators:
 * 三二三->[3,2,3], 十十二九->[10,12,9], 10 12 9->[10,12,9],
 * 负十负十二负九->[-10,-12,-9], 负二->[-2], 一度->[1].
 */
export function extractVoiceNumbers(text: string, options?: ExtractVoiceNumbersOptions): number[] {
  let t = normalizeVoiceKeepingSeparators(text);
  // Repeat syntax: 三个二 -> 二 二 二, 三个十二 -> 十二 十二 十二, 2个-12 -> 负12 负12 (spaced so teens never fuse).
  t = t.replace(
    /([一二三四五六七八九\d])个\s*(负?(?:[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}(?!\d)))/g,
    (_m, n: string, v: string) => {
      const count = DIGITS[n] ?? Number(n);
      return count > 0 && count <= 9 ? ` ${Array(count).fill(v).join(' ')} ` : _m;
    },
  );
  const out: number[] = [];
  let rem = options?.remainingSites ?? 3;
  const isDepthMetric = options?.metric === 'PD' || options?.metric === 'GM';
  const chunkRe = /负\d+|\d+|(?:负(?=[零〇一二两三四五六七八九十])|[零〇一二两三四五六七八九十])+/g;

  for (const m of t.matchAll(chunkRe)) {
    const chunk = m[0];
    const emitted: number[] = [];

    if (/^负?\d+$/.test(chunk)) {
      const negative = chunk.startsWith('负');
      const digits = negative ? chunk.slice(1) : chunk;
      if (digits.length === 1) {
        const val = Number(digits);
        emitted.push(negative && val !== 0 ? -val : val);
      } else if (digits.length === 2) {
        if (digits[0] === '0') {
          emitted.push(0, Number(digits[1]));
        } else {
          const val = Number(digits);
          emitted.push(negative ? -val : val);
        }
      } else if (negative) {
        if (isDepthMetric && digits.length === 3 && rem === 2 && digits[0] === '1') {
          emitted.push(-Number(digits.slice(0, 2)), Number(digits[2]));
        } else {
          for (let idx = 0; idx < digits.length; idx++) {
            const val = Number(digits[idx]);
            emitted.push(idx === 0 && val !== 0 ? -val : val);
          }
        }
      } else if (isDepthMetric && options?.metric) {
        emitted.push(...partitionArabicRunForDepth(digits, options.metric as 'PD' | 'GM', rem));
      } else {
        for (const d of digits) emitted.push(Number(d));
      }
    } else {
      const compound = chunk.match(/^(负?)([二三四五六七八九])十([一二两三四五六七八九]?)$/);
      if (compound) {
        const sign = compound[1] ? -1 : 1;
        const val = DIGITS[compound[2]] * 10 + (compound[3] ? DIGITS[compound[3]] : 0);
        emitted.push(sign * val);
      } else {
        let sign = 1;
        for (let i = 0; i < chunk.length; i++) {
          const ch = chunk[i];
          if (ch === '负') {
            sign = -1;
            continue;
          }
          if (ch === '十') {
            const next = NONZERO_DIGITS[chunk[i + 1]];
            emitted.push(sign * (10 + (next ?? 0)));
            if (next !== undefined) i++;
            sign = 1;
            continue;
          }
          if (ch in DIGITS) {
            if (
              sign === -1 &&
              ch !== '零' &&
              ch !== '〇' &&
              ch !== '一' &&
              chunk[i + 1] === '十'
            ) {
              const next = NONZERO_DIGITS[chunk[i + 2]];
              emitted.push(-(DIGITS[ch] * 10 + (next ?? 0)));
              i += next !== undefined ? 2 : 1;
              sign = 1;
              continue;
            }
            const val = DIGITS[ch];
            emitted.push(sign < 0 && val !== 0 ? -val : val);
            sign = 1;
          }
        }
      }
    }

    if (emitted.length) {
      out.push(...emitted);
      rem = ((rem - emitted.length) % 3 + 3) % 3 || 3;
    }
  }
  return out;
}

/**
 * Normalize extracted values according to the effective clinical metric:
 * - PD / GM keep all two-digit (and illegal >= 20 / <= -20) values intact so
 *   valid 10..19 / -19..-10 commit and illegal values are rejected atomically.
 * - KTW keeps 0..15 intact (54 splits to 5, 4).
 * - BOP / PI / SUP / MOB / FURC and metric-less parses split multi-digit numbers.
 */
function normalizeValuesForMetric(values: number[], effectiveMetric?: VoiceMetric): number[] {
  return values.flatMap((v) => {
    if (Math.abs(v) <= 9) return [v];
    if (effectiveMetric === 'PD' || effectiveMetric === 'GM') return [v];
    if (effectiveMetric === 'KTW' && v >= 0 && v <= 15) return [v];
    const digits = String(Math.abs(v)).split('').map(Number);
    if (v < 0 && digits[0] !== 0) digits[0] = -digits[0];
    return digits;
  });
}

const QUADRANT: Record<string, number> = { 右上: 1, 左上: 2, 左下: 3, 右下: 4 };
export function parseToothRef(text: string): number | undefined {
  const t = normalizeVoiceText(text);
  const q = t.match(/(右上|左上|左下|右下)([一二三四五六七八1-8])/);
  if (q) return QUADRANT[q[1]] * 10 + (DIGITS[q[2]] ?? Number(q[2]));
  const fdi = t.match(/([一二三四])([一二三四五六七八])(?=缺|种|改|颊|舌|腭|号|录错|错了|应该是)/);
  if (fdi) return DIGITS[fdi[1]] * 10 + DIGITS[fdi[2]];
  return matchFdiDigitRef(t)?.fdi;
}

/**
 * FDI digit tooth ref (17 = 右上七), only in an explicit tooth context:
 * preceded by 修改/把/将, or followed by 号/侧/录错/错了/应该是/改成/缺失/种植/不对.
 * Bare dictation numbers (PD 17, sites 1、7) have no such context and are
 * never swallowed as a tooth. Returns the match span so callers can exclude
 * the tooth digits from the spoken values.
 */
export function matchFdiDigitRef(t: string): { fdi: number; index: number; end: number } | undefined {
  const m = t.match(/(?:修改|把|将)([1-4][1-8])(?=$|号|颊侧|舌侧|腭侧|录错|错了|应该是|改成|改为|缺失|种植|不对|的|深度|牙龈|松动|根分叉|菌斑|出血)/)
    ?? t.match(/(?:^|[^\d])([1-4][1-8])(?=号|颊侧|舌侧|腭侧|录错|错了|应该是|改成|改为|缺失|种植|不对)/);
  if (!m || m.index === undefined) return undefined;
  const index = m.index + m[0].indexOf(m[1]);
  return { fdi: Number(m[1]), index, end: index + 2 };
}

const METRIC_WORDS: Array<[RegExp, VoiceMetric]> = [
  [/角化龈宽度|角化龈|KTW/gi, 'KTW'], [/溢脓|SUP/gi, 'SUP'],
  [/探诊深度|袋深|牙周袋|深度/g, 'PD'], [/牙龈退缩|龈缘|退缩|牙龈/g, 'GM'],
  [/探诊出血|出血/g, 'BOP'], [/菌斑/g, 'PI'], [/松动/g, 'MOB'], [/根分叉/g, 'FURC'],
];
function parseMetric(t: string): VoiceMetric | undefined {
  let best: VoiceMetric | undefined; let bestIdx = -1;
  for (const [re, m] of METRIC_WORDS) {
    for (const hit of t.matchAll(re)) if ((hit.index ?? 0) >= bestIdx) { bestIdx = hit.index ?? 0; best = m; }
  }
  return best;
}
function parseSide(t: string): VoiceSide | undefined {
  // 现在到左上七的腭侧 -> side after 现在到; 从右上颊侧开始然后到舌侧 -> first.
  const nowIdx = t.lastIndexOf('现在到');
  const scope = nowIdx >= 0 ? t.slice(nowIdx) : t;
  const m = scope.match(/(颊侧|唇侧|舌侧|腭侧)/) ?? t.match(/(颊侧|唇侧|舌侧|腭侧)/);
  if (!m) return undefined;
  return m[1] === '颊侧' || m[1] === '唇侧' ? 'buccal' : 'lingual';
}

const CHITCHAT = /张大嘴|嘴巴张开|嘴巴长大|张大一点|长大一点|含口水|吐口水|别动|疼不疼|咬住|漱口/;

/** All tooth refs incl. quadrant digit lists: 右上78左上68缺失 -> [17,18,26,28]. */
export function parseAllToothRefs(t: string): number[] {
  const out: number[] = [];
  for (const m of t.matchAll(/(右上|左上|左下|右下)的?((?:[一二三四五六七八]|[1-8](?![0-9]*[一二三四五六七八]))+)/g)) {
    const quad = QUADRANT[m[1]];
    for (const ch of m[2]) out.push(quad * 10 + (DIGITS[ch] ?? Number(ch)));
  }
  return out;
}
const stripToothRefs = (t: string) => t.replace(/(右上|左上|左下|右下)[一二三四五六七八1-8]/g, '');
const stripToothRefsSpaced = (t: string) => t.replace(/(右上|左上|左下|右下)\s*[一二三四五六七八1-8]/g, ' ');

/**
 * Complex correction sentences (field feedback build.45):
 *   17录错了应该是455 / 把17改成455 / 17应该是455 / 17号颊侧455 /
 *   17颊侧改成455 / 修改17舌侧121 / 左上七录错了应该是455 /
 *   刚才录错了应该是455 / 录错了应该是455 (no subject -> last group).
 * Returns null when the utterance is not a correction sentence, so plain
 * sequential dictation is untouched. A correction announced without values
 * (17录错了 / 录错了 / 534不对) yields PENDING_CORRECTION instead of filling
 * the tooth digits / pre-correction group into the chart; the engine holds
 * it for the next final utterance (ASR may split 17录错了 | 应该是455).
 * Single-value Y against a named tooth writes the first site in walking
 * order (same slot a 3-value group starts at); single-value Y without a
 * tooth corrects the last written site (CORRECT_LAST).
 */
function parseCorrectionSentence(
  t: string, ts: string, side: VoiceSide | undefined, metric: VoiceMetric | undefined,
  effectiveMetric: VoiceMetric | undefined,
  pendingQuadrant?: number,
): VoiceIntent[] | null {
  const trigger = [...t.matchAll(/应该是|改成|改为/g)].pop();
  const triggerTs = [...ts.matchAll(/应该是|改成|改为/g)].pop();
  const announced = /录错|错了|不对$|要改|需要改|改一下/.test(t);
  const fdiRef = matchFdiDigitRef(t);
  // ASR split 左上的。| 五应该是4: bare tooth digit + pending quadrant.
  const leadDigit = trigger ? t.slice(0, trigger.index).match(/^([一二三四五六七八1-8])$/) : null;
  const fdi = parseToothRef(t)
    ?? (leadDigit && pendingQuadrant
      ? pendingQuadrant * 10 + (DIGITS[leadDigit[1]] ?? Number(leadDigit[1]))
      : undefined);
  const lastGroupRef = /刚才|上一个|最后一个|上一组|上一颗/.test(t);
  const modifyPrefix = /修改|把|将/.test(t.slice(0, (fdiRef?.index ?? 0) + 1));

  // Values spoken after the correction trigger, tooth digits excluded.
  const valuesAfterTrigger = triggerTs
    ? normalizeValuesForMetric(
        extractVoiceNumbers(stripToothRefsSpaced(ts.slice((triggerTs.index ?? 0) + triggerTs[0].length)), {
          metric: effectiveMetric,
          remainingSites: 3,
        }),
        effectiveMetric,
      )
    : [];

  if (trigger && valuesAfterTrigger.length) {
    if (fdi) return [{ type: 'CORRECT_TARGET', fdi, side, metric, values: valuesAfterTrigger }];
    if (valuesAfterTrigger.length >= 3 || lastGroupRef) {
      return valuesAfterTrigger.length === 1
        ? [{ type: 'CORRECT_LAST', value: valuesAfterTrigger[0] }]
        : [{ type: 'CORRECT_LAST_GROUP', side, metric, values: valuesAfterTrigger }];
    }
    return [{ type: 'CORRECT_LAST', value: valuesAfterTrigger[valuesAfterTrigger.length - 1] }];
  }

  // Targeted fill without a trigger word: 17号颊侧455 / 修改17舌侧121 / 17号颊侧10 12 9.
  if (fdiRef && (side || modifyPrefix || t[fdiRef.end] === '号')) {
    const fdiTsMatch = ts.match(new RegExp(String.raw`(?:修改|把|将)?\s*${fdiRef.fdi}\s*号?`));
    const rest = fdiTsMatch && fdiTsMatch.index !== undefined
      ? ts.slice(fdiTsMatch.index + fdiTsMatch[0].length)
      : t.slice(fdiRef.end).replace(/^号/, '');
    const values = normalizeValuesForMetric(
      extractVoiceNumbers(stripToothRefsSpaced(rest), { metric: effectiveMetric, remainingSites: 3 }),
      effectiveMetric,
    );
    if (values.length) return [{ type: 'CORRECT_TARGET', fdi: fdiRef.fdi, side, metric, values }];
    if (side || metric) return [{ type: 'SET_CONTEXT', fdi: fdiRef.fdi, side, metric }];
    return null;
  }

  // Announced correction, values not yet spoken -> pending, fill nothing.
  if (announced || (trigger && !valuesAfterTrigger.length)) {
    if (fdi) return [{ type: 'PENDING_CORRECTION', fdi, side, metric }];
    // 534不对: the pre-correction group has not committed yet, so the
    // corrected group fills at the cursor instead of replacing last writes.
    const before = extractVoiceNumbers(stripToothRefs(t.split(/录错了|录错|错了|不对|应该是|改成|改为/)[0]));
    if (before.length && !lastGroupRef) return [{ type: 'PENDING_CORRECTION', side, metric, fillAtCursor: true }];
    return [{ type: 'PENDING_CORRECTION', side, metric }];
  }
  return null;
}

/**
 * Exception-list dictation (SUP sample 2026-12-27, extended to BOP/PI by
 * user ruling same day): only positive sites are named, one after another —
 * 右上七颊侧远中 / 右上四颊侧远中和颊侧中央 / 左下五舌侧近中和远中. Tooth
 * may be omitted (沿用上一牙, fallbackFdi from the engine cursor), side may
 * be omitted on later sites of the same tooth （舌侧近中和远中）, jaw words
 * （下颌） are separators. A site spoken with 阴性 writes negative; default
 * is positive. Returns null when the text is not a site list (no 侧+位点
 * pattern, or spoken digit values present — that is sequential dictation),
 * so other parsing is untouched.
 */
export function parseSiteList(
  metric: 'BOP' | 'PI' | 'SUP', t: string, fallbackFdi?: number, pendingQuadrant?: number,
  defaultPolarity = true,
): VoiceIntent[] | null {
  if (!/(颊侧|唇侧|舌侧|腭侧)(远中|中央|近中)/.test(t)) return null;
  const trailingNeg = /(?:也是|都是)(?:0|零|阴性|没有)$/.test(t);
  if (extractVoiceNumbers(stripToothRefs(t)
    .replace(/^[一二三四五六七八1-8]的(?=颊侧|唇侧|舌侧|腭侧)/, '')
    .replace(/[1-4][1-8](?=颊侧|唇侧|舌侧|腭侧|号)/g, '')
    .replace(/(?:也是|都是)(?:0|零|阴性|没有)$/g, '')).length) return null;
  const intents: VoiceIntent[] = [];
  let fdi = fallbackFdi;
  // ASR split 右下。| 五的颊侧近中: leading bare digit + pending quadrant.
  const leadDigit = t.match(/^([一二三四五六七八1-8])的(?=颊侧|唇侧|舌侧|腭侧)/);
  if (leadDigit && pendingQuadrant) {
    fdi = pendingQuadrant * 10 + (DIGITS[leadDigit[1]] ?? Number(leadDigit[1]));
  }
  let side: VoiceSide | undefined;
  const tokenRe = /(右上|左上|右下|左下)([一二三四五六七八1-8])|([1-4][1-8])(?=颊侧|唇侧|舌侧|腭侧|号)|(颊侧|唇侧|舌侧|腭侧)?(远中|中央|近中)(阳性|阴性)?/g;
  for (const m of t.matchAll(tokenRe)) {
    if (m[1]) { fdi = QUADRANT[m[1]] * 10 + (DIGITS[m[2]] ?? Number(m[2])); continue; }
    if (m[3]) { fdi = Number(m[3]); continue; }
    if (m[4]) side = m[4] === '颊侧' || m[4] === '唇侧' ? 'buccal' : 'lingual';
    if (fdi === undefined || side === undefined) continue;
    const siteIndex = m[5] === '近中' ? 0 : m[5] === '中央' ? 1 : 2;
    const value = m[6] === '阴性' ? false : m[6] === '阳性' ? true : (trailingNeg ? false : defaultPolarity);
    intents.push({ type: 'SET_LIST_SITE', metric, fdi, side, siteIndex, value });
  }
  return intents.length ? intents : null;
}

// Digit values are 1-2 digits (0–19 valid, 20–99 passed to DSL for strict
// rejection) and never part of a longer run: 远中455 is an anchor plus
// sequential 4、5、5, not a list value of 45.
const VALUE_TOKEN = String.raw`负(?:[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}(?!\d))|[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}(?!\d)`;
const parseValueToken = (s: string): number => extractVoiceNumbers(s)[0] ?? 0;

/**
 * PD/GM exception list: named sites with values — 探诊深度右上六颊侧远中六、
 * 左下五舌侧近中五 / 右上六颊侧远中六中央四 (same tooth, side omitted on
 * later sites) / 颊侧远中六 (tooth omitted, 沿用上一牙） / 远中六 (tooth and
 * side omitted). GM negatives spoken 负一. Judgement rule: a site word
 * （远中/中央/近中） carrying a value makes it a list; pure digit runs stay
 * sequential, and anchor sentences （开始/现在到…） stay sequential even with
 * a site word （现在到左上七颊侧远中四五五 walks the route from distal).
 * Only reported sites are written; PD/GM never default-fill on finish.
 */
export function parseValuedSiteList(
  metric: 'PD' | 'GM', t: string, fallbackFdi?: number, fallbackSide?: VoiceSide,
): VoiceIntent[] | null {
  if (/开始|现在到/.test(t)) return null;
  if (!new RegExp(String.raw`(?:远中|中央|近中)(?:${VALUE_TOKEN})`).test(t)) return null;
  const intents: VoiceIntent[] = [];
  let fdi = fallbackFdi;
  let side: VoiceSide | undefined = fallbackSide;
  const tokenRe = new RegExp(
    String.raw`(右上|左上|右下|左下)([一二三四五六七八1-8])|([1-4][1-8])(?=颊侧|唇侧|舌侧|腭侧|号)|(颊侧|唇侧|舌侧|腭侧)?(远中|中央|近中)(${VALUE_TOKEN})`, 'g');
  for (const m of t.matchAll(tokenRe)) {
    if (m[1]) { fdi = QUADRANT[m[1]] * 10 + (DIGITS[m[2]] ?? Number(m[2])); continue; }
    if (m[3]) { fdi = Number(m[3]); continue; }
    if (m[4]) side = m[4] === '颊侧' || m[4] === '唇侧' ? 'buccal' : 'lingual';
    if (fdi === undefined || side === undefined) continue;
    const siteIndex = m[5] === '近中' ? 0 : m[5] === '中央' ? 1 : 2;
    intents.push({ type: 'SET_LIST_VALUE', metric, fdi, side, siteIndex, value: parseValueToken(m[6]) });
  }
  return intents.length ? intents : null;
}

/**
 * FURC exception list: named molars with degrees — 根分叉右上六二度、
 * 左上七一度 / 右上六颊侧二度舌侧一度. Unreported molars stay empty
 * (0 only on explicit 其他牙零度). Anchor sentences （从右上六开始二度…) and
 * bare degree runs stay sequential. Side defaults to the spoken side,
 * else the dictation side, else buccal.
 */
export function parseFurcList(t: string, fallbackSide?: VoiceSide): VoiceIntent[] | null {
  if (/开始|现在到/.test(t)) return null;
  const intents: VoiceIntent[] = [];
  let fdi: number | undefined;
  let side: VoiceSide | undefined = fallbackSide;
  let lingualSites: Array<0 | 1> | undefined;
  const tokenRe = /(右上|左上|右下|左下)([一二三四五六七八1-8])|([1-4][1-8])(?=颊侧|唇侧|舌侧|腭侧|号|松动|根分叉|[零一二三0-3]度)|(颊侧|唇侧|舌侧|腭侧)|(近远中|近中远中|近中|远中)|([零一二三0-3])度/g;
  for (const m of t.matchAll(tokenRe)) {
    if (m[1]) { fdi = QUADRANT[m[1]] * 10 + (DIGITS[m[2]] ?? Number(m[2])); lingualSites = undefined; continue; }
    if (m[3]) { fdi = Number(m[3]); lingualSites = undefined; continue; }
    if (m[4]) { side = m[4] === '颊侧' || m[4] === '唇侧' ? 'buccal' : 'lingual'; lingualSites = undefined; continue; }
    if (m[5]) {
      if (m[5] === '近远中' || m[5] === '近中远中') lingualSites = [0, 1];
      else if (m[5] === '远中') lingualSites = [1];
      else lingualSites = [0];
      continue;
    }
    if (m[6]) {
      if (fdi === undefined) continue;
      const val = DIGITS[m[6]] ?? Number(m[6]);
      const targetSide = side ?? 'buccal';
      if (targetSide === 'lingual' && isUpperMolar(fdi) && lingualSites) {
        for (const si of lingualSites) {
          intents.push({ type: 'SET_LIST_VALUE', metric: 'FURC', fdi, side: 'lingual', siteIndex: si, value: val });
        }
      } else {
        intents.push({
          type: 'SET_LIST_VALUE', metric: 'FURC', fdi, side: targetSide,
          siteIndex: targetSide === 'lingual' && isUpperMolar(fdi) && lingualSites?.[0] === 1 ? 1 : 0,
          value: val,
        });
      }
    }
  }
  return intents.length ? intents : null;
}

/**
 * KTW targeted list: named teeth with values — 角化龈宽度左上五四、右上七三.
 * Coexists with the sequential route; targeted entries do not move the
 * route cursor. Judgement: needs the 角化龈 word with at least one
 * tooth+value pair, or two or more pairs while KTW dictation is in
 * progress — a single bare pair （左上五四） mid-route stays anchor +
 * sequential value, and anchor sentences （从右上七开始/现在到左上一）
 * stay sequential. Values 0–15, 十二 is one tooth's 12.
 */
export function parseKtwList(t: string, metricWordSpoken: boolean): VoiceIntent[] | null {
  if (/开始|现在到/.test(t)) return null;
  const intents: VoiceIntent[] = [];
  const tokenRe = new RegExp(
    String.raw`(右上|左上|右下|左下)([一二三四五六七八1-8])的?(?:是)?(十[一二三四五六七八九]?|[零一二三四五六七八九]|\d{1,2})(?![一二三四五六七八九\d])`, 'g');
  for (const m of t.matchAll(tokenRe)) {
    const value = parseValueToken(m[3]);
    if (value < 0 || value > 15) continue;
    intents.push({
      type: 'SET_LIST_VALUE', metric: 'KTW',
      fdi: QUADRANT[m[1]] * 10 + (DIGITS[m[2]] ?? Number(m[2])),
      side: 'buccal', siteIndex: 1, value,
    });
  }
  if (!intents.length) return null;
  if (!metricWordSpoken && intents.length < 2) return null;
  return intents;
}

/** L1 deterministic parser: one utterance -> intents (no chart access).
 *  context carries the engine cursor metric/tooth so SUP site lists without
 *  the 溢脓 word still parse while SUP dictation is in progress. */
export function parseVoiceUtterance(
  raw: string,
  context?: {
    metric?: VoiceMetric; fdi?: number; side?: VoiceSide; quadrant?: number;
    siteIndex?: number; direction?: VoiceDirection;
    listMetric?: VoiceMetric; listFdi?: number; listSide?: VoiceSide;
    listSiteIndex?: number; listPolarity?: boolean;
    queryFdi?: number; querySide?: VoiceSide; queryMetric?: VoiceMetric;
    hasPendingToothList?: boolean;
    pendingPlanTail?: boolean;
    pendingRangeFill?: { teeth: number[]; side?: VoiceSide; metric?: VoiceMetric };
    pendingAllDefault?: { jaw?: 'upper' | 'lower'; side?: VoiceSide; metric?: VoiceMetric };
    collectingListTeeth?: boolean;
    pendingListTeeth?: number[];
    pendingDegreeTeeth?: number[];
  },
): VoiceIntent[] {
  const t = normalizeVoiceText(raw);
  if (!t) return [];
  const ts = normalizeVoiceKeepingSeparators(raw);
  const intents: VoiceIntent[] = [];
  if (t.includes('小周')) intents.push({ type: 'WAKE' });
  if (/结束录入|结束$|休息吧/.test(t) && !/没结束/.test(t)) { intents.push({ type: 'END_SESSION' }); return intents; }
  if (/暂停|稍等/.test(t)) { intents.push({ type: 'PAUSE' }); return intents; }
  if (/继续/.test(t)) intents.push({ type: 'RESUME' });
  if (/撤销|撤回|不对重来/.test(t)) { intents.push({ type: 'UNDO' }); return intents; }
  if (/重做|恢复刚才/.test(t)) { intents.push({ type: 'REDO' }); return intents; }
  // P6A: explicit destructive clear commands (always gated by high-risk double confirmation).
  if (/(?:清空全口|全部清空|清零全口)/.test(t)) {
    return [...intents, { type: 'CLEAR_ALL' }];
  }
  if (/清空/.test(t)) {
    const clearDigit = t.match(/清空(?:把|将)?([1-4][1-8])(?:号)?/);
    const clearFdi = clearDigit ? Number(clearDigit[1]) : parseToothRef(t);
    if (clearFdi) return [...intents, { type: 'CLEAR_TOOTH', fdi: clearFdi }];
    if (/这(?:一)?颗|当前牙|此牙|这个牙/.test(t)) {
      return [...intents, { type: 'CLEAR_TOOTH', fdi: context?.fdi }];
    }
  }
  if (CHITCHAT.test(t) && extractVoiceNumbers(t).length === 0) return [{ type: 'IGNORE', reason: 'chitchat' }];
  if (/报一就是阳性|一就是阳性零就是阴性/.test(t)) return [{ type: 'IGNORE', reason: 'chitchat' }];
  // Echo / confirmation phrase (e.g. 刚刚报的78是左上漆的颊侧): never overwrite.
  if (/^(?:刚刚|刚才)报的.*是/.test(t) && !/不对|错了|录错|改成|改为/.test(t)) {
    return [{ type: 'IGNORE', reason: 'chitchat' }];
  }
  // Cross-utterance plan tail: 右上颊侧开始，然后到 | 舌侧 -> ignore isolated side word.
  if (context?.pendingPlanTail && /^(?:到)?(?:颊侧|唇侧|舌侧|腭侧)$/.test(t)) {
    return [{ type: 'IGNORE', reason: 'chitchat' }];
  }

  const metric = parseMetric(t);
  const side = parseSide(t);
  const fdi = parseToothRef(t);
  const jaw: 'upper' | 'lower' | undefined = /下颌/.test(t) ? 'lower'
    : /上颌/.test(t) ? 'upper' : undefined;
  const direction: VoiceDirection | undefined = /远中往近中|远中到近中|从远中|远中往/.test(t)
    ? 'distalToMesial' : /近中往远中|近中到远中|从近中|近中往/.test(t) ? 'mesialToDistal' : undefined;

  // Pending range fill continuation: 右上一到右上五腭侧出血都是 | 101.
  if (context?.pendingRangeFill) {
    const cleanVal = ts.replace(/阳性/g, '一').replace(/阴性/g, '零').replace(/都是|是/g, ' ');
    const rangeMetric = context.pendingRangeFill.metric ?? context.metric;
    const vals = normalizeValuesForMetric(
      extractVoiceNumbers(cleanVal, { metric: rangeMetric, remainingSites: 3 }),
      rangeMetric,
    );
    if (vals.length && !fdi && !metric && !side) {
      return [...intents, {
        type: 'FILL_RANGE',
        teeth: context.pendingRangeFill.teeth,
        side: context.pendingRangeFill.side,
        metric: context.pendingRangeFill.metric,
        values: vals,
      }];
    }
  }

  // Pending all-default continuation: 上颌牙腭侧所有的 | 你这个都是零原因的位置都是0.
  if (context?.pendingAllDefault && !fdi && !side) {
    const contDef = t.match(/都是(阳性|阴性|负?[零一二三四五六七八九\d])/);
    if (contDef) {
      const v = contDef[1] === '阳性' ? 1 : contDef[1] === '阴性' ? 0 : extractVoiceNumbers(contDef[1])[0] ?? 0;
      return [...intents, {
        type: 'FILL_DEFAULT',
        value: v,
        jaw: context.pendingAllDefault.jaw,
      }];
    }
  }

  // Query (possibly two metrics, and may span utterances: 左下6 | 舌侧牙周袋深度 | 和牙龈退缩分别是多少？).
  if (/多少|几度|读一下/.test(t)) {
    const qFdi = fdi ?? context?.queryFdi;
    const metrics: VoiceMetric[] = [];
    if (/深度|袋深|牙周袋/.test(t)) metrics.push('PD');
    if (/退缩|龈缘/.test(t)) metrics.push('GM');
    if (/出血/.test(t)) metrics.push('BOP');
    if (/菌斑/.test(t)) metrics.push('PI');
    if (/松动/.test(t)) metrics.push('MOB');
    if (/根分叉/.test(t)) metrics.push('FURC');
    if (/角化龈/.test(t)) metrics.push('KTW');
    if (/溢脓/.test(t)) metrics.push('SUP');
    if (/^(?:和|以及|还有|跟)/.test(t) && context?.queryMetric && !metrics.includes(context.queryMetric)) {
      metrics.unshift(context.queryMetric);
    }
    if (!metrics.length && context?.queryMetric) metrics.push(context.queryMetric);
    if (qFdi && metrics.length) {
      const qSide = side ?? context?.querySide;
      for (const m of metrics) intents.push({ type: 'QUERY', fdi: qFdi, side: qSide, metric: m });
      return intents;
    }
  }

  // Missing / implant declaration, incl. digit lists, cross-utterance leading
  // digit after a pending quadrant (5、左下五右下5种植体), and reversed order:
  // 右上78左上68缺失 / 右上6左上五种植体 / 缺失牙是右上八 / 右上八没有了
  const markType: ToothType | undefined = /缺牙|缺失|没牙|没有了|拔了/.test(t) ? 'missing'
    : /种植体|种植牙/.test(t) ? 'implant' : undefined;
  if (markType) {
    const refs = parseAllToothRefs(t);
    const leadDigit = t.match(/^([一二三四五六七八1-8])(?![一二三四五六七八\d])/);
    if (leadDigit && context?.quadrant) {
      const leadFdi = context.quadrant * 10 + (DIGITS[leadDigit[1]] ?? Number(leadDigit[1]));
      if (!refs.includes(leadFdi)) refs.unshift(leadFdi);
    }
    const fdiRef = matchFdiDigitRef(t);
    if (fdiRef && !refs.includes(fdiRef.fdi)) refs.push(fdiRef.fdi);
    if (refs.length) {
      for (const r of refs) intents.push({ type: 'MARK_TOOTH_TYPE', fdi: r, toothType: markType });
      return intents;
    }
  }

  // Reverse exception-list polarity declaration: 我只报没有菌斑的地方吧.
  if (/(?:只报|报)(?:没有|无|阴性).*?(?:菌斑|出血|溢脓)|(?:菌斑|出血|溢脓).*?只报(?:没有|无|阴性)/.test(t)) {
    const pm = metric === 'BOP' || metric === 'PI' || metric === 'SUP' ? metric
      : (context?.metric === 'BOP' || context?.metric === 'PI' || context?.metric === 'SUP' ? context.metric : undefined);
    if (pm) return [...intents, { type: 'SET_LIST_POLARITY', metric: pm, polarity: false }];
  }

  // Reverse exception-list pure tooth continuation (e.g. 右上三右上二右上一 /
  // 左上一 / 左上2 after 右上4颊侧中央 in 我只报没有菌斑的地方). Kept strictly
  // to listPolarity === false so positive SUP splits like 右上四 | 颊远中和颊侧中央
  // wait for their site names instead of writing a wrong inherited site.
  if (context?.listMetric && (context.listMetric === 'BOP' || context.listMetric === 'PI' || context.listMetric === 'SUP')
    && context.listPolarity === false
    && context.listSide !== undefined && context.listSiteIndex !== undefined
    && !metric && !side
    && /^((?:右上|左上|左下|右下)[一二三四五六七八1-8])+$/.test(t)) {
    const teeth = parseAllToothRefs(t);
    if (teeth.length) {
      return [...intents, {
        type: 'SET_LIST_TEETH', metric: context.listMetric, teeth,
        side: context.listSide, siteIndex: context.listSiteIndex, value: false,
      }];
    }
  }

  // Cross-utterance pure tooth list before 缺失/种植体 (outside KTW & active exception lists):
  // 右上七八左上68 | 右下678 | 左下六八缺失 / 右上六左上 | 5、左下五右下5种植体.
  if (context?.metric !== 'KTW' && !context?.listMetric && !metric && !side && !direction
    && !/开始|现在到|改|错|不对|都是|其他|其余|阳性|阴性|度|只有|只报|没有|无/.test(t)) {
    const listMatch = t.match(/^((?:(?:右上|左上|左下|右下)(?:[一二三四五六七八1-8]{1,4}))+)((?:右上|左上|左下|右下)的?)?$/);
    if (listMatch) {
      const groups = [...listMatch[1].matchAll(/(右上|左上|左下|右下)([一二三四五六七八1-8]{1,4})/g)];
      const allUnique = groups.every((g) => {
        const digits = [...g[2]].map((ch) => DIGITS[ch] ?? Number(ch));
        return new Set(digits).size === digits.length;
      });
      const trailingQuad = listMatch[2] ? QUADRANT[listMatch[2].slice(0, 2)] : undefined;
      const quadCount = groups.length + (trailingQuad ? 1 : 0);
      if (allUnique && (quadCount >= 2 || (context?.hasPendingToothList && groups.length === 1))) {
        const teeth: number[] = [];
        for (const g of groups) {
          const q = QUADRANT[g[1]];
          for (const ch of g[2]) teeth.push(q * 10 + (DIGITS[ch] ?? Number(ch)));
        }
        return [...intents, { type: 'PENDING_TOOTH_LIST', teeth, trailingQuadrant: trailingQuad }];
      }
    }
  }

  // Cross-utterance exception list confirmation: 都是没有 / 都是零 after reverse list.
  if (context?.listMetric && (context.listMetric === 'BOP' || context.listMetric === 'PI' || context.listMetric === 'SUP')
    && context.listPolarity === false
    && /^(?:这些|以上|刚才)?(?:都|全|也)(?:是)?(?:没有|无|零|0|阴性)$/.test(t)) {
    return [{ type: 'IGNORE', reason: 'chitchat' }];
  }

  // Cross-utterance 只有<象限>的 | 5 | 右上6 | 菌斑阳性？
  if (context?.collectingListTeeth) {
    const listM = metric === 'BOP' || metric === 'PI' || metric === 'SUP' ? metric
      : (context.metric === 'BOP' || context.metric === 'PI' || context.metric === 'SUP' ? context.metric : undefined);
    if (listM) {
      const bareDigit = t.match(/^([一二三四五六七八1-8])$/);
      if (bareDigit && context.quadrant) {
        return [...intents, {
          type: 'PENDING_LIST_TEETH',
          teeth: [context.quadrant * 10 + (DIGITS[bareDigit[1]] ?? Number(bareDigit[1]))],
        }];
      }
      const singleToothOnly = t.match(/^(右上|左上|左下|右下)([一二三四五六七八1-8])$/);
      if (singleToothOnly) {
        return [...intents, {
          type: 'PENDING_LIST_TEETH',
          teeth: [QUADRANT[singleToothOnly[1]] * 10 + (DIGITS[singleToothOnly[2]] ?? Number(singleToothOnly[2]))],
        }];
      }
      if (/阳性|阴性/.test(t) && !fdi && context.pendingListTeeth?.length) {
        return [...intents, {
          type: 'SET_LIST_TEETH',
          metric: listM,
          teeth: context.pendingListTeeth,
          side: side ?? context.side,
          siteIndex: context.side === 'lingual' ? 0 : (context.listSiteIndex ?? 1),
          value: !/阴性/.test(t),
        }];
      }
    }
  }

  // Cross-utterance head: 上颌舌侧只有左上的 -> set context + hold quadrant + collect teeth.
  const onlyQuadHead = t.match(/只有.*?(右上|左上|右下|左下)的?$/);
  if (onlyQuadHead && !fdi) {
    const q = QUADRANT[onlyQuadHead[1]];
    return [...intents, {
      type: 'SET_CONTEXT', metric, side, jaw, quadrant: q, holdListTeeth: true,
    }];
  }

  // Cross-utterance all-default head: 上颌牙腭侧所有的 -> hold jaw/side/metric for next final.
  if (/(?:所有|全部|其余|其他)的$/.test(t) && !fdi && extractVoiceNumbers(t).length === 0) {
    if (metric || side || jaw) {
      intents.push({ type: 'SET_CONTEXT', metric, side, jaw });
    }
    intents.push({ type: 'PENDING_ALL_DEFAULT', jaw: jaw ?? undefined, side, metric });
    return intents;
  }

  // ASR split quadrant head: 左上的。| 五应该是4 / 也是从右上的。| 七开始.
  // Quadrant alone is held by the engine for exactly the next final.
  const quadOnly = t.match(/(右上|左上|右下|左下)的?$/);
  if (quadOnly && !fdi && !metric && extractVoiceNumbers(t).length === 0) {
    return [...intents, { type: 'SET_CONTEXT', quadrant: QUADRANT[quadOnly[1]] }];
  }
  const digitStart = t.match(/^([一二三四五六七八1-8])开始$/);
  if (digitStart && context?.quadrant) {
    return [...intents, {
      type: 'SET_CONTEXT',
      fdi: context.quadrant * 10 + (DIGITS[digitStart[1]] ?? Number(digitStart[1])),
      quadrant: context.quadrant,
    }];
  }

  // Range uniform fill: 右上一到右上五腭侧出血都是101 / 右上一到右上五腭侧出血都是 | 101.
  const uniformRange = ts.match(/(右上|左上|左下|右下)\s*([一二三四五六七八1-8])\s*到\s*(?:右上|左上|左下|右下)?\s*([一二三四五六七八1-8]).*?都是(.*)$/);
  if (uniformRange) {
    const q = QUADRANT[uniformRange[1]];
    const a = DIGITS[uniformRange[2]] ?? Number(uniformRange[2]);
    const b = DIGITS[uniformRange[3]] ?? Number(uniformRange[3]);
    const teeth: number[] = [];
    const step = a <= b ? 1 : -1;
    for (let d = a; step > 0 ? d <= b : d >= b; d += step) teeth.push(q * 10 + d);
    const tail = uniformRange[4].replace(/阳性/g, '一').replace(/阴性/g, '零');
    const rangeMetric = metric ?? context?.metric;
    const vals = normalizeValuesForMetric(
      extractVoiceNumbers(tail, { metric: rangeMetric, remainingSites: 3 }),
      rangeMetric,
    );
    if (vals.length) {
      return [...intents, { type: 'FILL_RANGE', teeth, side, metric, values: vals }];
    }
    return [...intents, { type: 'PENDING_RANGE_FILL', teeth, side, metric }];
  }

  // Explicit list default, the ONLY way unreported exception-list
  // sites/teeth fill negative/0 (user ruling 2026-12-27, overturning the
  // earlier finish-fill): 其他位点阴性 / 其他位置阴性 / 其他牙阴性 /
  // 其余位点都是阴性 / 其他都阴性 / 剩下的都阴性 / 其他牙都是零度 /
  // 其他都是0. With a metric word it applies to that metric
  // （其他位点探诊出血阴性）; without one, to the list metric currently
  // being dictated. No list context (and no list entries in the same
  // breath) -> no trigger. PD/GM/KTW have no negative concept: the
  // sentence never fills them. Bare 其他都是零/0 with no list in progress
  // keeps its legacy sequential meaning (fill remaining route teeth).
  const explicitFill = t.match(
    /(?:其他|其余|余下|剩下|剩余)(?:的)?(位点|位置|部位|牙齿|牙)?(?:的)?(?:探诊出血|出血|菌斑|溢脓|松动度|松动|根分叉|BOP|PI|SUP)?(?:都)?(?:是|为)?(阴性|零度|零|0)(?![一二三四五六七八九\d度])/);
  if (explicitFill && explicitFill.index !== undefined) {
    const fillable: VoiceMetric[] = ['BOP', 'PI', 'SUP', 'MOB', 'FURC'];
    const legacyBare = !explicitFill[1] && (explicitFill[2] === '零' || explicitFill[2] === '0');
    const remainder = (t.slice(0, explicitFill.index)
      + t.slice(explicitFill.index + explicitFill[0].length)).replace(/^[，,、]+|[，,、]+$/g, '');
    if (metric && !fillable.includes(metric)) {
      const rest = remainder ? parseVoiceUtterance(remainder, context) : [];
      return rest.length ? [...intents, ...rest] : [{ type: 'IGNORE', reason: 'chitchat' }];
    }
    const target = metric
      ?? (context?.listMetric && fillable.includes(context.listMetric)
        && context.metric === context.listMetric ? context.listMetric : undefined);
    if (target) {
      const rest = remainder ? parseVoiceUtterance(remainder, context) : [];
      const restHasList = rest.some((i) => i.type === 'SET_LIST_SITE' || i.type === 'SET_MOB_TOOTH'
        || (i.type === 'SET_LIST_VALUE' && i.metric === 'FURC'));
      const hasListContext = context?.listMetric !== undefined
        && fillable.includes(context.listMetric);
      if (hasListContext || restHasList) {
        return [...intents, ...rest, { type: 'FILL_LIST_DEFAULT', metric: target }];
      }
    }
    if (!legacyBare) return [{ type: 'IGNORE', reason: 'chitchat' }];
    // legacyBare with no list in progress: fall through to FILL_DEFAULT.
  }

  const effectiveMetric = metric ?? context?.metric;

  // Complex correction sentences / announced corrections (17录错了应该是455…).
  const correction = parseCorrectionSentence(t, ts, side, metric, effectiveMetric, context?.quadrant);
  if (correction) return [...intents, ...correction];

  // Exception-list finish spoken alone: 报完了 / 录完了 / 记完了 / 就这些 / 没了.
  // Fills nothing (explicit 其他位点阴性 is the only default trigger);
  // list context is kept so a following explicit sentence still applies.
  const finishSpoken = /报完|录完|记完了$|就这些|以上就是|没了$/.test(t);
  if (finishSpoken
    && !/(?:开始|现在|其他|其余|剩下)/.test(t)
    && !/(颊侧|唇侧|舌侧|腭侧)(远中|中央|近中)/.test(t)
    && extractVoiceNumbers(stripToothRefs(t)).length === 0
    && (!metric || /(?:记完了|录完了|报完了)$/.test(t))) {
    return [{ type: 'IGNORE', reason: 'chitchat' }];
  }

  // BOP/PI/SUP exception list: named positive sites only. Triggered by the
  // metric word itself, or by site-list shape while that metric's dictation
  // is in progress (engine cursor metric), so PD anchors like 现在到左上七颊侧
  // never write list sites. A finish phrase in the same breath fills nothing.
  const listMetric = metric === 'BOP' || metric === 'PI' || metric === 'SUP' ? metric
    : context?.metric === 'BOP' || context?.metric === 'PI' || context?.metric === 'SUP'
      ? context.metric : undefined;
  if (listMetric) {
    const defaultPol = context?.listMetric === listMetric && context?.listPolarity !== undefined
      ? context.listPolarity : true;
    const siteList = parseSiteList(listMetric, t, context?.fdi, context?.quadrant, defaultPol);
    if (siteList) return [...intents, ...siteList];
  }

  // PD/GM valued exception list: named sites with values. Explicit metric
  // word wins; otherwise only while PD/GM dictation is in progress, so a
  // BOP/PI/SUP list sentence carrying a stray digit is never rerouted here.
  // No finish fill: unreported PD/GM sites stay empty.
  const valuedMetric = metric === 'PD' || metric === 'GM' ? metric
    : context?.metric === 'PD' || context?.metric === 'GM' ? context.metric : undefined;
  if (valuedMetric && metric !== 'BOP' && metric !== 'PI' && metric !== 'SUP'
    && metric !== 'MOB' && metric !== 'FURC' && metric !== 'KTW') {
    const valued = parseValuedSiteList(
      valuedMetric, t, context?.listFdi ?? context?.fdi, context?.listSide ?? context?.side);
    if (valued) return [...intents, ...valued];
  }

  // FURC exception list: named molars with degrees; unreported fill 0 only
  // on explicit 其他牙零度.
  if (metric === 'FURC' || (context?.metric === 'FURC' && !metric)) {
    const furc = parseFurcList(t, context?.listSide ?? context?.side);
    if (furc) {
      if (/^(?:和|以及|还有|跟)/.test(t) && context?.pendingDegreeTeeth?.length) {
        const firstVal = (furc[0] as Extract<VoiceIntent, { type: 'SET_LIST_VALUE' }>).value;
        const firstSide = (furc[0] as Extract<VoiceIntent, { type: 'SET_LIST_VALUE' }>).side;
        const extra: VoiceIntent[] = context.pendingDegreeTeeth.map((pf) => ({
          type: 'SET_LIST_VALUE', metric: 'FURC', fdi: pf, side: firstSide, siteIndex: 0, value: firstVal,
        }));
        return [...intents, ...extra, ...furc];
      }
      return [...intents, ...furc];
    }
  }

  // KTW targeted list, coexisting with the sequential route.
  if (metric === 'KTW' || (context?.metric === 'KTW' && !metric)) {
    const ktw = parseKtwList(t, metric === 'KTW');
    if (ktw) return [...intents, ...ktw];
  }

  // MOB exception list: named teeth with degrees — 右上六二度、左下五一 度 /
  // 左下四二度松动. Triggered by the 松动 word or MOB dictation in progress;
  // bare degree sequences without tooth refs stay sequential dictation.
  if (metric === 'MOB' || context?.metric === 'MOB') {
    const mobList: VoiceIntent[] = [];
    for (const m of t.matchAll(/(右上|左上|左下|右下)([一二三四五六七八1-8])(?:松动)?([零一二三0-3])度/g)) {
      mobList.push({
        type: 'SET_MOB_TOOTH',
        fdi: QUADRANT[m[1]] * 10 + (DIGITS[m[2]] ?? Number(m[2])),
        value: DIGITS[m[3]] ?? Number(m[3]),
      });
    }
    if (!mobList.length) {
      for (const m of t.matchAll(/(?:^|[^\d])([1-4][1-8])(?:号)?(?:松动)?([零一二三0-3])度/g)) {
        mobList.push({ type: 'SET_MOB_TOOTH', fdi: Number(m[1]), value: DIGITS[m[2]] ?? Number(m[2]) });
      }
    }
    if (mobList.length) {
      if (/^(?:和|以及|还有|跟)/.test(t) && context?.pendingDegreeTeeth?.length) {
        const firstVal = (mobList[0] as Extract<VoiceIntent, { type: 'SET_MOB_TOOTH' }>).value;
        const extra: VoiceIntent[] = context.pendingDegreeTeeth.map((pf) => ({
          type: 'SET_MOB_TOOTH', fdi: pf, value: firstVal,
        }));
        return [...intents, ...extra, ...mobList];
      }
      return [...intents, ...mobList];
    }
  }

  // In-utterance self-correction: 534哦不对不对536 -> keep only the corrected group.
  const corrSplit = ts.split(/不对不对|不对是|不对/);
  if (corrSplit.length > 1 && !fdi) {
    const remSites = (metric || side || fdi || direction)
      ? 3
      : computeRemainingSites(context?.siteIndex, context?.direction);
    const after = normalizeValuesForMetric(
      extractVoiceNumbers(stripToothRefsSpaced(corrSplit[corrSplit.length - 1]), {
        metric: effectiveMetric,
        remainingSites: remSites,
      }),
      effectiveMetric,
    );
    const before = extractVoiceNumbers(stripToothRefsSpaced(corrSplit[0]), {
      metric: effectiveMetric,
      remainingSites: remSites,
    });
    if (after.length && before.length) {
      // Corrected group replaces the just-dictated group of the same length:
      // fill corrected values only (cursor has not advanced past them yet).
      intents.push({ type: 'FILL_SEQUENCE', values: after });
      return intents;
    }
    if (after.length === 1) { intents.push({ type: 'CORRECT_LAST', value: after[0] }); return intents; }
  }

  const afterChangeTs = ts.split(/改成|改为/)[1];
  const cursorRemainingSites = (metric || side || fdi || direction)
    ? 3
    : computeRemainingSites(context?.siteIndex, context?.direction);
  const numbers = normalizeValuesForMetric(
    extractVoiceNumbers(stripToothRefsSpaced(afterChangeTs ?? ts)
      .replace(/有一个|有一颗|一个牙/g, ' ')
      .replace(/(?:其他|其余|余下|剩下|剩余)(?:的)?(?:位点|位置|部位|牙齿|牙)?(?:都)?(?:是|为)?\s*(阳性|阴性|负?(?:[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}))度?/, ' '), {
      metric: effectiveMetric,
      remainingSites: cursorRemainingSites,
    }),
    effectiveMetric,
  );

  // Targeted correction: 左下五舌侧牙龈退缩改成121 / 修改左下五舌侧121
  if (fdi && /(改|不对|错了|错误)/.test(t) && numbers.length && !(/继续/.test(t) && !/改成|改为/.test(t))) {
    intents.push({ type: 'CORRECT_TARGET', fdi, side, metric, values: numbers });
    return intents;
  }
  // Correction without tooth ref: 改成121 (last group) / 最后一个改五 / 不对是四
  if (/(改成|改为|最后一个改|不对是)/.test(t) && numbers.length && !fdi) {
    if (numbers.length >= 3) intents.push({ type: 'CORRECT_LAST_GROUP', side, metric, values: numbers });
    else intents.push({ type: 'CORRECT_LAST', value: numbers[numbers.length - 1] });
    return intents;
  }

  // PI exception list: 右上五颊侧中央…都是没有都是0 / 只有左上五右上六菌斑阳性
  const allRefs = parseAllToothRefs(t);
  if ((metric === 'PI' || /没有|只有/.test(t)) && allRefs.length >= 2 && /都是没有|都是0|也是0|只有/.test(t)) {
    const positiveOnly = /只有/.test(t) && /阳性/.test(t);
    intents.push({ type: 'SET_CONTEXT', metric: 'PI', side: side ?? 'buccal' });
    intents.push({ type: 'FILL_DEFAULT', value: positiveOnly ? 0 : 1, exceptTeeth: allRefs });
    for (const r of allRefs) {
      intents.push({ type: 'CORRECT_TARGET', fdi: r, side: side ?? 'buccal', metric: 'PI', values: [positiveOnly ? 1 : 0] });
    }
    return intents;
  }
  // All-zero default after dictation: …左上7553现在到腭侧所有的都是零
  const allDef = ts.match(/(?:所有|全部)(?:的)?(?:这个)?(?:都)?\s*是\s*(阳性|阴性|负?(?:[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}))/);
  if (allDef) {
    const before = normalizeValuesForMetric(
      extractVoiceNumbers(stripToothRefsSpaced(ts.slice(0, allDef.index)), {
        metric: context?.metric,
        remainingSites: computeRemainingSites(context?.siteIndex, context?.direction),
      }),
      context?.metric,
    );
    if (before.length) intents.push({ type: 'FILL_SEQUENCE', values: before });
    if (side || metric) intents.push({ type: 'SET_CONTEXT', metric, side, jaw });
    const v = allDef[1] === '阳性' ? 1 : allDef[1] === '阴性' ? 0 : extractVoiceNumbers(allDef[1])[0] ?? 0;
    intents.push({ type: 'FILL_DEFAULT', value: v, jaw });
    return intents;
  }

  // Exception default, possibly with a specific exception in the same breath:
  // 左下4二度松动其他牙都是零度 / 上颌其余都是一度 / 其他都是零
  const def = ts.match(/(?:其他|其余|余下|剩下|剩余)(?:的)?(?:位点|位置|部位|牙齿|牙)?(?:都)?(?:是|为)?\s*(阳性|阴性|负?(?:[二三四五六七八九]?十[一二两三四五六七八九]?|[零〇一二两三四五六七八九]|\d{1,2}))/);
  if (def) {
    const v = def[1] === '阳性' ? 1 : def[1] === '阴性' ? 0 : extractVoiceNumbers(def[1])[0] ?? 0;
    if (metric || side || direction) {
      const quad = [...t.matchAll(/(右上|左上|左下|右下)/g)].pop();
      intents.push({ type: 'SET_CONTEXT', metric, side, quadrant: quad ? QUADRANT[quad[1]] : undefined, direction, jaw });
    }
    const except: number[] = [];
    if (fdi && numbers.length && /度|松动|根分叉/.test(t)) {
      intents.push({ type: 'CORRECT_TARGET', fdi, side, metric, values: numbers });
      except.push(fdi);
    } else if (numbers.length) {
      intents.push({ type: 'FILL_SEQUENCE', values: normalizeValuesForMetric(numbers, effectiveMetric) });
    }
    intents.push({ type: 'FILL_DEFAULT', value: v, exceptTeeth: except.length ? except : undefined, jaw });
    return intents;
  }

  // Range context: 左下1到7舌侧从7远中往1记录 -> start 37 lingual distal->mesial.
  const range = t.match(/(右上|左上|左下|右下)([一二三四五六七八1-8])到([一二三四五六七八1-8])/);
  let contextFdi = fdi;
  if (range) {
    const a = DIGITS[range[2]] ?? Number(range[2]);
    const b = DIGITS[range[3]] ?? Number(range[3]);
    const startDigit = direction === 'mesialToDistal' ? Math.min(a, b) : Math.max(a, b);
    contextFdi = QUADRANT[range[1]] * 10 + startDigit;
  } else if (/开始/.test(t)) {
    // Self-corrected anchor: 右上七要右上六开始 -> use the last tooth ref.
    const toothMatches = [...t.matchAll(/(右上|左上|左下|右下)([一二三四五六七八1-8])/g)];
    if (toothMatches.length >= 2) {
      const last = toothMatches[toothMatches.length - 1];
      contextFdi = QUADRANT[last[1]] * 10 + (DIGITS[last[2]] ?? Number(last[2]));
    }
  }

  // Numbers spoken before a context anchor belong to the previous tooth:
  // 101现在开始抱右上一额侧 -> fill 101, then switch context to 11 lingual.
  const anchorWord = ts.match(/现在开始|现在到|开始报|现在准备报/);
  const lastQuad = [...t.matchAll(/(右上|左上|左下|右下)/g)].pop();
  const planTail = /(?:然后|再|接着)到$/.test(t);
  if (anchorWord && anchorWord.index !== undefined && anchorWord.index > 0 && (metric || side || contextFdi || direction || jaw)) {
    const beforeAnchor = normalizeValuesForMetric(
      extractVoiceNumbers(stripToothRefsSpaced(ts.slice(0, anchorWord.index)), {
        metric: context?.metric,
        remainingSites: computeRemainingSites(context?.siteIndex, context?.direction),
      }),
      context?.metric,
    );
    const afterAnchor = extractVoiceNumbers(stripToothRefsSpaced(ts.slice(anchorWord.index + anchorWord[0].length)));
    if (beforeAnchor.length && !afterAnchor.length) {
      intents.push({ type: 'FILL_SEQUENCE', values: beforeAnchor });
      intents.push({
        type: 'SET_CONTEXT', metric, side, fdi: contextFdi,
        quadrant: lastQuad ? QUADRANT[lastQuad[1]] : undefined, direction, jaw,
        ...(planTail ? { planTail: true } : {}),
      });
      return intents;
    }
  }

  // Numbers spoken before a metric switch belong to the previous metric:
  // 132好现在开始记牙龈 -> fill 132 (old metric), then switch to GM.
  const metricWordTs = [...ts.matchAll(/角化龈宽度|角化龈|溢脓|探诊深度|牙周袋|深度|牙龈退缩|龈缘|牙龈|探诊出血|出血|菌斑|松动度|松动|根分叉/g)].pop();
  const valueText = stripToothRefsSpaced(ts
    .replace(/(右上|左上|左下|右下)\s*[一二三四五六七八1-8]\s*到\s*[一二三四五六七八1-8]/g, ' ')
    .replace(/从\s*[一二三四五六七八1-8]\s*的?\s*(远中|近中)\s*往\s*[一二三四五六七八1-8]/g, ' '))
    .replace(/小周小周|小周|开始录|开始|现在到|现在|准备报|报|从|往|近中|远中|颊侧|唇侧|舌侧|腭侧/g, ' ')
    .replace(/角化龈宽度|角化龈|溢脓|位点|探诊深度|牙龈退缩|探诊出血|菌斑|松动度|根分叉|出血|退缩|深度|牙龈|龈缘|牙周袋/g, ' ')
    .replace(/(右上|左上|左下|右下)/g, ' ')
    .replace(/上颌|下颌/g, ' ')
    .replace(/有一个|有一颗|一个牙|一个|一点/g, ' ')
    .replace(/阳性/g, ' 一 ').replace(/阴性/g, ' 零 ').replace(/度/g, ' ');
  const values = normalizeValuesForMetric(
    extractVoiceNumbers(valueText, {
      metric: effectiveMetric,
      remainingSites: cursorRemainingSites,
    }),
    effectiveMetric,
  );
  const numbersBeforeMetric = metricWordTs && metricWordTs.index !== undefined
    ? normalizeValuesForMetric(
        extractVoiceNumbers(stripToothRefsSpaced(ts.slice(0, metricWordTs.index)), {
          metric: context?.metric,
          remainingSites: computeRemainingSites(context?.siteIndex, context?.direction),
        }),
        context?.metric,
      )
    : [];
  if (metric && numbersBeforeMetric.length && values.length === numbersBeforeMetric.length) {
    intents.push({ type: 'FILL_SEQUENCE', values: numbersBeforeMetric });
    intents.push({ type: 'SET_CONTEXT', metric, side, quadrant: lastQuad ? QUADRANT[lastQuad[1]] : undefined, direction, jaw });
    return intents;
  }

  // Jaw anchor: 现在到下颌 / 下颌 / 上颌角化龈宽度. Engine resolves it
  // against the current metric (KTW restarts at 47/17); other metrics keep
  // their route and only record the jaw switch.
  if (metric || side || contextFdi || direction || jaw) {
    intents.push({
      type: 'SET_CONTEXT', metric, side, fdi: contextFdi,
      quadrant: lastQuad ? QUADRANT[lastQuad[1]] : undefined, direction, jaw,
      ...(planTail ? { planTail: true } : {}),
    });
  }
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

/** KTW route: one buccal-mid value per tooth, dictated across the midline
 *  右上8→左上8 then 右下8→左下8, skipping missing teeth (third molars on
 *  the route when present — user ruling 2026-12-27; sample had them missing
 *  so dictation effectively ran 17→27 / 47→37). One value per tooth with
 *  possibly long gaps between teeth: each single-digit final advances one
 *  tooth, no three-digit grouping and no inter-utterance timeout. */
export const VOICE_KTW_ROUTE: number[] = [
  18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28,
  48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38,
];

const siteOrder = (d: VoiceDirection) => (d === 'distalToMesial' ? [2, 1, 0] : [0, 1, 2]);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Tx {
  chart: ChartData;
  cursor: VoiceCursor;
  label: string;
  lastWrites: Array<{ fdi: number; side: VoiceSide; siteIndex: number; metric: VoiceMetric }>;
  lastCommitWrites: VoiceDslSiteWrite[];
  listMetric?: VoiceMetric;
  lastListFdi?: number;
  lastListSide?: VoiceSide;
  lastListSiteIndex?: number;
  dslText?: string;
  patches?: ChartPatchOp[];
}

interface UtteranceDslCollector {
  lines: string[];
  patches: ChartPatchOp[];
  writes: VoiceDslSiteWrite[];
  affectedTeeth: Set<number>;
  diagnostics: DslDiagnostic[];
  failed: boolean;
}

export class VoiceSessionEngine {
  chart: ChartData;
  cursor: VoiceCursor = { fdi: 18, side: 'buccal', siteIndex: 2, metric: 'PD', direction: 'distalToMesial' };
  /** Two equivalent ways into dictation (user ruling 2026-12-27): host
   *  button press (activate()) or the wake word 小周小周 heard by the local
   *  model while STANDBY/PAUSED. STANDBY/PAUSED keep the cloud ASR
   *  disconnected (audio is not uploaded, no quota burn) and only run local
   *  wake-word watch; entering ACTIVE signals the host to connect cloud,
   *  entering PAUSED/STANDBY signals disconnect. 结束 returns to STANDBY. */
  state: VoiceSessionState = 'STANDBY';
  /** Why PAUSED (manual vs 30s-idle auto); undefined unless PAUSED. */
  pauseReason: VoicePauseReason | undefined;
  /** Last effective audio input while ACTIVE (speech-level RMS reported by
   *  the host, or any recognized partial/final text). Drives auto-pause. */
  private lastActivityAt: number | null = null;
  readonly sessionId: string;
  private utteranceSeq = 0;
  private undoStack: Tx[] = [];
  private redoStack: Tx[] = [];
  private auditLog: VoiceDslAuditEntry[] = [];
  private activeDslCollector: UtteranceDslCollector | null = null;
  private lastWrites: Array<{ fdi: number; side: VoiceSide; siteIndex: number; metric: VoiceMetric }> = [];
  /** Writes committed by the most recent data-writing utterance (for UI last-committed summary). */
  private lastCommitWrites: VoiceDslSiteWrite[] = [];
  /** M3 read-only hard gate: locks engine to STANDBY and blocks all wake/writes. */
  readOnly = false;
  readOnlyReason: string | undefined;
  /** M3 pending confirmation / low-confidence suspend slot. */
  pendingConfirm: VoicePendingAction | null = null;
  private confirmTimeoutMs = VOICE_CONFIRM_TIMEOUT_MS;
  private pendingSeq = 0;
  /** M3 monotonic revision incremented on every committed chart mutation (for P3A conflict detection). */
  private _chartRevision = 0;
  private revisionWrites: Array<{ revision: number; keys: string[] }> = [];
  /** M3 recent site edit timestamps for M6 repeated-edit risk detection. */
  private recentSiteEdits = new Map<string, number[]>();
  /** Announced correction awaiting values; valid for the next final only. */
  private pendingCorrection: { fdi?: number; side?: VoiceSide; metric?: VoiceMetric; fillAtCursor?: boolean } | undefined;
  /** Quadrant head split by ASR （左上的。); valid for the next final only. */
  private pendingQuadrant: number | undefined;
  /** Cross-utterance tooth list before 缺失/种植体 arrives. */
  private pendingToothList: number[] = [];
  /** Trailing 然后到/再到 plan phrase: ignore isolated side word on next final. */
  private pendingPlanTail = false;
  /** Range fill head (e.g. 右上一到右上五腭侧出血都是) awaiting values next final. */
  private pendingRangeFill: { teeth: number[]; side?: VoiceSide; metric?: VoiceMetric } | undefined;
  /** All-default head (e.g. 上颌牙腭侧所有的) awaiting 都是零 next final. */
  private pendingAllDefault: { jaw?: 'upper' | 'lower'; side?: VoiceSide; metric?: VoiceMetric } | undefined;
  /** Single tooth named in MOB/FURC awaiting 和左上72度 on next final. */
  private pendingDegreeTeeth: number[] | undefined;
  /** Multi-utterance 只有<象限>的 | 5 | 右上6 | 菌斑阳性 collection. */
  private collectingListTeeth = false;
  private pendingListTeeth: number[] = [];
  /** Recent query subject across split utterances (左下6 | 舌侧牙周袋深度 | 和牙龈退缩分别是多少？). */
  private queryFdi: number | undefined;
  private querySide: VoiceSide | undefined;
  private queryMetric: VoiceMetric | undefined;
  /** Exception-list metric currently being dictated (named positives /
   *  degrees only). Finishing it （报完/切指标/结束） fills nothing; only an
   *  explicit 其他位点阴性-style sentence defaults unreported sites/teeth
   *  to negative/0. Sequential dictation of the same metric clears it. */
  private listMetric: VoiceMetric | undefined;
  /** Default polarity for BOP/PI/SUP exception lists (true=positive, false=negative/只报没有). */
  private listPolarity = true;
  /** Last tooth/side/site named in an exception list, for omitted-tooth/site
   *  continuation across utterances （颊侧中央 / 远中六 / 右上三右上二右上一）.
   *  Kept apart from the sequential cursor so list entries never disturb the route position. */
  private lastListFdi: number | undefined;
  private lastListSide: VoiceSide | undefined;
  private lastListSiteIndex: number | undefined;
  /** Last sequential run for restoring quadrant/side/direction when a bare
   *  metric switch arrives right after the cursor auto-wrapped past a quadrant. */
  private lastRun: { quadrant: number; side: VoiceSide; direction: VoiceDirection; startFdi: number; metric: VoiceMetric } | undefined;
  private justWrapped = false;

  constructor(chart?: ChartData, sessionId = 'voice-session') {
    this.chart = chart ? buildChartData(clone(chart), { legacyZeroBlank: false }) : createDefaultChartData();
    this.sessionId = sessionId;
  }

  /** Host button press: enter dictation directly from STANDBY/PAUSED.
   *  Cursor/chart are kept. The host connects cloud ASR alongside.
   *  Entering ACTIVE starts the 30s auto-pause idle timer. */
  activate(now: number = Date.now()): boolean {
    if (this.readOnly) {
      this.auditLog.push({
        utteranceId: this.utteranceSeq,
        timestamp: now,
        kind: 'readonly_blocked',
        dslSource: 'voice',
        dslVersion: DSL_MAJOR_VERSION,
        dslText: '',
        patchCount: 0,
        affectedTeeth: [],
        extensionsUsed: [],
      });
      return false;
    }
    this.state = 'ACTIVE';
    this.pauseReason = undefined;
    this.lastActivityAt = now;
    return true;
  }

  /** M3 read-only hard gate (P9A): entering read-only disconnects cloud,
   *  locks engine in STANDBY, clears drafts/pending confirms, and blocks all writes. */
  setReadOnly(flag: boolean, reason?: string, now: number = Date.now()): VoiceProtocolEvent | null {
    const prevState = this.state;
    this.readOnly = flag;
    this.readOnlyReason = flag ? (reason || '当前检查表已锁定只读') : undefined;
    if (!flag) return null;
    this.state = 'STANDBY';
    this.pauseReason = undefined;
    this.lastActivityAt = null;
    this.pendingConfirm = null;
    this.pendingCorrection = undefined;
    this.pendingQuadrant = undefined;
    this.pendingToothList = [];
    this.pendingPlanTail = false;
    this.pendingRangeFill = undefined;
    this.pendingAllDefault = undefined;
    this.pendingDegreeTeeth = undefined;
    this.collectingListTeeth = false;
    this.pendingListTeeth = [];
    if (prevState !== 'STANDBY') {
      this.utteranceSeq++;
      return {
        schemaVersion: 1,
        sessionId: this.sessionId,
        utteranceId: this.utteranceSeq,
        revision: 1,
        commitState: 'COMMITTED',
        kind: 'STATE',
        intents: [{ type: 'END_SESSION' }],
        state: 'STANDBY',
        connectionAction: 'disconnect',
        cursor: clone(this.cursor),
        source: 'voice_system',
      };
    }
    return null;
  }

  get chartRevision(): number {
    return this._chartRevision;
  }

  /** Cell keys committed strictly after `sinceRevision` (for P3A LLM conflict detection). */
  getWritesSince(sinceRevision: number): Set<string> {
    const out = new Set<string>();
    for (const entry of this.revisionWrites) {
      if (entry.revision > sinceRevision) {
        for (const k of entry.keys) out.add(k);
      }
    }
    return out;
  }

  private recordRevisionWrites(patches: readonly ChartPatchOp[], now: number): void {
    this._chartRevision += 1;
    const keys = patches.map((p) => patchCellKey(p));
    this.revisionWrites.push({ revision: this._chartRevision, keys });
    if (this.revisionWrites.length > 120) {
      this.revisionWrites.splice(0, this.revisionWrites.length - 120);
    }
    for (const key of keys) {
      const prev = this.recentSiteEdits.get(key) ?? [];
      const fresh = prev.filter((ts) => now - ts <= 60_000);
      fresh.push(now);
      this.recentSiteEdits.set(key, fresh);
    }
  }

  /** Configure default confirmation timeout window (ms), clamped to 5..30s. */
  setConfirmTimeoutMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.confirmTimeoutMs = Math.max(5_000, Math.min(30_000, Math.round(ms)));
  }

  /** Store a pending confirmation or low-confidence suspend action. */
  setPendingAction(
    action: Omit<VoicePendingAction, 'id' | 'createdAt' | 'expiresAt'> & { timeoutMs?: number },
    now: number = Date.now(),
  ): VoicePendingAction {
    this.pendingSeq += 1;
    const timeoutMs = action.timeoutMs ?? this.confirmTimeoutMs;
    const pending: VoicePendingAction = {
      id: `${this.sessionId}-p${this.pendingSeq}`,
      kind: action.kind,
      reasonCode: action.reasonCode,
      reasonText: action.reasonText,
      rawText: action.rawText,
      calibratedText: action.calibratedText,
      candidateDsl: action.candidateDsl,
      candidateSummary: action.candidateSummary,
      affectedTeeth: action.affectedTeeth,
      canConfirm: action.canConfirm,
      createdAt: now,
      expiresAt: now + timeoutMs,
      timeoutMs,
      timerPaused: false,
      remainingMs: timeoutMs,
      source: action.source,
      riskFindings: action.riskFindings,
      extensions: action.extensions,
      seed: action.seed,
      postCursor: action.postCursor,
      postWrites: action.postWrites,
    };
    this.pendingConfirm = pending;
    this.auditLog.push({
      utteranceId: this.utteranceSeq,
      timestamp: now,
      kind: 'suspend',
      dslSource: action.source === 'voice_llm' ? 'voice_llm' : 'voice',
      dslVersion: DSL_MAJOR_VERSION,
      dslText: action.candidateDsl ?? '',
      patchCount: 0,
      affectedTeeth: action.affectedTeeth ?? [],
      extensionsUsed: action.extensions?.map((e) => `${e.manifest.id}@${e.manifest.version}`) ?? [],
      riskLevel: action.kind === 'high_risk' ? 'high' : undefined,
    });
    return pending;
  }

  /** Pause the active pending confirmation countdown while TTS is speaking. */
  pausePendingTimeout(now: number = Date.now()): VoicePendingAction | null {
    if (!this.pendingConfirm) return null;
    if (this.pendingConfirm.timerPaused) return this.pendingConfirm;
    if (now >= this.pendingConfirm.expiresAt) return null;
    const remainingMs = Math.max(0, this.pendingConfirm.expiresAt - now);
    this.pendingConfirm = {
      ...this.pendingConfirm,
      timerPaused: true,
      pausedAt: now,
      remainingMs,
    };
    return this.pendingConfirm;
  }

  /** Resume the pending confirmation countdown after TTS ends (+ optional tail guard). */
  resumePendingTimeout(now: number = Date.now(), tailGuardMs = 0): VoicePendingAction | null {
    if (!this.pendingConfirm) return null;
    if (!this.pendingConfirm.timerPaused) return this.pendingConfirm;
    const pausedAt = this.pendingConfirm.pausedAt ?? this.pendingConfirm.createdAt;
    const effectiveResumeAt = Math.min(now, pausedAt + VOICE_CONFIRM_MAX_PAUSE_MS);
    const remaining =
      this.pendingConfirm.remainingMs ?? this.pendingConfirm.timeoutMs ?? this.confirmTimeoutMs;
    const guard = Number.isFinite(tailGuardMs)
      ? Math.max(0, Math.min(1_500, Math.round(tailGuardMs)))
      : 0;
    this.pendingConfirm = {
      ...this.pendingConfirm,
      timerPaused: false,
      pausedAt: undefined,
      remainingMs: remaining,
      expiresAt: effectiveResumeAt + guard + remaining,
    };
    return this.pendingConfirm;
  }

  /** Remaining confirmation window (ms), respecting TTS pause and max-pause watchdog. */
  getPendingRemainingMs(now: number = Date.now()): number {
    if (!this.pendingConfirm) return 0;
    if (this.pendingConfirm.timerPaused) {
      const pausedAt = this.pendingConfirm.pausedAt ?? this.pendingConfirm.createdAt;
      const remaining = Math.max(
        0,
        this.pendingConfirm.remainingMs ?? this.pendingConfirm.timeoutMs ?? this.confirmTimeoutMs,
      );
      if (now - pausedAt >= VOICE_CONFIRM_MAX_PAUSE_MS) {
        return Math.max(0, pausedAt + VOICE_CONFIRM_MAX_PAUSE_MS + remaining - now);
      }
      return remaining;
    }
    return Math.max(0, this.pendingConfirm.expiresAt - now);
  }

  /** Expire pending confirmation if timeout elapsed (respecting TTS pause & watchdog). */
  checkPendingTimeout(now: number = Date.now()): VoiceProtocolEvent | null {
    if (!this.pendingConfirm) return null;
    if (this.pendingConfirm.timerPaused) {
      const pausedAt = this.pendingConfirm.pausedAt ?? this.pendingConfirm.createdAt;
      if (now - pausedAt < VOICE_CONFIRM_MAX_PAUSE_MS) return null;
      this.resumePendingTimeout(pausedAt + VOICE_CONFIRM_MAX_PAUSE_MS, 0);
    }
    if (!this.pendingConfirm || now < this.pendingConfirm.expiresAt) return null;
    return this.cancelPending('timeout', now);
  }

  /** Cancel the active pending action without modifying chart or cursor. */
  cancelPending(
    outcome: Exclude<VoiceConfirmOutcome, 'accepted'> = 'rejected',
    now: number = Date.now(),
  ): VoiceProtocolEvent | null {
    const pending = this.pendingConfirm;
    if (!pending) return null;
    this.pendingConfirm = null;
    this.utteranceSeq++;
    this.auditLog.push({
      utteranceId: this.utteranceSeq,
      timestamp: now,
      kind: outcome === 'timeout' ? 'timeout' : 'cancel',
      dslSource: pending.source === 'voice_llm' ? 'voice_llm' : 'voice',
      dslVersion: DSL_MAJOR_VERSION,
      dslText: pending.candidateDsl ?? '',
      patchCount: 0,
      affectedTeeth: pending.affectedTeeth ?? [],
      extensionsUsed: pending.extensions?.map((e) => `${e.manifest.id}@${e.manifest.version}`) ?? [],
    });
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      utteranceId: this.utteranceSeq,
      revision: 1,
      commitState: 'ROLLED_BACK',
      kind: 'STATE',
      intents: [],
      state: this.state,
      connectionAction: 'none',
      pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
      cursor: clone(this.cursor),
      pendingAction: null,
      confirmOutcome: outcome,
      source: pending.source,
    };
  }

  /** Confirm and commit the active pending action atomically. */
  confirmPending(now: number = Date.now()): VoiceProtocolEvent | null {
    if (this.readOnly) {
      return this.makeReadOnlyBlockedEvent(now);
    }
    const pending = this.pendingConfirm;
    if (!pending || !pending.canConfirm || !pending.candidateDsl) return null;
    this.pendingConfirm = null;
    const ev = this.applyExternalDsl(pending.candidateDsl, {
      rawText: pending.rawText,
      calibratedText: pending.calibratedText,
      extensions: pending.extensions,
      seed: pending.seed,
      source: pending.source === 'voice_llm' ? 'voice_llm' : undefined,
      now,
      skipRiskCheck: true,
    });
    if (ev.commitState === 'COMMITTED') {
      if (pending.postCursor) {
        this.cursor = clone(pending.postCursor) as VoiceCursor;
      }
      if (pending.postWrites && pending.postWrites.length > 0) {
        this.lastCommitWrites = pending.postWrites.map((w) => ({ ...w })) as VoiceDslSiteWrite[];
        for (const w of pending.postWrites) {
          this.lastWrites.push({
            fdi: w.fdi,
            side: w.side,
            siteIndex: w.siteIndex,
            metric: w.metric as VoiceMetric,
          });
        }
      }
    }
    return {
      ...ev,
      cursor: clone(this.cursor),
      pendingAction: null,
      confirmOutcome: ev.commitState === 'COMMITTED' ? 'accepted' : 'rejected',
    };
  }

  private makeReadOnlyBlockedEvent(now: number): VoiceProtocolEvent {
    this.utteranceSeq++;
    this.auditLog.push({
      utteranceId: this.utteranceSeq,
      timestamp: now,
      kind: 'readonly_blocked',
      dslSource: 'voice',
      dslVersion: DSL_MAJOR_VERSION,
      dslText: '',
      patchCount: 0,
      affectedTeeth: [],
      extensionsUsed: [],
    });
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      utteranceId: this.utteranceSeq,
      revision: 1,
      commitState: 'ROLLED_BACK',
      kind: 'STATE',
      intents: [{ type: 'IGNORE', reason: 'chitchat' }],
      state: this.state,
      connectionAction: 'none',
      cursor: clone(this.cursor),
      readOnlyBlocked: true,
      source: 'voice_system',
    };
  }

  /**
   * Commit an external PerioDSL 2.0 program (e.g. from LLM fallback or confirmed
   * pending card) through strict validation, unified risk grading, and the
   * shared utterance undo stack.
   */
  applyExternalDsl(
    dslText: string,
    options: {
      rawText: string;
      calibratedText: string;
      extensions?: readonly DslExtension[];
      seed?: number;
      source?: 'voice_llm';
      now?: number;
      forceConfirm?: boolean;
      skipRiskCheck?: boolean;
    },
  ): VoiceProtocolEvent {
    const now = options.now ?? Date.now();
    const source: 'voice_rule' | 'voice_llm' = options.source ?? 'voice_rule';
    if (this.readOnly) {
      return this.makeReadOnlyBlockedEvent(now);
    }
    this.utteranceSeq++;
    const extensions = options.extensions ?? [];
    const extIds = extensions.map((e) => `${e.manifest.id}@${e.manifest.version}`);
    const preChart = clone(this.chart);
    const result = applyPerioDsl(dslText, {
      baseChart: this.chart,
      mode: 'strict',
      policy: 'allow-ovr',
      atomic: true,
      extensions,
      seed: options.seed,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
    });
    if (!result.applied) {
      this.auditLog.push({
        utteranceId: this.utteranceSeq,
        timestamp: now,
        kind: 'rejected',
        dslSource: source === 'voice_llm' ? 'voice_llm' : 'voice',
        dslVersion: DSL_MAJOR_VERSION,
        dslText,
        patchCount: 0,
        affectedTeeth: [],
        extensionsUsed: extIds,
        diagnostics: result.diagnostics,
      });
      return {
        schemaVersion: 1,
        sessionId: this.sessionId,
        utteranceId: this.utteranceSeq,
        revision: 1,
        commitState: 'ROLLED_BACK',
        kind: 'FINAL_INTENT',
        intents: [],
        state: this.state,
        connectionAction: 'none',
        pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
        cursor: clone(this.cursor),
        dslText,
        dslDiagnostics: result.diagnostics,
        lowConfReason: 'DSL_REJECTED',
        source,
        extensionsUsed: extIds,
      };
    }

    const risk = assessVoiceWriteRisk({
      preChart,
      postChart: result.chartData,
      patches: result.patches,
      recentSiteEdits: this.recentSiteEdits,
      now,
    });

    if (!options.skipRiskCheck && (options.forceConfirm || risk.level === 'high')) {
      const highMessages = risk.findings.filter((f) => f.level === 'high').map((f) => f.message);
      const pending = this.setPendingAction(
        {
          kind: risk.level === 'high' ? 'high_risk' : 'llm_preview',
          reasonCode: risk.findings[0]?.code ?? 'LLM_PREVIEW',
          reasonText:
            highMessages.join('；') ||
            result.summaryLines.join('；') ||
            `将更新 ${result.affectedTeeth.length} 颗牙`,
          rawText: options.rawText,
          calibratedText: options.calibratedText,
          candidateDsl: dslText,
          candidateSummary:
            result.summaryLines.join('；') || `影响 ${result.affectedTeeth.length} 颗牙`,
          affectedTeeth: result.affectedTeeth,
          canConfirm: true,
          source,
          riskFindings: risk.findings,
          extensions,
          seed: options.seed,
        },
        now,
      );
      return {
        schemaVersion: 1,
        sessionId: this.sessionId,
        utteranceId: this.utteranceSeq,
        revision: 1,
        commitState: 'NEEDS_CONFIRM',
        kind: 'FINAL_INTENT',
        intents: [],
        state: this.state,
        connectionAction: 'none',
        pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
        cursor: clone(this.cursor),
        dslText,
        dslPatches: result.patches,
        riskLevel: risk.level,
        riskFindings: risk.findings,
        pendingAction: pending,
        source,
        extensionsUsed: extIds,
      };
    }

    const preCursor = clone(this.cursor);
    const preLastWrites = clone(this.lastWrites);
    const preLastCommitWrites = clone(this.lastCommitWrites);
    this.chart = result.chartData;
    this.recordRevisionWrites(result.patches, now);
    this.undoStack.push({
      chart: preChart,
      cursor: preCursor,
      label: options.calibratedText || options.rawText,
      lastWrites: preLastWrites,
      lastCommitWrites: preLastCommitWrites,
      listMetric: this.listMetric,
      lastListFdi: this.lastListFdi,
      lastListSide: this.lastListSide,
      lastListSiteIndex: this.lastListSiteIndex,
      dslText,
      patches: clone(result.patches),
    });
    this.redoStack = [];
    this.auditLog.push({
      utteranceId: this.utteranceSeq,
      timestamp: now,
      kind: 'apply',
      dslSource: source === 'voice_llm' ? 'voice_llm' : 'voice',
      dslVersion: DSL_MAJOR_VERSION,
      dslText,
      patchCount: result.patches.length,
      affectedTeeth: result.affectedTeeth,
      extensionsUsed: extIds,
      riskLevel: risk.level,
      ...(result.diagnostics.length ? { diagnostics: result.diagnostics } : {}),
    });
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      utteranceId: this.utteranceSeq,
      revision: 1,
      commitState: 'COMMITTED',
      kind: 'FINAL_INTENT',
      intents: [],
      state: this.state,
      connectionAction: 'none',
      pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
      cursor: clone(this.cursor),
      dslText,
      dslPatches: result.patches,
      ...(result.diagnostics.length ? { dslDiagnostics: result.diagnostics } : {}),
      riskLevel: risk.level,
      riskFindings: risk.findings.length ? risk.findings : undefined,
      source,
      extensionsUsed: extIds,
    };
  }

  /** Host-side return to standby (button stop): cloud disconnects, local
   *  wake-word watch may continue. Cursor/chart are kept. */
  standby(): void {
    this.state = 'STANDBY';
    this.pauseReason = undefined;
    this.lastActivityAt = null;
  }

  /** Host reports speech-level audio activity (RMS >=
   *  VOICE_ACTIVITY_RMS_THRESHOLD): resets the auto-pause idle timer.
   *  Primary activity signal — speaking that yields no recognized text
   *  still counts, so it can never false-pause mid-speech. No-op unless
   *  ACTIVE (standby/paused never accumulate or re-trigger). */
  noteAudioActivity(now: number = Date.now()): void {
    if (this.state === 'ACTIVE') this.lastActivityAt = now;
  }

  /** Host-side manual pause (e.g. voice panel Pause button): matches spoken 暂停
   *  — switches ACTIVE -> PAUSED with disconnect directive, keeps cursor, no DSL. */
  pause(reason: VoicePauseReason = 'manual'): VoiceProtocolEvent | null {
    if (this.state !== 'ACTIVE') return null;
    this.state = 'PAUSED';
    this.pauseReason = reason;
    this.lastActivityAt = null;
    this.utteranceSeq++;
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
      commitState: 'COMMITTED', kind: 'STATE', intents: [{ type: 'PAUSE' }],
      state: this.state, connectionAction: 'disconnect', pauseReason: reason,
      cursor: clone(this.cursor),
    };
  }

  /** Host-side manual cursor navigation (unified cursor): moves the engine
   *  cursor to a clicked board cell without altering chart data, pushing
   *  undo history, or emitting DSL. Clears active exception-list and
   *  one-utterance pending contexts so subsequent dictation starts cleanly
   *  at the new location. */
  setCursor(input: SetVoiceCursorInput): VoiceCursor {
    const prev = this.cursor;
    const prevQuad = Math.floor(prev.fdi / 10);
    const nextMetric: VoiceMetric = input.metric ?? prev.metric;
    const nextFdi =
      input.fdi !== undefined && this.tooth(input.fdi) ? input.fdi : prev.fdi;
    const nextQuad = Math.floor(nextFdi / 10);
    const nextSide: VoiceSide =
      nextMetric === 'KTW'
        ? 'buccal'
        : input.side ?? prev.side;

    let nextDirection: VoiceDirection = input.direction ?? prev.direction;
    if (!input.direction && (nextSide !== prev.side || nextQuad !== prevQuad)) {
      const stage = VOICE_ROUTE.find(
        (st) => st.side === nextSide && Math.floor(st.teeth[0] / 10) === nextQuad,
      );
      if (stage) nextDirection = stage.direction;
    }

    let nextSiteIndex: number;
    if (nextMetric === 'KTW') {
      nextSiteIndex = 1;
    } else if (nextMetric === 'MOB') {
      nextSiteIndex = 0;
    } else if (nextMetric === 'PI' && nextSide === 'lingual') {
      nextSiteIndex = 0;
    } else if (nextMetric === 'FURC') {
      nextSiteIndex =
        nextSide === 'lingual' && isUpperMolar(nextFdi) && input.siteIndex === 1 ? 1 : 0;
    } else if (
      input.siteIndex !== undefined &&
      Number.isInteger(input.siteIndex) &&
      input.siteIndex >= 0 &&
      input.siteIndex <= 2
    ) {
      nextSiteIndex = input.siteIndex;
    } else {
      nextSiteIndex = siteOrder(nextDirection)[0];
    }

    this.cursor = {
      fdi: nextFdi,
      side: nextSide,
      siteIndex: nextSiteIndex,
      metric: nextMetric,
      direction: nextDirection,
    };

    // Clear exception-list and pending cross-utterance contexts so old
    // utterance fragments never hijack dictation from the manually chosen cell.
    this.listMetric = undefined;
    this.listPolarity = true;
    this.lastListFdi = undefined;
    this.lastListSide = undefined;
    this.lastListSiteIndex = undefined;
    this.pendingCorrection = undefined;
    this.pendingQuadrant = undefined;
    this.pendingToothList = [];
    this.pendingPlanTail = false;
    this.pendingRangeFill = undefined;
    this.pendingAllDefault = undefined;
    this.pendingDegreeTeeth = undefined;
    this.collectingListTeeth = false;
    this.pendingListTeeth = [];
    this.queryFdi = undefined;
    this.querySide = undefined;
    this.queryMetric = undefined;
    this.lastRun = undefined;
    this.justWrapped = false;

    for (let guard = 0; guard < 40 && this.skippable(this.cursor.fdi, this.cursor.metric); guard++) {
      this.advance();
    }
    return clone(this.cursor);
  }

  /** Apply one undo or redo transaction without emitting DSL (Decision 4A). */
  private applyHistoryStep(isUndo: boolean, label: string, now: number): boolean {
    const from = isUndo ? this.undoStack : this.redoStack;
    const to = isUndo ? this.redoStack : this.undoStack;
    const tx = from.pop();
    if (!tx) return false;
    to.push({
      chart: clone(this.chart),
      cursor: clone(this.cursor),
      label,
      lastWrites: clone(this.lastWrites),
      lastCommitWrites: clone(this.lastCommitWrites),
      listMetric: this.listMetric,
      lastListFdi: this.lastListFdi,
      lastListSide: this.lastListSide,
      lastListSiteIndex: this.lastListSiteIndex,
      dslText: tx.dslText,
      patches: tx.patches ? clone(tx.patches) : undefined,
    });
    this.chart = tx.chart;
    this.cursor = tx.cursor;
    this._chartRevision += 1;
    this.lastWrites = clone(tx.lastWrites);
    this.lastCommitWrites = clone(tx.lastCommitWrites);
    this.listMetric = tx.listMetric;
    this.lastListFdi = tx.lastListFdi;
    this.lastListSide = tx.lastListSide;
    this.lastListSiteIndex = tx.lastListSiteIndex;
    this.auditLog.push({
      utteranceId: this.utteranceSeq,
      timestamp: now,
      kind: isUndo ? 'undo' : 'redo',
      dslSource: 'voice',
      dslVersion: DSL_MAJOR_VERSION,
      dslText: '',
      patchCount: tx.patches?.length ?? 0,
      affectedTeeth: [],
      extensionsUsed: [],
    });
    return true;
  }

  /** Host-side undo (e.g. voice panel Undo button): allowed while ACTIVE or
   *  PAUSED, preserves session state, returns null when STANDBY or stack empty. */
  undo(now: number = Date.now()): VoiceProtocolEvent | null {
    if (this.state === 'STANDBY' || this.undoStack.length === 0) return null;
    this.utteranceSeq++;
    const applied = this.applyHistoryStep(true, '撤销', now);
    if (!applied) return null;
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
      commitState: 'COMMITTED', kind: 'ROLLBACK', intents: [{ type: 'UNDO' }],
      state: this.state, connectionAction: 'none',
      pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
      cursor: clone(this.cursor),
    };
  }

  /** Read-only copy of writes committed by the most recent data-writing utterance. */
  get lastCommittedWrites(): readonly VoiceDslSiteWrite[] {
    return this.lastCommitWrites.map((w) => ({ ...w }));
  }

  /** Auto-pause now (native audio-thread timer fired): same path as a
   *  spoken 暂停 — PAUSED + disconnect directive, cursor kept, resume via
   *  小周继续/小周小周/button. Returns the state event, or null when not
   *  ACTIVE (standby/paused never re-trigger). */
  autoPause(): VoiceProtocolEvent | null {
    if (this.state !== 'ACTIVE') return null;
    this.state = 'PAUSED';
    this.pauseReason = 'auto';
    this.lastActivityAt = null;
    this.utteranceSeq++;
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
      commitState: 'COMMITTED', kind: 'STATE', intents: [{ type: 'AUTO_PAUSE' }],
      state: this.state, connectionAction: 'disconnect', pauseReason: 'auto',
      cursor: clone(this.cursor),
    };
  }

  /** Host timer tick: auto-pause when ACTIVE has seen no effective audio
   *  input for VOICE_AUTO_PAUSE_MS. Returns the auto-pause event or null. */
  checkAutoPause(now: number = Date.now()): VoiceProtocolEvent | null {
    if (this.state !== 'ACTIVE' || this.lastActivityAt === null) return null;
    if (now - this.lastActivityAt < VOICE_AUTO_PAUSE_MS) return null;
    return this.autoPause();
  }

  /** Sync a single manual edit from the board UI into the engine chart so
   *  subsequent voice finals never overwrite manual corrections. */
  patchTooth(fdi: number, field: keyof ToothData, value: ToothFieldValue): void {
    const key = String(fdi);
    const existing = this.chart[key];
    if (!existing) return;
    this.chart[key] = { ...existing, [field]: clone(value) } as ToothData;
    this._chartRevision += 1;
    this.revisionWrites.push({ revision: this._chartRevision, keys: [`${fdi}.${field}`] });
    if (field === 'tooth_type' && value === 'missing' && this.cursor.fdi === fdi) {
      while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
    }
  }

  /** Read-only session audit trail of PerioDSL 2.0 writes, rollbacks, and rejections (no PII). */
  getAuditLog(): readonly VoiceDslAuditEntry[] {
    return this.auditLog;
  }

  /** Read-only copy of the most recently written site (for TTS correction readback). */
  get lastWrite(): { fdi: number; side: VoiceSide; siteIndex: number; metric: VoiceMetric } | undefined {
    const last = this.lastWrites[this.lastWrites.length - 1];
    return last ? { ...last } : undefined;
  }

  /** Whether an undo transaction is currently available (read-only). */
  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Whether a redo transaction is currently available (read-only). */
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Export the current chart as canonical PerioDSL 2.0 text via core serializer. */
  exportDsl(options?: SerializeDslOptions): string {
    return serializeChartToDsl(this.chart, options);
  }

  /** Replace the engine chart with an external snapshot (new chart / undo),
   *  resetting undo/redo stacks and stale pending state while keeping session state. */
  replaceChart(chart: ChartData): void {
    this.chart = buildChartData(clone(chart), { legacyZeroBlank: false });
    this.undoStack = [];
    this.redoStack = [];
    this.auditLog = [];
    this.pendingConfirm = null;
    this._chartRevision += 1;
    this.revisionWrites = [];
    this.lastWrites = [];
    this.lastCommitWrites = [];
    this.pendingCorrection = undefined;
    this.pendingQuadrant = undefined;
    this.pendingToothList = [];
    this.pendingPlanTail = false;
    this.pendingRangeFill = undefined;
    this.pendingAllDefault = undefined;
    this.pendingDegreeTeeth = undefined;
    this.collectingListTeeth = false;
    this.pendingListTeeth = [];
    this.queryFdi = undefined;
    this.querySide = undefined;
    this.queryMetric = undefined;
    this.listMetric = undefined;
    this.listPolarity = true;
    this.lastListFdi = undefined;
    this.lastListSide = undefined;
    this.lastListSiteIndex = undefined;
    this.lastRun = undefined;
    this.justWrapped = false;
    while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
  }

  private tooth(fdi: number): ToothData { return this.chart[String(fdi)]; }
  private skippable(fdi: number, metric: VoiceMetric): boolean {
    const t = this.tooth(fdi);
    if (!t || t.tooth_type === 'missing') return true;
    if (metric === 'FURC' && (t.tooth_type === 'implant' || !isMolar(fdi))) return true;
    return false;
  }

  private stageIndex(): number {
    const quad = Math.floor(this.cursor.fdi / 10);
    const i = VOICE_ROUTE.findIndex((s) => s.side === this.cursor.side
      && Math.floor(s.teeth[0] / 10) === quad);
    return i >= 0 ? i : 0;
  }

  /** Teeth remaining in the current quadrant walk (direction-aware). */
  private remainingTeeth(): number[] {
    const quad = Math.floor(this.cursor.fdi / 10);
    const digit = this.cursor.fdi % 10;
    const out: number[] = [];
    if (this.cursor.direction === 'distalToMesial') {
      for (let d = digit; d >= 1; d--) out.push(quad * 10 + d);
    } else {
      for (let d = digit; d <= 8; d++) out.push(quad * 10 + d);
    }
    return out;
  }

  /** Move cursor to next writable site, skipping missing teeth.
   *  Distal->mesial always walks FDI digit down, mesial->distal digit up,
   *  whatever the side (sample: left-lower lingual 37 -> 31). At a quadrant
   *  boundary, continue into the next snake-route stage. */
  advance(): void {
    if (this.cursor.metric === 'KTW') {
      const idx = VOICE_KTW_ROUTE.indexOf(this.cursor.fdi);
      for (let i = idx + 1; i < VOICE_KTW_ROUTE.length; i++) {
        if (!this.skippable(VOICE_KTW_ROUTE[i], 'KTW')) {
          this.cursor = { ...this.cursor, fdi: VOICE_KTW_ROUTE[i], side: 'buccal', siteIndex: 1 };
          return;
        }
      }
      // End of route: wrap to the start (same convention as snake stages).
      const first = VOICE_KTW_ROUTE.find((f) => !this.skippable(f, 'KTW'));
      if (first !== undefined) this.cursor = { ...this.cursor, fdi: first, side: 'buccal', siteIndex: 1 };
      return;
    }
    const order = siteOrder(this.cursor.direction);
    const pos = order.indexOf(this.cursor.siteIndex);
    if (this.cursor.metric !== 'MOB' && this.cursor.metric !== 'FURC' && pos < 2) {
      this.cursor.siteIndex = order[pos + 1];
      return;
    }
    const quad = Math.floor(this.cursor.fdi / 10);
    const step = this.cursor.direction === 'distalToMesial' ? -1 : 1;
    for (let d = (this.cursor.fdi % 10) + step; d >= 1 && d <= 8; d += step) {
      const fdi = quad * 10 + d;
      if (!this.skippable(fdi, this.cursor.metric)) {
        this.cursor = { ...this.cursor, fdi, siteIndex: order[0] };
        return;
      }
    }
    let stage = this.stageIndex();
    for (let guard = 0; guard < VOICE_ROUTE.length; guard++) {
      stage = (stage + 1) % VOICE_ROUTE.length;
      const r = VOICE_ROUTE[stage];
      const first = r.teeth.find((f) => !this.skippable(f, this.cursor.metric));
      if (first !== undefined) {
        this.justWrapped = true;
        this.cursor = { ...this.cursor, fdi: first, side: r.side, direction: r.direction, siteIndex: siteOrder(r.direction)[0] };
        return;
      }
    }
  }

  /** Execute compiled voice data ops strictly through the clinical PerioDSL 2.0 core. */
  private executeDslOps(ops: readonly VoiceDslWriteOp[], recordedWrites?: readonly VoiceDslSiteWrite[]): boolean {
    if (ops.length === 0) return true;
    const { dslText, result } = applyVoiceOpsViaDsl(ops, this.chart);
    const collector = this.activeDslCollector;
    if (collector) {
      if (dslText) collector.lines.push(dslText);
      if (result.diagnostics.length) collector.diagnostics.push(...result.diagnostics);
    }
    if (!result.applied) {
      if (collector) collector.failed = true;
      return false;
    }
    this.chart = result.chartData;
    if (recordedWrites?.length) {
      for (const w of recordedWrites) {
        this.lastWrites.push({ fdi: w.fdi, side: w.side, siteIndex: w.siteIndex, metric: w.metric });
      }
      if (collector) {
        for (const w of recordedWrites) collector.writes.push({ ...w });
      }
    }
    if (collector) {
      collector.patches.push(...result.patches);
      for (const fdi of result.affectedTeeth) collector.affectedTeeth.add(fdi);
    }
    return true;
  }

  query(fdi: number, side: VoiceSide | undefined, metric: VoiceMetric): string {
    const t = this.tooth(fdi);
    const quad = ['', '右上', '左上', '左下', '右下'][Math.floor(fdi / 10)];
    const name = `${quad}${'零一二三四五六七八'[fdi % 10]}`;
    if (!t) return `${name}无记录`;
    if (metric === 'KTW') {
      const v = t.keratinized_tissue_width;
      return `${name}角化龈宽度${v == null ? '未录入' : `${v}毫米`}`;
    }
    if (metric === 'SUP') {
      const siteNames = ['近中', '中央', '远中'];
      const parts: string[] = [];
      for (const [arr, label] of [
        [normalizeBoolTriple(t.suppuration_buccal), '颊侧'],
        [normalizeBoolTriple(t.suppuration_lingual), '舌腭侧'],
      ] as const) {
        if (!arr) continue;
        const pos = arr.map((b, i) => (b ? siteNames[i] : null)).filter(Boolean);
        parts.push(pos.length ? `${label}${pos.join('、')}阳性` : `${label}阴性`);
      }
      return parts.length ? `${name}溢脓${parts.join('，')}` : `${name}溢脓未检查`;
    }
    if (metric === 'MOB') return `${name}松动度${t.mobility ?? '未录入'}度`;
    if (metric === 'FURC') {
      const v = [...(t.furcation_buccal ?? []), ...(t.furcation_lingual ?? [])].filter((x) => x != null);
      return `${name}根分叉${v.length ? v.join('、') + '度' : '未录入'}`;
    }
    const s = side ?? 'buccal';
    const sideLabel = s === 'buccal' ? '颊侧' : '舌腭侧';
    const label = { PD: '探诊深度', GM: '牙龈退缩', BOP: '探诊出血', PI: '菌斑' }[metric as string] ?? metric;
    if (metric === 'BOP') {
      const bArr = normalizeBoolTriple(t[s === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual']);
      if (!bArr) return `${name}${sideLabel}${label}未检查`;
      return `${name}${sideLabel}${label}${bArr.map((b) => (b ? 1 : 0)).join('、')}`;
    }
    if (metric === 'PI') {
      const plaque = normalizePlaque(t.plaque);
      const raw = s === 'buccal' ? [plaque[0], plaque[1], plaque[2]] : [plaque[3]];
      if (raw.every((b) => b === null)) return `${name}${sideLabel}${label}未检查`;
      return `${name}${sideLabel}${label}${raw.map((b) => (b === null ? '空' : b ? 1 : 0)).join('、')}`;
    }
    const arr = metric === 'PD' ? t[s === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual']
      : t[s === 'buccal' ? 'recession_buccal' : 'recession_lingual'];
    return `${name}${sideLabel}${label}${arr.map((v) => v ?? '空').join('、')}`;
  }

  /** Explicit list default （其他位点阴性 / 其他牙零度…): unreported =
   *  negative/0, whole mouth, both sides; named positives and explicit
   *  values preserved; missing teeth stay null. FURC fills molars only
   *  (implants/non-molars have no furcation). Executed via PerioDSL 2.0
   *  `default` without updating lastWrites so CORRECT_LAST still points at
   *  the last dictated site. */
  private fillListDefault(metric: VoiceMetric): void {
    if (metric === 'BOP' || metric === 'PI' || metric === 'SUP' || metric === 'MOB' || metric === 'FURC') {
      this.executeDslOps([{ kind: 'list_default', metric }]);
    }
    if (this.listMetric === metric) this.listMetric = undefined;
  }

  private apply(intent: VoiceIntent): string | undefined {
    switch (intent.type) {
      // WAKE （小周小周， full four chars — enforced at the feedFinal gate)
      // enters dictation from STANDBY/PAUSED and is a harmless confirm in
      // ACTIVE. RESUME only resumes PAUSED when spoken as 小周继续 (gate
      // enforces; bare 继续 in ACTIVE stays a harmless continuation).
      // 结束 returns to STANDBY (cloud disconnects, wake watch resumes).
      case 'WAKE':
        this.state = 'ACTIVE'; this.pauseReason = undefined; break;
      case 'PAUSE':
        if (this.state === 'ACTIVE') { this.state = 'PAUSED'; this.pauseReason = 'manual'; }
        break;
      case 'AUTO_PAUSE':
        if (this.state === 'ACTIVE') { this.state = 'PAUSED'; this.pauseReason = 'auto'; }
        break;
      case 'RESUME':
        if (this.state === 'PAUSED') { this.state = 'ACTIVE'; this.pauseReason = undefined; }
        break;
      case 'END_SESSION':
        this.state = 'STANDBY'; this.pauseReason = undefined; break;
      case 'SET_CONTEXT': {
        // Track recent query subject across split utterances.
        if (intent.fdi) {
          this.queryFdi = intent.fdi;
          this.querySide = intent.side;
          this.queryMetric = intent.metric;
        } else {
          if (intent.side) this.querySide = intent.side;
          if (intent.metric) this.queryMetric = intent.metric;
        }
        if (intent.planTail) this.pendingPlanTail = true;
        // KTW: buccal single value, route 18→28 then 48→38 (missing skipped,
        // so a bare switch lands on 17 when 18 is missing). Anchor tooth
        // explicit tooth （从右上七开始 / 现在到左上一） aligns the cursor.
        if (intent.metric === 'KTW' || (this.cursor.metric === 'KTW' && intent.jaw && !intent.metric)) {
          this.listPolarity = true;
          this.lastListSide = undefined;
          this.lastListSiteIndex = undefined;
          this.justWrapped = false;
          const jawStart = intent.jaw === 'lower' ? 48 : intent.jaw === 'upper' ? 18 : undefined;
          const quadStart = intent.quadrant ? [0, 18, 21, 31, 48][intent.quadrant] : undefined;
          // Jaw word alone on the jaw already being dictated （上颌 garble
          // mid-upper-route) must not reset the cursor to the route start.
          const sameJaw = intent.jaw !== undefined && !intent.metric
            && (intent.jaw === 'upper') === (this.cursor.fdi < 30);
          this.cursor = {
            ...this.cursor, metric: 'KTW', side: 'buccal', siteIndex: 1,
            fdi: intent.fdi ?? (sameJaw ? this.cursor.fdi : jawStart)
              ?? quadStart ?? (intent.metric === 'KTW' ? 18 : this.cursor.fdi),
          };
          while (this.skippable(this.cursor.fdi, 'KTW')) this.advance();
          break;
        }
        // Jaw word alone outside KTW (SUP list separator 下颌）: record only,
        // never move the dictation cursor.
        if (intent.jaw && !intent.metric && !intent.side && !intent.fdi && !intent.direction && !intent.holdListTeeth) break;
        // Quadrant head alone （左上的。): hold for the next final, move nothing.
        if (intent.quadrant && !intent.metric && !intent.side && !intent.fdi && !intent.direction && !intent.jaw && !intent.holdListTeeth) {
          this.pendingQuadrant = intent.quadrant;
          break;
        }
        const metricChanged = intent.metric !== undefined && intent.metric !== this.cursor.metric;
        if (metricChanged) {
          this.listPolarity = true;
          this.lastListSide = undefined;
          this.lastListSiteIndex = undefined;
        }
        if (intent.metric) this.cursor.metric = intent.metric;
        if (intent.side) this.cursor.side = intent.side;
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.holdListTeeth && intent.quadrant) {
          this.pendingQuadrant = intent.quadrant;
          this.collectingListTeeth = true;
          this.pendingListTeeth = [];
          this.listPolarity = true;
          break;
        }
        const prevQuad = Math.floor(this.cursor.fdi / 10);
        if (intent.fdi) {
          this.cursor.fdi = intent.fdi;
          if ((this.cursor.metric === 'MOB' || this.cursor.metric === 'FURC') && !intent.metric && !intent.side) {
            this.pendingDegreeTeeth = [intent.fdi];
          }
        }
        if (!intent.direction && (intent.side
          || (intent.fdi && Math.floor(intent.fdi / 10) !== prevQuad))) {
          const quad = intent.quadrant ?? Math.floor(this.cursor.fdi / 10);
          const stage = VOICE_ROUTE.find((st) => st.side === this.cursor.side
            && Math.floor(st.teeth[0] / 10) === quad);
          if (stage) this.cursor.direction = stage.direction;
        }
        if (!intent.fdi && (intent.side || intent.metric || intent.quadrant)) {
          // New metric/side/quadrant: restart at that route stage's first tooth
          // (otherwise dictation stays stuck mid-route on the previous metric).
          if (metricChanged && !intent.side && !intent.quadrant && this.justWrapped && this.lastRun) {
            this.cursor = {
              ...this.cursor,
              fdi: this.lastRun.startFdi,
              side: this.lastRun.side,
              direction: this.lastRun.direction,
              siteIndex: siteOrder(this.lastRun.direction)[0],
            };
            this.justWrapped = false;
            while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
            break;
          }
          const stage = VOICE_ROUTE.find((s) => s.side === this.cursor.side
            && Math.floor(s.teeth[0] / 10) === (intent.quadrant ?? Math.floor(this.cursor.fdi / 10))) ?? VOICE_ROUTE[0];
          const quadDigits = this.cursor.direction === 'distalToMesial'
            ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
          const first = quadDigits.map((d) => Math.floor(stage.teeth[0] / 10) * 10 + d)
            .find((f) => !this.skippable(f, this.cursor.metric));
          if (metricChanged && !intent.side && !intent.quadrant) {
            // Bare metric switch (现在记牙龈): restart the current quadrant walk.
            const quad = Math.floor(this.cursor.fdi / 10);
            const digits = this.cursor.direction === 'distalToMesial'
              ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
            const candidates = digits.map((d) => quad * 10 + d)
              .filter((f) => !this.skippable(f, this.cursor.metric));
            const start = candidates.find((f) => {
              const t = this.tooth(f);
              return [...t.probing_depth_buccal, ...t.probing_depth_lingual].some((v) => v != null);
            }) ?? candidates[0] ?? this.cursor.fdi;
            this.cursor = { ...this.cursor, fdi: start, siteIndex: siteOrder(this.cursor.direction)[0] };
          } else if (first !== undefined && (intent.side || intent.quadrant || metricChanged)) {
            this.cursor = { ...this.cursor, fdi: first, siteIndex: siteOrder(this.cursor.direction)[0] };
          }
        }
        if (intent.direction) this.cursor.direction = intent.direction;
        if (intent.fdi || intent.direction) this.cursor.siteIndex = siteOrder(this.cursor.direction)[0];
        this.justWrapped = false;
        while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
        break;
      }
      case 'PENDING_TOOTH_LIST':
        this.pendingToothList = [...this.pendingToothList, ...intent.teeth];
        if (intent.trailingQuadrant) this.pendingQuadrant = intent.trailingQuadrant;
        break;
      case 'PENDING_RANGE_FILL':
        this.pendingRangeFill = { teeth: intent.teeth, side: intent.side, metric: intent.metric };
        break;
      case 'FILL_RANGE': {
        const targetMetric = intent.metric ?? this.cursor.metric;
        const targetSide = intent.side ?? this.cursor.side;
        const stage = VOICE_ROUTE.find((st) => st.side === targetSide
          && Math.floor(st.teeth[0] / 10) === Math.floor(intent.teeth[0] / 10));
        const direction = stage?.direction ?? this.cursor.direction;
        const order = siteOrder(direction);
        const activeTeeth = intent.teeth.filter((fdi) => !this.skippable(fdi, targetMetric));
        if (activeTeeth.length && intent.values.length) {
          const recorded: VoiceDslSiteWrite[] = [];
          for (const fdi of activeTeeth) {
            intent.values.forEach((v, i) => {
              const siteIndex = (targetMetric === 'MOB' || targetMetric === 'FURC' || targetMetric === 'KTW')
                ? (targetMetric === 'KTW' ? 1 : 0)
                : order[Math.min(i, 2)];
              recorded.push({ fdi, side: targetSide, siteIndex, metric: targetMetric, value: v });
            });
          }
          this.executeDslOps(
            [{ kind: 'range', teeth: activeTeeth, side: targetSide, metric: targetMetric, direction, values: intent.values }],
            recorded,
          );
        }
        this.justWrapped = false;
        break;
      }
      case 'PENDING_ALL_DEFAULT':
        this.pendingAllDefault = { jaw: intent.jaw, side: intent.side, metric: intent.metric };
        break;
      case 'SET_LIST_POLARITY':
        this.cursor = { ...this.cursor, metric: intent.metric };
        this.listMetric = intent.metric;
        this.listPolarity = intent.polarity;
        break;
      case 'PENDING_LIST_TEETH':
        this.pendingListTeeth = [...this.pendingListTeeth, ...intent.teeth];
        break;
      case 'SET_LIST_TEETH': {
        const targetSide = intent.side ?? this.lastListSide ?? this.cursor.side;
        const targetSite = intent.siteIndex ?? this.lastListSiteIndex ?? 1;
        const valBool = intent.value;
        const entries = intent.teeth.map((fdi) => ({ fdi, side: targetSide, siteIndex: targetSite, value: valBool }));
        const recorded: VoiceDslSiteWrite[] = intent.teeth.map((fdi) => ({
          fdi, side: targetSide, siteIndex: targetSite, metric: intent.metric, value: valBool ? 1 : 0,
        }));
        this.executeDslOps([{ kind: 'site_list', metric: intent.metric, entries }], recorded);
        this.cursor = { ...this.cursor, metric: intent.metric, side: targetSide, fdi: intent.teeth[intent.teeth.length - 1] };
        this.listMetric = intent.metric;
        this.lastListFdi = intent.teeth[intent.teeth.length - 1];
        this.lastListSide = targetSide;
        this.lastListSiteIndex = targetSite;
        this.collectingListTeeth = false;
        this.pendingListTeeth = [];
        break;
      }
      case 'MARK_TOOTH_TYPE': {
        const allFdis = this.pendingToothList.length
          ? [...new Set([...this.pendingToothList, intent.fdi])]
          : [intent.fdi];
        this.pendingToothList = [];
        const validFdis = allFdis.filter((f) => Boolean(this.tooth(f)));
        if (validFdis.length) {
          this.executeDslOps([{ kind: 'tooth_type', teeth: validFdis, toothType: intent.toothType }]);
        }
        break;
      }
      case 'CLEAR_TOOTH': {
        const fdi = intent.fdi ?? this.cursor.fdi;
        if (this.tooth(fdi)) {
          this.executeDslOps([{ kind: 'clear_teeth', teeth: [fdi] }]);
        }
        break;
      }
      case 'CLEAR_ALL': {
        this.executeDslOps([{ kind: 'clear_teeth', teeth: [...ALL_FDI_TEETH] }]);
        break;
      }
      case 'FILL_SEQUENCE': {
        if (this.listMetric === this.cursor.metric) this.listMetric = undefined;
        this.queryFdi = undefined;
        this.querySide = undefined;
        this.queryMetric = undefined;
        const seqRuns: Array<{ direction: VoiceDirection; writes: VoiceDslSiteWrite[] }> = [];
        for (const v of intent.values) {
          while (this.skippable(this.cursor.fdi, this.cursor.metric)) this.advance();
          const beforeQuad = Math.floor(this.cursor.fdi / 10);
          if (!this.lastRun
            || this.lastRun.metric !== this.cursor.metric
            || this.lastRun.quadrant !== beforeQuad
            || this.lastRun.side !== this.cursor.side) {
            this.lastRun = {
              metric: this.cursor.metric,
              quadrant: beforeQuad,
              side: this.cursor.side,
              direction: this.cursor.direction,
              startFdi: this.cursor.fdi,
            };
          }
          const write: VoiceDslSiteWrite = {
            fdi: this.cursor.fdi,
            side: this.cursor.side,
            siteIndex: this.cursor.siteIndex,
            metric: this.cursor.metric,
            value: v,
          };
          const tailRun = seqRuns[seqRuns.length - 1];
          if (tailRun && tailRun.direction === this.cursor.direction) {
            tailRun.writes.push(write);
          } else {
            seqRuns.push({ direction: this.cursor.direction, writes: [write] });
          }
          this.justWrapped = false;
          this.advance();
        }
        if (seqRuns.length) {
          const ops: VoiceDslWriteOp[] = seqRuns.map((r) => ({ kind: 'seq', writes: r.writes, direction: r.direction }));
          const allWrites = seqRuns.flatMap((r) => r.writes);
          this.executeDslOps(ops, allWrites);
        }
        break;
      }
      case 'FILL_DEFAULT': {
        if (this.listMetric && this.listMetric === this.cursor.metric
          && (intent.value === 0)
          && ['BOP', 'PI', 'SUP', 'MOB', 'FURC'].includes(this.listMetric)
          && !intent.jaw) {
          this.fillListDefault(this.listMetric);
          break;
        }
        // Fill remaining teeth of current route stage; jaw-scoped defaults
        // (上颌其余的牙齿都是一度 / 上颌牙腭侧所有的都是零) restrict to that jaw.
        const except = new Set(intent.exceptTeeth ?? []);
        const jawTeeth = intent.jaw === 'upper'
          ? [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28]
          : intent.jaw === 'lower'
            ? [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]
            : undefined;
        const teeth = jawTeeth
          ?? (this.cursor.metric === 'MOB' || this.cursor.metric === 'SUP'
            ? Object.keys(this.chart).map(Number)
            : this.cursor.metric === 'KTW'
              ? VOICE_KTW_ROUTE.slice(Math.max(0, VOICE_KTW_ROUTE.indexOf(this.cursor.fdi)))
              : this.remainingTeeth());
        const targetTeeth = teeth.filter((fdi) => !except.has(fdi) && !this.skippable(fdi, this.cursor.metric));
        if (!targetTeeth.length) break;
        const recorded: VoiceDslSiteWrite[] = [];
        for (const fdi of targetTeeth) {
          const t = this.tooth(fdi);
          if (!t) continue;
          if (this.cursor.metric === 'MOB') {
            if (t.mobility == null) recorded.push({ fdi, side: this.cursor.side, siteIndex: 0, metric: 'MOB', value: intent.value });
          } else if (this.cursor.metric === 'FURC') {
            recorded.push({ fdi, side: this.cursor.side, siteIndex: 0, metric: 'FURC', value: intent.value });
          } else if (this.cursor.metric === 'KTW') {
            if (t.keratinized_tissue_width == null) recorded.push({ fdi, side: 'buccal', siteIndex: 1, metric: 'KTW', value: intent.value });
          } else if (this.cursor.metric === 'SUP') {
            for (const side of ['buccal', 'lingual'] as VoiceSide[]) {
              const field = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
              const arr = normalizeBoolTriple(t[field]);
              for (const si of [0, 1, 2]) {
                if (arr && arr[si]) continue;
                recorded.push({ fdi, side, siteIndex: si, metric: 'SUP', value: intent.value });
              }
            }
          } else if (this.cursor.metric === 'BOP') {
            const field = this.cursor.side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
            if (normalizeBoolTriple(t[field]) != null) continue;
            for (const si of [0, 1, 2]) {
              recorded.push({ fdi, side: this.cursor.side, siteIndex: si, metric: 'BOP', value: intent.value });
            }
          } else if (this.cursor.metric === 'PI') {
            const plaque = normalizePlaque(t.plaque);
            if (this.cursor.side === 'lingual') {
              if (plaque[3] == null) recorded.push({ fdi, side: 'lingual', siteIndex: 0, metric: 'PI', value: intent.value });
            } else {
              for (const si of [0, 1, 2]) {
                if (plaque[si] != null) continue;
                recorded.push({ fdi, side: 'buccal', siteIndex: si, metric: 'PI', value: intent.value });
              }
            }
          } else {
            const arr = this.cursor.metric === 'PD'
              ? t[this.cursor.side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual']
              : t[this.cursor.side === 'buccal' ? 'recession_buccal' : 'recession_lingual'];
            for (const si of [0, 1, 2]) {
              if (arr && arr[si] != null) continue;
              recorded.push({ fdi, side: this.cursor.side, siteIndex: si, metric: this.cursor.metric, value: intent.value });
            }
          }
        }
        this.executeDslOps(
          [{ kind: 'scoped_default', metric: this.cursor.metric, teeth: targetTeeth, side: this.cursor.side, value: intent.value }],
          recorded,
        );
        break;
      }
      case 'CORRECT_LAST': {
        const last = this.lastWrites[this.lastWrites.length - 1];
        if (last) {
          const w: VoiceDslSiteWrite = { ...last, value: intent.value, overwrite: true };
          this.executeDslOps([{ kind: 'valued_sites', writes: [w], overwrite: true }], [w]);
        }
        break;
      }
      case 'CORRECT_TARGET': {
        const metric = intent.metric ?? this.cursor.metric;
        const side = intent.side ?? this.cursor.side;
        // Spoken order follows walking direction, same as dictation.
        const order = siteOrder(this.cursor.direction);
        const writes: VoiceDslSiteWrite[] = intent.values.map((v, i) => ({
          fdi: intent.fdi, side, siteIndex: order[Math.min(i, 2)], metric, value: v, overwrite: true,
        }));
        if (writes.length) {
          this.executeDslOps([{ kind: 'valued_sites', writes, overwrite: true }], writes);
        }
        break;
      }
      case 'CORRECT_LAST_GROUP': {
        const last = this.lastWrites[this.lastWrites.length - 1];
        if (last) {
          const metric = intent.metric ?? last.metric;
          const side = intent.side ?? last.side;
          const order = siteOrder(this.cursor.direction);
          const writes: VoiceDslSiteWrite[] = intent.values.map((v, i) => ({
            fdi: last.fdi, side, siteIndex: order[Math.min(i, 2)], metric, value: v, overwrite: true,
          }));
          if (writes.length) {
            this.executeDslOps([{ kind: 'valued_sites', writes, overwrite: true }], writes);
          }
        }
        break;
      }
      case 'SET_LIST_SITE': {
        const w: VoiceDslSiteWrite = {
          fdi: intent.fdi, side: intent.side, siteIndex: intent.siteIndex,
          metric: intent.metric, value: intent.value ? 1 : 0,
        };
        this.executeDslOps(
          [{ kind: 'site_list', metric: intent.metric, entries: [{ fdi: intent.fdi, side: intent.side, siteIndex: intent.siteIndex, value: intent.value }] }],
          [w],
        );
        this.cursor = { ...this.cursor, metric: intent.metric, fdi: intent.fdi, side: intent.side, siteIndex: intent.siteIndex };
        this.listMetric = intent.metric;
        this.lastListFdi = intent.fdi;
        this.lastListSide = intent.side;
        this.lastListSiteIndex = intent.siteIndex;
        break;
      }
      case 'SET_MOB_TOOTH': {
        const w: VoiceDslSiteWrite = { fdi: intent.fdi, side: 'buccal', siteIndex: 0, metric: 'MOB', value: intent.value };
        this.executeDslOps([{ kind: 'valued_sites', writes: [w] }], [w]);
        this.cursor = { ...this.cursor, metric: 'MOB', fdi: intent.fdi };
        this.listMetric = 'MOB';
        this.lastListFdi = intent.fdi;
        break;
      }
      case 'SET_LIST_VALUE': {
        const w: VoiceDslSiteWrite = {
          fdi: intent.fdi, side: intent.side, siteIndex: intent.siteIndex,
          metric: intent.metric, value: intent.value,
        };
        this.executeDslOps([{ kind: 'valued_sites', writes: [w] }], [w]);
        // Sequential cursor (fdi/side/site) deliberately unmoved: list and
        // sequential dictation of the same metric can alternate, and the
        // route resumes where it left off. No default fill on finish.
        this.cursor = { ...this.cursor, metric: intent.metric };
        this.listMetric = intent.metric;
        this.lastListFdi = intent.fdi; this.lastListSide = intent.side;
        break;
      }
      case 'FILL_LIST_DEFAULT':
        this.fillListDefault(intent.metric);
        break;
      case 'PENDING_CORRECTION':
        this.pendingCorrection = { fdi: intent.fdi, side: intent.side, metric: intent.metric, fillAtCursor: intent.fillAtCursor };
        break;
      case 'QUERY': return this.query(intent.fdi, intent.side, intent.metric);
      default: break;
    }
    return undefined;
  }

  /**
   * If a correction was announced last utterance (17录错了) and this one only
   * carries the corrected values (应该是455 / bare 455), retarget the parsed
   * intents at the pending tooth/group. Anything else (normal dictation,
   * context switch, pause…) is not a continuation: caller clears the pending
   * correction and the utterance parses normally. One-utterance window is
   * the timeout — a stale announcement never hijacks later dictation.
   */
  private resolvePendingCorrection(text: string, intents: VoiceIntent[]): VoiceIntent[] {
    const pending = this.pendingCorrection;
    if (!pending) return intents;
    const t = normalizeVoiceText(text);
    const ts = normalizeVoiceKeepingSeparators(text);
    const continuation = ts.match(/^(?:应该是|改成|改为|是)\s*(.+)$/);
    const bareValues = /^[负零〇一二两三四五六七八九十\d]+度?$/.test(t);
    if (!continuation && !bareValues) return intents;
    const targetMetric = pending.metric ?? this.cursor.metric;
    const values = normalizeValuesForMetric(
      extractVoiceNumbers(continuation ? continuation[1] : ts, {
        metric: targetMetric,
        remainingSites: 3,
      }),
      targetMetric,
    );
    if (!values.length) return intents;
    if (pending.fillAtCursor) return [{ type: 'FILL_SEQUENCE', values }];
    if (pending.fdi) {
      return [{ type: 'CORRECT_TARGET', fdi: pending.fdi, side: pending.side, metric: pending.metric, values }];
    }
    return values.length === 1
      ? [{ type: 'CORRECT_LAST', value: values[0] }]
      : [{ type: 'CORRECT_LAST_GROUP', side: pending.side, metric: pending.metric, values }];
  }

  private createGhostEngine(): VoiceSessionEngine {
    const ghost = new VoiceSessionEngine(this.chart, this.sessionId);
    ghost.cursor = clone(this.cursor);
    ghost.state = this.state;
    ghost.pauseReason = this.pauseReason;
    ghost.lastActivityAt = this.lastActivityAt;
    ghost.lastWrites = clone(this.lastWrites);
    ghost.lastCommitWrites = clone(this.lastCommitWrites);
    ghost.pendingCorrection = this.pendingCorrection ? clone(this.pendingCorrection) : undefined;
    ghost.pendingQuadrant = this.pendingQuadrant;
    ghost.pendingToothList = [...this.pendingToothList];
    ghost.pendingPlanTail = this.pendingPlanTail;
    ghost.pendingRangeFill = this.pendingRangeFill ? clone(this.pendingRangeFill) : undefined;
    ghost.pendingAllDefault = this.pendingAllDefault ? clone(this.pendingAllDefault) : undefined;
    ghost.pendingDegreeTeeth = this.pendingDegreeTeeth ? [...this.pendingDegreeTeeth] : undefined;
    ghost.collectingListTeeth = this.collectingListTeeth;
    ghost.pendingListTeeth = [...this.pendingListTeeth];
    ghost.queryFdi = this.queryFdi;
    ghost.querySide = this.querySide;
    ghost.queryMetric = this.queryMetric;
    ghost.listMetric = this.listMetric;
    ghost.listPolarity = this.listPolarity;
    ghost.lastListFdi = this.lastListFdi;
    ghost.lastListSide = this.lastListSide;
    ghost.lastListSiteIndex = this.lastListSiteIndex;
    ghost.lastRun = this.lastRun ? clone(this.lastRun) : undefined;
    ghost.justWrapped = this.justWrapped;
    return ghost;
  }

  private isControlOnlyPreview(intents: VoiceIntent[]): boolean {
    return intents.length > 0 && intents.every((i) =>
      i.type === 'PAUSE' || i.type === 'END_SESSION' || i.type === 'UNDO' || i.type === 'REDO');
  }

  /** Partial transcript: provisional chart preview (边报边填), committed chart untouched. */
  previewPartial(text: string): { chart: ChartData; event: VoiceProtocolEvent } {
    const event = this.feedPartial(text);
    if (this.state !== 'ACTIVE') return { chart: clone(this.chart), event };
    // Bare FDI-range digits or partial correction head (17 / 17录) must not
    // pre-fill into the preview.
    if (/^[1-4][1-8](?:录|错|改|不|应|号|颊|舌|腭)?$/.test(normalizeVoiceText(text))) {
      return { chart: clone(this.chart), event };
    }
    if (this.isControlOnlyPreview(event.intents)) {
      return { chart: clone(this.chart), event };
    }
    const ghost = this.createGhostEngine();
    const ghostEvent = ghost.feedFinal(text);
    return {
      chart: ghost.chart,
      event: {
        ...event,
        cursor: clone(ghost.cursor),
        ...(ghostEvent.dslText ? { dslText: ghostEvent.dslText } : {}),
        ...(ghostEvent.dslPatches?.length ? { dslPatches: ghostEvent.dslPatches } : {}),
        ...(ghostEvent.dslDiagnostics?.length ? { dslDiagnostics: ghostEvent.dslDiagnostics } : {}),
      },
    };
  }

  /** Replay several pending segment previews in order on committed state, returning chart + cursor + last write. */
  previewPartialsWithCursor(texts: string[]): VoicePreviewResult {
    if (this.state !== 'ACTIVE' || !texts.length) {
      return { chart: clone(this.chart), cursor: clone(this.cursor) };
    }
    const ghost = this.createGhostEngine();
    const prevCommitLen = ghost.lastWrites.length;
    for (const text of texts) {
      if (/^[1-4][1-8](?:录|错|改|不|应|号|颊|舌|腭)?$/.test(normalizeVoiceText(text))) continue;
      const previewIntents = parseVoiceUtterance(text, ghost.parseContext());
      if (this.isControlOnlyPreview(previewIntents)) continue;
      ghost.feedFinal(text);
    }
    const lastWrite = ghost.lastWrites.length > prevCommitLen
      ? ghost.lastCommitWrites[ghost.lastCommitWrites.length - 1]
      : undefined;
    return {
      chart: ghost.chart,
      cursor: clone(ghost.cursor),
      ...(lastWrite ? { lastWrite: { ...lastWrite } } : {}),
    };
  }

  /** Replay several pending segment previews in order on committed state. */
  previewPartials(texts: string[]): ChartData {
    return this.previewPartialsWithCursor(texts).chart;
  }

  private parseContext() {
    return {
      metric: this.cursor.metric, fdi: this.cursor.fdi, side: this.cursor.side,
      siteIndex: this.cursor.siteIndex, direction: this.cursor.direction,
      quadrant: this.pendingQuadrant, listMetric: this.listMetric,
      listFdi: this.lastListFdi, listSide: this.lastListSide,
      listSiteIndex: this.lastListSiteIndex, listPolarity: this.listPolarity,
      queryFdi: this.queryFdi, querySide: this.querySide, queryMetric: this.queryMetric,
      hasPendingToothList: this.pendingToothList.length > 0,
      pendingPlanTail: this.pendingPlanTail,
      pendingRangeFill: this.pendingRangeFill,
      pendingAllDefault: this.pendingAllDefault,
      collectingListTeeth: this.collectingListTeeth,
      pendingListTeeth: this.pendingListTeeth,
      pendingDegreeTeeth: this.pendingDegreeTeeth,
    };
  }

  /** Partial transcript: provisional intents only, chart untouched.
   *  Recognized text is auxiliary auto-pause activity (audio RMS is
   *  primary, via noteAudioActivity). */
  feedPartial(text: string, now: number = Date.now()): VoiceProtocolEvent {
    if (this.readOnly) {
      return {
        schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq + 1,
        revision: 1, commitState: 'ROLLED_BACK', kind: 'PARTIAL_INTENT',
        intents: [{ type: 'IGNORE', reason: 'chitchat' }], state: this.state,
        connectionAction: 'none', cursor: clone(this.cursor), readOnlyBlocked: true,
        source: 'voice_system',
      };
    }
    if (text.trim()) this.noteAudioActivity(now);
    const intents = this.resolvePendingCorrection(text, parseVoiceUtterance(text, this.parseContext()));
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq + 1,
      revision: 1, commitState: 'PROVISIONAL', kind: 'PARTIAL_INTENT',
      intents, state: this.state, connectionAction: 'none',
      pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
      cursor: clone(this.cursor),
    };
  }

  /** Final transcript: commit as one undoable transaction. */
  feedFinal(text: string, now: number = Date.now()): VoiceProtocolEvent {
    // M3 read-only hard gate: block wake, control, and writes entirely.
    if (this.readOnly) {
      return this.makeReadOnlyBlockedEvent(now);
    }
    // Check pending confirmation timeout before parsing this utterance.
    if (this.pendingConfirm) {
      this.checkPendingTimeout(now);
    }
    // Handle active pending confirmation (cancel / confirm / smart supersede).
    if (this.pendingConfirm && this.state === 'ACTIVE') {
      const pending = this.pendingConfirm;
      if (matchCancelCommand(text)) {
        return this.cancelPending('rejected', now)!;
      }
      if (pending.canConfirm && matchConfirmCommand(text, pending.kind)) {
        return this.confirmPending(now)!;
      }
      // Pause/End/Undo remain immediately usable even while pending.
      const quickControl = parseVoiceUtterance(text, this.parseContext());
      const isControl = quickControl.some((i) =>
        i.type === 'PAUSE' || i.type === 'END_SESSION' || i.type === 'UNDO',
      );
      if (isControl) {
        this.cancelPending('superseded', now);
      } else if (pending.kind === 'high_risk') {
        // High-risk pending MUST NOT be silently superseded or confirmed by single-char words.
        this.utteranceSeq++;
        return {
          schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq,
          revision: 1, commitState: 'NEEDS_CONFIRM', kind: 'STATE',
          intents: [{ type: 'IGNORE', reason: 'chitchat' }],
          state: this.state, connectionAction: 'none',
          cursor: clone(this.cursor), pendingAction: pending,
          riskLevel: 'high', riskFindings: pending.riskFindings,
          source: pending.source,
        };
      } else if (
        pending.kind === 'low_confidence' &&
        quickControl.length > 0 &&
        !quickControl.every((i) => i.type === 'IGNORE')
      ) {
        // Smart re-dictation supersede: clear old low-conf suspend and execute new utterance.
        this.cancelPending('superseded', now);
      }
    }
    // Recognized text while ACTIVE resets the auto-pause idle timer
    // (auxiliary signal; speech-level RMS via noteAudioActivity is primary).
    if (this.state === 'ACTIVE' && text.trim()) this.lastActivityAt = now;
    const preCursorForRisk = clone(this.cursor);
    const prevPendingCorrection = this.pendingCorrection;
    const intents = this.state === 'ACTIVE'
      ? this.resolvePendingCorrection(text, parseVoiceUtterance(text, this.parseContext()))
      : parseVoiceUtterance(text, this.parseContext());
    // One-utterance windows: consumed above or expired, cleared before applying
    // (which may set a fresh pending window).
    this.pendingCorrection = undefined;
    this.pendingQuadrant = undefined;
    this.pendingPlanTail = false;
    this.pendingRangeFill = undefined;
    this.pendingAllDefault = undefined;
    this.pendingDegreeTeeth = undefined;
    // Clear multi-utterance tooth collectors if this utterance is unrelated.
    const keepsToothList = intents.some((i) => i.type === 'PENDING_TOOTH_LIST' || i.type === 'MARK_TOOTH_TYPE' || (i.type === 'IGNORE' && i.reason === 'chitchat'));
    if (!keepsToothList && this.pendingToothList.length) this.pendingToothList = [];
    const keepsListTeeth = intents.some((i) => i.type === 'PENDING_LIST_TEETH' || i.type === 'SET_LIST_TEETH' || (i.type === 'SET_CONTEXT' && i.holdListTeeth) || (i.type === 'IGNORE' && i.reason === 'chitchat'));
    if (!keepsListTeeth && (this.collectingListTeeth || this.pendingListTeeth.length)) {
      this.collectingListTeeth = false;
      this.pendingListTeeth = [];
    }
    this.utteranceSeq++;
    // Switching metric or ending the session with an exception list open
    // fills nothing: unreported sites/teeth stay null until an explicit
    // 其他位点阴性-style sentence defaults them.
    let answer: string | undefined;
    let kind: VoiceProtocolEvent['kind'] = 'FINAL_INTENT';
    let commitState: VoiceCommitState = 'COMMITTED';
    let eventDslText: string | undefined;
    let eventDslPatches: ChartPatchOp[] | undefined;
    let eventDslDiagnostics: DslDiagnostic[] | undefined;
    let eventRiskLevel: VoiceRiskLevel | undefined;
    let eventRiskFindings: VoiceRiskFinding[] | undefined;
    let eventPendingAction: VoicePendingAction | null | undefined;
    let eventLowConfReason: VoiceLowConfReason | undefined;
    const isUndoRedo = intents.some((i) => i.type === 'UNDO' || i.type === 'REDO');
    const prevState: VoiceSessionState = this.state;
    // Standby/pause gate: cloud is disconnected and only the local model
    // watches for the wake word, so nothing here may fill the chart.
    // STANDBY admits only the full wake word 小周小周 (homophone-tolerant);
    // PAUSED also admits 小周继续 and 结束. A bare 继续 resumes nothing
    // (false-trigger guard, user ruling 2026-12-27); 小周继续 does not
    // wake STANDBY. Everything else is chitchat.
    if (this.state !== 'ACTIVE') {
      const wake = isWakeWord(text);
      const resume = this.state === 'PAUSED' && isResumeWord(text);
      const admitted = wake || resume
        || (this.state === 'PAUSED'
          && intents.some((i) => i.type === 'END_SESSION'));
      if (!admitted) {
        return {
          schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
          commitState: 'ROLLED_BACK', kind: 'STATE', intents: [{ type: 'IGNORE', reason: 'chitchat' }],
          state: this.state, connectionAction: 'none',
          pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
          cursor: clone(this.cursor),
        };
      }
      // Apply only the state intents; any dictation riding along in the
      // same local segment is dropped (it was heard offline, not dictated
      // into the now-connecting cloud session).
      for (const intent of intents) {
        if (intent.type === 'WAKE' || intent.type === 'RESUME' || intent.type === 'END_SESSION') {
          if (intent.type === 'WAKE' && !wake) continue;
          if (intent.type === 'RESUME' && !resume) continue;
          this.apply(intent);
        }
      }
      // Entering ACTIVE (wake/resume) starts the auto-pause idle timer;
      // 结束 to STANDBY clears it.
      this.lastActivityAt = (this.state as VoiceSessionState) === 'ACTIVE' ? now : null;
      return {
        schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
        commitState: 'COMMITTED', kind: 'STATE', intents, state: this.state,
        connectionAction: (this.state as VoiceSessionState) === 'ACTIVE' ? 'connect' : 'none',
        pauseReason: this.state === 'PAUSED' ? this.pauseReason : undefined,
        cursor: clone(this.cursor),
      };
    }
    if (isUndoRedo) {
      const undo = intents.some((i) => i.type === 'UNDO');
      this.applyHistoryStep(undo, text, now);
      kind = 'ROLLBACK';
    } else {
      const writes = intents.some((i) => ['FILL_SEQUENCE', 'FILL_DEFAULT', 'FILL_RANGE', 'CORRECT_LAST', 'CORRECT_LAST_GROUP', 'CORRECT_TARGET', 'MARK_TOOTH_TYPE', 'SET_LIST_SITE', 'SET_LIST_TEETH', 'SET_MOB_TOOTH', 'SET_LIST_VALUE', 'FILL_LIST_DEFAULT', 'CLEAR_TOOTH', 'CLEAR_ALL'].includes(i.type));
      const calibratedText = normalizeVoiceTranscript(text);
      const hasContextShiftInSentence = intents.some((i) => i.type === 'SET_CONTEXT');
      const remSitesForCheck = hasContextShiftInSentence
        ? 3
        : computeRemainingSites(preCursorForRisk.siteIndex, preCursorForRisk.direction);
      const seqMetricForCheck = intents.find((i): i is Extract<VoiceIntent, { type: 'SET_CONTEXT' }> => i.type === 'SET_CONTEXT')?.metric ?? preCursorForRisk.metric;
      const preWriteLowConf = writes
        ? detectLowConfidenceSignal({
            rawText: text,
            calibratedText,
            intents,
            metric: seqMetricForCheck,
            remainingSites: remSitesForCheck,
          })
        : null;
      const preSnapshot = writes ? {
        chart: clone(this.chart),
        cursor: clone(this.cursor),
        lastWrites: clone(this.lastWrites),
        lastCommitWrites: clone(this.lastCommitWrites),
        listMetric: this.listMetric,
        listPolarity: this.listPolarity,
        lastListFdi: this.lastListFdi,
        lastListSide: this.lastListSide,
        lastListSiteIndex: this.lastListSiteIndex,
        lastRun: this.lastRun ? clone(this.lastRun) : undefined,
        justWrapped: this.justWrapped,
        pendingToothList: [...this.pendingToothList],
        collectingListTeeth: this.collectingListTeeth,
        pendingListTeeth: [...this.pendingListTeeth],
        queryFdi: this.queryFdi,
        querySide: this.querySide,
        queryMetric: this.queryMetric,
      } : null;
      const restorePreSnapshot = () => {
        if (!preSnapshot) return;
        this.chart = preSnapshot.chart;
        this.cursor = preSnapshot.cursor;
        this.lastWrites = preSnapshot.lastWrites;
        this.lastCommitWrites = preSnapshot.lastCommitWrites;
        this.listMetric = preSnapshot.listMetric;
        this.listPolarity = preSnapshot.listPolarity;
        this.lastListFdi = preSnapshot.lastListFdi;
        this.lastListSide = preSnapshot.lastListSide;
        this.lastListSiteIndex = preSnapshot.lastListSiteIndex;
        this.lastRun = preSnapshot.lastRun;
        this.justWrapped = preSnapshot.justWrapped;
        this.pendingToothList = preSnapshot.pendingToothList;
        this.collectingListTeeth = preSnapshot.collectingListTeeth;
        this.pendingListTeeth = preSnapshot.pendingListTeeth;
        this.queryFdi = preSnapshot.queryFdi;
        this.querySide = preSnapshot.querySide;
        this.queryMetric = preSnapshot.queryMetric;
      };
      const collector: UtteranceDslCollector | null = writes
        ? { lines: [], patches: [], writes: [], affectedTeeth: new Set<number>(), diagnostics: [], failed: false }
        : null;
      this.activeDslCollector = collector;
      try {
        for (const intent of intents) {
          if (intent.type === 'PENDING_CORRECTION' && prevPendingCorrection && !writes) {
            this.pendingCorrection = {
              fdi: intent.fdi ?? prevPendingCorrection.fdi,
              side: intent.side ?? prevPendingCorrection.side,
              metric: intent.metric ?? prevPendingCorrection.metric,
              fillAtCursor: intent.fillAtCursor ?? prevPendingCorrection.fillAtCursor,
            };
            continue;
          }
          const a = this.apply(intent);
          if (a) answer = answer ? `${answer}；${a}` : a;
        }
      } finally {
        this.activeDslCollector = null;
      }
      if (collector && preSnapshot) {
        const compiledText = collector.lines.join('\n');
        if (collector.failed) {
          // Atomic rollback of entire utterance if DSL core rejects any op.
          restorePreSnapshot();
          commitState = 'ROLLED_BACK';
          eventDslText = compiledText || undefined;
          eventDslDiagnostics = collector.diagnostics;
          eventLowConfReason = 'DSL_REJECTED';
          this.auditLog.push({
            utteranceId: this.utteranceSeq,
            timestamp: now,
            kind: 'rejected',
            dslSource: 'voice',
            dslVersion: DSL_MAJOR_VERSION,
            dslText: compiledText,
            patchCount: 0,
            affectedTeeth: [],
            extensionsUsed: [],
            diagnostics: collector.diagnostics,
          });
        } else if (
          preWriteLowConf &&
          (preWriteLowConf.reason === 'SITE_COUNT_MISMATCH' ||
            preWriteLowConf.reason === 'LONG_NUMBER_BURST')
        ) {
          // P7A: Hold chart & cursor untouched and suspend for re-dictation or explicit confirm.
          // If the mismatched burst would ALSO trigger high risk (e.g. >3 teeth overwritten),
          // escalate to high_risk so weak single-word confirms cannot bypass H1–H3!
          const trialRisk = assessVoiceWriteRisk({
            preChart: preSnapshot.chart,
            postChart: this.chart,
            patches: collector.patches,
            intentTypes: intents.map((i) => i.type),
            recentSiteEdits: this.recentSiteEdits,
            now,
          });
          const postCursor = clone(this.cursor);
          const postWrites = collector.writes.map((w) => ({ ...w }));
          const candidateTeeth = [...collector.affectedTeeth].sort((a, b) => a - b);
          restorePreSnapshot();
          commitState = 'NEEDS_CONFIRM';
          eventLowConfReason = preWriteLowConf.reason;
          eventRiskLevel = trialRisk.level;
          if (trialRisk.findings.length) eventRiskFindings = trialRisk.findings;
          eventDslText = compiledText || undefined;
          const escalatedHigh = trialRisk.level === 'high';
          const reasonParts = [preWriteLowConf.message];
          if (escalatedHigh) {
            reasonParts.push(...trialRisk.findings.filter((f) => f.level === 'high').map((f) => f.message));
          }
          eventPendingAction = this.setPendingAction(
            {
              kind: escalatedHigh ? 'high_risk' : 'low_confidence',
              reasonCode: escalatedHigh
                ? trialRisk.findings.find((f) => f.level === 'high')?.code ?? preWriteLowConf.reason
                : preWriteLowConf.reason,
              reasonText: reasonParts.join('；'),
              rawText: text,
              calibratedText,
              candidateDsl: compiledText || undefined,
              candidateSummary: candidateTeeth.length
                ? `涉及 ${candidateTeeth.join('、')}`
                : undefined,
              affectedTeeth: candidateTeeth,
              canConfirm: Boolean(compiledText),
              source: 'voice_rule',
              riskFindings: trialRisk.findings.length ? trialRisk.findings : undefined,
              postCursor,
              postWrites,
            },
            now,
          );
        } else {
          // Unified risk grading (Low / Medium / High) on committed patches.
          const risk = assessVoiceWriteRisk({
            preChart: preSnapshot.chart,
            postChart: this.chart,
            patches: collector.patches,
            intentTypes: intents.map((i) => i.type),
            recentSiteEdits: this.recentSiteEdits,
            now,
          });
          eventRiskLevel = risk.level;
          if (risk.findings.length) eventRiskFindings = risk.findings;
          if (risk.level === 'high' && compiledText) {
            const postCursor = clone(this.cursor);
            const postWrites = collector.writes.map((w) => ({ ...w }));
            const candidateTeeth = [...collector.affectedTeeth].sort((a, b) => a - b);
            const highMsgs = risk.findings.filter((f) => f.level === 'high').map((f) => f.message);
            restorePreSnapshot();
            commitState = 'NEEDS_CONFIRM';
            eventDslText = compiledText;
            eventDslPatches = collector.patches;
            eventPendingAction = this.setPendingAction(
              {
                kind: 'high_risk',
                reasonCode: risk.findings.find((f) => f.level === 'high')?.code ?? 'HIGH_RISK',
                reasonText: highMsgs.join('；') || '高风险操作需二次确认',
                rawText: text,
                calibratedText,
                candidateDsl: compiledText,
                candidateSummary: highMsgs.join('；'),
                affectedTeeth: candidateTeeth,
                canConfirm: true,
                source: 'voice_rule',
                riskFindings: risk.findings,
                postCursor,
                postWrites,
              },
              now,
            );
          } else {
            if (collector.writes.length) {
              this.lastCommitWrites = collector.writes.map((w) => ({ ...w }));
            }
            if (compiledText) {
              this.recordRevisionWrites(collector.patches, now);
            }
            this.undoStack.push({
              chart: preSnapshot.chart,
              cursor: preSnapshot.cursor,
              label: text,
              lastWrites: preSnapshot.lastWrites,
              lastCommitWrites: preSnapshot.lastCommitWrites,
              listMetric: preSnapshot.listMetric,
              lastListFdi: preSnapshot.lastListFdi,
              lastListSide: preSnapshot.lastListSide,
              lastListSiteIndex: preSnapshot.lastListSiteIndex,
              dslText: compiledText || undefined,
              patches: clone(collector.patches),
            });
            this.redoStack = [];
            if (compiledText) {
              eventDslText = compiledText;
              eventDslPatches = collector.patches;
              if (collector.diagnostics.length) eventDslDiagnostics = collector.diagnostics;
              this.auditLog.push({
                utteranceId: this.utteranceSeq,
                timestamp: now,
                kind: 'apply',
                dslSource: 'voice',
                dslVersion: DSL_MAJOR_VERSION,
                dslText: compiledText,
                patchCount: collector.patches.length,
                affectedTeeth: [...collector.affectedTeeth].sort((a, b) => a - b),
                extensionsUsed: [],
                riskLevel: risk.level,
                ...(collector.diagnostics.length ? { diagnostics: collector.diagnostics } : {}),
              });
            }
          }
        }
      } else if (!writes) {
        const nonWriteLowConf = detectLowConfidenceSignal({
          rawText: text,
          calibratedText,
          intents,
          metric: preCursorForRisk.metric,
          remainingSites: computeRemainingSites(preCursorForRisk.siteIndex, preCursorForRisk.direction),
        });
        if (nonWriteLowConf) {
          eventLowConfReason = nonWriteLowConf.reason;
        }
      }
      if (answer) kind = 'QUERY_ANSWER';
    }
    if (this.state !== 'ACTIVE') this.lastActivityAt = null;
    return {
      schemaVersion: 1, sessionId: this.sessionId, utteranceId: this.utteranceSeq, revision: 1,
      commitState, kind, intents, answer, state: this.state,
      // 暂停/结束 disconnect cloud (stop quota burn, local wake watch only).
      connectionAction: prevState === 'ACTIVE' && this.state !== 'ACTIVE' ? 'disconnect' : 'none',
      pauseReason: (this.state as VoiceSessionState) === 'PAUSED' ? this.pauseReason : undefined,
      cursor: clone(this.cursor),
      ...(eventDslText !== undefined ? { dslText: eventDslText } : {}),
      ...(eventDslPatches !== undefined ? { dslPatches: eventDslPatches } : {}),
      ...(eventDslDiagnostics !== undefined ? { dslDiagnostics: eventDslDiagnostics } : {}),
      ...(eventRiskLevel !== undefined ? { riskLevel: eventRiskLevel } : {}),
      ...(eventRiskFindings !== undefined ? { riskFindings: eventRiskFindings } : {}),
      ...(eventPendingAction !== undefined ? { pendingAction: eventPendingAction } : {}),
      ...(eventLowConfReason !== undefined ? { lowConfReason: eventLowConfReason } : {}),
      source: 'voice_rule',
    };
  }
}

/**
 * Segment aligner between streaming partials and offline segment finals.
 *
 * Field failure (build.39): zipformer partials duplicate digit tokens
 * (3 spoken digits -> 5-7 previewed), so previewing the raw partial filled
 * too many cells, then the clean SenseVoice segment final cleared the
 * preview and the cursor visibly jumped back. Fixes, per segment seq:
 * - preview only the stable prefix (longest common prefix of the last two
 *   partial frames), never the jittering tail;
 * - cap a segment preview at one tooth group (first 3 digit tokens) so a
 *   duplicate-token burst can never push the preview cursor past one tooth;
 *   the final still commits the whole clean segment;
 * - commit is idempotent per seq (replaces same-text/800ms dedup, which
 *   swallowed legitimate repeated groups like 333 followed by 333);
 * - late partials for an already-committed seq are dropped, and previews of
 *   later seqs survive an earlier segment commit (replayed on the new
 *   committed snapshot instead of being cleared wholesale).
 */
const PREVIEW_SINGLE_CHINESE_DIGIT = new Set('零〇一二两三四五六七八九'.split(''));

/**
 * Cap a streaming partial preview to at most `maxDigits` spoken values (not
 * raw characters), so two-digit PD/GM values like "十二" or "10 12 9" are not
 * cut in half while duplicate single-digit bursts ("三三四四三三四") still cap.
 */
export function capPreviewText(text: string, maxDigits = 3): string {
  let values = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '负' || ch === '-' || ch === '−') {
      continue;
    }
    if (ch === '十') {
      values++;
      if (values > maxDigits) {
        let cut = i;
        while (cut > 0 && (text[cut - 1] === '负' || text[cut - 1] === '-' || text[cut - 1] === '−')) cut--;
        return text.slice(0, cut);
      }
      if (NONZERO_DIGITS[text[i + 1]] !== undefined) i++;
      continue;
    }
    if (PREVIEW_SINGLE_CHINESE_DIGIT.has(ch)) {
      values++;
      if (values > maxDigits) {
        let cut = i;
        while (cut > 0 && (text[cut - 1] === '负' || text[cut - 1] === '-' || text[cut - 1] === '−')) cut--;
        return text.slice(0, cut);
      }
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      // Separated 2-digit Arabic value in 10..19 counts as one spoken value.
      const next = text[i + 1];
      const afterNext = text[i + 2];
      const isTwoDigitTeen =
        ch === '1' &&
        next !== undefined &&
        next >= '0' &&
        next <= '9' &&
        (afterNext === undefined || afterNext < '0' || afterNext > '9');
      values++;
      if (values > maxDigits) {
        let cut = i;
        while (cut > 0 && (text[cut - 1] === '负' || text[cut - 1] === '-' || text[cut - 1] === '−')) cut--;
        return text.slice(0, cut);
      }
      if (isTwoDigitTeen) i++;
    }
  }
  return text;
}

function commonPrefix(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i);
}

export class VoicePreviewAligner {
  private lastCommittedSeq = 0;
  private committedSeqs = new Set<number>();
  private frames = new Map<number, string>();
  private previews = new Map<number, string>();

  reset(): void {
    this.lastCommittedSeq = 0;
    this.committedSeqs.clear();
    this.frames.clear();
    this.previews.clear();
  }

  /** Feed a streaming partial; returns the capped stable preview text or null if stale. */
  feedPartial(seq: number, text: string): string | null {
    if (seq <= this.lastCommittedSeq || this.committedSeqs.has(seq)) return null;
    const prev = this.frames.get(seq);
    this.frames.set(seq, text);
    if (prev === undefined) return null; // need two frames to know what is stable
    const stable = capPreviewText(commonPrefix(prev, text));
    if (!stable.trim()) return null;
    this.previews.set(seq, stable);
    return stable;
  }

  /** Mark a segment final committed. False = duplicate seq, caller must not re-apply. */
  commit(seq: number): boolean {
    if (this.committedSeqs.has(seq)) return false;
    this.committedSeqs.add(seq);
    if (seq > this.lastCommittedSeq) this.lastCommittedSeq = seq;
    this.frames.delete(seq);
    this.previews.delete(seq);
    return true;
  }

  /** Pending previews (seq > committed), in seq order, for replay on committed state. */
  pendingPreviews(): string[] {
    return [...this.previews.entries()]
      .filter(([seq]) => seq > this.lastCommittedSeq)
      .sort((a, b) => a[0] - b[0])
      .map(([, text]) => text);
  }
}
