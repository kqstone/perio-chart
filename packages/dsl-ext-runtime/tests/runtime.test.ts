import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { applyPerioDsl } from '@kqstone/perio-chart/dsl';
import {
  buildExtensionConsentCopy,
  buildPdslxArchive,
  bytesToBase64,
  compileZeroCapabilityWasm,
  computeConsentTextSha256,
  fetchWithFallback,
  generateEd25519Keypair,
  instantiateVerifiedPdslx,
  sha256Hex,
  signEd25519,
  utf8Encode,
  verifyPdslxPackage,
  verifySignedRegistry,
  type PdslxSignatureFile,
} from '@kqstone/dsl-ext-runtime';
import {
  runWasmInNodeWorker,
  signAndBuildPdslx,
} from '@kqstone/dsl-ext-runtime/node';

function baseManifestTemplate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'test-decl-ext',
    version: '1.0.0',
    extApiVersion: 1,
    coreVersionRange: '>=2.0.0 <3.0.0',
    name: { zh: '测试声明式扩展', en: 'Test Declarative Extension' },
    description: { zh: '测试用', en: 'For testing' },
    author: 'Test',
    license: 'MIT',
    runtime: 'declarative-v1',
    capabilities: ['value_expr', 'custom_statement', 'post_diagnostic'],
    riskLevel: 'low',
    clinicalDataImpact: 'derived',
    consentVersion: 1,
    riskSummary: { zh: '测试风险摘要', en: 'Test risk summary' },
    ...overrides,
  };
}

function defaultDeclFiles(rules: Record<string, unknown> = { schemaVersion: 1 }): Record<string, Uint8Array> {
  return {
    'payload/rules.json': utf8Encode(JSON.stringify(rules)),
    'docs/zh-CN.md': utf8Encode('# 测试扩展文档'),
    LICENSE: utf8Encode('MIT License'),
  };
}

// Helper: encode a tiny valid WASM binary from section chunks.
function buildWasmBinary(sections: Array<{ id: number; body: number[] }>): Uint8Array {
  const encodeUleb = (val: number): number[] => {
    const out: number[] = [];
    let v = val >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      out.push(b);
    } while (v !== 0);
    return out;
  };
  const bytes: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  for (const sec of sections) {
    bytes.push(sec.id, ...encodeUleb(sec.body.length), ...sec.body);
  }
  return new Uint8Array(bytes);
}

// Helper: patch a ZIP local/central header external_attr to simulate UNIX symlink (0120000).
function patchFirstCentralEntryAsSymlink(zipBytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(zipBytes);
  const view = new DataView(copy.buffer);
  for (let i = 0; i < copy.length - 46; i += 1) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 38, (0o120777 << 16) >>> 0, true);
      break;
    }
  }
  return copy;
}

