#!/usr/bin/env node
/**
 * Build, merge, sign, and self-verify `extensions-registry.json` + `.sig`
 * for the rolling `dsl-ext-registry` GitHub Release (Decision 1A & 2B).
 *
 * SECURITY:
 * - Never prints or commits private keys.
 * - Verifies any supplied `--base-registry` + `--base-sig` before merging so
 *   a tampered base registry can never be silently re-signed.
 * - Self-verifies the output signature before exiting 0.
 *
 * Usage:
 *   node scripts/dsl-ext-registry.mjs upsert \
 *     --pdslx <pkg.pdslx> --manifest <manifest.template.json> \
 *     --key-id <id> --priv <privfile> \
 *     --out-json <extensions-registry.json> --out-sig <extensions-registry.sig> \
 *     [--base-registry <old.json>] [--base-sig <old.sig>] \
 *     [--meta extensions/registry.meta.json] \
 *     [--github-repo kqstone/perio-chart] \
 *     [--nas-base-url https://periochart.gingiva.top:18443/api/downloads] \
 *     [--verify-pubkey <keyId=base64OrHex>]
 *
 *   node scripts/dsl-ext-registry.mjs upsert --revocations-only \
 *     --base-registry <old.json> --base-sig <old.sig> \
 *     --key-id <id> --priv <privfile> \
 *     --out-json <extensions-registry.json> --out-sig <extensions-registry.sig> \
 *     [--meta extensions/registry.meta.json] \
 *     [--verify-pubkey <keyId=base64OrHex>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  base64ToBytes,
  bytesToBase64,
  sha256Hex,
  signEd25519,
  utf8Encode,
  verifySignedRegistry,
} from '../packages/dsl-ext-runtime/dist/index.mjs';

const DEFAULT_GITHUB_REPO = 'kqstone/perio-chart';
const DEFAULT_NAS_BASE_URL = 'https://periochart.gingiva.top:18443/api/downloads';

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

function parseVerifyPubkey(spec) {
  if (!spec) return {};
  const idx = String(spec).indexOf('=');
  if (idx <= 0) throw new Error('--verify-pubkey must be keyId=base64OrHex');
  const id = String(spec).slice(0, idx).trim();
  const val = String(spec).slice(idx + 1).trim();
  if (!id || !val) throw new Error('--verify-pubkey must be keyId=base64OrHex');
  return { [id]: val };
}

function nextMonotonicIso(prevIso) {
  const nowMs = Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : Number.NaN;
  const targetMs = Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1000 : nowMs;
  return new Date(targetMs).toISOString();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (cmd !== 'upsert') {
    throw new Error('Usage: node scripts/dsl-ext-registry.mjs upsert [options]');
  }

  const keyId = String(args['key-id'] || '').trim();
  if (!keyId || !args.priv || !args['out-json'] || !args['out-sig']) {
    throw new Error('--key-id, --priv, --out-json, and --out-sig are required');
  }

  const trustOptions = {
    trustedPubkeys: parseVerifyPubkey(args['verify-pubkey']),
  };

  let baseRegistry = {
    schemaVersion: 1,
    generatedAt: '',
    extensions: [],
    revokedExtensions: [],
  };

  if (args['base-registry'] && existsSync(resolve(String(args['base-registry'])))) {
    const basePath = resolve(String(args['base-registry']));
    const baseSigPath = args['base-sig'] ? resolve(String(args['base-sig'])) : '';
    if (!baseSigPath || !existsSync(baseSigPath)) {
      throw new Error('When --base-registry exists, a valid --base-sig is required');
    }
    const baseBytes = new Uint8Array(readFileSync(basePath));
    const baseSig = JSON.parse(readFileSync(baseSigPath, 'utf8'));
    const verified = verifySignedRegistry(baseBytes, baseSig, trustOptions);
    baseRegistry = {
      schemaVersion: 1,
      generatedAt: verified.registry.generatedAt,
      extensions: [...verified.registry.extensions],
      revokedExtensions: [...(verified.registry.revokedExtensions ?? [])],
    };
  }

  let meta = { revokedExtensions: [], notes: {} };
  if (args.meta && existsSync(resolve(String(args.meta)))) {
    const rawMeta = JSON.parse(readFileSync(resolve(String(args.meta)), 'utf8'));
    if (rawMeta && typeof rawMeta === 'object') {
      meta = {
        revokedExtensions: Array.isArray(rawMeta.revokedExtensions) ? rawMeta.revokedExtensions : [],
        notes: rawMeta.notes && typeof rawMeta.notes === 'object' ? rawMeta.notes : {},
      };
    }
  }

  const byId = new Map(baseRegistry.extensions.map((e) => [e.id, e]));
  const repo = String(args['github-repo'] || DEFAULT_GITHUB_REPO).trim();
  const nasBase = String(args['nas-base-url'] || DEFAULT_NAS_BASE_URL).trim().replace(/\/+$/, '');
  const nowIso = nextMonotonicIso(baseRegistry.generatedAt);

  if (!args['revocations-only']) {
    if (!args.pdslx || !args.manifest) {
      throw new Error('--pdslx and --manifest are required unless --revocations-only is set');
    }
    const pkgBytes = new Uint8Array(readFileSync(resolve(String(args.pdslx))));
    const manifest = JSON.parse(readFileSync(resolve(String(args.manifest)), 'utf8'));
    if (!manifest.id || !manifest.version) {
      throw new Error('manifest template must contain id and version');
    }
    const filename = `${manifest.id}-${manifest.version}.pdslx`;
    const tag = `dsl-ext-${manifest.id}-${manifest.version}`;
    const nasUrl = `${nasBase}/${filename}`;
    const ghUrl = `https://github.com/${repo}/releases/download/${tag}/${filename}`;
    const noteKey = `${manifest.id}@${manifest.version}`;
    const releaseNotes = meta.notes?.[noteKey] ?? meta.notes?.[manifest.id];

    const entry = {
      id: manifest.id,
      version: manifest.version,
      extApiVersion: manifest.extApiVersion,
      coreVersionRange: manifest.coreVersionRange,
      name: manifest.name,
      description: manifest.description,
      riskLevel: manifest.riskLevel,
      clinicalDataImpact: manifest.clinicalDataImpact,
      consentVersion: Number(manifest.consentVersion ?? 1),
      sizeBytes: pkgBytes.byteLength,
      sha256: sha256Hex(pkgBytes),
      // Decision 2B: domestic NAS mirror first, GitHub Release fallback.
      urls: [nasUrl, ghUrl],
      releasedAt: nowIso,
      ...(releaseNotes ? { releaseNotes } : {}),
      ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    };
    byId.set(entry.id, entry);
  }

  const extensions = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  const outRegistry = {
    schemaVersion: 1,
    generatedAt: nowIso,
    extensions,
    ...(meta.revokedExtensions.length > 0 ? { revokedExtensions: meta.revokedExtensions } : {}),
  };

  const outJsonPath = resolve(String(args['out-json']));
  const outSigPath = resolve(String(args['out-sig']));
  const jsonText = JSON.stringify(outRegistry, null, 2) + '\n';
  const jsonBytes = utf8Encode(jsonText);

  const priv = loadPrivateKey(String(args.priv));
  const sigBytes = signEd25519(jsonBytes, priv);
  const envelope = {
    keyId,
    algorithm: 'Ed25519',
    signatureBase64: bytesToBase64(sigBytes),
    signedAt: nowIso,
  };

  // Fail-closed self-verification before writing outputs.
  verifySignedRegistry(jsonBytes, envelope, trustOptions);

  mkdirSync(dirname(outJsonPath), { recursive: true });
  mkdirSync(dirname(outSigPath), { recursive: true });
  writeFileSync(outJsonPath, jsonText);
  writeFileSync(outSigPath, JSON.stringify(envelope, null, 2) + '\n');

  console.log(
    `Updated & self-verified registry: ${outJsonPath} (${extensions.length} extension(s), ${meta.revokedExtensions.length} revocation(s), generatedAt=${nowIso})`,
  );
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
