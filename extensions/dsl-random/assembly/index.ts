// @ts-nocheck — compiled by AssemblyScript (`asc`), not tsc.
/**
 * Zero-capability WebAssembly (`wasm-v1`) implementation of PerioDSL 2.0
 * extension `perio-dsl-random` v1.1.0.
 *
 * Preserves exact FNV-1a / Mulberry32 / `~s` / `~t` / `~adj` semantics from
 * v1.0.0 and adds `custom_statement` support (`delta`, `bop`, `pi`) with:
 * - Signed PD/GM/MOB/KTW deltas with clamping to normal clinical ranges
 * - Null preservation (unrecorded sites stay null; unexamined BOP/PI untouched)
 * - Default GM -> KTW/KMW linkage with adjustable probability & amplitude
 * - Exact-count Fisher-Yates BOP% and PI% sampling
 *
 * Memory & security design:
 * - Zero host imports.
 * - `--initialMemory 4 --maximumMemory 16` (256 KiB initial, 1 MiB hard cap).
 * - Fixed static byte arenas (`IN_BUF` 64 KiB, `OUT_BUF` 64 KiB) with pure
 *   byte-level JSON scanning and formatting: ZERO heap allocations per call.
 *
 * ABI:
 * - `ext_alloc(len: i32): i32`
 * - `ext_reset(): void`
 * - `ext_call(op: i32, inPtr: i32, inLen: i32): i32` (returns output byte length)
 * - `ext_out_ptr(): i32`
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
  if (len < 0 || len > BUF_CAP) {
    unreachable();
  }
  return <i32>changetype<usize>(IN_BUF);
}

export function ext_out_ptr(): i32 {
  return <i32>changetype<usize>(OUT_BUF);
}

// ---------------------------------------------------------------------------
// Output buffer byte writers (zero heap allocation)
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
  outByte(34); // '"'
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c == 34) {
      outByte(92); outByte(34);
    } else if (c == 92) {
      outByte(92); outByte(92);
    } else if (c == 10) {
      outByte(92); outByte(110);
    } else if (c == 13) {
      outByte(92); outByte(114);
    } else if (c == 9) {
      outByte(92); outByte(116);
    } else if (c < 0x80) {
      outByte(c);
    } else if (c < 0x800) {
      outByte(0xc0 | (c >> 6));
      outByte(0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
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
  outByte(34); // '"'
}

function outJsonEscapedSlice(base: i32, start: i32, end: i32): void {
  outByte(34); // '"'
  for (let i = start; i < end; i++) {
    const b = <i32>load<u8>(base + i);
    if (b == 34 || b == 92) {
      outByte(92);
      outByte(b);
    } else if (b == 10) {
      outByte(92); outByte(110);
    } else if (b == 13) {
      outByte(92); outByte(114);
    } else if (b == 9) {
      outByte(92); outByte(116);
    } else {
      outByte(b);
    }
  }
  outByte(34); // '"'
}

function outRawSlice(base: i32, start: i32, end: i32): void {
  for (let i = start; i < end; i++) {
    outByte(<i32>load<u8>(base + i));
  }
}

const DIGIT_BUF = new StaticArray<u8>(16);

function outU32(val: u32): void {
  if (val == 0) {
    outByte(48);
    return;
  }
  let v: u32 = val;
  let n: i32 = 0;
  while (v > 0) {
    const d = v % 10;
    unchecked((DIGIT_BUF[n] = <u8>(48 + d)));
    n += 1;
    v = v / 10;
  }
  for (let i = n - 1; i >= 0; i--) {
    outByte(<i32>unchecked(DIGIT_BUF[i]));
  }
}

function outI32(val: i32): void {
  if (val < 0) {
    outByte(45); // '-'
    outU32(<u32>(-<i64>val));
  } else {
    outU32(<u32>val);
  }
}

// ---------------------------------------------------------------------------
// Zero-alloc byte-level JSON scanner (respects quoted strings)
// ---------------------------------------------------------------------------
let tokStart: i32 = 0;
let tokEnd: i32 = 0;
const RAW_SCRATCH_CAP: i32 = 1024;
let rawScratch = new StaticArray<u8>(RAW_SCRATCH_CAP);
let rawScratchLen: i32 = 0;

@inline
function isWs(b: i32): bool {
  return b == 32 || b == 9 || b == 10 || b == 13;
}

function matchKeyAt(base: i32, pos: i32, key: string): bool {
  // pos points at first byte after opening '"'
  const n = key.length;
  for (let i = 0; i < n; i++) {
    if (<i32>load<u8>(base + pos + i) != key.charCodeAt(i)) return false;
  }
  return <i32>load<u8>(base + pos + n) == 34; // closing '"'
}

/**
 * Find the value start offset for a JSON key anywhere in `[0, len)`.
 * Properly skips string values so content inside strings never triggers false hits.
 */
function findJsonValueStart(base: i32, len: i32, key: string): i32 {
  let i = 0;
  const klen = key.length;
  while (i < len) {
    const b = <i32>load<u8>(base + i);
    if (b == 34) {
      // Check if this quoted string is the target key followed by ':'
      if (i + 1 + klen < len && matchKeyAt(base, i + 1, key)) {
        let p = i + 2 + klen;
        while (p < len && isWs(<i32>load<u8>(base + p))) p += 1;
        if (p < len && <i32>load<u8>(base + p) == 58) { // ':'
          p += 1;
          while (p < len && isWs(<i32>load<u8>(base + p))) p += 1;
          return p;
        }
      }
      // Skip entire string literal
      i += 1;
      while (i < len) {
        const c = <i32>load<u8>(base + i);
        if (c == 92) {
          i += 2;
          continue;
        }
        if (c == 34) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Decode JSON string value at `start` into `rawScratch` (UTF-8 bytes).
 * Returns decoded byte length, or -1 if value is not a string.
 */
function jsonDecodeStringToScratch(base: i32, len: i32, key: string): i32 {
  const p = findJsonValueStart(base, len, key);
  if (p < 0 || p >= len || <i32>load<u8>(base + p) != 34) return -1;
  rawScratchLen = 0;
  let i = p + 1;
  while (i < len) {
    const b = <i32>load<u8>(base + i);
    if (b == 34) break;
    if (b == 92 && i + 1 < len) {
      const n = <i32>load<u8>(base + i + 1);
      if (n == 34 || n == 92 || n == 47) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      } else if (n == 110) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 10)); rawScratchLen += 1; }
      } else if (n == 114) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 13)); rawScratchLen += 1; }
      } else if (n == 116) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 9)); rawScratchLen += 1; }
      } else if (n == 117 && i + 5 < len) {
        // \uXXXX -> minimal UTF-8 encoding
        let cp: i32 = 0;
        for (let k = 0; k < 4; k++) {
          const h = <i32>load<u8>(base + i + 2 + k);
          let d: i32 = 0;
          if (h >= 48 && h <= 57) d = h - 48;
          else if (h >= 65 && h <= 70) d = h - 55;
          else if (h >= 97 && h <= 102) d = h - 87;
          cp = (cp << 4) | d;
        }
        if (cp < 0x80) {
          if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>cp)); rawScratchLen += 1; }
        } else if (cp < 0x800) {
          if (rawScratchLen + 2 <= RAW_SCRATCH_CAP) {
            unchecked((rawScratch[rawScratchLen] = <u8>(0xc0 | (cp >> 6))));
            unchecked((rawScratch[rawScratchLen + 1] = <u8>(0x80 | (cp & 0x3f))));
            rawScratchLen += 2;
          }
        } else {
          if (rawScratchLen + 3 <= RAW_SCRATCH_CAP) {
            unchecked((rawScratch[rawScratchLen] = <u8>(0xe0 | (cp >> 12))));
            unchecked((rawScratch[rawScratchLen + 1] = <u8>(0x80 | ((cp >> 6) & 0x3f))));
            unchecked((rawScratch[rawScratchLen + 2] = <u8>(0x80 | (cp & 0x3f))));
            rawScratchLen += 3;
          }
        }
        i += 6;
        continue;
      } else {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      }
      i += 2;
      continue;
    }
    if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>b)); rawScratchLen += 1; }
    i += 1;
  }
  return rawScratchLen;
}

/** Find raw byte span `(tokStart, tokEnd)` of a JSON string value (without decoding). */
function jsonFindStringSpan(base: i32, len: i32, key: string): bool {
  const p = findJsonValueStart(base, len, key);
  if (p < 0 || p >= len || <i32>load<u8>(base + p) != 34) return false;
  tokStart = p + 1;
  let i = p + 1;
  while (i < len) {
    const b = <i32>load<u8>(base + i);
    if (b == 92) {
      i += 2;
      continue;
    }
    if (b == 34) {
      tokEnd = i;
      return true;
    }
    i += 1;
  }
  return false;
}

function spanEqualsAscii(base: i32, start: i32, end: i32, lit: string): bool {
  const n = lit.length;
  if (end - start != n) return false;
  for (let i = 0; i < n; i++) {
    if (<i32>load<u8>(base + start + i) != lit.charCodeAt(i)) return false;
  }
  return true;
}

function jsonHasNull(base: i32, len: i32, key: string): bool {
  const p = findJsonValueStart(base, len, key);
  if (p < 0 || p >= len) return true;
  return <i32>load<u8>(base + p) == 110; // 'n'
}

function jsonGetI32(base: i32, len: i32, key: string, fallback: i32 = 0): i32 {
  const p = findJsonValueStart(base, len, key);
  if (p < 0 || p >= len) return fallback;
  let i = p;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) {
    neg = true;
    i += 1;
  }
  let hasDigit = false;
  let v: i64 = 0;
  while (i < len) {
    const c = <i32>load<u8>(base + i);
    if (c < 48 || c > 57) break;
    hasDigit = true;
    v = v * 10 + (c - 48);
    i += 1;
  }
  if (!hasDigit) return fallback;
  return neg ? <i32>(-v) : <i32>v;
}

function jsonGetU32(base: i32, len: i32, key: string, fallback: u32 = 0): u32 {
  const p = findJsonValueStart(base, len, key);
  if (p < 0 || p >= len) return fallback;
  let i = p;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) {
    neg = true;
    i += 1;
  }
  let hasDigit = false;
  let v: u64 = 0;
  while (i < len) {
    const c = <i32>load<u8>(base + i);
    if (c < 48 || c > 57) break;
    hasDigit = true;
    v = v * 10 + <u64>(c - 48);
    i += 1;
  }
  if (!hasDigit) return fallback;
  if (neg) return <u32>(-<i64>v);
  return <u32>v;
}

