// @ts-nocheck — compiled by AssemblyScript (`asc`), not tsc.
/**
 * Zero-capability WebAssembly (`wasm-v1`) implementation of PerioDSL 2.0
 * extension `perio-dsl-rules` v1.0.0.
 *
 * Declarative clinical rule engine (strictly for teaching/demos/simulation):
 *   @ext.perio-dsl-rules.apply [<teeth>] [<site>] <cond> => <action>... [; <rule2>...]
 *
 * Features:
 * - Numeric comparisons (`>`, `>=`, `<`, `<=`, `=`, `!=`) on PD, GM, CAL (PD+GM),
 *   MOB, KTW, FURC; boolean checks on PI, BOP, SUP.
 * - Null preservation: null values never match conditions; CAL is null if either
 *   PD or GM is null.
 * - PI 4-site [M, B, D, L] -> BOP 6-site mapping: M->MB+ML, B->BC, D->DB+DL, L->LC.
 * - Explicit BOP/SUP rule actions initialize ONLY the triggered side if null.
 * - Multi-root non-implant guard for FURC (single-rooted teeth & implants skipped).
 * - Multi-rule sequential execution with later-rule override.
 *
 * Security & memory:
 * - Zero host imports.
 * - `--initialMemory 4 --maximumMemory 16` (256 KiB initial, 1 MiB hard cap).
 * - Fixed static buffers; zero heap allocations per `ext_call`.
 */

export function abortTrap(_message: usize, _fileName: usize, _line: u32, _column: u32): void {
  unreachable();
}

const BUF_CAP: i32 = 65536;
const IN_BUF = new StaticArray<u8>(BUF_CAP);
const OUT_BUF = new StaticArray<u8>(BUF_CAP);

let outLen: i32 = 0;

export function ext_reset(): void {
  outLen = 0;
}

export function ext_alloc(len: i32): i32 {
  if (len < 0 || len > BUF_CAP) unreachable();
  return <i32>changetype<usize>(IN_BUF);
}

export function ext_out_ptr(): i32 {
  return <i32>changetype<usize>(OUT_BUF);
}

// ---------------------------------------------------------------------------
// Output byte writers (zero heap alloc)
// ---------------------------------------------------------------------------
@inline
function outByte(b: i32): void {
  if (outLen >= BUF_CAP) unreachable();
  unchecked((OUT_BUF[outLen] = <u8>b));
  outLen += 1;
}

function outAscii(s: string): void {
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      outByte(c);
    } else if (c < 0x800) {
      outByte(0xc0 | (c >> 6));
      outByte(0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      const c2 = s.charCodeAt(i + 1);
      const cp = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00));
      outByte(0xf0 | (cp >> 18));
      outByte(0x80 | ((cp >> 12) & 0x3f));
      outByte(0x80 | ((cp >> 6) & 0x3f));
      outByte(0x80 | (cp & 0x3f));
      i += 1;
    } else {
      outByte(0xe0 | (c >> 12));
      outByte(0x80 | ((c >> 6) & 0x3f));
      outByte(0x80 | (c & 0x3f));
    }
  }
}

function outUtf8StrLit(s: string): void {
  outByte(34);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c == 34) { outByte(92); outByte(34); }
    else if (c == 92) { outByte(92); outByte(92); }
    else if (c == 10) { outByte(92); outByte(110); }
    else if (c == 13) { outByte(92); outByte(114); }
    else if (c == 9) { outByte(92); outByte(116); }
    else if (c < 0x80) outByte(c);
    else if (c < 0x800) { outByte(0xc0 | (c >> 6)); outByte(0x80 | (c & 0x3f)); }
    else { outByte(0xe0 | (c >> 12)); outByte(0x80 | ((c >> 6) & 0x3f)); outByte(0x80 | (c & 0x3f)); }
  }
  outByte(34);
}

const DIGIT_BUF = new StaticArray<u8>(16);
function outU32(val: u32): void {
  if (val == 0) { outByte(48); return; }
  let v = val;
  let n = 0;
  while (v > 0) {
    unchecked((DIGIT_BUF[n] = <u8>(48 + (v % 10))));
    n += 1;
    v /= 10;
  }
  for (let i = n - 1; i >= 0; i--) outByte(<i32>unchecked(DIGIT_BUF[i]));
}

function outI32(val: i32): void {
  if (val < 0) { outByte(45); outU32(<u32>(-<i64>val)); }
  else outU32(<u32>val);
}

// ---------------------------------------------------------------------------
// Depth-aware byte-level JSON scanner (zero heap alloc)
// ---------------------------------------------------------------------------
const RAW_SCRATCH_CAP: i32 = 2048;
const rawScratch = new StaticArray<u8>(RAW_SCRATCH_CAP);
let rawScratchLen: i32 = 0;
let tokStart: i32 = 0;
let tokEnd: i32 = 0;

@inline
function isWs(b: i32): bool {
  return b == 32 || b == 9 || b == 10 || b == 13;
}

@inline
function toLowerAscii(b: i32): i32 {
  return b >= 65 && b <= 90 ? b + 32 : b;
}

function matchKeyAt(base: i32, pos: i32, key: string): bool {
  const n = key.length;
  for (let i = 0; i < n; i++) {
    if (<i32>load<u8>(base + pos + i) != key.charCodeAt(i)) return false;
  }
  return <i32>load<u8>(base + pos + n) == 34;
}

function spanEqualsAscii(base: i32, start: i32, end: i32, lit: string): bool {
  const n = lit.length;
  if (end - start != n) return false;
  for (let i = 0; i < n; i++) {
    if (<i32>load<u8>(base + start + i) != lit.charCodeAt(i)) return false;
  }
  return true;
}

function spanEqLower(base: i32, s: i32, e: i32, lit: string): bool {
  const n = lit.length;
  if (e - s != n) return false;
  for (let i = 0; i < n; i++) {
    if (toLowerAscii(<i32>load<u8>(base + s + i)) != lit.charCodeAt(i)) return false;
  }
  return true;
}

function skipJsonValueAt(base: i32, p: i32, end: i32): i32 {
  let i = p;
  while (i < end && isWs(<i32>load<u8>(base + i))) i += 1;
  if (i >= end) return end;
  const b = <i32>load<u8>(base + i);
  if (b == 34) {
    i += 1;
    while (i < end) {
      const c = <i32>load<u8>(base + i);
      if (c == 92) { i += 2; continue; }
      if (c == 34) return i + 1;
      i += 1;
    }
    return end;
  }
  if (b == 123 || b == 91) {
    let depth: i32 = 1;
    i += 1;
    while (i < end && depth > 0) {
      const c = <i32>load<u8>(base + i);
      if (c == 34) {
        i += 1;
        while (i < end) {
          const s = <i32>load<u8>(base + i);
          if (s == 92) { i += 2; continue; }
          if (s == 34) { i += 1; break; }
          i += 1;
        }
        continue;
      }
      if (c == 123 || c == 91) depth += 1;
      else if (c == 125 || c == 93) depth -= 1;
      i += 1;
    }
    return i;
  }
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    if (c == 44 || c == 125 || c == 93 || isWs(c)) break;
    i += 1;
  }
  return i;
}

function findDirectKey(base: i32, objStart: i32, objEnd: i32, key: string): i32 {
  let i = objStart;
  while (i < objEnd && isWs(<i32>load<u8>(base + i))) i += 1;
  if (i >= objEnd || <i32>load<u8>(base + i) != 123) return -1;
  i += 1;
  const klen = key.length;
  while (i < objEnd) {
    while (i < objEnd && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= objEnd || <i32>load<u8>(base + i) == 125) return -1;
    if (<i32>load<u8>(base + i) != 34) return -1;
    const isMatch = i + 1 + klen < objEnd && matchKeyAt(base, i + 1, key);
    i = skipJsonValueAt(base, i, objEnd);
    while (i < objEnd && isWs(<i32>load<u8>(base + i))) i += 1;
    if (i >= objEnd || <i32>load<u8>(base + i) != 58) return -1;
    i += 1;
    while (i < objEnd && isWs(<i32>load<u8>(base + i))) i += 1;
    if (isMatch) return i;
    i = skipJsonValueAt(base, i, objEnd);
  }
  return -1;
}

function readIntAt(base: i32, p: i32, end: i32, fallback: i32): i32 {
  if (p < 0 || p >= end) return fallback;
  let i = p;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) { neg = true; i += 1; }
  let hasDigit = false;
  let v: i64 = 0;
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    if (c < 48 || c > 57) break;
    hasDigit = true;
    v = v * 10 + (c - 48);
    i += 1;
  }
  if (!hasDigit) return fallback;
  return neg ? <i32>(-v) : <i32>v;
}

function findStringSpanAt(base: i32, p: i32, end: i32): bool {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 34) return false;
  tokStart = p + 1;
  let i = p + 1;
  while (i < end) {
    const b = <i32>load<u8>(base + i);
    if (b == 92) { i += 2; continue; }
    if (b == 34) { tokEnd = i; return true; }
    i += 1;
  }
  return false;
}

