// @ts-nocheck — compiled by AssemblyScript (`asc`), not tsc.
/**
 * Zero-capability WebAssembly (`wasm-v1`) implementation of the first
 * PerioDSL 2.0 extension: `perio-dsl-random`.
 *
 * Ports the exact FNV-1a / Mulberry32 / `~s` / `~t` / `~adj` semantics from
 * the removed core `random.ts`.
 *
 * Memory & security design:
 * - Zero host imports.
 * - `--initialMemory 4 --maximumMemory 16` (256 KiB initial, 1 MiB hard cap).
 * - Two fixed static byte arenas (`IN_BUF` 64 KiB, `OUT_BUF` 64 KiB) with
 *   pure byte-level JSON scanning and formatting: ZERO heap allocations per
 *   `ext_call`, so `--runtime stub` never grows memory even over 10,000+ calls.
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
let rawScratch = new StaticArray<u8>(512);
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
        if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      } else if (n == 110) {
        if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = 10)); rawScratchLen += 1; }
      } else if (n == 114) {
        if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = 13)); rawScratchLen += 1; }
      } else if (n == 116) {
        if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = 9)); rawScratchLen += 1; }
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
          if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = <u8>cp)); rawScratchLen += 1; }
        } else if (cp < 0x800) {
          if (rawScratchLen + 2 <= 512) {
            unchecked((rawScratch[rawScratchLen] = <u8>(0xc0 | (cp >> 6))));
            unchecked((rawScratch[rawScratchLen + 1] = <u8>(0x80 | (cp & 0x3f))));
            rawScratchLen += 2;
          }
        } else {
          if (rawScratchLen + 3 <= 512) {
            unchecked((rawScratch[rawScratchLen] = <u8>(0xe0 | (cp >> 12))));
            unchecked((rawScratch[rawScratchLen + 1] = <u8>(0x80 | ((cp >> 6) & 0x3f))));
            unchecked((rawScratch[rawScratchLen + 2] = <u8>(0x80 | (cp & 0x3f))));
            rawScratchLen += 3;
          }
        }
        i += 6;
        continue;
      } else {
        if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = <u8>n)); rawScratchLen += 1; }
      }
      i += 2;
      continue;
    }
    if (rawScratchLen < 512) { unchecked((rawScratch[rawScratchLen] = <u8>b)); rawScratchLen += 1; }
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
  outAscii(',"sampledCount":0}}');
  return outLen;
}

function handleSample(inPtr: i32, inLen: i32, isDelta: bool): i32 {
  const baseSeed = jsonGetU32(inPtr, inLen, 'baseSeed', 1);
  let legacyState = jsonGetU32(inPtr, inLen, 'legacyState', baseSeed);
  let sampledCount = jsonGetI32(inPtr, inLen, 'sampledCount', 0);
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
  outAscii('}}');
  return outLen;
}

function handleFormatSummary(inPtr: i32, inLen: i32): i32 {
  const count = jsonGetI32(inPtr, inLen, 'sampledCount', 0);
  if (count <= 0) {
    outAscii('{"lines":[]}');
  } else {
    outAscii('{"lines":["扩展(perio-dsl-random)采样生成：');
    outI32(count);
    outAscii(' 个模拟位点"]}');
  }
  return outLen;
}

export function ext_call(op: i32, inPtr: i32, inLen: i32): i32 {
  outLen = 0;
  if (op == 1) return handleParseRange(inPtr, inLen, false);
  if (op == 2) return handleParseRange(inPtr, inLen, true);
  if (op == 4) return handleCreateState(inPtr, inLen);
  if (op == 5) return handleSample(inPtr, inLen, false);
  if (op == 6) return handleSample(inPtr, inLen, true);
  if (op == 9) return handleFormatSummary(inPtr, inLen);
  outAscii('{"handled":false}');
  return outLen;
}
