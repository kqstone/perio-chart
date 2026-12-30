/**
 * Node-only isolated Worker execution & signing/packing helpers for CLI tools
 * and security tests. Never imported by browser bundles.
 */
import { Worker } from 'node:worker_threads';
import {
  bytesToBase64,
  sha256Hex,
  signEd25519,
  utf8Encode,
} from './crypto';
import {
  canonicalSubkeyCertMessage,
  type SubkeyCertificate,
} from './keys';
import {
  buildPdslxArchive,
  type PdslxSignatureFile,
} from './pdslx';
import {
  WASM_DEFAULT_TIMEOUT_MS,
  WASM_MAX_MEMORY_PAGES,
} from './wasmSandbox';

const WORKER_SCRIPT = `
import { workerData, parentPort } from 'node:worker_threads';

const { wasmBytes, op, payloadJson, maxMemoryPages } = workerData;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

try {
  const mod = new WebAssembly.Module(new Uint8Array(wasmBytes));
  if (WebAssembly.Module.imports(mod).length > 0) {
    throw new Error('WASM_SECURITY: non-empty imports');
  }
  const inst = new WebAssembly.Instance(mod, {});
  const exp = inst.exports;
  if (!(exp.memory instanceof WebAssembly.Memory)) {
    throw new Error('WASM_ABI_ERROR: missing memory');
  }
  if (exp.memory.buffer.byteLength > maxMemoryPages * 65536) {
    throw new Error('WASM_MEMORY_LIMIT: exceeded max pages');
  }
  if (typeof exp.ext_reset === 'function') exp.ext_reset();
  const inBytes = encoder.encode(payloadJson);
  const inPtr = exp.ext_alloc(inBytes.byteLength) >>> 0;
  new Uint8Array(exp.memory.buffer).set(inBytes, inPtr);
  const outLen = exp.ext_call(op, inPtr, inBytes.byteLength) | 0;
  if (exp.memory.buffer.byteLength > maxMemoryPages * 65536) {
    throw new Error('WASM_MEMORY_LIMIT: grew past max pages');
  }
  const outPtr = exp.ext_out_ptr() >>> 0;
  const outJson = outLen > 0
    ? decoder.decode(new Uint8Array(exp.memory.buffer.slice(outPtr, outPtr + outLen)))
    : 'null';
  parentPort.postMessage({ ok: true, result: JSON.parse(outJson) });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
}
`;

/**
 * Execute a single WASM ABI call inside a dedicated Node Worker thread and
 * hard-terminate it after `timeoutMs` (default 200 ms) to stop infinite loops.
 */
export function runWasmInNodeWorker(
  wasmBytes: Uint8Array,
  op: number,
  payload: unknown,
  options: { timeoutMs?: number; maxMemoryPages?: number } = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? WASM_DEFAULT_TIMEOUT_MS;
  const maxMemoryPages = options.maxMemoryPages ?? WASM_MAX_MEMORY_PAGES;
  const payloadJson = JSON.stringify(payload ?? {});

  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      type: 'module',
      workerData: {
        wasmBytes: Uint8Array.from(wasmBytes),
        op,
        payloadJson,
        maxMemoryPages,
      },
    } as ConstructorParameters<typeof Worker>[1]);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate().finally(() => {
        reject(new Error(`WASM_TIMEOUT: extension execution exceeded ${timeoutMs}ms and was terminated`));
      });
    }, timeoutMs);

    worker.once('message', (msg: { ok: boolean; result?: unknown; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error ?? 'WASM_EXECUTION_ERROR'));
    });

    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      reject(err);
    });

    worker.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`WASM_EXECUTION_ERROR: worker exited unexpectedly (code ${code})`));
    });
  });
}

export function issueSubkeyCertificate(params: {
  rootKeyId: string;
  rootPrivateKey: Uint8Array;
  subKeyId: string;
  subPublicKey: Uint8Array;
  notBefore: string;
  notAfter: string;
}): SubkeyCertificate {
  const base = {
    schemaVersion: 1 as const,
    keyId: params.subKeyId,
    rootKeyId: params.rootKeyId,
    algorithm: 'Ed25519' as const,
    publicKey: bytesToBase64(params.subPublicKey),
    notBefore: params.notBefore,
    notAfter: params.notAfter,
  };
  const sig = signEd25519(utf8Encode(canonicalSubkeyCertMessage(base)), params.rootPrivateKey);
  return {
    ...base,
    rootSignatureBase64: bytesToBase64(sig),
  };
}

export function signAndBuildPdslx(params: {
  manifestTemplate: Record<string, unknown>;
  payloadFiles: Readonly<Record<string, Uint8Array>>;
  keyId: string;
  privateKey: Uint8Array;
  keyCert?: SubkeyCertificate;
  signedAt?: string;
}): Uint8Array {
  const filesHashes: Record<string, string> = {};
  for (const [relPath, data] of Object.entries(params.payloadFiles).sort(([a], [b]) => a.localeCompare(b))) {
    filesHashes[relPath] = sha256Hex(data);
  }
  const manifestObj = {
    ...params.manifestTemplate,
    files: filesHashes,
  };
  const manifestBytes = utf8Encode(JSON.stringify(manifestObj, null, 2));
  const sigBytes = signEd25519(manifestBytes, params.privateKey);
  const sigEnvelope: PdslxSignatureFile = {
    keyId: params.keyId,
    algorithm: 'Ed25519',
    signatureBase64: bytesToBase64(sigBytes),
    signedAt: params.signedAt ?? new Date().toISOString(),
    ...(params.keyCert ? { keyCert: params.keyCert } : {}),
  };
  const sigFileBytes = utf8Encode(JSON.stringify(sigEnvelope, null, 2));

  return buildPdslxArchive({
    'manifest.json': manifestBytes,
    'signature.sig': sigFileBytes,
    ...params.payloadFiles,
  });
}