function decodeStringAt(base: i32, p: i32, end: i32): i32 {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 34) return -1;
  rawScratchLen = 0;
  let i = p + 1;
  while (i < end) {
    const b = <i32>load<u8>(base + i);
    if (b == 34) break;
    if (b == 92 && i + 1 < end) {
      const n = <i32>load<u8>(base + i + 1);
      let ch = n;
      if (n == 110) ch = 10;
      else if (n == 114) ch = 13;
      else if (n == 116) ch = 9;
      if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>ch)); rawScratchLen += 1; }
      i += 2;
      continue;
    }
    if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>b)); rawScratchLen += 1; }
    i += 1;
  }
  return rawScratchLen;
}

// ---------------------------------------------------------------------------
// 32-tooth working chart arrays
// ---------------------------------------------------------------------------
const SENTINEL_NULL: i32 = -9999;

const tType = new StaticArray<u8>(32); // 0=natural,1=implant,2=crown,3=bridge,4=removable,5=missing
const tPdB = new StaticArray<i32>(96);
const tPdL = new StaticArray<i32>(96);
const tGmB = new StaticArray<i32>(96);
const tGmL = new StaticArray<i32>(96);
const tMob = new StaticArray<i32>(32);
const tKtw = new StaticArray<i32>(32);
const tFurcB = new StaticArray<i32>(32);
const tFurcML = new StaticArray<i32>(32);
const tFurcDL = new StaticArray<i32>(32);
const tBopBExam = new StaticArray<u8>(32);
const tBopLExam = new StaticArray<u8>(32);
const tBopB = new StaticArray<u8>(96);
const tBopL = new StaticArray<u8>(96);
const tSupBExam = new StaticArray<u8>(32);
const tSupLExam = new StaticArray<u8>(32);
const tSupB = new StaticArray<u8>(96);
const tSupL = new StaticArray<u8>(96);
const tPi = new StaticArray<i8>(128); // -1=null,0=false,1=true

// Original snapshots to emit @ovr only when overwriting existing non-null fields
const oMob = new StaticArray<i32>(32);
const oKtw = new StaticArray<i32>(32);
const oFurcB = new StaticArray<i32>(32);
const oFurcML = new StaticArray<i32>(32);
const oFurcDL = new StaticArray<i32>(32);
const oBopBExam = new StaticArray<u8>(32);
const oBopLExam = new StaticArray<u8>(32);
const oSupBExam = new StaticArray<u8>(32);
const oSupLExam = new StaticArray<u8>(32);
const oPdB = new StaticArray<i32>(96);
const oPdL = new StaticArray<i32>(96);
const oGmB = new StaticArray<i32>(96);
const oGmL = new StaticArray<i32>(96);
const oPi = new StaticArray<i8>(128);

// Per-tooth change flags (bitmask):
// bit 0: PD, bit 1: GM, bit 2: BOP.B, bit 3: BOP.L, bit 4: SUP.B, bit 5: SUP.L,
// bit 6: PI, bit 7: MOB, bit 8: KTW, bit 9: FURC.B, bit 10: FURC.ML, bit 11: FURC.DL
const tDirty = new StaticArray<i32>(32);
const tPdBDirty = new StaticArray<u8>(96);
const tPdLDirty = new StaticArray<u8>(96);
const tGmBDirty = new StaticArray<u8>(96);
const tGmLDirty = new StaticArray<u8>(96);
const tInScope = new StaticArray<u8>(32);
const tTarget = new StaticArray<u8>(32);

let scopePd: bool = true;
let scopeGm: bool = true;
let scopeBop: bool = true;
let scopeSup: bool = true;
let scopePi: bool = true;
let scopeMob: bool = true;
let scopeFurc: bool = true;
let scopeKtw: bool = true;

function fdiToIdx(fdi: i32): i32 {
  if (fdi >= 11 && fdi <= 18) return fdi - 11;
  if (fdi >= 21 && fdi <= 28) return 8 + (fdi - 21);
  if (fdi >= 31 && fdi <= 38) return 16 + (fdi - 31);
  if (fdi >= 41 && fdi <= 48) return 24 + (fdi - 41);
  return -1;
}

function idxToFdi(idx: i32): i32 {
  if (idx < 8) return 11 + idx;
  if (idx < 16) return 21 + (idx - 8);
  if (idx < 24) return 31 + (idx - 16);
  return 41 + (idx - 24);
}

@inline
function isNonProbableIdx(idx: i32): bool {
  const tp = unchecked(tType[idx]);
  return tp == 3 || tp == 4 || tp == 5;
}

@inline
function isMolarIdx(idx: i32): bool {
  return (idx & 7) >= 5;
}

@inline
function isUpperIdx(idx: i32): bool {
  return idx < 16;
}

function resetChartArrays(): void {
  for (let i = 0; i < 32; i++) {
    unchecked((tType[i] = 0));
    unchecked((tMob[i] = SENTINEL_NULL)); unchecked((oMob[i] = SENTINEL_NULL));
    unchecked((tKtw[i] = SENTINEL_NULL)); unchecked((oKtw[i] = SENTINEL_NULL));
    unchecked((tFurcB[i] = SENTINEL_NULL)); unchecked((oFurcB[i] = SENTINEL_NULL));
    unchecked((tFurcML[i] = SENTINEL_NULL)); unchecked((oFurcML[i] = SENTINEL_NULL));
    unchecked((tFurcDL[i] = SENTINEL_NULL)); unchecked((oFurcDL[i] = SENTINEL_NULL));
    unchecked((tBopBExam[i] = 0)); unchecked((oBopBExam[i] = 0));
    unchecked((tBopLExam[i] = 0)); unchecked((oBopLExam[i] = 0));
    unchecked((tSupBExam[i] = 0)); unchecked((oSupBExam[i] = 0));
    unchecked((tSupLExam[i] = 0)); unchecked((oSupLExam[i] = 0));
    unchecked((tDirty[i] = 0));
    unchecked((tInScope[i] = 0));
    unchecked((tTarget[i] = 0));
  }
  for (let i = 0; i < 96; i++) {
    unchecked((tPdB[i] = SENTINEL_NULL)); unchecked((oPdB[i] = SENTINEL_NULL));
    unchecked((tPdL[i] = SENTINEL_NULL)); unchecked((oPdL[i] = SENTINEL_NULL));
    unchecked((tGmB[i] = SENTINEL_NULL)); unchecked((oGmB[i] = SENTINEL_NULL));
    unchecked((tGmL[i] = SENTINEL_NULL)); unchecked((oGmL[i] = SENTINEL_NULL));
    unchecked((tBopB[i] = 0)); unchecked((tBopL[i] = 0));
    unchecked((tSupB[i] = 0)); unchecked((tSupL[i] = 0));
    unchecked((tPdBDirty[i] = 0)); unchecked((tPdLDirty[i] = 0));
    unchecked((tGmBDirty[i] = 0)); unchecked((tGmLDirty[i] = 0));
  }
  for (let i = 0; i < 128; i++) { unchecked((tPi[i] = -1)); unchecked((oPi[i] = -1)); }
  scopePd = false; scopeGm = false; scopeBop = false; scopeSup = false;
  scopePi = false; scopeMob = false; scopeFurc = false; scopeKtw = false;
}

function parseIntTripleArray(base: i32, p: i32, end: i32, outArr: StaticArray<i32>, origArr: StaticArray<i32>, off: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) return;
  let i = p + 1;
  let slot = 0;
  while (i < end && slot < 3) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    const ch = <i32>load<u8>(base + i);
    const v = ch == 110 ? SENTINEL_NULL : readIntAt(base, i, end, SENTINEL_NULL);
    unchecked((outArr[off + slot] = v));
    unchecked((origArr[off + slot] = v));
    i = skipJsonValueAt(base, i, end);
    slot += 1;
  }
}

function parseBoolTripleArray(base: i32, p: i32, end: i32, examArr: StaticArray<u8>, oExamArr: StaticArray<u8>, valArr: StaticArray<u8>, tIdx: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) {
    unchecked((examArr[tIdx] = 0));
    unchecked((oExamArr[tIdx] = 0));
    return;
  }
  unchecked((examArr[tIdx] = 1));
  unchecked((oExamArr[tIdx] = 1));
  let i = p + 1;
  let slot = 0;
  while (i < end && slot < 3) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    unchecked((valArr[tIdx * 3 + slot] = <i32>load<u8>(base + i) == 116 ? 1 : 0));
    i = skipJsonValueAt(base, i, end);
    slot += 1;
  }
}

function parseFurcArray(base: i32, p: i32, end: i32, outA: StaticArray<i32>, origA: StaticArray<i32>, outB: StaticArray<i32>, origB: StaticArray<i32>, twoSlots: bool, tIdx: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) return;
  let i = p + 1;
  let slot = 0;
  const maxSlots: i32 = twoSlots ? 2 : 1;
  while (i < end && slot < maxSlots) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    const v = <i32>load<u8>(base + i) == 110 ? SENTINEL_NULL : readIntAt(base, i, end, SENTINEL_NULL);
    if (slot == 0) { unchecked((outA[tIdx] = v)); unchecked((origA[tIdx] = v)); }
    else { unchecked((outB[tIdx] = v)); unchecked((origB[tIdx] = v)); }
    i = skipJsonValueAt(base, i, end);
    slot += 1;
  }
}

