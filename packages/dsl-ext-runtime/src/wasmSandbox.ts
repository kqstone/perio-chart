/**
 * Zero-capability WebAssembly sandbox (`wasm-v1`) for PerioDSL extensions.
 *
 * Security invariants:
 * - Zero host imports: `WebAssembly.Module.imports(mod).length === 0`.
 * - Bounded memory: binary Memory section MUST declare `maximum <= 16` pages
 *   (1 MB) and `initial <= 16` pages; instantiated buffer verified <= 1 MB.
 * - Call budget: max 20,000 ABI calls per execution; max 256 KB JSON output per call.
 * - Isolated Worker execution helper (200 ms hard terminate) for untrusted loop checks.
 */
import type {
  DslDiagnostic,
  DslExtDeltaNode,
  DslExtValueNode,
  DslExtension,
  DslExtensionExecContext,
  PerioMetricField,
} from '@kqstone/perio-chart/dsl';
import { utf8Decode, utf8Encode } from './crypto';
import type { VerifiedPdslxPackage } from './pdslx';

export const WASM_MAX_MEMORY_PAGES = 16; // 16 * 64 KiB = 1 MiB
export const WASM_PAGE_BYTES = 65536;
export const WASM_MAX_OUTPUT_BYTES = 256 * 1024;
export const WASM_MAX_CALLS_PER_RUN = 20000;
export const WASM_DEFAULT_TIMEOUT_MS = 200;

/** ABI operation codes for `ext_call(op, inPtr, inLen) -> outLen`. */
export const WasmExtOp = {
  parseValue: 1,
  parseDelta: 2,
  parseStatement: 3,
  createState: 4,
  resolveValue: 5,
  resolveDelta: 6,
  expandStatement: 7,
  postValidate: 8,
  formatSummary: 9,
} as const;

export interface WasmMemoryLimits {
  readonly hasMemorySection: boolean;
  readonly initial: number;
  readonly maximum: number | null;
}

function readLeb128U32(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.byteLength) {
    const byte = bytes[pos];
    pos += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
    if (shift > 35) {
      throw new Error('WASM_INVALID: malformed LEB128 integer');
    }
  }
  throw new Error('WASM_INVALID: truncated LEB128 integer');
}

/**
 * Parse WASM binary Memory section (ID 5) to reject modules with unbounded
 * memory or declared limits above 16 pages (1 MiB) before instantiation.
 */
export function inspectWasmMemoryLimits(wasmBytes: Uint8Array): WasmMemoryLimits {
  if (
    wasmBytes.byteLength < 8
    || wasmBytes[0] !== 0x00
    || wasmBytes[1] !== 0x61
    || wasmBytes[2] !== 0x73
    || wasmBytes[3] !== 0x6d
  ) {
    throw new Error('WASM_INVALID: missing WebAssembly magic header');
  }

  let pos = 8; // skip magic + version
  while (pos < wasmBytes.byteLength) {
    const sectionId = wasmBytes[pos];
    pos += 1;
    const sizeInfo = readLeb128U32(wasmBytes, pos);
    pos = sizeInfo.next;
    const sectionEnd = pos + sizeInfo.value;
    if (sectionEnd > wasmBytes.byteLength) {
      throw new Error('WASM_INVALID: truncated section');
    }
    if (sectionId === 5) {
      const countInfo = readLeb128U32(wasmBytes, pos);
      let cursor = countInfo.next;
      if (countInfo.value === 0) {
        return { hasMemorySection: true, initial: 0, maximum: 0 };
      }
      if (countInfo.value > 1) {
        throw new Error('WASM_SECURITY: multiple memory declarations are forbidden');
      }
      const flags = wasmBytes[cursor];
      cursor += 1;
      const initInfo = readLeb128U32(wasmBytes, cursor);
      cursor = initInfo.next;
      let maximum: number | null = null;
      if ((flags & 0x01) !== 0) {
        const maxInfo = readLeb128U32(wasmBytes, cursor);
        maximum = maxInfo.value;
      }
      return { hasMemorySection: true, initial: initInfo.value, maximum };
    }
    pos = sectionEnd;
  }

  return { hasMemorySection: false, initial: 0, maximum: 0 };
}