// ---------------------------------------------------------------------------
// FNV-1a 32-bit hashing & Mulberry32 PRNG (bit-exact with original random.ts)
// ---------------------------------------------------------------------------
function hashBytesToSeed(base: i32, start: i32, end: i32): u32 {
  let hash: u32 = 0x811c9dc5;
  for (let i = start; i < end; i++) {
    hash ^= <u32>load<u8>(base + i);
    hash = hash * 0x01000193;
  }
  return hash == 0 ? 1 : hash;
}

function mixSeed4(a: u32, b: u32, c: u32, d: u32): u32 {
  let h: u32 = 0x811c9dc5;
  h ^= a; h = h * 0x01000193;
  h ^= b; h = h * 0x01000193;
  h ^= c; h = h * 0x01000193;
  h ^= d; h = h * 0x01000193;
  return h == 0 ? 1 : h;
}

function mixSeed5(a: u32, b: u32, c: u32, d: u32, e: u32): u32 {
  let h: u32 = 0x811c9dc5;
  h ^= a; h = h * 0x01000193;
  h ^= b; h = h * 0x01000193;
  h ^= c; h = h * 0x01000193;
  h ^= d; h = h * 0x01000193;
  h ^= e; h = h * 0x01000193;
  return h == 0 ? 1 : h;
}

function mixSeed6(a: u32, b: u32, c: u32, d: u32, e: u32, f: u32): u32 {
  let h: u32 = 0x811c9dc5;
  h ^= a; h = h * 0x01000193;
  h ^= b; h = h * 0x01000193;
  h ^= c; h = h * 0x01000193;
  h ^= d; h = h * 0x01000193;
  h ^= e; h = h * 0x01000193;
  h ^= f; h = h * 0x01000193;
  return h == 0 ? 1 : h;
}

let nextRngState: u32 = 1;

function mulberry32Next(state: u32): f64 {
  const s: u32 = (state == 0 ? 1 : state) + 0x6d2b79f5;
  nextRngState = s;
  let t: u32 = (s ^ (s >> 15)) * (1 | s);
  t = (t + (t ^ (t >> 7)) * (61 | t)) ^ t;
  return <f64>(t ^ (t >> 14)) / 4294967296.0;
}

function randIntFromUnit(u: f64, lo: i32, hi: i32): i32 {
  if (lo >= hi) return lo;
  return lo + <i32>Math.floor(u * <f64>(hi - lo + 1));
}

function getArchJaw(fdi: i32): i32 {
  if ((fdi >= 11 && fdi <= 18) || (fdi >= 21 && fdi <= 28)) return 0;
  if ((fdi >= 31 && fdi <= 38) || (fdi >= 41 && fdi <= 48)) return 1;
  return -1;
}

function getArchPos(fdi: i32): i32 {
  if (fdi >= 11 && fdi <= 18) return 18 - fdi;
  if (fdi >= 21 && fdi <= 28) return 8 + (fdi - 21);
  if (fdi >= 41 && fdi <= 48) return 48 - fdi;
  if (fdi >= 31 && fdi <= 38) return 8 + (fdi - 31);
  return -1;
}

// ---------------------------------------------------------------------------
// Byte-slice helpers for `<a-b>[~s|~t|~adj]` parsing
// ---------------------------------------------------------------------------
@inline
function toLowerAscii(b: i32): i32 {
  return b >= 65 && b <= 90 ? b + 32 : b;
}

function trimStartIdx(base: i32, start: i32, end: i32): i32 {
  let lo = start;
  while (lo < end && isWs(<i32>load<u8>(base + lo))) lo += 1;
  return lo;
}

function trimEndIdx(base: i32, start: i32, end: i32): i32 {
  let hi = end;
  while (hi > start && isWs(<i32>load<u8>(base + hi - 1))) hi -= 1;
  return hi;
}

// Mode enum: 0 = none, 1 = 's', 2 = 't', 3 = 'adj'
let cleanedEnd: i32 = 0;

function extractSuffix(base: i32, start: i32, end: i32): i32 {
  const hi = trimEndIdx(base, start, end);
  let tilde = -1;
  for (let i = hi - 1; i >= start; i--) {
    if (<i32>load<u8>(base + i) == 126) { // '~'
      tilde = i;
      break;
    }
  }
  if (tilde < 0) {
    cleanedEnd = hi;
    return 0;
  }
  const s = trimStartIdx(base, tilde + 1, hi);
  const n = hi - s;
  if (n == 1) {
    const c = toLowerAscii(<i32>load<u8>(base + s));
    if (c == 115) { // 's'
      cleanedEnd = trimEndIdx(base, start, tilde);
      return 1;
    }
    if (c == 116) { // 't'
      cleanedEnd = trimEndIdx(base, start, tilde);
      return 2;
    }
  } else if (n == 3) {
    if (
      toLowerAscii(<i32>load<u8>(base + s)) == 97
      && toLowerAscii(<i32>load<u8>(base + s + 1)) == 100
      && toLowerAscii(<i32>load<u8>(base + s + 2)) == 106
    ) {
      cleanedEnd = trimEndIdx(base, start, tilde);
      return 3;
    }
  }
  cleanedEnd = hi;
  return 0;
}

function stripMmSuffix(base: i32, start: i32, end: i32): i32 {
  const hi = trimEndIdx(base, start, end);
  if (hi - start >= 2) {
    if (
      toLowerAscii(<i32>load<u8>(base + hi - 2)) == 109
      && toLowerAscii(<i32>load<u8>(base + hi - 1)) == 109
    ) {
      return trimEndIdx(base, start, hi - 2);
    }
  }
  return hi;
}

function isPlainNumber(base: i32, start: i32, end: i32): bool {
  if (start >= end) return false;
  let i = start;
  if (<i32>load<u8>(base + i) == 45) i += 1;
  if (i >= end) return false;
  let seenDot = false;
  let seenDigit = false;
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    if (c >= 48 && c <= 57) {
      seenDigit = true;
    } else if (c == 46 && !seenDot) {
      seenDot = true;
    } else {
      return false;
    }
    i += 1;
  }
  return seenDigit;
}

function sliceHasDot(base: i32, start: i32, end: i32): bool {
  for (let i = start; i < end; i++) {
    if (<i32>load<u8>(base + i) == 46) return true;
  }
  return false;
}

function parseIntStrict(base: i32, start: i32, end: i32): i32 {
  let i = start;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) {
    neg = true;
    i += 1;
  }
  let v: i64 = 0;
  while (i < end) {
    v = v * 10 + (<i32>load<u8>(base + i) - 48);
    i += 1;
  }
  return neg ? <i32>(-v) : <i32>v;
}

function parseRoundedDecimal(base: i32, start: i32, end: i32): i32 {
  let i = start;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) {
    neg = true;
    i += 1;
  }
  let intPart: f64 = 0;
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    if (c == 46) { i += 1; break; }
    intPart = intPart * 10.0 + <f64>(c - 48);
    i += 1;
  }
  let frac: f64 = 0;
  let scale: f64 = 0.1;
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    frac += <f64>(c - 48) * scale;
    scale *= 0.1;
    i += 1;
  }
  const val = neg ? -(intPart + frac) : (intPart + frac);
  const r = <i32>Math.round(val);
  return r == 0 ? 0 : r;
}

function hasCmUnit(base: i32, start: i32, end: i32): bool {
  for (let i = start; i < end; i++) {
    const b0 = toLowerAscii(<i32>load<u8>(base + i));
    // "cm"
    if (i + 1 < end && b0 == 99 && toLowerAscii(<i32>load<u8>(base + i + 1)) == 109) {
      return true;
    }
    // "厘米" UTF-8: E5 8E 98 E7 B1 B3
    if (
      i + 5 < end
      && <i32>load<u8>(base + i) == 0xe5
      && <i32>load<u8>(base + i + 1) == 0x8e
      && <i32>load<u8>(base + i + 2) == 0x98
      && <i32>load<u8>(base + i + 3) == 0xe7
      && <i32>load<u8>(base + i + 4) == 0xb1
      && <i32>load<u8>(base + i + 5) == 0xb3
    ) {
      return true;
    }
    // "公分" UTF-8: E5 85 AC E5 88 86
    if (
      i + 5 < end
      && <i32>load<u8>(base + i) == 0xe5
      && <i32>load<u8>(base + i + 1) == 0x85
      && <i32>load<u8>(base + i + 2) == 0xac
      && <i32>load<u8>(base + i + 3) == 0xe5
      && <i32>load<u8>(base + i + 4) == 0x88
      && <i32>load<u8>(base + i + 5) == 0x86
    ) {
      return true;
    }
  }
  return false;
}

function outDiagStart(
  code: string,
  line: i32,
  col: i32,
  toothNull: bool,
  tooth: i32,
  isGm: bool,
): void {
  outAscii('{"code":'); outUtf8StrLit(code);
  outAscii(',"severity":"error","line":'); outI32(line);
  outAscii(',"column":'); outI32(col);
  if (!toothNull) {
    outAscii(',"tooth":'); outI32(tooth);
  }
  outAscii(isGm ? ',"field":"GM"' : ',"field":"PD"');
}

let boundValid: bool = false;
let boundValue: i32 = 0;
let diagWritten: bool = false;