function parsePlaqueArray(base: i32, p: i32, end: i32, tIdx: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) return;
  let i = p + 1;
  let slot = 0;
  while (i < end && slot < 4) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    const ch = <i32>load<u8>(base + i);
    const v: i8 = ch == 116 ? 1 : (ch == 102 ? 0 : -1);
    unchecked((tPi[tIdx * 4 + slot] = v));
    unchecked((oPi[tIdx * 4 + slot] = v));
    i = skipJsonValueAt(base, i, end);
    slot += 1;
  }
}

function loadScopeAndChart(inPtr: i32, inLen: i32): void {
  resetChartArrays();

  const stPos = findDirectKey(inPtr, 0, inLen, 'scopeTeeth');
  if (stPos >= 0 && <i32>load<u8>(inPtr + stPos) == 91) {
    let i = stPos + 1;
    while (i < inLen) {
      while (i < inLen && (isWs(<i32>load<u8>(inPtr + i)) || <i32>load<u8>(inPtr + i) == 44)) i += 1;
      if (i >= inLen || <i32>load<u8>(inPtr + i) == 93) break;
      const ti = fdiToIdx(readIntAt(inPtr, i, inLen, -1));
      if (ti >= 0) unchecked((tInScope[ti] = 1));
      i = skipJsonValueAt(inPtr, i, inLen);
    }
  } else {
    for (let i = 0; i < 32; i++) unchecked((tInScope[i] = 1));
  }

  const sfPos = findDirectKey(inPtr, 0, inLen, 'scopeFields');
  if (sfPos >= 0 && <i32>load<u8>(inPtr + sfPos) == 91) {
    let i = sfPos + 1;
    while (i < inLen) {
      while (i < inLen && (isWs(<i32>load<u8>(inPtr + i)) || <i32>load<u8>(inPtr + i) == 44)) i += 1;
      if (i >= inLen || <i32>load<u8>(inPtr + i) == 93) break;
      if (findStringSpanAt(inPtr, i, inLen)) {
        if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'PD')) scopePd = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'GM')) scopeGm = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'BOP')) scopeBop = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'SUP')) scopeSup = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'PI')) scopePi = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'MOB')) scopeMob = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'FURC')) scopeFurc = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'KTW')) scopeKtw = true;
      }
      i = skipJsonValueAt(inPtr, i, inLen);
    }
  } else {
    scopePd = true; scopeGm = true; scopeBop = true; scopeSup = true;
    scopePi = true; scopeMob = true; scopeFurc = true; scopeKtw = true;
  }

  const cdPos = findDirectKey(inPtr, 0, inLen, 'chartData');
  if (cdPos < 0 || <i32>load<u8>(inPtr + cdPos) != 123) return;
  const cdEnd = skipJsonValueAt(inPtr, cdPos, inLen);
  let i = cdPos + 1;
  while (i < cdEnd) {
    while (i < cdEnd && (isWs(<i32>load<u8>(inPtr + i)) || <i32>load<u8>(inPtr + i) == 44)) i += 1;
    if (i >= cdEnd || <i32>load<u8>(inPtr + i) == 125) break;
    if (!findStringSpanAt(inPtr, i, cdEnd)) break;
    const ti = fdiToIdx(readIntAt(inPtr, tokStart, tokEnd, -1));
    i = skipJsonValueAt(inPtr, i, cdEnd);
    while (i < cdEnd && isWs(<i32>load<u8>(inPtr + i))) i += 1;
    if (i >= cdEnd || <i32>load<u8>(inPtr + i) != 58) break;
    i += 1;
    while (i < cdEnd && isWs(<i32>load<u8>(inPtr + i))) i += 1;
    const valEnd = skipJsonValueAt(inPtr, i, cdEnd);
    if (ti >= 0 && <i32>load<u8>(inPtr + i) == 123) {
      const tp = findDirectKey(inPtr, i, valEnd, 'tooth_type');
      if (tp >= 0 && findStringSpanAt(inPtr, tp, valEnd)) {
        if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'implant')) unchecked((tType[ti] = 1));
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'crown')) unchecked((tType[ti] = 2));
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'bridge')) unchecked((tType[ti] = 3));
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'removable')) unchecked((tType[ti] = 4));
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'missing')) unchecked((tType[ti] = 5));
        else unchecked((tType[ti] = 0));
      }
      const pMob = findDirectKey(inPtr, i, valEnd, 'mobility');
      if (pMob >= 0 && <i32>load<u8>(inPtr + pMob) != 110) {
        const mv = readIntAt(inPtr, pMob, valEnd, SENTINEL_NULL);
        unchecked((tMob[ti] = mv)); unchecked((oMob[ti] = mv));
      }
      const pKtw = findDirectKey(inPtr, i, valEnd, 'keratinized_tissue_width');
      if (pKtw >= 0 && <i32>load<u8>(inPtr + pKtw) != 110) {
        const kv = readIntAt(inPtr, pKtw, valEnd, SENTINEL_NULL);
        unchecked((tKtw[ti] = kv)); unchecked((oKtw[ti] = kv));
      }
      const pPdB = findDirectKey(inPtr, i, valEnd, 'probing_depth_buccal');
      if (pPdB >= 0) parseIntTripleArray(inPtr, pPdB, valEnd, tPdB, oPdB, ti * 3);
      const pPdL = findDirectKey(inPtr, i, valEnd, 'probing_depth_lingual');
      if (pPdL >= 0) parseIntTripleArray(inPtr, pPdL, valEnd, tPdL, oPdL, ti * 3);
      const pGmB = findDirectKey(inPtr, i, valEnd, 'recession_buccal');
      if (pGmB >= 0) parseIntTripleArray(inPtr, pGmB, valEnd, tGmB, oGmB, ti * 3);
      const pGmL = findDirectKey(inPtr, i, valEnd, 'recession_lingual');
      if (pGmL >= 0) parseIntTripleArray(inPtr, pGmL, valEnd, tGmL, oGmL, ti * 3);
      const pBopB = findDirectKey(inPtr, i, valEnd, 'bleeding_buccal');
      if (pBopB >= 0) parseBoolTripleArray(inPtr, pBopB, valEnd, tBopBExam, oBopBExam, tBopB, ti);
      const pBopL = findDirectKey(inPtr, i, valEnd, 'bleeding_lingual');
      if (pBopL >= 0) parseBoolTripleArray(inPtr, pBopL, valEnd, tBopLExam, oBopLExam, tBopL, ti);
      const pSupB = findDirectKey(inPtr, i, valEnd, 'suppuration_buccal');
      if (pSupB >= 0) parseBoolTripleArray(inPtr, pSupB, valEnd, tSupBExam, oSupBExam, tSupB, ti);
      const pSupL = findDirectKey(inPtr, i, valEnd, 'suppuration_lingual');
      if (pSupL >= 0) parseBoolTripleArray(inPtr, pSupL, valEnd, tSupLExam, oSupLExam, tSupL, ti);
      const pPlq = findDirectKey(inPtr, i, valEnd, 'plaque');
      if (pPlq >= 0) parsePlaqueArray(inPtr, pPlq, valEnd, ti);
      const pFb = findDirectKey(inPtr, i, valEnd, 'furcation_buccal');
      if (pFb >= 0) parseFurcArray(inPtr, pFb, valEnd, tFurcB, oFurcB, tFurcB, oFurcB, false, ti);
      const pFl = findDirectKey(inPtr, i, valEnd, 'furcation_lingual');
      if (pFl >= 0) parseFurcArray(inPtr, pFl, valEnd, tFurcML, oFurcML, tFurcDL, oFurcDL, isUpperIdx(ti), ti);
    }
    i = valEnd;
  }
}

// ---------------------------------------------------------------------------
// Rule parser helpers
// ---------------------------------------------------------------------------
function isIntSlice(base: i32, s: i32, e: i32): bool {
  if (s >= e) return false;
  let i = s;
  if (<i32>load<u8>(base + i) == 45 || <i32>load<u8>(base + i) == 43) i += 1;
  if (i >= e) return false;
  while (i < e) {
    const c = <i32>load<u8>(base + i);
    if (c < 48 || c > 57) return false;
    i += 1;
  }
  return true;
}

function parseIntSlice(base: i32, s: i32, e: i32): i32 {
  let i = s;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) { neg = true; i += 1; }
  else if (<i32>load<u8>(base + i) == 43) { i += 1; }
  let v: i64 = 0;
  while (i < e) {
    v = v * 10 + (<i32>load<u8>(base + i) - 48);
    i += 1;
  }
  return neg ? <i32>(-v) : <i32>v;
}