describe('dsl-ext-runtime: Ed25519 trust, revocation, and tamper resistance', () => {
  it('verifies single-key official signatures and supports concurrent keyIds for rotation', () => {
    const keyA = generateEd25519Keypair();
    const keyB = generateEd25519Keypair();
    const trust = {
      trustedPubkeys: {
        'release-2026-a': bytesToBase64(keyA.publicKey),
        'release-2026-b': bytesToBase64(keyB.publicKey),
      },
    };

    const archiveA = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate(),
      payloadFiles: defaultDeclFiles(),
      keyId: 'release-2026-a',
      privateKey: keyA.privateKey,
    });
    const verifiedA = verifyPdslxPackage(archiveA, trust);
    expect(verifiedA.trustLevel).toBe('official');
    expect(verifiedA.keyId).toBe('release-2026-a');
    expect(verifiedA.packageSha256).toMatch(/^[0-9a-f]{64}$/);

    const archiveB = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate(),
      payloadFiles: defaultDeclFiles(),
      keyId: 'release-2026-b',
      privateKey: keyB.privateKey,
    });
    const verifiedB = verifyPdslxPackage(archiveB, trust);
    expect(verifiedB.trustLevel).toBe('official');
    expect(verifiedB.keyId).toBe('release-2026-b');
  });

  it('rejects mismatched private key for a trusted keyId', () => {
    const trusted = generateEd25519Keypair();
    const attacker = generateEd25519Keypair();
    const archive = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate(),
      payloadFiles: defaultDeclFiles(),
      keyId: 'release-2026',
      privateKey: attacker.privateKey,
    });

    expect(() =>
      verifyPdslxPackage(archive, {
        trustedPubkeys: { 'release-2026': bytesToBase64(trusted.publicKey) },
      }),
    ).toThrow(/INVALID_SIGNATURE|signature verification failed/i);
  });

  it('distinguishes custom org keys and rejects unknown or revoked keys', () => {
    const kp = generateEd25519Keypair();
    const archive = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate(),
      payloadFiles: defaultDeclFiles(),
      keyId: 'org-key-1',
      privateKey: kp.privateKey,
    });

    // Unknown key rejected
    expect(() => verifyPdslxPackage(archive)).toThrow(/UNTRUSTED_KEY|Unknown/i);

    // Extra custom org key accepted as 'custom'
    const customVerified = verifyPdslxPackage(archive, {
      extraTrustedPubkeys: { 'org-key-1': bytesToBase64(kp.publicKey) },
    });
    expect(customVerified.trustLevel).toBe('custom');

    // Revoked key rejected even if present in trustedPubkeys or extraTrustedPubkeys
    expect(() =>
      verifyPdslxPackage(archive, {
        trustedPubkeys: { 'org-key-1': bytesToBase64(kp.publicKey) },
        revokedKeyIds: new Set(['org-key-1']),
      }),
    ).toThrow(/KEY_REVOKED|revoked/i);
    expect(() =>
      verifyPdslxPackage(archive, {
        extraTrustedPubkeys: { 'org-key-1': bytesToBase64(kp.publicKey) },
        revokedKeyIds: new Set(['org-key-1']),
      }),
    ).toThrow(/KEY_REVOKED|revoked/i);
  });

  it('rejects legacy keyCert and unknown fields in signature.sig and registry envelopes', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { 'release-2026': bytesToBase64(kp.publicKey) } };
    const files = defaultDeclFiles();
    const manifestObj = {
      ...baseManifestTemplate(),
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha256Hex(v)])),
    };
    const manifestBytes = utf8Encode(JSON.stringify(manifestObj));
    const baseSig = {
      keyId: 'release-2026',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(manifestBytes, kp.privateKey)),
      signedAt: '2026-06-01T00:00:00Z',
    };

    const withKeyCertZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': utf8Encode(JSON.stringify({ ...baseSig, keyCert: { schemaVersion: 1 } })),
      ...files,
    });
    expect(() => verifyPdslxPackage(withKeyCertZip, trust)).toThrow(/Unexpected field\(s\).*keyCert/i);

    const withUnknownFieldZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': utf8Encode(JSON.stringify({ ...baseSig, extraFlag: true })),
      ...files,
    });
    expect(() => verifyPdslxPackage(withUnknownFieldZip, trust)).toThrow(/Unexpected field\(s\).*extraFlag/i);

    const missingSignedAtZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': utf8Encode(JSON.stringify({
        keyId: baseSig.keyId,
        algorithm: baseSig.algorithm,
        signatureBase64: baseSig.signatureBase64,
      })),
      ...files,
    });
    expect(() => verifyPdslxPackage(missingSignedAtZip, trust)).toThrow(/signedAt/i);

    const regBytes = utf8Encode(JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-30T00:00:00Z',
      extensions: [],
    }));
    const regSigWithCert = {
      keyId: 'release-2026',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(regBytes, kp.privateKey)),
      signedAt: '2026-12-30T00:00:00Z',
      keyCert: { schemaVersion: 1 },
    };
    expect(() => verifySignedRegistry(regBytes, regSigWithCert, trust)).toThrow(/Unexpected field\(s\).*keyCert/i);
  });

  it('detects 1-byte tampering in payload, manifest, and docs', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { k1: bytesToBase64(kp.publicKey) } };
    const files = defaultDeclFiles();
    const manifestObj = {
      ...baseManifestTemplate(),
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha256Hex(v)])),
    };
    const manifestBytes = utf8Encode(JSON.stringify(manifestObj));
    const sigObj: PdslxSignatureFile = {
      keyId: 'k1',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(manifestBytes, kp.privateKey)),
      signedAt: '2026-06-01T00:00:00Z',
    };
    const sigBytes = utf8Encode(JSON.stringify(sigObj));

    // Tamper 1 byte in docs/zh-CN.md
    const tamperedDoc = new Uint8Array(files['docs/zh-CN.md']);
    tamperedDoc[0] ^= 0x01;
    const badDocZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': sigBytes,
      ...files,
      'docs/zh-CN.md': tamperedDoc,
    });
    expect(() => verifyPdslxPackage(badDocZip, trust)).toThrow(/SHA-256 mismatch/i);

    // Tamper 1 byte in payload/rules.json
    const tamperedPayload = new Uint8Array(files['payload/rules.json']);
    tamperedPayload[0] ^= 0x01;
    const badPayloadZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': sigBytes,
      ...files,
      'payload/rules.json': tamperedPayload,
    });
    expect(() => verifyPdslxPackage(badPayloadZip, trust)).toThrow(/SHA-256 mismatch/i);

    // Tamper 1 byte in manifest.json
    const tamperedManifest = new Uint8Array(manifestBytes);
    tamperedManifest[1] ^= 0x01;
    const badManifestZip = buildPdslxArchive({
      'manifest.json': tamperedManifest,
      'signature.sig': sigBytes,
      ...files,
    });
    expect(() => verifyPdslxPackage(badManifestZip, trust)).toThrow(/signature verification failed/i);
  });
});

