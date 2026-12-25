/**
 * Deterministic ASR homophone normalization for dental periodontal dictation.
 *
 * Adapted from feat/voice-phase1 (VOICE_HOMOPHONES) for the mobile app layer
 * without touching the @kqstone/perio-chart npm package. Wake/control words
 * (e.g. 小周小周 / 撤销) are intentionally excluded.
 */
export const VOICE_HOMOPHONES: Readonly<Record<string, string>> = {
  // Clinic sample homophones (feat/voice-phase1).
  '夹侧': '颊侧',
  '加侧': '颊侧',
  '额侧': '腭侧',
  '蛇侧': '舌侧',
  '手册': '舌侧',
  '进中': '近中',
  '远终': '远中',
  '军班': '菌斑',
  '均班': '菌斑',
  '菌班': '菌斑',
  '送动度': '松动度',
  '生动度': '松动度',
  '松动毒': '松动度',
  '根本差': '根分叉',
  '根分差': '根分叉',
  '跟分叉': '根分叉',
  '太冷初写': '探诊出血',
  '探针出血': '探诊出血',
  '探诊出雪': '探诊出血',
  '牙银退缩': '牙龈退缩',
  '牙龈退宿': '牙龈退缩',
  '二堵': '二度',
  '一堵': '一度',
  // SenseVoice pass errors observed in clinic sample recordings (2026-12-22).
  '舌测': '舌侧',
  '颊测': '颊侧',
  '根本擦': '根分叉',
  '根分擦': '根分叉',
  '牙椎带': '牙周袋',
  '牙周带': '牙周袋',
  '下骨': '下五',
  '上骨': '上五',
  '上期': '上七',
  '下期': '下七',
  '缺十': '缺失',
  '缺是': '缺失',
  '假侧': '颊侧',
  '夹车': '颊侧',
  '额车': '腭侧',
  '种子体': '种植体',
  '又上': '右上',
  '太能出血': '探诊出血',
  '牙龈园': '牙龈缘',
  '均斑': '菌斑',
  '鸟椎': '牙周',
  '牙椎': '牙周',
  // Additional fixes retained from the original mobile rule normalizer.
  '林面': '邻面',
  '军斑': '菌斑',
  '根分插': '根分叉',
  '探针深度': '探诊深度',
  '深度度': '深度',
};

// Sort longest keys first so longer terms (e.g. 牙椎带) match before shorter prefixes (牙椎).
const SORTED_HOMOPHONE_ENTRIES: ReadonlyArray<readonly [string, string]> = Object.entries(
  VOICE_HOMOPHONES,
).sort((a, b) => b[0].length - a[0].length);

/**
 * Normalize ASR transcript deterministically for display and LLM input.
 * - Preserves all ASCII digits, signs, ranges (e.g. 5-8, -2), decimal points, and punctuation.
 * - Collapses 3+ repeated identical Chinese characters (stutter) without touching repeated digits (e.g. 333).
 * - Applies dental homophone replacements longest-key-first.
 */
export function normalizeVoiceText(raw: string): string {
  if (!raw) return '';
  let out = raw.replace(/([\u4e00-\u9fa5])\1{2,}/g, '$1');
  for (const [wrong, right] of SORTED_HOMOPHONE_ENTRIES) {
    if (out.includes(wrong)) {
      out = out.split(wrong).join(right);
    }
  }
  return out;
}