function markRangeFdi(a: i32, b: i32): bool {
  if (a / 10 != b / 10) return false;
  if (fdiToIdx(a) < 0 || fdiToIdx(b) < 0) return false;
  const lo = a < b ? a : b;
  const hi = a > b ? a : b;
  for (let f = lo; f <= hi; f++) {
    const ti = fdiToIdx(f);
    if (ti >= 0) unchecked((tTarget[ti] = 1));
  }
  return true;
}

function markGroup(base: i32, s: i32, e: i32): bool {
  if (spanEqLower(base, s, e, 'all')) { for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'upper')) { for (let i = 0; i < 16; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'lower')) { for (let i = 16; i < 32; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'ur') || spanEqLower(base, s, e, 'q1')) { for (let i = 0; i < 8; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'ul') || spanEqLower(base, s, e, 'q2')) { for (let i = 8; i < 16; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'll') || spanEqLower(base, s, e, 'q3')) { for (let i = 16; i < 24; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'lr') || spanEqLower(base, s, e, 'q4')) { for (let i = 24; i < 32; i++) unchecked((tTarget[i] = 1)); return true; }
  if (spanEqLower(base, s, e, 'molars') || spanEqLower(base, s, e, 'molar')) {
    for (let i = 0; i < 32; i++) { if ((i & 7) >= 5) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'premolars') || spanEqLower(base, s, e, 'premolar')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p == 3 || p == 4) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'anterior') || spanEqLower(base, s, e, 'ant')) {
    for (let i = 0; i < 32; i++) { if ((i & 7) <= 2) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'posterior') || spanEqLower(base, s, e, 'post')) {
    for (let i = 0; i < 32; i++) { if ((i & 7) >= 3) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'incisors')) {
    for (let i = 0; i < 32; i++) { if ((i & 7) <= 1) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'canines')) {
    for (let i = 0; i < 32; i++) { if ((i & 7) == 2) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'wisdom') || spanEqLower(base, s, e, 'eighths') || spanEqLower(base, s, e, 'm3')) {
    unchecked((tTarget[7] = 1)); unchecked((tTarget[15] = 1)); unchecked((tTarget[23] = 1)); unchecked((tTarget[31] = 1));
    return true;
  }
  if (spanEqLower(base, s, e, 'upper_molars')) {
    for (let i = 0; i < 16; i++) { if ((i & 7) >= 5) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'lower_molars')) {
    for (let i = 16; i < 32; i++) { if ((i & 7) >= 5) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'upper_anterior')) {
    for (let i = 0; i < 16; i++) { if ((i & 7) <= 2) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'lower_anterior')) {
    for (let i = 16; i < 32; i++) { if ((i & 7) <= 2) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'upper_posterior')) {
    for (let i = 0; i < 16; i++) { if ((i & 7) >= 3) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'lower_posterior')) {
    for (let i = 16; i < 32; i++) { if ((i & 7) >= 3) unchecked((tTarget[i] = 1)); }
    return true;
  }
  return false;
}

function tryParseToothList(base: i32, s: i32, e: i32): bool {
  for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 0));
  if (s >= e) return false;
  let i = s;
  let any = false;
  while (i < e) {
    let comma = i;
    while (comma < e && <i32>load<u8>(base + comma) != 44) comma += 1;
    if (comma <= i) return false;
    let dash = -1;
    for (let k = i; k < comma; k++) {
      if (<i32>load<u8>(base + k) == 45) { dash = k; break; }
    }
    if (dash > i) {
      if (!isIntSlice(base, i, dash) || !isIntSlice(base, dash + 1, comma)) return false;
      if (!markRangeFdi(parseIntSlice(base, i, dash), parseIntSlice(base, dash + 1, comma))) return false;
      any = true;
    } else if (isIntSlice(base, i, comma)) {
      const ti = fdiToIdx(parseIntSlice(base, i, comma));
      if (ti < 0) return false;
      unchecked((tTarget[ti] = 1));
      any = true;
    } else if (markGroup(base, i, comma)) {
      any = true;
    } else {
      return false;
    }
    i = comma + 1;
  }
  return any;
}

function parseSiteMask(base: i32, s: i32, e: i32): i32 {
  if (s >= e || spanEqLower(base, s, e, 'all')) return 0x3f;
  if (spanEqLower(base, s, e, 'b')) return 0x07;
  if (spanEqLower(base, s, e, 'l') || spanEqLower(base, s, e, 'p')) return 0x38;
  if (spanEqLower(base, s, e, 'prox')) return 0x2d; // MB,DB,ML,DL
  if (spanEqLower(base, s, e, 'm')) return 0x09;    // MB,ML
  if (spanEqLower(base, s, e, 'd')) return 0x24;    // DB,DL
  if (spanEqLower(base, s, e, 'c') || spanEqLower(base, s, e, 'mid')) return 0x12; // BC,LC
  if (spanEqLower(base, s, e, 'mb')) return 0x01;
  if (spanEqLower(base, s, e, 'bc')) return 0x02;
  if (spanEqLower(base, s, e, 'db')) return 0x04;
  if (spanEqLower(base, s, e, 'ml') || spanEqLower(base, s, e, 'mp')) return 0x08;
  if (spanEqLower(base, s, e, 'lc') || spanEqLower(base, s, e, 'pc')) return 0x10;
  if (spanEqLower(base, s, e, 'dl') || spanEqLower(base, s, e, 'dp')) return 0x20;
  return -1;
}

// Field enum: 1=PD, 2=GM, 3=CAL, 4=MOB, 5=KTW, 6=FURC, 7=PI, 8=BOP, 9=SUP
// Op enum: 1=>, 2=>=, 3=<, 4=<=, 5==, 6=!=
let rCondField: i32 = 0;
let rCondOp: i32 = 0;
let rCondVal: i32 = 0;
let rCondBoolVal: bool = true;
let rSiteMask: i32 = 0x3f;
let rPiSiteMask: i32 = 0x0f; // 4 bits [M,B,D,L]

// Action list (up to 16 per rule)
const MAX_ACTS: i32 = 16;
const actKind = new StaticArray<u8>(MAX_ACTS); // 1=bop,2=sup,3=pi,4=mob,5=furc,6=pd,7=gm,8=ktw
const actSub = new StaticArray<u8>(MAX_ACTS);  // furc target: 0=all,1=b,2=l,3=ml,4=dl
const actVal = new StaticArray<i32>(MAX_ACTS);
let actCount: i32 = 0;
let rErrCode: string = 'SYNTAX_ERROR';
let rErrMsg: string = '';

function parseFieldCode(base: i32, s: i32, e: i32): i32 {
  if (spanEqLower(base, s, e, 'pd')) return 1;
  if (spanEqLower(base, s, e, 'gm')) return 2;
  if (spanEqLower(base, s, e, 'cal')) return 3;
  if (spanEqLower(base, s, e, 'mob')) return 4;
  if (spanEqLower(base, s, e, 'ktw')) return 5;
  if (spanEqLower(base, s, e, 'furc')) return 6;
  if (spanEqLower(base, s, e, 'pi')) return 7;
  if (spanEqLower(base, s, e, 'bop')) return 8;
  if (spanEqLower(base, s, e, 'sup')) return 9;
  return 0;
}

function parsePiMask(base: i32, s: i32, e: i32): i32 {
  if (s >= e || spanEqLower(base, s, e, 'all')) return 0x0f;
  if (spanEqLower(base, s, e, 'm')) return 0x01;
  if (spanEqLower(base, s, e, 'b')) return 0x02;
  if (spanEqLower(base, s, e, 'd')) return 0x04;
  if (spanEqLower(base, s, e, 'l') || spanEqLower(base, s, e, 'p')) return 0x08;
  if (spanEqLower(base, s, e, 'prox')) return 0x05;
  return -1;
}