describe('dsl-ext-runtime: ZIP safety, path sanitization, and version checks', () => {
  it('rejects zip bombs, >2MB archives, too many entries, path traversal, symlinks, and extra files', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { k1: bytesToBase64(kp.publicKey) } };

    // 1. High compression ratio (>20:1)
    const bombData = new Uint8Array(200 * 1024); // zeros compress dramatically
    const bombZip = zipSync({ 'manifest.json': utf8Encode('{}'), 'signature.sig': utf8Encode('{}'), 'payload/big.bin': bombData }, { level: 9 });
    expect(() => verifyPdslxPackage(bombZip, trust)).toThrow(/compression ratio|ZIP_BOMB/i);

    // 2. Archive > 2 MB
    expect(() => verifyPdslxPackage(new Uint8Array(2 * 1024 * 1024 + 10), trust)).toThrow(/exceeds/i);

    // 3. Too many entries (>20)
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 22; i += 1) many[`f${i}.txt`] = utf8Encode('x');
    expect(() => verifyPdslxPackage(zipSync(many), trust)).toThrow(/entries/i);

    // 4. Path traversal
    const travZip = zipSync({ '../evil.txt': utf8Encode('nope') });
    expect(() => verifyPdslxPackage(travZip, trust)).toThrow(/traversal|Unsafe/i);
    const absZip = zipSync({ '/etc/passwd': utf8Encode('nope') });
    expect(() => verifyPdslxPackage(absZip, trust)).toThrow(/traversal|Unsafe/i);

    // 5. UNIX symlink entry
    const symZip = patchFirstCentralEntryAsSymlink(zipSync({ 'manifest.json': utf8Encode('{}') }));
    expect(() => verifyPdslxPackage(symZip, trust)).toThrow(/Symlink/i);

    // 6. Unmanifested extra file
    const files = defaultDeclFiles();
    const manifestObj = {
      ...baseManifestTemplate(),
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha256Hex(v)])),
    };
    const manifestBytes = utf8Encode(JSON.stringify(manifestObj));
    const sigBytes = utf8Encode(JSON.stringify({
      keyId: 'k1',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(manifestBytes, kp.privateKey)),
      signedAt: '2026-06-01T00:00:00Z',
    }));
    const extraZip = buildPdslxArchive({
      'manifest.json': manifestBytes,
      'signature.sig': sigBytes,
      ...files,
      'extra/sneaky.txt': utf8Encode('hidden'),
    });
    expect(() => verifyPdslxPackage(extraZip, trust)).toThrow(/Unregistered extra file/i);

    // 7. manifest.files listing manifest.json must be rejected
    const badMetaManifest = utf8Encode(JSON.stringify({
      ...baseManifestTemplate(),
      files: {
        ...manifestObj.files,
        'manifest.json': sha256Hex(utf8Encode('dummy')),
      },
    }));
    const badMetaSig = utf8Encode(JSON.stringify({
      keyId: 'k1',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(badMetaManifest, kp.privateKey)),
      signedAt: '2026-06-01T00:00:00Z',
    }));
    const badMetaZip = buildPdslxArchive({
      'manifest.json': badMetaManifest,
      'signature.sig': badMetaSig,
      ...files,
    });
    expect(() => verifyPdslxPackage(badMetaZip, trust)).toThrow(/metadata file/i);
  });

  it('rejects incompatible extApiVersion, coreVersionRange, and unknown capabilities', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { k1: bytesToBase64(kp.publicKey) } };

    const apiMismatch = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate({ extApiVersion: 99 }),
      payloadFiles: defaultDeclFiles(),
      keyId: 'k1',
      privateKey: kp.privateKey,
    });
    expect(() => verifyPdslxPackage(apiMismatch, trust)).toThrow(/EXTENSION_INCOMPATIBLE/i);

    const coreTooOld = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate({ coreVersionRange: '>=2.5.0 <3.0.0' }),
      payloadFiles: defaultDeclFiles(),
      keyId: 'k1',
      privateKey: kp.privateKey,
    });
    expect(() => verifyPdslxPackage(coreTooOld, { ...trust, coreVersion: '2.0.0' })).toThrow(/EXTENSION_INCOMPATIBLE/i);

    const unknownCap = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate({ capabilities: ['network_fetch'] }),
      payloadFiles: defaultDeclFiles(),
      keyId: 'k1',
      privateKey: kp.privateKey,
    });
    expect(() => verifyPdslxPackage(unknownCap, trust)).toThrow(/unknown capability/i);
  });
});

