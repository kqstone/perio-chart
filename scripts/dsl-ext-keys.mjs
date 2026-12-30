#!/usr/bin/env node
/**
 * Ed25519 key management, signing, and verification CLI for `.pdslx`
 * PerioDSL extension packages and `extensions-registry.json` (Plan B).
 *
 * SECURITY:
 * - Never commit generated private keys into the repository.
 * - Production signing private key lives solely in CI Secrets
 *   (`DSL_EXT_SIGNING_PRIVATE_KEY_B64` + `DSL_EXT_SIGNING_KEY_ID`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  generateEd25519Keypair,
  sha256Hex,
  signEd25519,
  verifyPdslxPackage,
} from '../packages/dsl-ext-runtime/dist/index.mjs';
import {
  signAndBuildPdslx,
} from '../packages/dsl-ext-runtime/dist/node.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function usage() {
  console.log(`Usage:
  node scripts/dsl-ext-keys.mjs keygen --key-id <id> [--out-dir <dir>]
  node scripts/dsl-ext-keys.mjs sign-pdslx --manifest <manifest.template.json> --files-dir <dir> --key-id <id> --priv <file> --out <out.pdslx>
  node scripts/dsl-ext-keys.mjs sign-registry --registry <extensions-registry.json> --key-id <id> --priv <file> --out <extensions-registry.sig>
  node scripts/dsl-ext-keys.mjs verify-pdslx --file <pkg.pdslx> --pubkey <keyId=base64OrHex> [--revoke <keyId>]`);
}

function loadPrivateKey(filePath) {
  const raw = readFileSync(resolve(filePath), 'utf8').trim();
  const parsed = raw.startsWith('{') ? JSON.parse(raw) : null;
  const b64 = parsed ? parsed.privateKeyBase64 : raw;
  const bytes = base64ToBytes(b64);
  if (bytes.length !== 32) {
    throw new Error(`Expected 32-byte raw Ed25519 private key seed, got ${bytes.length} bytes`);
  }
  return bytes;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || args.help) {
    usage();
    process.exit(args.help ? 0 : 1);
  }

  if (cmd === 'keygen') {
    const keyId = String(args['key-id'] || '').trim();
    if (!keyId) throw new Error('--key-id is required');
    const { privateKey, publicKey } = generateEd25519Keypair();
    const record = {
      keyId,
      algorithm: 'Ed25519',
      createdAt: new Date().toISOString(),
      publicKeyBase64: bytesToBase64(publicKey),
      publicKeyHex: bytesToHex(publicKey),
    };
    const privRecord = {
      ...record,
      privateKeyBase64: bytesToBase64(privateKey),
      warning: 'KEEP OFFLINE. NEVER COMMIT THIS FILE TO GIT.',
    };
    if (args['out-dir']) {
      const dir = resolve(String(args['out-dir']));
      mkdirSync(dir, { recursive: true });
      const pubPath = join(dir, `${keyId}.pub.json`);
      const privPath = join(dir, `${keyId}.priv.json`);
      writeFileSync(pubPath, JSON.stringify(record, null, 2) + '\n', { mode: 0o644 });
      writeFileSync(privPath, JSON.stringify(privRecord, null, 2) + '\n', { mode: 0o600 });
      console.log(`Generated keypair:\n  public:  ${pubPath}\n  private: ${privPath} (mode 0600, keep offline!)`);
    } else {
      console.log(JSON.stringify(record, null, 2));
      console.error('NOTE: Pass --out-dir <offline-dir> to save private key securely without printing it.');
    }
    return;
  }

  if (cmd === 'sign-pdslx') {
    const manifestTemplate = JSON.parse(readFileSync(resolve(String(args.manifest)), 'utf8'));
    const filesDir = resolve(String(args['files-dir']));
    const keyId = String(args['key-id']);
    const priv = loadPrivateKey(String(args.priv));
    const outPath = resolve(String(args.out));
    const payloadFiles = {};
    for (const rel of ['payload/module.wasm', 'payload/rules.json', 'docs/zh-CN.md', 'docs/en-US.md', 'LICENSE']) {
      const full = join(filesDir, rel);
      if (existsSync(full)) payloadFiles[rel] = new Uint8Array(readFileSync(full));
    }
    const archive = signAndBuildPdslx({
      manifestTemplate,
      payloadFiles,
      keyId,
      privateKey: priv,
    });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, archive);
    console.log(`Signed .pdslx: ${outPath} (${archive.byteLength} bytes, sha256=${sha256Hex(archive)})`);
    return;
  }

  if (cmd === 'sign-registry') {
    const regBytes = new Uint8Array(readFileSync(resolve(String(args.registry))));
    const keyId = String(args['key-id']);
    const priv = loadPrivateKey(String(args.priv));
    const outPath = resolve(String(args.out));
    const sig = signEd25519(regBytes, priv);
    const envelope = {
      keyId,
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(sig),
      signedAt: new Date().toISOString(),
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(envelope, null, 2) + '\n');
    console.log(`Signed registry: ${outPath}`);
    return;
  }

  if (cmd === 'verify-pdslx') {
    const archive = new Uint8Array(readFileSync(resolve(String(args.file))));
    const trustedPubkeys = {};
    const revokedKeyIds = new Set();
    if (args.pubkey) {
      const [id, val] = String(args.pubkey).split('=');
      if (!id || !val) throw new Error('--pubkey must be keyId=base64OrHex');
      trustedPubkeys[id] = val;
    }
    if (args.revoke) revokedKeyIds.add(String(args.revoke));
    const verified = verifyPdslxPackage(archive, {
      trustedPubkeys,
      revokedKeyIds,
    });
    console.log(
      `VERIFIED OK: ${verified.manifest.id}@${verified.manifest.version} trust=${verified.trustLevel} keyId=${verified.keyId} sha256=${verified.packageSha256}`,
    );
    return;
  }

  usage();
  throw new Error(`Unknown command: ${cmd}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