function parseSingleRule(base: i32, start: i32, end: i32): bool {
  rErrCode = 'SYNTAX_ERROR';
  rErrMsg = '';
  rCondField = 0; rCondOp = 0; rCondVal = 0; rCondBoolVal = true;
  rSiteMask = 0x3f; rPiSiteMask = 0x0f;
  actCount = 0;
  for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 1));

  // Find `=>`
  let arrow = -1;
  for (let i = start; i + 1 < end; i++) {
    if (<i32>load<u8>(base + i) == 61 && <i32>load<u8>(base + i + 1) == 62) {
      arrow = i;
      break;
    }
  }
  if (arrow < 0) {
    rErrMsg = '规则缺少 "=>" 分隔符（示例: pd>4 => bop+）';
    return false;
  }

  // Trim LHS [lhsS, lhsE) and RHS [rhsS, rhsE)
  let lhsS = start; while (lhsS < arrow && isWs(<i32>load<u8>(base + lhsS))) lhsS += 1;
  let lhsE = arrow; while (lhsE > lhsS && isWs(<i32>load<u8>(base + lhsE - 1))) lhsE -= 1;
  let rhsS = arrow + 2; while (rhsS < end && isWs(<i32>load<u8>(base + rhsS))) rhsS += 1;
  let rhsE = end; while (rhsE > rhsS && isWs(<i32>load<u8>(base + rhsE - 1))) rhsE -= 1;

  if (lhsS >= lhsE) { rErrMsg = '规则条件为空'; return false; }
  if (rhsS >= rhsE) { rErrMsg = '规则动作不能为空'; return false; }

  // Tokenize LHS up to 5 tokens: [teeth] [site] field [op] [val]
  let p = lhsS;
  const firstS = p;
  while (p < lhsE && !isWs(<i32>load<u8>(base + p))) p += 1;
  const firstE = p;
  while (p < lhsE && isWs(<i32>load<u8>(base + p))) p += 1;

  let condS = firstS;
  let hasExplicitTooth = false;
  let hasStandaloneSite = false;

  // Check if first token is a teeth selector (not a condition itself)
  let firstHasOp = false;
  for (let k = firstS; k < firstE; k++) {
    const ch = <i32>load<u8>(base + k);
    if (ch == 62 || ch == 60 || ch == 61 || ch == 33 || ch == 43 || (ch == 45 && k > firstS && !(load<u8>(base + firstS) >= 48 && load<u8>(base + firstS) <= 57))) {
      firstHasOp = true;
      break;
    }
  }
  if (!firstHasOp && p < lhsE) {
    if (<i32>load<u8>(base + firstS) == 46) {
      const m = parseSiteMask(base, firstS + 1, firstE);
      if (m <= 0) { rErrMsg = '位点选择器非法'; return false; }
      rSiteMask = m;
      hasStandaloneSite = true;
      condS = p;
    } else if (tryParseToothList(base, firstS, firstE)) {
      hasExplicitTooth = true;
      condS = p;
      // Optional standalone `.site` after teeth
      if (p < lhsE && <i32>load<u8>(base + p) == 46) {
        const s2 = p + 1;
        while (p < lhsE && !isWs(<i32>load<u8>(base + p))) p += 1;
        const m = parseSiteMask(base, s2, p);
        if (m <= 0) { rErrMsg = '位点选择器非法'; return false; }
        rSiteMask = m;
        hasStandaloneSite = true;
        while (p < lhsE && isWs(<i32>load<u8>(base + p))) p += 1;
        condS = p;
      }
    } else if (parseFieldCode(base, firstS, firstE) == 0) {
      // Unknown token before condition
      rErrMsg = '牙位范围或条件字段非法';
      return false;
    }
  }

  if (!hasExplicitTooth && !hasStandaloneSite) {
    for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 1));
  }
  if (condS >= lhsE) { rErrMsg = '规则缺少条件表达式'; return false; }

  // Parse condition starting at condS..lhsE
  let c = condS;
  let metricEnd = c;
  while (metricEnd < lhsE) {
    const ch = <i32>load<u8>(base + metricEnd);
    if (isWs(ch) || ch == 62 || ch == 60 || ch == 61 || ch == 33 || ch == 43 || ch == 45) break;
    metricEnd += 1;
  }
  let dot = -1;
  for (let k = c; k < metricEnd; k++) {
    if (<i32>load<u8>(base + k) == 46) { dot = k; break; }
  }
  const fCode = dot >= 0 ? parseFieldCode(base, c, dot) : parseFieldCode(base, c, metricEnd);
  if (fCode == 0) { rErrMsg = '不支持的条件字段（支持 pd/gm/cal/mob/ktw/furc/pi/bop/sup）'; return false; }
  rCondField = fCode;

  if (dot >= 0) {
    if (fCode == 7) {
      const pm = parsePiMask(base, dot + 1, metricEnd);
      if (pm <= 0) { rErrMsg = 'PI 位点选择器非法（支持 .m/.b/.d/.l/.prox）'; return false; }
      rPiSiteMask = pm;
      // Map PI site mask to BOP site mask as well
      let sm = 0;
      if ((pm & 1) != 0) sm |= 0x09; // M -> MB, ML
      if ((pm & 2) != 0) sm |= 0x02; // B -> BC
      if ((pm & 4) != 0) sm |= 0x24; // D -> DB, DL
      if ((pm & 8) != 0) sm |= 0x10; // L -> LC
      rSiteMask = hasStandaloneSite ? (rSiteMask & sm) : sm;
    } else {
      const sm = parseSiteMask(base, dot + 1, metricEnd);
      if (sm <= 0) { rErrMsg = '条件位点选择器非法'; return false; }
      rSiteMask = sm;
    }
  } else if (fCode == 7 && hasStandaloneSite) {
    let pm = 0;
    if ((rSiteMask & 0x09) != 0) pm |= 1; // MB, ML -> M
    if ((rSiteMask & 0x02) != 0) pm |= 2; // BC -> B
    if ((rSiteMask & 0x24) != 0) pm |= 4; // DB, DL -> D
    if ((rSiteMask & 0x10) != 0) pm |= 8; // LC -> L
    rPiSiteMask = pm;
  }

  c = metricEnd;
  while (c < lhsE && isWs(<i32>load<u8>(base + c))) c += 1;
  if (c >= lhsE) { rErrMsg = '条件缺少比较符或 +/- 态'; return false; }

  const isBoolField = fCode == 7 || fCode == 8 || fCode == 9;
  if (isBoolField) {
    const ch = <i32>load<u8>(base + c);
    if (ch == 43) { rCondBoolVal = true; c += 1; }
    else if (ch == 45) { rCondBoolVal = false; c += 1; }
    else if (ch == 61) {
      c += 1;
      while (c < lhsE && isWs(<i32>load<u8>(base + c))) c += 1;
      if (spanEqLower(base, c, lhsE, '+') || spanEqLower(base, c, lhsE, 'true') || spanEqLower(base, c, lhsE, '1')) {
        rCondBoolVal = true; c = lhsE;
      } else if (spanEqLower(base, c, lhsE, '-') || spanEqLower(base, c, lhsE, 'false') || spanEqLower(base, c, lhsE, '0')) {
        rCondBoolVal = false; c = lhsE;
      } else { rErrMsg = '布尔条件仅支持 +/- 或 =true/=false'; return false; }
    } else { rErrMsg = '布尔条件仅支持 +/- 或 =+ / =-'; return false; }
    while (c < lhsE && isWs(<i32>load<u8>(base + c))) c += 1;
    if (c < lhsE) { rErrMsg = '布尔条件后含多余字符'; return false; }
  } else {
    const c0 = <i32>load<u8>(base + c);
    const c1 = c + 1 < lhsE ? <i32>load<u8>(base + c + 1) : 0;
    if (c0 == 62 && c1 == 61) { rCondOp = 2; c += 2; }
    else if (c0 == 62) { rCondOp = 1; c += 1; }
    else if (c0 == 60 && c1 == 61) { rCondOp = 4; c += 2; }
    else if (c0 == 60) { rCondOp = 3; c += 1; }
    else if (c0 == 33 && c1 == 61) { rCondOp = 6; c += 2; }
    else if (c0 == 61) { rCondOp = 5; c += 1; }
    else { rErrMsg = '不支持的比较符（仅支持 > >= < <= = !=）'; return false; }
    while (c < lhsE && isWs(<i32>load<u8>(base + c))) c += 1;
    if (!isIntSlice(base, c, lhsE)) {
      rErrMsg = '条件阈值必须为整数';
      return false;
    }
    rCondVal = parseIntSlice(base, c, lhsE);
  }

  // Parse RHS actions (space-separated)
  let ap = rhsS;
  while (ap < rhsE) {
    while (ap < rhsE && isWs(<i32>load<u8>(base + ap))) ap += 1;
    if (ap >= rhsE) break;
    const as = ap;
    while (ap < rhsE && !isWs(<i32>load<u8>(base + ap))) ap += 1;
    const ae = ap;
    if (actCount >= MAX_ACTS) { rErrMsg = '单条规则动作过多'; return false; }

    if (spanEqLower(base, as, ae, 'bop+') || spanEqLower(base, as, ae, 'bop=+')) {
      unchecked((actKind[actCount] = 1)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 1)); actCount += 1;
    } else if (spanEqLower(base, as, ae, 'bop-') || spanEqLower(base, as, ae, 'bop=-')) {
      unchecked((actKind[actCount] = 1)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 0)); actCount += 1;
    } else if (spanEqLower(base, as, ae, 'sup+') || spanEqLower(base, as, ae, 'sup=+')) {
      unchecked((actKind[actCount] = 2)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 1)); actCount += 1;
    } else if (spanEqLower(base, as, ae, 'sup-') || spanEqLower(base, as, ae, 'sup=-')) {
      unchecked((actKind[actCount] = 2)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 0)); actCount += 1;
    } else if (spanEqLower(base, as, ae, 'pi+') || spanEqLower(base, as, ae, 'pi=+')) {
      unchecked((actKind[actCount] = 3)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 1)); actCount += 1;
    } else if (spanEqLower(base, as, ae, 'pi-') || spanEqLower(base, as, ae, 'pi=-')) {
      unchecked((actKind[actCount] = 3)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = 0)); actCount += 1;
    } else {
      let eq = -1;
      for (let k = as; k < ae; k++) { if (<i32>load<u8>(base + k) == 61) { eq = k; break; } }
      if (eq <= as || eq + 1 >= ae) {
        rErrMsg = '动作语法非法（支持 bop+/bop-/sup+/sup-/pi+/pi-/mob=/furc=/pd=/gm=/ktw=）';
        return false;
      }
      if (!isIntSlice(base, eq + 1, ae)) {
        rErrMsg = '动作赋值必须为整数';
        return false;
      }
      const v = parseIntSlice(base, eq + 1, ae);
      if (spanEqLower(base, as, eq, 'mob')) {
        if (v < 0 || v > 3) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'MOB 动作值必须在 0..3'; return false; }
        unchecked((actKind[actCount] = 4)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'furc') || spanEqLower(base, as, eq, 'furc.all')) {
        if (v < 0 || v > 4) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'FURC 动作值必须在 0..4'; return false; }
        unchecked((actKind[actCount] = 5)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'furc.b')) {
        if (v < 0 || v > 4) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'FURC 动作值必须在 0..4'; return false; }
        unchecked((actKind[actCount] = 5)); unchecked((actSub[actCount] = 1)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'furc.l')) {
        if (v < 0 || v > 4) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'FURC 动作值必须在 0..4'; return false; }
        unchecked((actKind[actCount] = 5)); unchecked((actSub[actCount] = 2)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'furc.ml')) {
        if (v < 0 || v > 4) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'FURC 动作值必须在 0..4'; return false; }
        unchecked((actKind[actCount] = 5)); unchecked((actSub[actCount] = 3)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'furc.dl')) {
        if (v < 0 || v > 4) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'FURC 动作值必须在 0..4'; return false; }
        unchecked((actKind[actCount] = 5)); unchecked((actSub[actCount] = 4)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'pd')) {
        if (v < 0 || v > 19) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'PD 动作值必须在 0..19'; return false; }
        unchecked((actKind[actCount] = 6)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'gm')) {
        if (v < -19 || v > 19) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'GM 动作值必须在 -19..19'; return false; }
        unchecked((actKind[actCount] = 7)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = v == 0 ? 0 : v)); actCount += 1;
      } else if (spanEqLower(base, as, eq, 'ktw')) {
        if (v < 0 || v > 15) { rErrCode = 'VALUE_OUT_OF_RANGE'; rErrMsg = 'KTW 动作值必须在 0..15'; return false; }
        unchecked((actKind[actCount] = 8)); unchecked((actSub[actCount] = 0)); unchecked((actVal[actCount] = v)); actCount += 1;
      } else {
        rErrMsg = '不支持的规则动作字段';
        return false;
      }
    }
  }
  return actCount > 0;
}