function validateBound(
  base: i32,
  s: i32,
  e: i32,
  isGm: bool,
  line: i32,
  col: i32,
  toothNull: bool,
  tooth: i32,
): void {
  boundValid = false;
  const lo = trimStartIdx(base, s, e);
  const hi = trimEndIdx(base, lo, e);
  if (!isPlainNumber(base, lo, hi)) return;

  const minAllowed: i32 = isGm ? -19 : 0;
  const maxAllowed: i32 = 19;

  if (sliceHasDot(base, lo, hi)) {
    const rounded = parseRoundedDecimal(base, lo, hi);
    if (diagWritten) outByte(44);
    outDiagStart('NON_INTEGER_VALUE', line, col, toothNull, tooth, isGm);
    outAscii(',"expected":"整数边界","actual":');
    outJsonEscapedSlice(base, lo, hi);
    outAscii(',"message":"');
    outAscii(isGm ? 'GM' : 'PD');
    outAscii(' 区间边界不接受小数 \\"');
    outRawSlice(base, lo, hi);
    outAscii('\\""');
    outAscii(',"fixSuggestion":"改用整数 ');
    outI32(rounded);
    outAscii('"}');
    diagWritten = true;
    return;
  }

  const v = parseIntStrict(base, lo, hi);
  if (v < minAllowed || v > maxAllowed) {
    if (diagWritten) outByte(44);
    outDiagStart('VALUE_OUT_OF_RANGE', line, col, toothNull, tooth, isGm);
    outAscii(',"expected":"');
    outI32(minAllowed); outAscii('..'); outI32(maxAllowed); outAscii(' 整数"');
    outAscii(',"actual":');
    outJsonEscapedSlice(base, lo, hi);
    outAscii(',"message":"');
    outAscii(isGm ? 'GM' : 'PD');
    outAscii(' 数值 \\"');
    outRawSlice(base, lo, hi);
    outAscii('\\" 超出允许范围 [');
    outI32(minAllowed); outAscii(', '); outI32(maxAllowed);
    outAscii(']，已拦截"');
    outAscii(',"fixSuggestion":"请输入 ');
    outI32(minAllowed); outAscii(' 至 '); outI32(maxAllowed);
    outAscii(' mm 之间的整数"}');
    diagWritten = true;
    return;
  }

  boundValid = true;
  boundValue = v == 0 ? 0 : v;
}

function outModeField(mode: i32): void {
  if (mode == 1) outAscii(',"randomMode":"s"');
  else if (mode == 2) outAscii(',"randomMode":"t"');
  else if (mode == 3) outAscii(',"randomMode":"adj"');
}

function handleParseRange(inPtr: i32, inLen: i32, isDelta: bool): i32 {
  if (!jsonFindStringSpan(inPtr, inLen, 'field')) {
    outAscii('{"handled":false}');
    return outLen;
  }
  const isPd = spanEqualsAscii(inPtr, tokStart, tokEnd, 'PD');
  const isGm = spanEqualsAscii(inPtr, tokStart, tokEnd, 'GM');
  if (!isPd && !isGm) {
    outAscii('{"handled":false}');
    return outLen;
  }

  const rLen = jsonDecodeStringToScratch(inPtr, inLen, 'raw');
  if (rLen < 0) {
    outAscii('{"handled":false}');
    return outLen;
  }
  const line = jsonGetI32(inPtr, inLen, 'line', 1);
  const col = jsonGetI32(inPtr, inLen, 'column', 1);
  const toothNull = jsonHasNull(inPtr, inLen, 'tooth');
  const tooth = jsonGetI32(inPtr, inLen, 'tooth', 0);

  const sBase = <i32>changetype<usize>(rawScratch);
  const rawLo = trimStartIdx(sBase, 0, rLen);
  const rawHi = trimEndIdx(sBase, rawLo, rLen);

  const m1 = extractSuffix(sBase, rawLo, rawHi);
  const afterMmEnd = stripMmSuffix(sBase, rawLo, cleanedEnd);
  const m2 = extractSuffix(sBase, rawLo, afterMmEnd);
  const innerLo = trimStartIdx(sBase, rawLo, cleanedEnd);
  const innerHi = trimEndIdx(sBase, innerLo, cleanedEnd);
  const finalMode = m1 != 0 ? m1 : m2;

  if (hasCmUnit(sBase, rawLo, rawHi)) {
    let hasDigit = false;
    let hasDash = false;
    for (let i = rawLo; i < rawHi; i++) {
      const ch = <i32>load<u8>(sBase + i);
      if (ch >= 48 && ch <= 57) hasDigit = true;
      else if (i > rawLo && ch == 45) hasDash = true;
    }
    if (hasDigit && hasDash) {
      outAscii('{"handled":true,"payload":null,"diagnostics":[');
      outDiagStart('CM_SCALE_BLOCKED', line, col, toothNull, tooth, isGm);
      outAscii(',"expected":"毫米整数","actual":');
      outJsonEscapedSlice(sBase, rawLo, rawHi);
      outAscii(',"message":"');
      outAscii(isGm ? 'GM' : 'PD');
      outAscii(' 检测到厘米单位 \\"');
      outRawSlice(sBase, rawLo, rawHi);
      outAscii('\\"');
      outAscii('，已拦截","fixSuggestion":"牙周检查单位为毫米（mm），请确认是否误写为厘米"}]}');
      return outLen;
    }
  }

  // Locate separator '-' between two numeric tokens (skip optional leading minus).
  let splitIdx = -1;
  for (let i = innerLo + 1; i < innerHi; i++) {
    if (<i32>load<u8>(sBase + i) == 45) {
      const lEnd = trimEndIdx(sBase, innerLo, i);
      const rStart = trimStartIdx(sBase, i + 1, innerHi);
      if (isPlainNumber(sBase, innerLo, lEnd) && isPlainNumber(sBase, rStart, innerHi)) {
        splitIdx = i;
        break;
      }
    }
  }

  if (splitIdx > innerLo) {
    diagWritten = false;
    if (hasCmUnit(sBase, rawLo, rawHi)) {
      outAscii('{"handled":true,"payload":null,"diagnostics":[');
      outDiagStart('CM_SCALE_BLOCKED', line, col, toothNull, tooth, isGm);
      outAscii(',"expected":"毫米整数","actual":');
      outJsonEscapedSlice(sBase, rawLo, rawHi);
      outAscii(',"message":"');
      outAscii(isGm ? 'GM' : 'PD');
      outAscii(' 检测到厘米单位 \\"');
      outRawSlice(sBase, rawLo, rawHi);
      outAscii('\\"');
      outAscii('，已拦截","fixSuggestion":"牙周检查单位为毫米（mm），请确认是否误写为厘米"}]}');
      return outLen;
    }

    const lEnd = trimEndIdx(sBase, innerLo, splitIdx);
    const rStart = trimStartIdx(sBase, splitIdx + 1, innerHi);

    outAscii('{"handled":true,"diagnostics":[');
    validateBound(sBase, innerLo, lEnd, isGm, line, col, toothNull, tooth);
    const okA = boundValid;
    const valA = boundValue;
    validateBound(sBase, rStart, innerHi, isGm, line, col, toothNull, tooth);
    const okB = boundValid;
    const valB = boundValue;

    if (!okA || !okB) {
      outAscii('],"payload":null}');
      return outLen;
    }
    const lo = valA < valB ? valA : valB;
    const hi = valA > valB ? valA : valB;
    if (isDelta && lo < 0) {
      if (diagWritten) outByte(44);
      outDiagStart('INVALID_VALUE', line, col, toothNull, tooth, isGm);
      outAscii(',"expected":"非负区间（如 1-4~s）","actual":');
      outJsonEscapedSlice(sBase, rawLo, rawHi);
      outAscii(',"message":"相对增减量不能为负数 \\"');
      outRawSlice(sBase, rawLo, rawHi);
      outAscii('\\"');
      outAscii('，方向由 += / -= 决定","fixSuggestion":"示例: @ovr 11 pd-=1-4~s"}],"payload":null}');
      return outLen;
    }

    outAscii('],"payload":{"min":'); outI32(lo);
    outAscii(',"max":'); outI32(hi);
    outModeField(finalMode);
    outAscii('}}');
    return outLen;
  }

  if (finalMode != 0 && isPlainNumber(sBase, innerLo, innerHi)) {
    diagWritten = false;
    outAscii('{"handled":true,"diagnostics":[');
    validateBound(sBase, innerLo, innerHi, isGm, line, col, toothNull, tooth);
    if (!boundValid) {
      outAscii('],"payload":null}');
      return outLen;
    }
    const v = boundValue;
    if (isDelta && v < 0) {
      if (diagWritten) outByte(44);
      outDiagStart('INVALID_VALUE', line, col, toothNull, tooth, isGm);
      outAscii(',"expected":"非负区间（如 1-4~s）","actual":');
      outJsonEscapedSlice(sBase, rawLo, rawHi);
      outAscii(',"message":"相对增减量不能为负数 \\"');
      outRawSlice(sBase, rawLo, rawHi);
      outAscii('\\"');
      outAscii('，方向由 += / -= 决定","fixSuggestion":"示例: @ovr 11 pd-=1-4~s"}],"payload":null}');
      return outLen;
    }
    outAscii('],"payload":{"min":'); outI32(v);
    outAscii(',"max":'); outI32(v);
    outModeField(finalMode);
    outAscii('}}');
    return outLen;
  }

  outAscii('{"handled":false}');
  return outLen;
}

function handleCreateState(inPtr: i32, inLen: i32): i32 {
  let baseSeed: u32 = 1;
  if (!jsonHasNull(inPtr, inLen, 'seed')) {
    const s = jsonGetU32(inPtr, inLen, 'seed', 0);
    baseSeed = s == 0 ? 1 : s;
  } else if (jsonFindStringSpan(inPtr, inLen, 'rawTextHash')) {
    baseSeed = hashBytesToSeed(inPtr, tokStart, tokEnd);
  }
  outAscii('{"state":{"baseSeed":'); outU32(baseSeed);
  outAscii(',"legacyState":'); outU32(baseSeed);
  outAscii(',"sampledCount":0,"stmtSeq":0,"stmtChanged":0}}');
  return outLen;
}