/** Compile & statically verify zero-imports and <= 1 MB memory limit. */
export function compileZeroCapabilityWasm(
  wasmBytes: Uint8Array,
  options: { maxMemoryPages?: number } = {},
): WebAssembly.Module {
  const maxPages = options.maxMemoryPages ?? WASM_MAX_MEMORY_PAGES;
  const memLimits = inspectWasmMemoryLimits(wasmBytes);
  if (!memLimits.hasMemorySection) {
    throw new Error('WASM_SECURITY: extension module must declare linear memory with an explicit maximum');
  }
  if (memLimits.initial > maxPages) {
    throw new Error(`WASM_MEMORY_LIMIT: initial memory ${memLimits.initial} pages exceeds limit ${maxPages}`);
  }
  if (memLimits.maximum === null) {
    throw new Error('WASM_MEMORY_LIMIT: unbounded memory is forbidden (must declare maximum <= 16 pages)');
  }
  if (memLimits.maximum > maxPages) {
    throw new Error(`WASM_MEMORY_LIMIT: maximum memory ${memLimits.maximum} pages exceeds limit ${maxPages}`);
  }

  const copy = new Uint8Array(wasmBytes);
  const mod = new WebAssembly.Module(copy);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    const names = imports.map((imp) => `${imp.module}.${imp.name}`).join(', ');
    throw new Error(`WASM_SECURITY: extension module must have ZERO imports, found: ${names}`);
  }
  return mod;
}

export interface WasmAbiExports {
  memory: WebAssembly.Memory;
  ext_alloc: (len: number) => number;
  ext_call: (op: number, inPtr: number, inLen: number) => number;
  ext_out_ptr: () => number;
  ext_reset?: () => void;
}

export function instantiateWasmAbi(
  wasmBytes: Uint8Array,
  options: { maxMemoryPages?: number } = {},
): WasmAbiExports {
  const maxPages = options.maxMemoryPages ?? WASM_MAX_MEMORY_PAGES;
  const mod = compileZeroCapabilityWasm(wasmBytes, { maxMemoryPages: maxPages });
  const instance = new WebAssembly.Instance(mod, {});
  const exports = instance.exports as Record<string, unknown>;
  if (!(exports.memory instanceof WebAssembly.Memory)) {
    throw new Error('WASM_ABI_ERROR: missing exported memory');
  }
  if (exports.memory.buffer.byteLength > maxPages * WASM_PAGE_BYTES) {
    throw new Error('WASM_MEMORY_LIMIT: instantiated memory exceeds 1 MiB');
  }
  if (typeof exports.ext_alloc !== 'function' || typeof exports.ext_call !== 'function' || typeof exports.ext_out_ptr !== 'function') {
    throw new Error('WASM_ABI_ERROR: module must export ext_alloc, ext_call, and ext_out_ptr');
  }
  return {
    memory: exports.memory,
    ext_alloc: exports.ext_alloc as (len: number) => number,
    ext_call: exports.ext_call as (op: number, inPtr: number, inLen: number) => number,
    ext_out_ptr: exports.ext_out_ptr as () => number,
    ext_reset: typeof exports.ext_reset === 'function' ? (exports.ext_reset as () => void) : undefined,
  };
}