@inline
function cmpInt(lhs: i32, op: i32, rhs: i32): bool {
  if (op == 1) return lhs > rhs;
  if (op == 2) return lhs >= rhs;
  if (op == 3) return lhs < rhs;
  if (op == 4) return lhs <= rhs;
  if (op == 5) return lhs == rhs;
  return lhs != rhs;
}

function evalSiteMatch(ti: i32, site: i32): bool {
  const isL = site >= 3;
  const si = isL ? site - 3 : site;
  const off = ti * 3 + si;
  if (rCondField == 1) {
    const v = isL ? unchecked(tPdL[off]) : unchecked(tPdB[off]);
    return v != SENTINEL_NULL && cmpInt(v, rCondOp, rCondVal);
  }
  if (rCondField == 2) {
    const v = isL ? unchecked(tGmL[off]) : unchecked(tGmB[off]);
    return v != SENTINEL_NULL && cmpInt(v, rCondOp, rCondVal);
  }
  if (rCondField == 3) {
    const pd = isL ? unchecked(tPdL[off]) : unchecked(tPdB[off]);
    const gm = isL ? unchecked(tGmL[off]) : unchecked(tGmB[off]);
    return pd != SENTINEL_NULL && gm != SENTINEL_NULL && cmpInt(pd + gm, rCondOp, rCondVal);
  }
  if (rCondField == 8) {
    const exam = isL ? unchecked(tBopLExam[ti]) : unchecked(tBopBExam[ti]);
    if (exam == 0) return false;
    const bv = (isL ? unchecked(tBopL[off]) : unchecked(tBopB[off])) == 1;
    return bv == rCondBoolVal;
  }
  if (rCondField == 9) {
    const exam = isL ? unchecked(tSupLExam[ti]) : unchecked(tSupBExam[ti]);
    if (exam == 0) return false;
    const bv = (isL ? unchecked(tSupL[off]) : unchecked(tSupB[off])) == 1;
    return bv == rCondBoolVal;
  }
  return evalToothMatch(ti);
}

function evalToothMatch(ti: i32): bool {
  if (rCondField == 4) {
    const v = unchecked(tMob[ti]);
    return v != SENTINEL_NULL && cmpInt(v, rCondOp, rCondVal);
  }
  if (rCondField == 5) {
    const v = unchecked(tKtw[ti]);
    return v != SENTINEL_NULL && cmpInt(v, rCondOp, rCondVal);
  }
  if (rCondField == 6) {
    if (!isMolarIdx(ti) || unchecked(tType[ti]) == 1) return false;
    const fb = unchecked(tFurcB[ti]);
    const fml = unchecked(tFurcML[ti]);
    const fdl = unchecked(tFurcDL[ti]);
    if (fb != SENTINEL_NULL && cmpInt(fb, rCondOp, rCondVal)) return true;
    if (fml != SENTINEL_NULL && cmpInt(fml, rCondOp, rCondVal)) return true;
    if (isUpperIdx(ti) && fdl != SENTINEL_NULL && cmpInt(fdl, rCondOp, rCondVal)) return true;
    return false;
  }
  if (rCondField == 7) {
    for (let pi = 0; pi < 4; pi++) {
      if (((rPiSiteMask >> pi) & 1) == 0) continue;
      const pv = unchecked(tPi[ti * 4 + pi]);
      if (pv != -1 && (pv == 1) == rCondBoolVal) return true;
    }
    return false;
  }
  for (let s = 0; s < 6; s++) {
    if (((rSiteMask >> s) & 1) == 0) continue;
    if (evalSiteMatch(ti, s)) return true;
  }
  return false;
}

function setBoolSiteWithInit(ti: i32, isSup: bool, site: i32, val: bool): void {
  const isL = site >= 3;
  const si = isL ? site - 3 : site;
  const bVal: u8 = val ? 1 : 0;
  if (!isSup) {
    if (!isL) {
      if (unchecked(tBopBExam[ti]) == 0) {
        unchecked((tBopBExam[ti] = 1));
        unchecked((tBopB[ti * 3] = 0)); unchecked((tBopB[ti * 3 + 1] = 0)); unchecked((tBopB[ti * 3 + 2] = 0));
      }
      unchecked((tBopB[ti * 3 + si] = bVal));
      unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 2)));
    } else {
      if (unchecked(tBopLExam[ti]) == 0) {
        unchecked((tBopLExam[ti] = 1));
        unchecked((tBopL[ti * 3] = 0)); unchecked((tBopL[ti * 3 + 1] = 0)); unchecked((tBopL[ti * 3 + 2] = 0));
      }
      unchecked((tBopL[ti * 3 + si] = bVal));
      unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 3)));
    }
  } else {
    if (!isL) {
      if (unchecked(tSupBExam[ti]) == 0) {
        unchecked((tSupBExam[ti] = 1));
        unchecked((tSupB[ti * 3] = 0)); unchecked((tSupB[ti * 3 + 1] = 0)); unchecked((tSupB[ti * 3 + 2] = 0));
      }
      unchecked((tSupB[ti * 3 + si] = bVal));
      unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 4)));
    } else {
      if (unchecked(tSupLExam[ti]) == 0) {
        unchecked((tSupLExam[ti] = 1));
        unchecked((tSupL[ti * 3] = 0)); unchecked((tSupL[ti * 3 + 1] = 0)); unchecked((tSupL[ti * 3 + 2] = 0));
      }
      unchecked((tSupL[ti * 3 + si] = bVal));
      unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 5)));
    }
  }
}