function handleSample(inPtr: i32, inLen: i32, isDelta: bool): i32 {
  const baseSeed = jsonGetU32(inPtr, inLen, 'baseSeed', 1);
  let legacyState = jsonGetU32(inPtr, inLen, 'legacyState', baseSeed);
  let sampledCount = jsonGetI32(inPtr, inLen, 'sampledCount', 0);
  const stmtSeq = jsonGetI32(inPtr, inLen, 'stmtSeq', 0);
  const stmtChanged = jsonGetI32(inPtr, inLen, 'stmtChanged', 0);
  const fdi = jsonGetI32(inPtr, inLen, 'fdi', 11);
  const siteIndex = jsonGetI32(inPtr, inLen, 'siteIndex', 0);

  let isGm = false;
  if (jsonFindStringSpan(inPtr, inLen, 'field')) {
    isGm = spanEqualsAscii(inPtr, tokStart, tokEnd, 'GM');
  }
  let sideTag: u32 = 1;
  if (jsonFindStringSpan(inPtr, inLen, 'side')) {
    if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'lingual')) sideTag = 2;
  }
  let isDefaultPurpose = false;
  if (jsonFindStringSpan(inPtr, inLen, 'purpose')) {
    isDefaultPurpose =
      spanEqualsAscii(inPtr, tokStart, tokEnd, 'default')
      || spanEqualsAscii(inPtr, tokStart, tokEnd, 'autofill');
  }

  const payloadNull = jsonHasNull(inPtr, inLen, 'payload');
  let lo: i32 = payloadNull ? 1 : jsonGetI32(inPtr, inLen, 'min', 1);
  let hi: i32 = payloadNull ? 3 : jsonGetI32(inPtr, inLen, 'max', 3);
  let mode: i32 = 0;
  if (!payloadNull && jsonFindStringSpan(inPtr, inLen, 'randomMode')) {
    if (spanEqualsAscii(inPtr, tokStart, tokEnd, 's')) mode = 1;
    else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 't')) mode = 2;
    else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'adj')) mode = 3;
  }

  if (lo > hi) {
    const tmp = lo; lo = hi; hi = tmp;
  }

  let fieldTag: u32 = 1;
  if (!isDelta && isDefaultPurpose) {
    fieldTag = isGm ? 4 : 3;
  } else {
    fieldTag = isGm ? 2 : 1;
  }

  let outVal: i32 = lo;
  if (lo != hi) {
    sampledCount += 1;
    if (mode == 0) {
      const u = mulberry32Next(legacyState);
      legacyState = nextRngState;
      outVal = randIntFromUnit(u, lo, hi);
    } else if (mode == 1) {
      const s = mixSeed6(baseSeed, 0x53, fieldTag, <u32>fdi, sideTag, <u32>siteIndex);
      outVal = randIntFromUnit(mulberry32Next(s), lo, hi);
    } else if (mode == 2) {
      const s = mixSeed4(baseSeed, 0x54, fieldTag, <u32>fdi);
      outVal = randIntFromUnit(mulberry32Next(s), lo, hi);
    } else {
      const jaw = getArchJaw(fdi);
      const pos = getArchPos(fdi);
      if (jaw < 0 || pos < 0) {
        const s = mixSeed4(baseSeed, 0x41, fieldTag, <u32>fdi);
        outVal = randIntFromUnit(mulberry32Next(s), lo, hi);
      } else {
        const stride = 2;
        const leftAnchorPos = (pos / stride) * stride;
        let rightAnchorPos = leftAnchorPos + stride;
        if (rightAnchorPos > 15) rightAnchorPos = 15;
        const uLeft = mulberry32Next(mixSeed5(baseSeed, 0x41444a, fieldTag, <u32>jaw, <u32>leftAnchorPos));
        const uRight = mulberry32Next(mixSeed5(baseSeed, 0x41444a, fieldTag, <u32>jaw, <u32>rightAnchorPos));
        const t: f64 = rightAnchorPos == leftAnchorPos
          ? 0.0
          : <f64>(pos - leftAnchorPos) / <f64>(rightAnchorPos - leftAnchorPos);
        const baseUnit = uLeft + (uRight - uLeft) * t;
        let anchorVal = lo + <i32>Math.round(baseUnit * <f64>(hi - lo));
        if (anchorVal < lo) anchorVal = lo;
        if (anchorVal > hi) anchorVal = hi;
        outVal = anchorVal;
      }
    }
  }

  outAscii('{"value":'); outI32(outVal);
  outAscii(',"nextState":{"baseSeed":'); outU32(baseSeed);
  outAscii(',"legacyState":'); outU32(legacyState);
  outAscii(',"sampledCount":'); outI32(sampledCount);
  outAscii(',"stmtSeq":'); outI32(stmtSeq);
  outAscii(',"stmtChanged":'); outI32(stmtChanged);
  outAscii('}}');
  return outLen;
}

// ---------------------------------------------------------------------------
// Depth-aware JSON object scanner (for op 3 parseStatement & op 7 expandStatement)
// ---------------------------------------------------------------------------
function skipJsonValueAt(base: i32, p: i32, end: i32): i32 {
  let i = p;
  while (i < end && isWs(<i32>load<u8>(base + i))) i += 1;
  if (i >= end) return end;
  const b = <i32>load<u8>(base + i);
  if (b == 34) { // string
    i += 1;
    while (i < end) {
      const c = <i32>load<u8>(base + i);
      if (c == 92) { i += 2; continue; }
      if (c == 34) return i + 1;
      i += 1;
    }
    return end;
  }
  if (b == 123 || b == 91) { // '{' or '['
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

/** Find value start offset for a direct child key of the JSON object spanning [objStart, objEnd). */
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

function readU32At(base: i32, p: i32, end: i32, fallback: u32): u32 {
  if (p < 0 || p >= end) return fallback;
  let i = p;
  let neg = false;
  if (<i32>load<u8>(base + i) == 45) { neg = true; i += 1; }
  let hasDigit = false;
  let v: u64 = 0;
  while (i < end) {
    const c = <i32>load<u8>(base + i);
    if (c < 48 || c > 57) break;
    hasDigit = true;
    v = v * 10 + <u64>(c - 48);
    i += 1;
  }
  if (!hasDigit) return fallback;
  return neg ? <u32>(-<i64>v) : <u32>v;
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
      if (n == 34 || n == 92 || n == 47) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      } else if (n == 110) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 10)); rawScratchLen += 1; }
      } else if (n == 114) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 13)); rawScratchLen += 1; }
      } else if (n == 116) {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = 9)); rawScratchLen += 1; }
      } else {
        if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      }
      i += 2;
      continue;
    }
    if (rawScratchLen < RAW_SCRATCH_CAP) { unchecked((rawScratch[rawScratchLen] = <u8>b)); rawScratchLen += 1; }
    i += 1;
  }
  return rawScratchLen;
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

// ---------------------------------------------------------------------------
// Fixed 32-tooth chart state for v1.1.0 custom statements (`delta`, `bop`, `pi`)
// ---------------------------------------------------------------------------
const SENTINEL_NULL: i32 = -9999;

const tType = new StaticArray<u8>(32);        // 0=natural,1=implant,2=crown,3=bridge,4=removable,5=missing
const tPdB = new StaticArray<i32>(96);
const tPdL = new StaticArray<i32>(96);
const tGmB = new StaticArray<i32>(96);
const tGmL = new StaticArray<i32>(96);
const tMob = new StaticArray<i32>(32);
const tKtw = new StaticArray<i32>(32);
const tBopBExam = new StaticArray<u8>(32);
const tBopLExam = new StaticArray<u8>(32);
const tBopB = new StaticArray<u8>(96);
const tBopL = new StaticArray<u8>(96);
const tPi = new StaticArray<i8>(128);         // -1=null, 0=false, 1=true
const tInScope = new StaticArray<u8>(32);
const tTarget = new StaticArray<u8>(32);
const targetCopy = new StaticArray<u8>(32);
const tNewPdB = new StaticArray<i32>(96);
const tNewPdL = new StaticArray<i32>(96);
const tNewGmB = new StaticArray<i32>(96);
const tNewGmL = new StaticArray<i32>(96);
const tNewMob = new StaticArray<i32>(32);
const tNewKtw = new StaticArray<i32>(32);
const idxPool = new StaticArray<i32>(192);
const shuffledPool = new StaticArray<u8>(192);

let scopePd: bool = true;
let scopeGm: bool = true;
let scopeMob: bool = true;
let scopeKtw: bool = true;
let scopeBop: bool = true;
let scopePi: bool = true;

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

function resetChartArrays(): void {
  for (let i = 0; i < 32; i++) {
    unchecked((tType[i] = 0));
    unchecked((tMob[i] = SENTINEL_NULL));
    unchecked((tKtw[i] = SENTINEL_NULL));
    unchecked((tNewMob[i] = SENTINEL_NULL));
    unchecked((tNewKtw[i] = SENTINEL_NULL));
    unchecked((tBopBExam[i] = 0));
    unchecked((tBopLExam[i] = 0));
    unchecked((tInScope[i] = 0));
    unchecked((tTarget[i] = 0));
  }
  for (let i = 0; i < 96; i++) {
    unchecked((tPdB[i] = SENTINEL_NULL));
    unchecked((tPdL[i] = SENTINEL_NULL));
    unchecked((tGmB[i] = SENTINEL_NULL));
    unchecked((tGmL[i] = SENTINEL_NULL));
    unchecked((tNewPdB[i] = SENTINEL_NULL));
    unchecked((tNewPdL[i] = SENTINEL_NULL));
    unchecked((tNewGmB[i] = SENTINEL_NULL));
    unchecked((tNewGmL[i] = SENTINEL_NULL));
    unchecked((tBopB[i] = 0));
    unchecked((tBopL[i] = 0));
  }
  for (let i = 0; i < 128; i++) unchecked((tPi[i] = -1));
  scopePd = false; scopeGm = false; scopeMob = false;
  scopeKtw = false; scopeBop = false; scopePi = false;
}

function parseIntTripleArray(base: i32, p: i32, end: i32, outArr: StaticArray<i32>, off: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) return;
  let i = p + 1;
  let slot = 0;
  while (i < end && slot < 3) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    const ch = <i32>load<u8>(base + i);
    if (ch == 110) { // null
      unchecked((outArr[off + slot] = SENTINEL_NULL));
    } else if (ch == 45 || (ch >= 48 && ch <= 57)) {
      unchecked((outArr[off + slot] = readIntAt(base, i, end, SENTINEL_NULL)));
    }
    i = skipJsonValueAt(base, i, end);
    slot += 1;
  }
}

