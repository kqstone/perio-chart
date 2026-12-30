#!/usr/bin/env node
/**
 * Build and pack `perio-dsl-random` into a local `.pdslx` archive.
 *
 * Flags:
 *   --ephemeral          Sign with a throwaway in-memory test keypair (local verification only).
 *   --key-id <id>        Signing key ID (required unless --ephemeral).
 *   --priv <file>        Path to Ed25519 private key file (base64 or keygen JSON).
 *   --cert <file>        Optional subkey certificate JSON.
 *   --out <file>         Output path (default: build/perio-dsl-random-<version>.pdslx).
 *   --skip-wasm          Reuse existing build/module.wasm.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  base64ToBytes,
  bytesToBase64,
  generateEd25519Keypair,
  sha256Hex,
  verifyPdslxPackage,
} from '../../../packages/dsl-ext-runtime/dist/index.mjs';
import { signAndBuildPdslx } from '../../../packages/dsl-ext-runtime/dist/node.mjs';

const EXT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = join(EXT_DIR, 'build');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const k = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[k] = next;
        i += 1;
      } else {
        args[k] = true;
      }
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(BUILD_DIR, { recursive: true });

  const wasmPath = join(BUILD_DIR, 'module.wasm');
  if (!args['skip-wasm']) {
    const ascBin = join(EXT_DIR, 'node_modules', '.bin', 'asc');
    execFileSync(
      ascBin,
      [
        'assembly/index.ts',
        '--target', 'release',
        '--use', 'abort=assembly/index/abortTrap',
        '--runtime', 'stub',
        '--initialMemory', '4',
        '--maximumMemory', '16',
        '--noAssert',
        '--optimizeLevel', '3',
        '--shrinkLevel', '2',
        '-o', wasmPath,
      ],
      { cwd: EXT_DIR, stdio: 'inherit' },
    );
  }
  if (!existsSync(wasmPath)) {
    throw new Error(`Missing compiled WASM at ${wasmPath}`);
  }

  const wasmBytes = new Uint8Array(readFileSync(wasmPath));
  const mod = new WebAssembly.Module(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    throw new Error(`WASM security violation: expected 0 imports, got ${imports.length}`);
  }

  const manifestTemplate = JSON.parse(readFileSync(join(EXT_DIR, 'manifest.template.json'), 'utf8'));
  const payloadFiles = {
    'payload/module.wasm': wasmBytes,
    'docs/zh-CN.md': new Uint8Array(readFileSync(join(EXT_DIR, 'docs', 'zh-CN.md'))),
    'docs/en-US.md': new Uint8Array(readFileSync(join(EXT_DIR, 'docs', 'en-US.md'))),
    LICENSE: new Uint8Array(readFileSync(join(EXT_DIR, 'LICENSE'))),
  };

  let keyId;
  let privateKey;
  let publicKeyForCheck;
  let keyCert;
  if (args.ephemeral) {
    const kp = generateEd25519Keypair();
    keyId = 'ephemeral-local-test';
    privateKey = kp.privateKey;
    publicKeyForCheck = kp.publicKey;
    console.warn('WARN: Packing with an ephemeral in-memory test keypair (DO NOT distribute).');
  } else {
    keyId = String(args['key-id'] || '').trim();
    if (!keyId || !args.priv) {
      throw new Error('Pass --ephemeral for local testing or --key-id <id> --priv <file> for signing.');
    }
    const raw = readFileSync(resolve(String(args.priv)), 'utf8').trim();
    const parsed = raw.startsWith('{') ? JSON.parse(raw) : null;
    privateKey = base64ToBytes(parsed ? parsed.privateKeyBase64 : raw);
    if (args.cert) {
      keyCert = JSON.parse(readFileSync(resolve(String(args.cert)), 'utf8'));
    }
  }

  const archive = signAndBuildPdslx({
    manifestTemplate,
    payloadFiles,
    keyId,
    privateKey,
    keyCert,
  });

  const outPath = args.out
    ? resolve(String(args.out))
    : join(BUILD_DIR, `${manifestTemplate.id}-${manifestTemplate.version}.pdslx`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, archive);

  if (publicKeyForCheck) {
    const verified = verifyPdslxPackage(archive, {
      trustedPubkeys: { [keyId]: bytesToBase64(publicKeyForCheck) },
    });
    console.log(
      `Self-verified OK: ${verified.manifest.id}@${verified.manifest.version} wasm=${wasmBytes.byteLength}B archive=${archive.byteLength}B sha256=${verified.packageSha256}`,
    );
  } else {
    console.log(
      `Built signed package: ${outPath} wasm=${wasmBytes.byteLength}B archive=${archive.byteLength}B sha256=${sha256Hex(archive)}`,
    );
  }
}

main();