function applyCurrentRule(): void {
  for (let ti = 0; ti < 32; ti++) {
    if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;

    // Collect matched 6-site mask (and PI 4-site match mask)
    let matchedSites: i32 = 0;
    let toothMatched = false;

    if (rCondField == 7) {
      // PI 4-site -> 6-site BOP mapping (matches core `where` semantics):
      // M(0)->MB(0)+ML(3), B(1)->BC(1), D(2)->DB(2)+DL(5), L(3)->LC(4)
      for (let pi = 0; pi < 4; pi++) {
        if (((rPiSiteMask >> pi) & 1) == 0) continue;
        const pv = unchecked(tPi[ti * 4 + pi]);
        if (pv != -1 && (pv == 1) == rCondBoolVal) {
          toothMatched = true;
          if (pi == 0) matchedSites |= 0x09;
          else if (pi == 1) matchedSites |= 0x02;
          else if (pi == 2) matchedSites |= 0x24;
          else matchedSites |= 0x10;
        }
      }
      matchedSites &= rSiteMask;
      toothMatched = toothMatched && matchedSites != 0;
    } else if (rCondField == 4 || rCondField == 5 || rCondField == 6) {
      toothMatched = evalToothMatch(ti);
      if (toothMatched) matchedSites = rSiteMask;
    } else {
      for (let s = 0; s < 6; s++) {
        if (((rSiteMask >> s) & 1) == 0) continue;
        if (evalSiteMatch(ti, s)) {
          matchedSites |= 1 << s;
          toothMatched = true;
        }
      }
    }

    if (!toothMatched) continue;

    for (let ai = 0; ai < actCount; ai++) {
      const k = unchecked(actKind[ai]);
      const sub = unchecked(actSub[ai]);
      const v = unchecked(actVal[ai]);
      if ((k == 1 && scopeBop) || (k == 2 && scopeSup)) {
        const isSup = k == 2;
        const bv = v == 1;
        for (let s = 0; s < 6; s++) {
          if (((matchedSites >> s) & 1) != 0) setBoolSiteWithInit(ti, isSup, s, bv);
        }
      } else if (k == 3 && scopePi) {
        for (let pi = 0; pi < 4; pi++) {
          let hit = false;
          if (pi == 0 && (matchedSites & 0x09) != 0) hit = true;
          else if (pi == 1 && (matchedSites & 0x02) != 0) hit = true;
          else if (pi == 2 && (matchedSites & 0x24) != 0) hit = true;
          else if (pi == 3 && (matchedSites & 0x10) != 0) hit = true;
          if (hit) {
            unchecked((tPi[ti * 4 + pi] = <i8>v));
            unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 6)));
          }
        }
      } else if (k == 4 && scopeMob) {
        unchecked((tMob[ti] = v));
        unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 7)));
      } else if (k == 5 && scopeFurc) {
        // Multi-root non-implant guard
        if (!isMolarIdx(ti) || unchecked(tType[ti]) == 1) continue;
        const upper = isUpperIdx(ti);
        if (sub == 0 || sub == 1) {
          unchecked((tFurcB[ti] = v));
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 9)));
        }
        if (sub == 0 || sub == 2) {
          unchecked((tFurcML[ti] = v));
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 10)));
          if (upper) {
            unchecked((tFurcDL[ti] = v));
            unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 11)));
          }
        } else if (sub == 3 && upper) {
          unchecked((tFurcML[ti] = v));
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 10)));
        } else if (sub == 4 && upper) {
          unchecked((tFurcDL[ti] = v));
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 11)));
        }
      } else if (k == 6 && scopePd) {
        for (let s = 0; s < 6; s++) {
          if (((matchedSites >> s) & 1) == 0) continue;
          if (s >= 3) { unchecked((tPdL[ti * 3 + (s - 3)] = v)); unchecked((tPdLDirty[ti * 3 + (s - 3)] = 1)); }
          else { unchecked((tPdB[ti * 3 + s] = v)); unchecked((tPdBDirty[ti * 3 + s] = 1)); }
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 0)));
        }
      } else if (k == 7 && scopeGm) {
        for (let s = 0; s < 6; s++) {
          if (((matchedSites >> s) & 1) == 0) continue;
          if (s >= 3) { unchecked((tGmL[ti * 3 + (s - 3)] = v)); unchecked((tGmLDirty[ti * 3 + (s - 3)] = 1)); }
          else { unchecked((tGmB[ti * 3 + s] = v)); unchecked((tGmBDirty[ti * 3 + s] = 1)); }
          unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 1)));
        }
      } else if (k == 8 && scopeKtw) {
        unchecked((tKtw[ti] = v));
        unchecked((tDirty[ti] = unchecked(tDirty[ti]) | (1 << 8)));
      }
    }
  }
}

function isSupportedVerb(inPtr: i32, inLen: i32): bool {
  const vPos = findDirectKey(inPtr, 0, inLen, 'verb');
  if (vPos < 0 || !findStringSpanAt(inPtr, vPos, inLen)) return false;
  return (
    tokStart == tokEnd
    || spanEqualsAscii(inPtr, tokStart, tokEnd, 'apply')
    || spanEqualsAscii(inPtr, tokStart, tokEnd, 'rule')
  );
}

function emitSiteName(s: i32): void {
  if (s == 0) outAscii('.mb=');
  else if (s == 1) outAscii('.bc=');
  else if (s == 2) outAscii('.db=');
  else if (s == 3) outAscii('.ml=');
  else if (s == 4) outAscii('.lc=');
  else outAscii('.dl=');
}

function handleParseStatement(inPtr: i32, inLen: i32): i32 {
  if (!isSupportedVerb(inPtr, inLen)) {
    outAscii('{"handled":false}');
    return outLen;
  }
  const line = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'line'), inLen, 1);
  const col = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'column'), inLen, 1);
  const raPos = findDirectKey(inPtr, 0, inLen, 'rawArgs');
  const rLen = raPos >= 0 ? decodeStringAt(inPtr, raPos, inLen) : 0;
  const sBase = <i32>changetype<usize>(rawScratch);
  const len = rLen < 0 ? 0 : rLen;

  let ruleCount = 0;
  let i = 0;
  while (i <= len) {
    let semi = i;
    while (semi < len && <i32>load<u8>(sBase + semi) != 59) semi += 1;
    let s = i; while (s < semi && isWs(<i32>load<u8>(sBase + s))) s += 1;
    let e = semi; while (e > s && isWs(<i32>load<u8>(sBase + e - 1))) e -= 1;
    if (s < e) {
      if (!parseSingleRule(sBase, s, e)) {
        outAscii('{"handled":true,"payload":null,"diagnostics":[{"code":');
        outUtf8StrLit(rErrCode);
        outAscii(',"severity":"error","line":'); outI32(line);
        outAscii(',"column":'); outI32(col);
        outAscii(',"message":'); outUtf8StrLit(rErrMsg);
        outAscii('}]}');
        return outLen;
      }
      ruleCount += 1;
    }
    i = semi + 1;
  }
  if (ruleCount == 0) {
    outAscii('{"handled":true,"payload":null,"diagnostics":[{"code":"SYNTAX_ERROR","severity":"error","line":');
    outI32(line); outAscii(',"column":'); outI32(col);
    outAscii(',"message":"规则语句为空（示例: @ext.perio-dsl-rules.apply pd>4 => bop+）"}]}');
    return outLen;
  }
  outAscii('{"handled":true,"payload":{"rules":'); outI32(ruleCount); outAscii('},"diagnostics":[]}');
  return outLen;
}

function emitBoolTriple(arr: StaticArray<u8>, ti: i32): void {
  for (let si = 0; si < 3; si++) outByte(unchecked(arr[ti * 3 + si]) == 1 ? 43 : 45);
}