function parseBoolTripleArray(base: i32, p: i32, end: i32, examArr: StaticArray<u8>, valArr: StaticArray<u8>, tIdx: i32): void {
  if (p < 0 || p >= end || <i32>load<u8>(base + p) != 91) {
    unchecked((examArr[tIdx] = 0));
    return;
  }
  unchecked((examArr[tIdx] = 1));
  let i = p + 1;
  let slot = 0;
  while (i < end && slot < 3) {
    while (i < end && (isWs(<i32>load<u8>(base + i)) || <i32>load<u8>(base + i) == 44)) i += 1;
    if (i >= end || <i32>load<u8>(base + i) == 93) break;
    const ch = <i32>load<u8>(base + i);
    unchecked((valArr[tIdx * 3 + slot] = ch == 116 ? 1 : 0)); // 't' -> true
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
    if (ch == 116) unchecked((tPi[tIdx * 4 + slot] = 1));
    else if (ch == 102) unchecked((tPi[tIdx * 4 + slot] = 0));
    else unchecked((tPi[tIdx * 4 + slot] = -1));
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
      const fdi = readIntAt(inPtr, i, inLen, -1);
      const ti = fdiToIdx(fdi);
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
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'MOB')) scopeMob = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'KTW')) scopeKtw = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'BOP')) scopeBop = true;
        else if (spanEqualsAscii(inPtr, tokStart, tokEnd, 'PI')) scopePi = true;
      }
      i = skipJsonValueAt(inPtr, i, inLen);
    }
  } else {
    scopePd = true; scopeGm = true; scopeMob = true;
    scopeKtw = true; scopeBop = true; scopePi = true;
  }

  const cdPos = findDirectKey(inPtr, 0, inLen, 'chartData');
  if (cdPos < 0 || <i32>load<u8>(inPtr + cdPos) != 123) return;
  const cdEnd = skipJsonValueAt(inPtr, cdPos, inLen);
  let i = cdPos + 1;
  while (i < cdEnd) {
    while (i < cdEnd && (isWs(<i32>load<u8>(inPtr + i)) || <i32>load<u8>(inPtr + i) == 44)) i += 1;
    if (i >= cdEnd || <i32>load<u8>(inPtr + i) == 125) break;
    if (!findStringSpanAt(inPtr, i, cdEnd)) break;
    const fdi = readIntAt(inPtr, tokStart, tokEnd, -1);
    i = skipJsonValueAt(inPtr, i, cdEnd);
    while (i < cdEnd && isWs(<i32>load<u8>(inPtr + i))) i += 1;
    if (i >= cdEnd || <i32>load<u8>(inPtr + i) != 58) break;
    i += 1;
    while (i < cdEnd && isWs(<i32>load<u8>(inPtr + i))) i += 1;
    const valEnd = skipJsonValueAt(inPtr, i, cdEnd);
    const ti = fdiToIdx(fdi);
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
      if (pMob >= 0 && <i32>load<u8>(inPtr + pMob) != 110) unchecked((tMob[ti] = readIntAt(inPtr, pMob, valEnd, SENTINEL_NULL)));
      const pKtw = findDirectKey(inPtr, i, valEnd, 'keratinized_tissue_width');
      if (pKtw >= 0 && <i32>load<u8>(inPtr + pKtw) != 110) unchecked((tKtw[ti] = readIntAt(inPtr, pKtw, valEnd, SENTINEL_NULL)));

      const pPdB = findDirectKey(inPtr, i, valEnd, 'probing_depth_buccal');
      if (pPdB >= 0) parseIntTripleArray(inPtr, pPdB, valEnd, tPdB, ti * 3);
      const pPdL = findDirectKey(inPtr, i, valEnd, 'probing_depth_lingual');
      if (pPdL >= 0) parseIntTripleArray(inPtr, pPdL, valEnd, tPdL, ti * 3);
      const pGmB = findDirectKey(inPtr, i, valEnd, 'recession_buccal');
      if (pGmB >= 0) parseIntTripleArray(inPtr, pGmB, valEnd, tGmB, ti * 3);
      const pGmL = findDirectKey(inPtr, i, valEnd, 'recession_lingual');
      if (pGmL >= 0) parseIntTripleArray(inPtr, pGmL, valEnd, tGmL, ti * 3);
      const pBopB = findDirectKey(inPtr, i, valEnd, 'bleeding_buccal');
      if (pBopB >= 0) parseBoolTripleArray(inPtr, pBopB, valEnd, tBopBExam, tBopB, ti);
      const pBopL = findDirectKey(inPtr, i, valEnd, 'bleeding_lingual');
      if (pBopL >= 0) parseBoolTripleArray(inPtr, pBopL, valEnd, tBopLExam, tBopL, ti);
      const pPlq = findDirectKey(inPtr, i, valEnd, 'plaque');
      if (pPlq >= 0) parsePlaqueArray(inPtr, pPlq, valEnd, ti);
    }
    i = valEnd;
  }
}

// ---------------------------------------------------------------------------
// Statement arg tokenizer & tooth/site/delta/prob parsers (zero heap alloc)
// ---------------------------------------------------------------------------
const argTokS = new StaticArray<i32>(64);
const argTokE = new StaticArray<i32>(64);
let argTokCount: i32 = 0;

function tokenizeArgs(base: i32, len: i32): void {
  argTokCount = 0;
  let i = 0;
  while (i < len && argTokCount < 64) {
    while (i < len && isWs(<i32>load<u8>(base + i))) i += 1;
    if (i >= len) break;
    const s = i;
    while (i < len && !isWs(<i32>load<u8>(base + i))) i += 1;
    unchecked((argTokS[argTokCount] = s));
    unchecked((argTokE[argTokCount] = i));
    argTokCount += 1;
  }
}

function spanEqLower(base: i32, s: i32, e: i32, lit: string): bool {
  const n = lit.length;
  if (e - s != n) return false;
  for (let i = 0; i < n; i++) {
    if (toLowerAscii(<i32>load<u8>(base + s + i)) != lit.charCodeAt(i)) return false;
  }
  return true;
}

function spanStartsLower(base: i32, s: i32, e: i32, lit: string): bool {
  const n = lit.length;
  if (e - s < n) return false;
  for (let i = 0; i < n; i++) {
    if (toLowerAscii(<i32>load<u8>(base + s + i)) != lit.charCodeAt(i)) return false;
  }
  return true;
}