describe('dsl-ext-runtime: declarative-v1 and wasm-v1 sandbox enforcement', () => {
  it('executes declarative-v1 aliases, @ext statements, and read-only post alerts', () => {
    const kp = generateEd25519Keypair();
    const archive = signAndBuildPdslx({
      manifestTemplate: baseManifestTemplate({ id: 'macro-demo' }),
      payloadFiles: defaultDeclFiles({
        schemaVersion: 1,
        valueAliases: { PD: { deep: 7 } },
        statements: [
          {
            verb: 'focus',
            dslTemplate: '@ovr {{args}} pd=666',
            summary: 'Applied macro focus',
          },
        ],
        postAlerts: [
          { metric: 'PD', minAlert: 6, message: '检测到深袋提示' },
        ],
      }),
      keyId: 'k1',
      privateKey: kp.privateKey,
    });

    const verified = verifyPdslxPackage(archive, {
      trustedPubkeys: { k1: bytesToBase64(kp.publicKey) },
    });
    const ext = instantiateVerifiedPdslx(verified);
    const res = applyPerioDsl('@ext.macro-demo.focus 16\n26 pd.mb=deep', {
      mode: 'strict',
      policy: 'allow-ovr',
      extensions: [ext],
    });
    expect(res.applied).toBe(true);
    expect(res.chartData[16]?.probing_depth_buccal).toEqual([6, 6, 6]);
    expect(res.chartData[26]?.probing_depth_buccal[0]).toBe(7);
    expect(res.diagnostics.some((d) => d.extensionId === 'macro-demo' && d.message.includes('深袋提示'))).toBe(true);
  });

  it('rejects WASM modules with host imports, unbounded memory, or >16 pages', () => {
    // Module with 1 import (env.leak) and valid memory (max 2)
    const withImport = buildWasmBinary([
      { id: 1, body: [1, 0x60, 0, 0] }, // type () -> ()
      { id: 2, body: [1, 3, 0x65, 0x6e, 0x76, 1, 0x66, 0x00, 0] }, // import env.f func type 0
      { id: 5, body: [1, 0x01, 1, 2] }, // memory min=1 max=2
    ]);
    expect(() => compileZeroCapabilityWasm(withImport)).toThrow(/ZERO imports/i);

    // Module with unbounded memory (flags=0x00, min=1)
    const unbounded = buildWasmBinary([
      { id: 5, body: [1, 0x00, 1] },
    ]);
    expect(() => compileZeroCapabilityWasm(unbounded)).toThrow(/unbounded/i);

    // Module with max=32 pages (>16)
    const tooBig = buildWasmBinary([
      { id: 5, body: [1, 0x01, 1, 32] },
    ]);
    expect(() => compileZeroCapabilityWasm(tooBig)).toThrow(/exceeds limit 16/i);
  });

  it('hard-terminates infinite-loop WASM inside Worker after timeout', async () => {
    // Minimal valid WASM exporting memory(1..1), ext_alloc, ext_out_ptr, and infinite-loop ext_call
    const loopWasm = buildWasmBinary([
      {
        id: 1, // types
        body: [
          3,
          0x60, 1, 0x7f, 1, 0x7f,             // type 0: (i32) -> i32
          0x60, 0, 1, 0x7f,                   // type 1: () -> i32
          0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7f, // type 2: (i32, i32, i32) -> i32
        ],
      },
      { id: 3, body: [3, 0, 1, 2] }, // functions
      { id: 5, body: [1, 0x01, 1, 1] }, // memory min=1 max=1
      {
        id: 7, // exports
        body: [
          4,
          6, ...Array.from('memory', (c) => c.charCodeAt(0)), 0x02, 0,
          9, ...Array.from('ext_alloc', (c) => c.charCodeAt(0)), 0x00, 0,
          11, ...Array.from('ext_out_ptr', (c) => c.charCodeAt(0)), 0x00, 1,
          8, ...Array.from('ext_call', (c) => c.charCodeAt(0)), 0x00, 2,
        ],
      },
      {
        id: 10, // code
        body: [
          3,
          4, 0, 0x41, 0, 0x0b,                             // ext_alloc -> 0
          4, 0, 0x41, 0, 0x0b,                             // ext_out_ptr -> 0
          9, 0, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0, 0x0b, // ext_call: loop { br 0 }
        ],
      },
    ]);

    const t0 = Date.now();
    await expect(runWasmInNodeWorker(loopWasm, 1, {}, { timeoutMs: 200 })).rejects.toThrow(/WASM_TIMEOUT/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('dsl-ext-runtime: registry fallback and 6B consent copy', () => {
  it('verifies signed registry, falls back across sources, and caps streamed size at 2MB', async () => {
    const kp = generateEd25519Keypair();
    const regBytes = utf8Encode(JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-30T00:00:00Z',
      extensions: [],
    }));
    const sig = {
      keyId: 'reg-key',
      algorithm: 'Ed25519',
      signatureBase64: bytesToBase64(signEd25519(regBytes, kp.privateKey)),
      signedAt: '2026-12-30T00:00:00Z',
    };
    const verifiedReg = verifySignedRegistry(regBytes, sig, {
      trustedPubkeys: { 'reg-key': bytesToBase64(kp.publicKey) },
    });
    expect(verifiedReg.registry.schemaVersion).toBe(1);

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('mirror-fail')) {
        return new Response('boom', { status: 503 });
      }
      if (url.includes('too-big')) {
        return new Response(new Uint8Array(10), {
          status: 200,
          headers: { 'content-length': String(3 * 1024 * 1024) },
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };

    const res = await fetchWithFallback(
      ['https://mirror-fail.invalid/a.pdslx', 'https://too-big.invalid/a.pdslx', 'https://ok.invalid/a.pdslx'],
      { fetchImpl: mockFetch, timeoutMs: 1000 },
    );
    expect(calls).toHaveLength(3);
    expect(res.sourceUrl).toBe('https://ok.invalid/a.pdslx');
    expect(Array.from(res.bytes)).toEqual([1, 2, 3]);
  });

  it('produces deterministic 6B consent copy hash and version change notice', () => {
    const copyZh = buildExtensionConsentCopy('随机区间模拟扩展', '1.0.0', 'zh', '仅限教学模拟');
    expect(copyZh.title).toContain('随机区间模拟扩展');
    expect(copyZh.paragraphs.join(' ')).toContain('非临床');
    expect(copyZh.versionChangeNotice('1.0.0', '1.1.0')).toContain('v1.0.0 → v1.1.0');
    const h1 = computeConsentTextSha256(copyZh);
    const h2 = computeConsentTextSha256(buildExtensionConsentCopy('随机区间模拟扩展', '1.0.0', 'zh', '仅限教学模拟'));
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