export function callWasmJsonAbi(
  abi: WasmAbiExports,
  op: number,
  payload: unknown,
  options: { maxMemoryPages?: number; maxOutputBytes?: number } = {},
): unknown {
  const maxPages = options.maxMemoryPages ?? WASM_MAX_MEMORY_PAGES;
  const maxOut = options.maxOutputBytes ?? WASM_MAX_OUTPUT_BYTES;
  const inputBytes = utf8Encode(JSON.stringify(payload ?? {}));
  if (inputBytes.byteLength > 512 * 1024) {
    throw new Error('WASM_INPUT_TOO_LARGE: payload exceeds 512 KiB');
  }
  if (abi.ext_reset) abi.ext_reset();
  const inPtr = abi.ext_alloc(inputBytes.byteLength) >>> 0;
  if (inPtr + inputBytes.byteLength > abi.memory.buffer.byteLength) {
    throw new Error('WASM_MEMORY_LIMIT: ext_alloc returned out-of-bounds pointer');
  }
  new Uint8Array(abi.memory.buffer).set(inputBytes, inPtr);
  const outLen = abi.ext_call(op, inPtr, inputBytes.byteLength) | 0;
  if (abi.memory.buffer.byteLength > maxPages * WASM_PAGE_BYTES) {
    throw new Error('WASM_MEMORY_LIMIT: memory grew past 1 MiB limit');
  }
  if (outLen < 0 || outLen > maxOut) {
    throw new Error(`WASM_OUTPUT_LIMIT: invalid output length ${outLen}`);
  }
  const outPtr = abi.ext_out_ptr() >>> 0;
  if (outPtr + outLen > abi.memory.buffer.byteLength) {
    throw new Error('WASM_MEMORY_LIMIT: ext_out_ptr returned out-of-bounds slice');
  }
  if (outLen === 0) return null;
  const outSlice = new Uint8Array(abi.memory.buffer.slice(outPtr, outPtr + outLen));
  return JSON.parse(utf8Decode(outSlice));
}

interface WasmState {
  handle: unknown;
  calls: number;
}

/**
 * Adapt a verified `wasm-v1` `.pdslx` package into a core `DslExtension`.
 * All returned values are re-validated by `@kqstone/perio-chart/dsl` core.
 */