function markRangeFdi(a: i32, b: i32): bool {
  const qa = a / 10;
  const qb = b / 10;
  if (qa != qb) return false;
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
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p >= 5) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'premolars') || spanEqLower(base, s, e, 'premolar')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p == 3 || p == 4) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'anterior') || spanEqLower(base, s, e, 'ant')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p <= 2) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'posterior') || spanEqLower(base, s, e, 'post')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p >= 3) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'incisors')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p <= 1) unchecked((tTarget[i] = 1)); }
    return true;
  }
  if (spanEqLower(base, s, e, 'canines')) {
    for (let i = 0; i < 32; i++) { const p = i & 7; if (p == 2) unchecked((tTarget[i] = 1)); }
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
      if (!isPlainNumber(base, i, dash) || sliceHasDot(base, i, dash)) return false;
      if (!isPlainNumber(base, dash + 1, comma) || sliceHasDot(base, dash + 1, comma)) return false;
      if (!markRangeFdi(parseIntStrict(base, i, dash), parseIntStrict(base, dash + 1, comma))) return false;
      any = true;
    } else if (isPlainNumber(base, i, comma) && !sliceHasDot(base, i, comma)) {
      const f = parseIntStrict(base, i, comma);
      const ti = fdiToIdx(f);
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

function parseFloatSlice(base: i32, s: i32, e: i32): f64 {
  let i = s;
  let neg = false;
  if (i < e && <i32>load<u8>(base + i) == 45) { neg = true; i += 1; }
  else if (i < e && <i32>load<u8>(base + i) == 43) { i += 1; }
  let intP: f64 = 0.0;
  while (i < e) {
    const c = <i32>load<u8>(base + i);
    if (c == 46) { i += 1; break; }
    intP = intP * 10.0 + <f64>(c - 48);
    i += 1;
  }
  let frac: f64 = 0.0;
  let scale: f64 = 0.1;
  while (i < e) {
    const c = <i32>load<u8>(base + i);
    frac += <f64>(c - 48) * scale;
    scale *= 0.1;
    i += 1;
  }
  return neg ? -(intP + frac) : (intP + frac);
}

function isDecimalNumber(base: i32, s: i32, e: i32): bool {
  if (s >= e) return false;
  let i = s;
  if (<i32>load<u8>(base + i) == 45 || <i32>load<u8>(base + i) == 43) i += 1;
  let dot = false;
  let dig = false;
  while (i < e) {
    const c = <i32>load<u8>(base + i);
    if (c >= 48 && c <= 57) dig = true;
    else if (c == 46 && !dot) dot = true;
    else return false;
    i += 1;
  }
  return dig;
}

let parsedProb: f64 = 1.0;
function parseProbSlice(base: i32, s: i32, e: i32): bool {
  if (s >= e) return false;
  let hi = e;
  let isPct = false;
  if (<i32>load<u8>(base + hi - 1) == 37) { isPct = true; hi -= 1; }
  if (!isDecimalNumber(base, s, hi)) return false;
  let v = parseFloatSlice(base, s, hi);
  if (isPct) v = v / 100.0;
  if (v < 0.0 || v > 1.0) return false;
  parsedProb = v;
  return true;
}

let rngLo: i32 = 0;
let rngHi: i32 = 0;
let rngMode: i32 = 1; // default ~s for delta statements

function parseSignedRange(base: i32, s: i32, e: i32, allowAdj: bool): bool {
  const mode = extractSuffix(base, s, e);
  const hiEnd = cleanedEnd;
  if (mode == 3 && !allowAdj) return false;
  rngMode = mode == 0 ? 1 : mode;

  // Locate `..` separator
  let dotdot = -1;
  for (let i = s; i + 1 < hiEnd; i++) {
    if (<i32>load<u8>(base + i) == 46 && <i32>load<u8>(base + i + 1) == 46) {
      dotdot = i;
      break;
    }
  }
  if (dotdot >= 0) {
    if (!isPlainNumber(base, s, dotdot) || sliceHasDot(base, s, dotdot)) return false;
    if (!isPlainNumber(base, dotdot + 2, hiEnd) || sliceHasDot(base, dotdot + 2, hiEnd)) return false;
    rngLo = parseIntStrict(base, s, dotdot);
    rngHi = parseIntStrict(base, dotdot + 2, hiEnd);
    return rngLo <= rngHi;
  }
  if (!isPlainNumber(base, s, hiEnd) || sliceHasDot(base, s, hiEnd)) return false;
  const v = parseIntStrict(base, s, hiEnd);
  rngLo = v;
  rngHi = v;
  return true;
}

// Parsed delta config globals (populated by parseDeltaArgs)
let dHasPd: bool = false; let dPdMask: i32 = 0; let dPdLo: i32 = 0; let dPdHi: i32 = 0; let dPdMode: i32 = 1;
let dHasGm: bool = false; let dGmMask: i32 = 0; let dGmLo: i32 = 0; let dGmHi: i32 = 0; let dGmMode: i32 = 1;
let dHasMob: bool = false; let dMobLo: i32 = 0; let dMobHi: i32 = 0; let dMobMode: i32 = 1;
let dHasKtwDelta: bool = false; let dKtwLo: i32 = 0; let dKtwHi: i32 = 0; let dKtwMode: i32 = 1;
let dProb: f64 = 1.0;
let dHasMean: bool = false; let dMean: f64 = 0.0;
let dKtwLink: bool = true;
let dKtwProb: f64 = 0.7;
let dKtwScale: f64 = 1.0;
let dHasKtwAmp: bool = false; let dKtwAmpLo: i32 = 1; let dKtwAmpHi: i32 = 1;
let dErrMsg: string = '';

function resetDeltaCfg(): void {
  dHasPd = false; dPdMask = 0; dPdLo = 0; dPdHi = 0; dPdMode = 1;
  dHasGm = false; dGmMask = 0; dGmLo = 0; dGmHi = 0; dGmMode = 1;
  dHasMob = false; dMobLo = 0; dMobHi = 0; dMobMode = 1;
  dHasKtwDelta = false; dKtwLo = 0; dKtwHi = 0; dKtwMode = 1;
  dProb = 1.0; dHasMean = false; dMean = 0.0;
  dKtwLink = true; dKtwProb = 0.7; dKtwScale = 1.0;
  dHasKtwAmp = false; dKtwAmpLo = 1; dKtwAmpHi = 1;
  dErrMsg = '';
}

function parseDeltaArgs(base: i32, len: i32): bool {
  resetDeltaCfg();
  tokenizeArgs(base, len);
  if (argTokCount == 0) {
    dErrMsg = 'delta 缺少参数（示例: @ext.perio-dsl-random.delta pd=-2..2~s）';
    return false;
  }
  let idx = 0;
  const s0 = unchecked(argTokS[0]);
  const e0 = unchecked(argTokE[0]);
  let hasEq0 = false;
  for (let k = s0; k < e0; k++) { if (<i32>load<u8>(base + k) == 61) { hasEq0 = true; break; } }
  if (!hasEq0) {
    if (!tryParseToothList(base, s0, e0)) {
      dErrMsg = 'delta 牙位参数非法';
      return false;
    }
    idx = 1;
  } else {
    for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 1));
  }

  for (; idx < argTokCount; idx++) {
    const s = unchecked(argTokS[idx]);
    const e = unchecked(argTokE[idx]);
    let eq = -1;
    for (let k = s; k < e; k++) { if (<i32>load<u8>(base + k) == 61) { eq = k; break; } }
    if (eq <= s || eq + 1 >= e) {
      dErrMsg = 'delta 参数须为 key=value 形式';
      return false;
    }
    const vs = eq + 1;
    if (spanEqLower(base, s, eq, 'p') || spanEqLower(base, s, eq, 'prob')) {
      if (!parseProbSlice(base, vs, e)) { dErrMsg = '概率 p 必须在 0..1 或 0%..100%'; return false; }
      dProb = parsedProb;
    } else if (spanEqLower(base, s, eq, 'mean')) {
      if (!isDecimalNumber(base, vs, e)) { dErrMsg = 'mean 必须为数值'; return false; }
      dHasMean = true;
      dMean = parseFloatSlice(base, vs, e);
    } else if (spanEqLower(base, s, eq, 'ktw_p')) {
      if (!parseProbSlice(base, vs, e)) { dErrMsg = 'ktw_p 必须在 0..1 或 0%..100%'; return false; }
      dKtwProb = parsedProb;
    } else if (spanEqLower(base, s, eq, 'ktw_scale')) {
      if (!isDecimalNumber(base, vs, e)) { dErrMsg = 'ktw_scale 必须为非负数值'; return false; }
      const sc = parseFloatSlice(base, vs, e);
      if (sc < 0.0 || sc > 10.0) { dErrMsg = 'ktw_scale 超出 0..10'; return false; }
      dKtwScale = sc;
    } else if (spanEqLower(base, s, eq, 'ktw_amp')) {
      if (!parseSignedRange(base, vs, e, false) || rngLo < 0 || rngHi > 15) {
        dErrMsg = 'ktw_amp 必须为 0..15 的非负整数或区间 lo..hi';
        return false;
      }
      dHasKtwAmp = true; dKtwAmpLo = rngLo; dKtwAmpHi = rngHi;
    } else if (spanEqLower(base, s, eq, 'ktw_link') || spanEqLower(base, s, eq, 'ktw')) {
      if (spanEqLower(base, vs, e, 'on') || spanEqLower(base, vs, e, 'true') || spanEqLower(base, vs, e, '1')) {
        dKtwLink = true;
      } else if (spanEqLower(base, vs, e, 'off') || spanEqLower(base, vs, e, 'false') || spanEqLower(base, vs, e, '0')) {
        dKtwLink = false;
      } else if (spanEqLower(base, s, eq, 'ktw')) {
        if (!parseSignedRange(base, vs, e, false) || rngLo < -15 || rngHi > 15) {
          dErrMsg = 'ktw 变化量必须为 lo..hi 整数（-15..15）或 on/off';
          return false;
        }
        dHasKtwDelta = true; dKtwLo = rngLo; dKtwHi = rngHi; dKtwMode = rngMode;
      } else {
        dErrMsg = 'ktw_link 仅支持 on/off';
        return false;
      }
    } else if (spanEqLower(base, s, eq, 'mob')) {
      if (!parseSignedRange(base, vs, e, false) || rngLo < -3 || rngHi > 3) {
        dErrMsg = 'mob 变化量必须为 lo..hi 整数（-3..3）';
        return false;
      }
      dHasMob = true; dMobLo = rngLo; dMobHi = rngHi; dMobMode = rngMode;
    } else if (spanEqLower(base, s, eq, 'pd') || spanStartsLower(base, s, eq, 'pd.')) {
      const mask = spanEqLower(base, s, eq, 'pd') ? 0x3f : parseSiteMask(base, s + 3, eq);
      if (mask <= 0) { dErrMsg = 'PD 位点选择器非法'; return false; }
      if (!parseSignedRange(base, vs, e, true) || rngLo < -19 || rngHi > 19) {
        dErrMsg = 'PD 变化量必须为 lo..hi 整数（lo<=hi，-19..19）';
        return false;
      }
      dHasPd = true; dPdMask = mask; dPdLo = rngLo; dPdHi = rngHi; dPdMode = rngMode;
    } else if (spanEqLower(base, s, eq, 'gm') || spanStartsLower(base, s, eq, 'gm.')) {
      const mask = spanEqLower(base, s, eq, 'gm') ? 0x3f : parseSiteMask(base, s + 3, eq);
      if (mask <= 0) { dErrMsg = 'GM 位点选择器非法'; return false; }
      if (!parseSignedRange(base, vs, e, true) || rngLo < -38 || rngHi > 38) {
        dErrMsg = 'GM 变化量必须为 lo..hi 整数（lo<=hi，-38..38）';
        return false;
      }
      dHasGm = true; dGmMask = mask; dGmLo = rngLo; dGmHi = rngHi; dGmMode = rngMode;
    } else {
      dErrMsg = 'delta 含未知参数名';
      return false;
    }
  }

  if (!dHasPd && !dHasGm && !dHasMob && !dHasKtwDelta) {
    dErrMsg = 'delta 至少需指定 pd/gm/mob/ktw 之一的变化量';
    return false;
  }
  return true;
}

let pPct: f64 = 0.0;
let pInitAll: bool = false;

function parseRateArgs(base: i32, len: i32): bool {
  pPct = -1.0; pInitAll = false; dErrMsg = '';
  tokenizeArgs(base, len);
  if (argTokCount == 0) {
    dErrMsg = '缺少目标百分比参数（如 30%）';
    return false;
  }
  let idx = 0;
  let hasRate = false;
  const s0 = unchecked(argTokS[0]);
  const e0 = unchecked(argTokE[0]);
  // Decide whether token 0 is a tooth list: only when it has no `%`/`=` and
  // at least one later token supplies a rate (not solely `init=...`).
  let hasEq0 = false;
  for (let k = s0; k < e0; k++) { if (<i32>load<u8>(base + k) == 61) { hasEq0 = true; break; } }
  const endsPct0 = e0 > s0 && <i32>load<u8>(base + e0 - 1) == 37;
  let hasLaterRate = false;
  for (let j = 1; j < argTokCount; j++) {
    const sj = unchecked(argTokS[j]);
    const ej = unchecked(argTokE[j]);
    if (!spanStartsLower(base, sj, ej, 'init=')) {
      hasLaterRate = true;
      break;
    }
  }
  if (!hasEq0 && !endsPct0 && hasLaterRate) {
    if (!tryParseToothList(base, s0, e0)) {
      dErrMsg = '牙位参数非法';
      return false;
    }
    idx = 1;
  } else {
    for (let i = 0; i < 32; i++) unchecked((tTarget[i] = 1));
  }

  for (; idx < argTokCount; idx++) {
    const s = unchecked(argTokS[idx]);
    const e = unchecked(argTokE[idx]);
    if (spanStartsLower(base, s, e, 'init=')) {
      if (spanEqLower(base, s + 5, e, 'all')) pInitAll = true;
      else if (spanEqLower(base, s + 5, e, 'none')) pInitAll = false;
      else { dErrMsg = 'init 参数仅支持 all 或 none'; return false; }
      continue;
    }
    let numS = s;
    let numE = e;
    if (spanStartsLower(base, s, e, 'rate=')) { numS = s + 5; }
    if (numE > numS && <i32>load<u8>(base + numE - 1) == 37) { numE -= 1; }
    if (!isDecimalNumber(base, numS, numE)) { dErrMsg = '百分比参数非法（示例: 30%）'; return false; }
    const v = parseFloatSlice(base, numS, numE);
    if (v < 0.0 || v > 100.0) { dErrMsg = '百分比必须在 0..100 之间'; return false; }
    pPct = v;
    hasRate = true;
  }
  if (!hasRate) {
    dErrMsg = '缺少目标百分比参数（如 30%）';
    return false;
  }
  return true;
}

function sampleSignedValue(unit: f64, lo: i32, hi: i32): i32 {
  if (lo >= hi) return lo;
  if (!dHasMean) return randIntFromUnit(unit, lo, hi);
  let mode = 3.0 * dMean - <f64>lo - <f64>hi;
  if (mode < <f64>lo) mode = <f64>lo;
  if (mode > <f64>hi) mode = <f64>hi;
  const span = <f64>(hi - lo);
  const fc = span > 0.0 ? (mode - <f64>lo) / span : 0.5;
  let x: f64;
  if (unit < fc) {
    x = <f64>lo + Math.sqrt(unit * span * (mode - <f64>lo));
  } else {
    x = <f64>hi - Math.sqrt((1.0 - unit) * span * (<f64>hi - mode));
  }
  let v = <i32>Math.round(x);
  if (v < lo) v = lo;
  if (v > hi) v = hi;
  return v;
}