function emitToothLineIfAny(ti: i32, wantOvr: bool, emittedCount: i32): i32 {
  const dirty = unchecked(tDirty[ti]);
  if (dirty == 0) return emittedCount;
  let hasToken = false;
  const fdi = idxToFdi(ti);
  const upper = isUpperIdx(ti);

  // First check whether this pass has any token matching wantOvr
  if ((dirty & 1) != 0) {
    for (let s = 0; s < 6; s++) {
      const isD = s >= 3 ? unchecked(tPdLDirty[ti * 3 + (s - 3)]) : unchecked(tPdBDirty[ti * 3 + s]);
      if (isD == 0) continue;
      const wasNull = (s >= 3 ? unchecked(oPdL[ti * 3 + (s - 3)]) : unchecked(oPdB[ti * 3 + s])) == SENTINEL_NULL;
      if (wantOvr != wasNull) hasToken = true;
    }
  }
  if ((dirty & 2) != 0) {
    for (let s = 0; s < 6; s++) {
      const isD = s >= 3 ? unchecked(tGmLDirty[ti * 3 + (s - 3)]) : unchecked(tGmBDirty[ti * 3 + s]);
      if (isD == 0) continue;
      const wasNull = (s >= 3 ? unchecked(oGmL[ti * 3 + (s - 3)]) : unchecked(oGmB[ti * 3 + s])) == SENTINEL_NULL;
      if (wantOvr != wasNull) hasToken = true;
    }
  }
  if ((dirty & 4) != 0 && wantOvr == (unchecked(oBopBExam[ti]) == 1)) hasToken = true;
  if ((dirty & 8) != 0 && wantOvr == (unchecked(oBopLExam[ti]) == 1)) hasToken = true;
  if ((dirty & 16) != 0 && wantOvr == (unchecked(oSupBExam[ti]) == 1)) hasToken = true;
  if ((dirty & 32) != 0 && wantOvr == (unchecked(oSupLExam[ti]) == 1)) hasToken = true;
  if ((dirty & 64) != 0) {
    for (let pi = 0; pi < 4; pi++) {
      if (unchecked(tPi[ti * 4 + pi]) != unchecked(oPi[ti * 4 + pi])) {
        if (wantOvr == (unchecked(oPi[ti * 4 + pi]) != -1)) hasToken = true;
      }
    }
  }
  if ((dirty & 128) != 0 && wantOvr == (unchecked(oMob[ti]) != SENTINEL_NULL)) hasToken = true;
  if ((dirty & 256) != 0 && wantOvr == (unchecked(oKtw[ti]) != SENTINEL_NULL)) hasToken = true;
  if ((dirty & 512) != 0 && wantOvr == (unchecked(oFurcB[ti]) != SENTINEL_NULL)) hasToken = true;
  if ((dirty & 1024) != 0 && wantOvr == (unchecked(oFurcML[ti]) != SENTINEL_NULL)) hasToken = true;
  if ((dirty & 2048) != 0 && upper && wantOvr == (unchecked(oFurcDL[ti]) != SENTINEL_NULL)) hasToken = true;

  if (!hasToken) return emittedCount;
  if (emittedCount > 0) { outByte(92); outByte(110); }
  if (wantOvr) outAscii('@ovr ');
  outI32(fdi);

  if ((dirty & 1) != 0) {
    for (let s = 0; s < 6; s++) {
      const isD = s >= 3 ? unchecked(tPdLDirty[ti * 3 + (s - 3)]) : unchecked(tPdBDirty[ti * 3 + s]);
      if (isD == 0) continue;
      const wasNull = (s >= 3 ? unchecked(oPdL[ti * 3 + (s - 3)]) : unchecked(oPdB[ti * 3 + s])) == SENTINEL_NULL;
      if (wantOvr == wasNull) continue;
      outAscii(' pd'); emitSiteName(s);
      outI32(s >= 3 ? unchecked(tPdL[ti * 3 + (s - 3)]) : unchecked(tPdB[ti * 3 + s]));
    }
  }
  if ((dirty & 2) != 0) {
    for (let s = 0; s < 6; s++) {
      const isD = s >= 3 ? unchecked(tGmLDirty[ti * 3 + (s - 3)]) : unchecked(tGmBDirty[ti * 3 + s]);
      if (isD == 0) continue;
      const wasNull = (s >= 3 ? unchecked(oGmL[ti * 3 + (s - 3)]) : unchecked(oGmB[ti * 3 + s])) == SENTINEL_NULL;
      if (wantOvr == wasNull) continue;
      outAscii(' gm'); emitSiteName(s);
      outI32(s >= 3 ? unchecked(tGmL[ti * 3 + (s - 3)]) : unchecked(tGmB[ti * 3 + s]));
    }
  }
  if ((dirty & 4) != 0 && wantOvr == (unchecked(oBopBExam[ti]) == 1)) { outAscii(' bop.b='); emitBoolTriple(tBopB, ti); }
  if ((dirty & 8) != 0 && wantOvr == (unchecked(oBopLExam[ti]) == 1)) { outAscii(' bop.l='); emitBoolTriple(tBopL, ti); }
  if ((dirty & 16) != 0 && wantOvr == (unchecked(oSupBExam[ti]) == 1)) { outAscii(' sup.b='); emitBoolTriple(tSupB, ti); }
  if ((dirty & 32) != 0 && wantOvr == (unchecked(oSupLExam[ti]) == 1)) { outAscii(' sup.l='); emitBoolTriple(tSupL, ti); }
  if ((dirty & 64) != 0) {
    let anyPi = false;
    for (let pi = 0; pi < 4; pi++) {
      if (unchecked(tPi[ti * 4 + pi]) != unchecked(oPi[ti * 4 + pi]) && wantOvr == (unchecked(oPi[ti * 4 + pi]) != -1)) {
        anyPi = true;
      }
    }
    if (anyPi) {
      for (let pi = 0; pi < 4; pi++) {
        if (unchecked(tPi[ti * 4 + pi]) == unchecked(oPi[ti * 4 + pi]) || wantOvr != (unchecked(oPi[ti * 4 + pi]) != -1)) continue;
        if (pi == 0) outAscii(' pi.m=');
        else if (pi == 1) outAscii(' pi.b=');
        else if (pi == 2) outAscii(' pi.d=');
        else outAscii(' pi.l=');
        outByte(unchecked(tPi[ti * 4 + pi]) == 1 ? 43 : 45);
      }
    }
  }
  if ((dirty & 128) != 0 && wantOvr == (unchecked(oMob[ti]) != SENTINEL_NULL)) { outAscii(' mob='); outI32(unchecked(tMob[ti])); }
  if ((dirty & 256) != 0 && wantOvr == (unchecked(oKtw[ti]) != SENTINEL_NULL)) { outAscii(' ktw='); outI32(unchecked(tKtw[ti])); }
  if ((dirty & 512) != 0 && wantOvr == (unchecked(oFurcB[ti]) != SENTINEL_NULL)) { outAscii(' furc.b='); outI32(unchecked(tFurcB[ti])); }
  if (upper) {
    if ((dirty & 1024) != 0 && wantOvr == (unchecked(oFurcML[ti]) != SENTINEL_NULL)) { outAscii(' furc.ml='); outI32(unchecked(tFurcML[ti])); }
    if ((dirty & 2048) != 0 && wantOvr == (unchecked(oFurcDL[ti]) != SENTINEL_NULL)) { outAscii(' furc.dl='); outI32(unchecked(tFurcDL[ti])); }
  } else {
    if ((dirty & 1024) != 0 && wantOvr == (unchecked(oFurcML[ti]) != SENTINEL_NULL)) { outAscii(' furc.l='); outI32(unchecked(tFurcML[ti])); }
  }
  return emittedCount + 1;
}

function handleExpandStatement(inPtr: i32, inLen: i32): i32 {
  if (!isSupportedVerb(inPtr, inLen)) {
    outAscii('{"generatedDsl":""}');
    return outLen;
  }
  const stPos = findDirectKey(inPtr, 0, inLen, 'state');
  const stEnd = stPos >= 0 ? skipJsonValueAt(inPtr, stPos, inLen) : 0;
  let ruleCount = stPos >= 0 ? readIntAt(inPtr, findDirectKey(inPtr, stPos, stEnd, 'ruleCount'), stEnd, 0) : 0;
  let toothHits = stPos >= 0 ? readIntAt(inPtr, findDirectKey(inPtr, stPos, stEnd, 'toothHits'), stEnd, 0) : 0;

  loadScopeAndChart(inPtr, inLen);

  const raPos = findDirectKey(inPtr, 0, inLen, 'rawArgs');
  const rLen = raPos >= 0 ? decodeStringAt(inPtr, raPos, inLen) : 0;
  const sBase = <i32>changetype<usize>(rawScratch);
  const len = rLen < 0 ? 0 : rLen;

  let i = 0;
  while (i <= len) {
    let semi = i;
    while (semi < len && <i32>load<u8>(sBase + semi) != 59) semi += 1;
    let s = i; while (s < semi && isWs(<i32>load<u8>(sBase + s))) s += 1;
    let e = semi; while (e > s && isWs(<i32>load<u8>(sBase + e - 1))) e -= 1;
    if (s < e && parseSingleRule(sBase, s, e)) {
      applyCurrentRule();
      ruleCount += 1;
    }
    i = semi + 1;
  }

  outAscii('{"generatedDsl":"');
  let emitted = 0;
  let updatedTeeth = 0;
  for (let ti = 0; ti < 32; ti++) {
    if (unchecked(tDirty[ti]) == 0) continue;
    const before = emitted;
    emitted = emitToothLineIfAny(ti, false, emitted);
    emitted = emitToothLineIfAny(ti, true, emitted);
    if (emitted > before) updatedTeeth += 1;
  }
  toothHits += updatedTeeth;

  outAscii('","summaryLines":["扩展(perio-dsl-rules)触发更新：');
  outI32(updatedTeeth);
  outAscii(' 颗牙"],"nextState":{"ruleCount":'); outI32(ruleCount);
  outAscii(',"toothHits":'); outI32(toothHits);
  outAscii('}}');
  return outLen;
}

function handleCreateState(): i32 {
  outAscii('{"state":{"ruleCount":0,"toothHits":0}}');
  return outLen;
}

function handleFormatSummary(inPtr: i32, inLen: i32): i32 {
  const rc = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'ruleCount'), inLen, 0);
  const th = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'toothHits'), inLen, 0);
  if (rc <= 0 || th <= 0) {
    outAscii('{"lines":[]}');
  } else {
    outAscii('{"lines":["扩展(perio-dsl-rules)规则执行：');
    outI32(rc); outAscii(' 条规则，更新 ');
    outI32(th); outAscii(' 颗牙"]}');
  }
  return outLen;
}

export function ext_call(op: i32, inPtr: i32, inLen: i32): i32 {
  outLen = 0;
  if (op == 3) return handleParseStatement(inPtr, inLen);
  if (op == 4) return handleCreateState();
  if (op == 7) return handleExpandStatement(inPtr, inLen);
  if (op == 9) return handleFormatSummary(inPtr, inLen);
  outAscii('{"handled":false}');
  return outLen;
}