export function createWasmDslExtension(pkg: VerifiedPdslxPackage): DslExtension {
  if (pkg.manifest.runtime !== 'wasm-v1') {
    throw new Error(`Expected wasm-v1 package, got "${pkg.manifest.runtime}"`);
  }
  const wasmBytes = pkg.files['payload/module.wasm'];
  if (!wasmBytes) {
    throw new Error('Missing payload/module.wasm in verified package');
  }
  const abi = instantiateWasmAbi(wasmBytes);
  const extId = pkg.manifest.id;
  let globalCalls = 0;

  const invoke = (op: number, payload: unknown, state?: WasmState): unknown => {
    const count = state ? (state.calls += 1) : (globalCalls += 1);
    if (count > WASM_MAX_CALLS_PER_RUN) {
      throw new Error(`WASM_CALL_LIMIT: exceeded ${WASM_MAX_CALLS_PER_RUN} ABI calls`);
    }
    return callWasmJsonAbi(abi, op, payload);
  };

  return {
    manifest: pkg.manifest,
    packageSha256: pkg.packageSha256,

    createExecutionState(ctx: DslExtensionExecContext): WasmState {
      globalCalls = 0;
      const res = invoke(WasmExtOp.createState, {
        dslVersion: ctx.dslVersion,
        rawTextHash: ctx.rawTextHash,
        seed: ctx.seed ?? null,
      }) as { state?: unknown } | null;
      return { handle: res?.state ?? {}, calls: 0 };
    },

    parseValue({ raw, field, purpose, line, column, tooth, emitDiagnostic }) {
      const res = invoke(WasmExtOp.parseValue, {
        raw,
        field,
        purpose,
        line,
        column,
        tooth: tooth ?? null,
      }) as { handled?: boolean; payload?: unknown; diagnostics?: DslDiagnostic[] } | null;
      if (Array.isArray(res?.diagnostics)) {
        for (const d of res.diagnostics) emitDiagnostic({ ...d, extensionId: extId });
      }
      if (!res?.handled) return { handled: false };
      if (res.payload === undefined || res.payload === null) {
        return { handled: true, value: null };
      }
      const node: DslExtValueNode = {
        kind: 'ext_value',
        extensionId: extId,
        field: field as PerioMetricField,
        payload: res.payload,
      };
      return { handled: true, value: node };
    },

    parseDelta({ raw, sign, field, line, column, tooth, emitDiagnostic }) {
      const res = invoke(WasmExtOp.parseDelta, {
        raw,
        sign,
        field,
        line,
        column,
        tooth: tooth ?? null,
      }) as { handled?: boolean; payload?: unknown; diagnostics?: DslDiagnostic[] } | null;
      if (Array.isArray(res?.diagnostics)) {
        for (const d of res.diagnostics) emitDiagnostic({ ...d, extensionId: extId });
      }
      if (!res?.handled) return { handled: false };
      if (res.payload === undefined || res.payload === null) {
        return { handled: true, value: null };
      }
      const node: DslExtDeltaNode = {
        kind: 'ext_delta',
        extensionId: extId,
        field,
        sign,
        payload: res.payload,
      };
      return { handled: true, value: node };
    },

    parseStatement({ verb, rawArgs, line, column, emitDiagnostic }) {
      const res = invoke(WasmExtOp.parseStatement, {
        verb,
        rawArgs,
        line,
        column,
      }) as { handled?: boolean; payload?: unknown; diagnostics?: DslDiagnostic[] } | null;
      if (Array.isArray(res?.diagnostics)) {
        for (const d of res.diagnostics) emitDiagnostic({ ...d, extensionId: extId });
      }
      if (!res?.handled) return { handled: false };
      return { handled: true, payload: res.payload ?? null };
    },

    resolveValue({ value, state, fdi, field, side, siteIndex, purpose }) {
      const ws = (state as WasmState | undefined) ?? { handle: {}, calls: 0 };
      const res = invoke(
        WasmExtOp.resolveValue,
        {
          state: ws.handle,
          payload: value.payload ?? null,
          fdi,
          field,
          side: side ?? null,
          siteIndex: siteIndex ?? null,
          purpose,
        },
        ws,
      ) as { value?: number | boolean | null; nextState?: unknown } | null;
      if (res && 'nextState' in res && res.nextState !== undefined) {
        ws.handle = res.nextState;
      }
      return res?.value ?? null;
    },

    resolveDelta({ value, state, fdi, field, side, siteIndex }) {
      const ws = (state as WasmState | undefined) ?? { handle: {}, calls: 0 };
      const res = invoke(
        WasmExtOp.resolveDelta,
        {
          state: ws.handle,
          payload: value.payload ?? null,
          fdi,
          field,
          side: side ?? null,
          siteIndex: siteIndex ?? null,
        },
        ws,
      ) as { value?: number; nextState?: unknown } | null;
      if (res && 'nextState' in res && res.nextState !== undefined) {
        ws.handle = res.nextState;
      }
      return typeof res?.value === 'number' ? res.value : Number.NaN;
    },

    expandStatement({ stmt, state, scopeTeeth, scopeFields, chartData }) {
      const ws = (state as WasmState | undefined) ?? { handle: {}, calls: 0 };
      const res = invoke(
        WasmExtOp.expandStatement,
        {
          state: ws.handle,
          verb: stmt.verb,
          rawArgs: stmt.rawArgs,
          payload: stmt.payload,
          scopeTeeth,
          scopeFields,
          chartData: chartData ?? null,
        },
        ws,
      ) as { generatedDsl?: string; summaryLines?: string[]; nextState?: unknown } | null;
      if (res && 'nextState' in res && res.nextState !== undefined) {
        ws.handle = res.nextState;
      }
      return {
        generatedDsl: typeof res?.generatedDsl === 'string' ? res.generatedDsl : '',
        summaryLines: Array.isArray(res?.summaryLines) ? res.summaryLines : undefined,
      };
    },

    postValidate({ chartData, meta, patches, state }) {
      const ws = (state as WasmState | undefined) ?? { handle: {}, calls: 0 };
      const res = invoke(
        WasmExtOp.postValidate,
        {
          state: ws.handle,
          chartData,
          meta,
          patches,
        },
        ws,
      ) as { diagnostics?: DslDiagnostic[] } | null;
      return Array.isArray(res?.diagnostics) ? res.diagnostics : [];
    },

    formatSummary(state) {
      const ws = state as WasmState | undefined;
      if (!ws) return [];
      const res = invoke(WasmExtOp.formatSummary, { state: ws.handle }, ws) as {
        lines?: string[];
      } | null;
      return Array.isArray(res?.lines) ? res.lines : [];
    },
  };
}