function drawDeltaUnit(baseSeed: u32, stmtSeq: u32, fieldTag: u32, fdi: i32, sideTag: u32, siteIdx: i32, mode: i32): f64 {
  if (mode == 2) {
    return mulberry32Next(mixSeed5(baseSeed, 0x4454, stmtSeq, fieldTag, <u32>fdi));
  }
  if (mode == 3) {
    const jaw = getArchJaw(fdi);
    const pos = getArchPos(fdi);
    if (jaw < 0 || pos < 0) {
      return mulberry32Next(mixSeed5(baseSeed, 0x4441, stmtSeq, fieldTag, <u32>fdi));
    }
    const stride = 2;
    const leftAnchorPos = (pos / stride) * stride;
    let rightAnchorPos = leftAnchorPos + stride;
    if (rightAnchorPos > 15) rightAnchorPos = 15;
    const uL = mulberry32Next(mixSeed6(baseSeed, 0x44414a, stmtSeq, fieldTag, <u32>jaw, <u32>leftAnchorPos));
    const uR = mulberry32Next(mixSeed6(baseSeed, 0x44414a, stmtSeq, fieldTag, <u32>jaw, <u32>rightAnchorPos));
    const t = rightAnchorPos == leftAnchorPos ? 0.0 : <f64>(pos - leftAnchorPos) / <f64>(rightAnchorPos - leftAnchorPos);
    return uL + (uR - uL) * t;
  }
  return mulberry32Next(mixSeed6(baseSeed, 0x4453 ^ stmtSeq, fieldTag, <u32>fdi, sideTag, <u32>siteIdx));
}

function emitStmtError(line: i32, col: i32, code: string, msg: string): i32 {
  outAscii('{"handled":true,"payload":null,"diagnostics":[{"code":');
  outUtf8StrLit(code);
  outAscii(',"severity":"error","line":'); outI32(line);
  outAscii(',"column":'); outI32(col);
  outAscii(',"message":'); outUtf8StrLit(msg);
  outAscii('}]}');
  return outLen;
}

function handleParseStatement(inPtr: i32, inLen: i32): i32 {
  const line = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'line'), inLen, 1);
  const col = readIntAt(inPtr, findDirectKey(inPtr, 0, inLen, 'column'), inLen, 1);
  const vPos = findDirectKey(inPtr, 0, inLen, 'verb');
  if (vPos < 0 || !findStringSpanAt(inPtr, vPos, inLen)) {
    outAscii('{"handled":false}');
    return outLen;
  }
  const isDelta = spanEqualsAscii(inPtr, tokStart, tokEnd, 'delta');
  const isBop = spanEqualsAscii(inPtr, tokStart, tokEnd, 'bop');
  const isPi = spanEqualsAscii(inPtr, tokStart, tokEnd, 'pi');
  if (!isDelta && !isBop && !isPi) {
    outAscii('{"handled":false}');
    return outLen;
  }
  const raPos = findDirectKey(inPtr, 0, inLen, 'rawArgs');
  const rLen = raPos >= 0 ? decodeStringAt(inPtr, raPos, inLen) : 0;
  const sBase = <i32>changetype<usize>(rawScratch);
  const ok = isDelta ? parseDeltaArgs(sBase, rLen < 0 ? 0 : rLen) : parseRateArgs(sBase, rLen < 0 ? 0 : rLen);
  if (!ok) {
    return emitStmtError(line, col, 'SYNTAX_ERROR', dErrMsg);
  }
  outAscii('{"handled":true,"payload":{"ok":true},"diagnostics":[]}');
  return outLen;
}

@inline
function clampI32(v: i32, lo: i32, hi: i32): i32 {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v == 0 ? 0 : v;
}

function emitSiteName(s: i32): void {
  if (s == 0) outAscii('.mb=');
  else if (s == 1) outAscii('.bc=');
  else if (s == 2) outAscii('.db=');
  else if (s == 3) outAscii('.ml=');
  else if (s == 4) outAscii('.lc=');
  else outAscii('.dl=');
}

function handleExpandStatement(inPtr: i32, inLen: i32): i32 {
  const stPos = findDirectKey(inPtr, 0, inLen, 'state');
  const stEnd = stPos >= 0 ? skipJsonValueAt(inPtr, stPos, inLen) : 0;
  const baseSeed = stPos >= 0 ? readU32At(inPtr, findDirectKey(inPtr, stPos, stEnd, 'baseSeed'), stEnd, 1) : 1;
  const legacyState = stPos >= 0 ? readU32At(inPtr, findDirectKey(inPtr, stPos, stEnd, 'legacyState'), stEnd, baseSeed) : baseSeed;
  const sampledCount = stPos >= 0 ? readIntAt(inPtr, findDirectKey(inPtr, stPos, stEnd, 'sampledCount'), stEnd, 0) : 0;
  let stmtSeq = stPos >= 0 ? readIntAt(inPtr, findDirectKey(inPtr, stPos, stEnd, 'stmtSeq'), stEnd, 0) : 0;
  let stmtChanged = stPos >= 0 ? readIntAt(inPtr, findDirectKey(inPtr, stPos, stEnd, 'stmtChanged'), stEnd, 0) : 0;
  stmtSeq += 1;
  const seqU = <u32>stmtSeq;

  const vPos = findDirectKey(inPtr, 0, inLen, 'verb');
  if (vPos < 0 || !findStringSpanAt(inPtr, vPos, inLen)) {
    outAscii('{"generatedDsl":""}');
    return outLen;
  }
  const isDelta = spanEqualsAscii(inPtr, tokStart, tokEnd, 'delta');
  const isBop = spanEqualsAscii(inPtr, tokStart, tokEnd, 'bop');
  const isPi = spanEqualsAscii(inPtr, tokStart, tokEnd, 'pi');
  if (!isDelta && !isBop && !isPi) {
    outAscii('{"generatedDsl":""}');
    return outLen;
  }

  const raPos = findDirectKey(inPtr, 0, inLen, 'rawArgs');
  const rLen = raPos >= 0 ? decodeStringAt(inPtr, raPos, inLen) : 0;
  const sBase = <i32>changetype<usize>(rawScratch);
  const parsedOk = isDelta ? parseDeltaArgs(sBase, rLen < 0 ? 0 : rLen) : parseRateArgs(sBase, rLen < 0 ? 0 : rLen);
  if (!parsedOk) {
    outAscii('{"generatedDsl":""}');
    return outLen;
  }

  // Snapshot tTarget before loadScopeAndChart resets chart arrays
  for (let i = 0; i < 32; i++) unchecked((targetCopy[i] = tTarget[i]));
  loadScopeAndChart(inPtr, inLen);
  for (let i = 0; i < 32; i++) unchecked((tTarget[i] = targetCopy[i]));

  outAscii('{"generatedDsl":"');
  let emittedLines = 0;

  if (isDelta) {
    for (let ti = 0; ti < 32; ti++) {
      if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;
      const fdi = idxToFdi(ti);
      let toothHasChange = false;
      let gmChangedBSum: i32 = 0;
      let gmChangedBCnt: i32 = 0;
      let gmChangedLSum: i32 = 0;
      let gmChangedLCnt: i32 = 0;
      let gmCenterDelta: i32 = SENTINEL_NULL;

      if (dHasPd && scopePd) {
        for (let s = 0; s < 6; s++) {
          if (((dPdMask >> s) & 1) == 0) continue;
          const isL = s >= 3;
          const si = isL ? s - 3 : s;
          const cur = isL ? unchecked(tPdL[ti * 3 + si]) : unchecked(tPdB[ti * 3 + si]);
          if (cur == SENTINEL_NULL) continue;
          if (dProb < 1.0) {
            const up = mulberry32Next(mixSeed6(baseSeed, 0x5044 ^ seqU, 11, <u32>fdi, isL ? 2 : 1, <u32>si));
            if (up >= dProb) continue;
          }
          const u = drawDeltaUnit(baseSeed, seqU, 1, fdi, isL ? 2 : 1, si, dPdMode);
          const nextV = clampI32(cur + sampleSignedValue(u, dPdLo, dPdHi), 0, 19);
          if (nextV != cur) {
            if (isL) unchecked((tNewPdL[ti * 3 + si] = nextV));
            else unchecked((tNewPdB[ti * 3 + si] = nextV));
            toothHasChange = true;
          }
        }
      }

      if (dHasGm && scopeGm) {
        for (let s = 0; s < 6; s++) {
          if (((dGmMask >> s) & 1) == 0) continue;
          const isL = s >= 3;
          const si = isL ? s - 3 : s;
          const cur = isL ? unchecked(tGmL[ti * 3 + si]) : unchecked(tGmB[ti * 3 + si]);
          if (cur == SENTINEL_NULL) continue;
          if (dProb < 1.0) {
            const up = mulberry32Next(mixSeed6(baseSeed, 0x474d ^ seqU, 12, <u32>fdi, isL ? 2 : 1, <u32>si));
            if (up >= dProb) continue;
          }
          const u = drawDeltaUnit(baseSeed, seqU, 2, fdi, isL ? 2 : 1, si, dGmMode);
          const nextV = clampI32(cur + sampleSignedValue(u, dGmLo, dGmHi), -19, 19);
          if (nextV != cur) {
            if (isL) unchecked((tNewGmL[ti * 3 + si] = nextV));
            else unchecked((tNewGmB[ti * 3 + si] = nextV));
            const diff = nextV - cur;
            if (!isL) {
              if (si == 1) gmCenterDelta = diff;
              gmChangedBSum += diff;
              gmChangedBCnt += 1;
            } else {
              gmChangedLSum += diff;
              gmChangedLCnt += 1;
            }
            toothHasChange = true;
          }
        }
      }

      if (dHasMob && scopeMob) {
        const curMob = unchecked(tMob[ti]);
        if (curMob != SENTINEL_NULL) {
          let trigger = true;
          if (dProb < 1.0) {
            const up = mulberry32Next(mixSeed5(baseSeed, 0x4d4f, seqU, 13, <u32>fdi));
            if (up >= dProb) trigger = false;
          }
          if (trigger) {
            const u = drawDeltaUnit(baseSeed, seqU, 3, fdi, 1, 0, dMobMode);
            const nextMob = clampI32(curMob + sampleSignedValue(u, dMobLo, dMobHi), 0, 3);
            if (nextMob != curMob) {
              unchecked((tNewMob[ti] = nextMob));
              toothHasChange = true;
            }
          }
        }
      }

      if (dHasKtwDelta && scopeKtw) {
        const curKtw = unchecked(tKtw[ti]);
        if (curKtw != SENTINEL_NULL) {
          let trigger = true;
          if (dProb < 1.0) {
            const up = mulberry32Next(mixSeed5(baseSeed, 0x4b54, seqU, 14, <u32>fdi));
            if (up >= dProb) trigger = false;
          }
          if (trigger) {
            const u = drawDeltaUnit(baseSeed, seqU, 4, fdi, 1, 0, dKtwMode);
            const nextKtw = clampI32(curKtw + sampleSignedValue(u, dKtwLo, dKtwHi), 0, 15);
            if (nextKtw != curKtw) {
              unchecked((tNewKtw[ti] = nextKtw));
              toothHasChange = true;
            }
          }
        }
      } else if (dHasGm && dKtwLink && scopeKtw && unchecked(tKtw[ti]) != SENTINEL_NULL) {
        let effGm: i32 = 0;
        if (gmCenterDelta != SENTINEL_NULL) effGm = gmCenterDelta;
        else if (gmChangedBCnt > 0) effGm = <i32>Math.round(<f64>gmChangedBSum / <f64>gmChangedBCnt);
        else if (gmChangedLCnt > 0) effGm = <i32>Math.round(<f64>gmChangedLSum / <f64>gmChangedLCnt);
        if (effGm != 0) {
          const uP = mulberry32Next(mixSeed5(baseSeed, 0x4b5457, seqU, <u32>fdi, 1));
          if (uP < dKtwProb) {
            const sign = effGm > 0 ? -1 : 1;
            let mag: i32 = 1;
            const uM = mulberry32Next(mixSeed5(baseSeed, 0x4b5457, seqU, <u32>fdi, 2));
            if (dHasKtwAmp) {
              mag = randIntFromUnit(uM, dKtwAmpLo, dKtwAmpHi);
            } else {
              const absGm = effGm < 0 ? -effGm : effGm;
              let maxMag = <i32>Math.round(<f64>absGm * dKtwScale);
              if (maxMag < 1) maxMag = 1;
              mag = randIntFromUnit(uM, 1, maxMag);
            }
            const curKtw = unchecked(tKtw[ti]);
            const nextKtw = clampI32(curKtw + sign * mag, 0, 15);
            if (nextKtw != curKtw) {
              unchecked((tNewKtw[ti] = nextKtw));
              toothHasChange = true;
            }
          }
        }
      }

      if (toothHasChange) {
        if (emittedLines > 0) { outByte(92); outByte(110); } // \n
        outAscii('@ovr '); outI32(fdi);
        for (let s = 0; s < 6; s++) {
          const v = s >= 3 ? unchecked(tNewPdL[ti * 3 + (s - 3)]) : unchecked(tNewPdB[ti * 3 + s]);
          if (v != SENTINEL_NULL) {
            outAscii(' pd'); emitSiteName(s); outI32(v);
            stmtChanged += 1;
          }
        }
        for (let s = 0; s < 6; s++) {
          const v = s >= 3 ? unchecked(tNewGmL[ti * 3 + (s - 3)]) : unchecked(tNewGmB[ti * 3 + s]);
          if (v != SENTINEL_NULL) {
            outAscii(' gm'); emitSiteName(s); outI32(v);
            stmtChanged += 1;
          }
        }
        if (unchecked(tNewMob[ti]) != SENTINEL_NULL) {
          outAscii(' mob='); outI32(unchecked(tNewMob[ti]));
          stmtChanged += 1;
        }
        if (unchecked(tNewKtw[ti]) != SENTINEL_NULL) {
          outAscii(' ktw='); outI32(unchecked(tNewKtw[ti]));
          stmtChanged += 1;
        }
        emittedLines += 1;
      }
    }
  } else if (isBop && scopeBop) {
    for (let i = 0; i < 192; i++) unchecked((shuffledPool[i] = 0));
    let n: i32 = 0;
    for (let ti = 0; ti < 32; ti++) {
      if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;
      if (pInitAll || unchecked(tBopBExam[ti]) == 1) {
        for (let si = 0; si < 3; si++) { unchecked((idxPool[n] = ti * 6 + si)); n += 1; }
      }
      if (pInitAll || unchecked(tBopLExam[ti]) == 1) {
        for (let si = 0; si < 3; si++) { unchecked((idxPool[n] = ti * 6 + 3 + si)); n += 1; }
      }
    }
    if (n > 0) {
      let k = <i32>Math.round(<f64>n * pPct / 100.0);
      if (k < 0) k = 0;
      if (k > n) k = n;
      let rng = mixSeed4(baseSeed, 0x424f50, seqU, <u32>n);
      for (let i = n - 1; i > 0; i--) {
        const u = mulberry32Next(rng); rng = nextRngState;
        const j = <i32>Math.floor(u * <f64>(i + 1));
        const tmp = unchecked(idxPool[i]);
        unchecked((idxPool[i] = idxPool[j]));
        unchecked((idxPool[j] = tmp));
      }
      for (let i = 0; i < k; i++) unchecked((shuffledPool[unchecked(idxPool[i])] = 1));
      for (let ti = 0; ti < 32; ti++) {
        if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;
        const doB = pInitAll || unchecked(tBopBExam[ti]) == 1;
        const doL = pInitAll || unchecked(tBopLExam[ti]) == 1;
        if (!doB && !doL) continue;
        if (emittedLines > 0) { outByte(92); outByte(110); }
        outAscii('@ovr '); outI32(idxToFdi(ti));
        if (doB) {
          outAscii(' bop.b=');
          for (let si = 0; si < 3; si++) outByte(unchecked(shuffledPool[ti * 6 + si]) == 1 ? 43 : 45);
          stmtChanged += 3;
        }
        if (doL) {
          outAscii(' bop.l=');
          for (let si = 0; si < 3; si++) outByte(unchecked(shuffledPool[ti * 6 + 3 + si]) == 1 ? 43 : 45);
          stmtChanged += 3;
        }
        emittedLines += 1;
      }
    }
  } else if (isPi && scopePi) {
    let n: i32 = 0;
    for (let ti = 0; ti < 32; ti++) {
      if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;
      for (let si = 0; si < 4; si++) {
        if (pInitAll || unchecked(tPi[ti * 4 + si]) != -1) {
          unchecked((idxPool[n] = ti * 4 + si));
          unchecked((shuffledPool[ti * 4 + si] = 0));
          n += 1;
        } else {
          unchecked((shuffledPool[ti * 4 + si] = 2)); // keep null '_'
        }
      }
    }
    if (n > 0) {
      let k = <i32>Math.round(<f64>n * pPct / 100.0);
      if (k < 0) k = 0;
      if (k > n) k = n;
      let rng = mixSeed4(baseSeed, 0x5049, seqU, <u32>n);
      for (let i = n - 1; i > 0; i--) {
        const u = mulberry32Next(rng); rng = nextRngState;
        const j = <i32>Math.floor(u * <f64>(i + 1));
        const tmp = unchecked(idxPool[i]);
        unchecked((idxPool[i] = idxPool[j]));
        unchecked((idxPool[j] = tmp));
      }
      for (let i = 0; i < k; i++) unchecked((shuffledPool[unchecked(idxPool[i])] = 1));
      for (let ti = 0; ti < 32; ti++) {
        if (unchecked(tTarget[ti]) == 0 || unchecked(tInScope[ti]) == 0 || isNonProbableIdx(ti)) continue;
        let hasAny = false;
        for (let si = 0; si < 4; si++) {
          if (pInitAll || unchecked(tPi[ti * 4 + si]) != -1) { hasAny = true; break; }
        }
        if (!hasAny) continue;
        if (emittedLines > 0) { outByte(92); outByte(110); }
        outAscii('@ovr '); outI32(idxToFdi(ti)); outAscii(' pi=');
        for (let si = 0; si < 4; si++) {
          const st = unchecked(shuffledPool[ti * 4 + si]);
          if (st == 1) outByte(43);      // '+'
          else if (st == 0) outByte(45); // '-'
          else outByte(95);              // '_'
          if (st != 2) stmtChanged += 1;
        }
        emittedLines += 1;
      }
    }
  }

  outAscii('","summaryLines":["扩展(perio-dsl-random)执行：更新 ');
  outI32(emittedLines);
  outAscii(' 颗牙"],"nextState":{"baseSeed":'); outU32(baseSeed);
  outAscii(',"legacyState":'); outU32(legacyState);
  outAscii(',"sampledCount":'); outI32(sampledCount);
  outAscii(',"stmtSeq":'); outI32(stmtSeq);
  outAscii(',"stmtChanged":'); outI32(stmtChanged);
  outAscii('}}');
  return outLen;
}

function handleFormatSummary(inPtr: i32, inLen: i32): i32 {
  const count = jsonGetI32(inPtr, inLen, 'sampledCount', 0);
  const stmtChanged = jsonGetI32(inPtr, inLen, 'stmtChanged', 0);
  if (count <= 0 && stmtChanged <= 0) {
    outAscii('{"lines":[]}');
  } else {
    outAscii('{"lines":["扩展(perio-dsl-random)模拟生成：');
    outI32(count);
    outAscii(' 个区间位点');
    if (stmtChanged > 0) {
      outAscii('，'); outI32(stmtChanged); outAscii(' 处变化/比例位点');
    }
    outAscii('"]}');
  }
  return outLen;
}

export function ext_call(op: i32, inPtr: i32, inLen: i32): i32 {
  outLen = 0;
  if (op == 1) return handleParseRange(inPtr, inLen, false);
  if (op == 2) return handleParseRange(inPtr, inLen, true);
  if (op == 3) return handleParseStatement(inPtr, inLen);
  if (op == 4) return handleCreateState(inPtr, inLen);
  if (op == 5) return handleSample(inPtr, inLen, false);
  if (op == 6) return handleSample(inPtr, inLen, true);
  if (op == 7) return handleExpandStatement(inPtr, inLen);
  if (op == 9) return handleFormatSummary(inPtr, inLen);
  outAscii('{"handled":false}');
  return outLen;
}
