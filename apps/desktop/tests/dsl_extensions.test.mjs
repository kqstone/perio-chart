import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { openStore } from '../db/sqlite.mjs';
import * as dslExtensions from '../dslExtensions.mjs';
import {
  DEFAULT_REGISTRY_SOURCES,
  createDesktopDslExtensionManager,
  fetchBufferWithFallback,
  prioritizePackageUrls,
  requiresReconsentOnUpgrade,
  verifyPdslxBuffer,
} from '../dslExtensions.mjs';
import { createIpcHandlers } from '../ipc.mjs';

// Minimal ZIP writer using node:zlib (matches ZIP central directory format).
function makeZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, dataBuf] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(dataBuf) ? dataBuf : Buffer.from(dataBuf);
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildSignedPackage(
  privKey,
  keyId,
  {
    id = 'desk-ext-demo',
    version = '1.0.0',
    tamper = false,
    extraSigFields = {},
    consentVersion = 1,
    riskLevel = 'high',
    clinicalDataImpact = 'synthetic',
  } = {}
) {
  const rules = Buffer.from(JSON.stringify({ schemaVersion: 1 }));
  const license = Buffer.from('MIT');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const manifest = {
    schemaVersion: 1,
    id,
    version,
    extApiVersion: 1,
    coreVersionRange: '>=2.0.0 <3.0.0',
    name: { zh: '桌面测试扩展', en: 'Desktop Test Ext' },
    description: { zh: '测试', en: 'Test' },
    author: 'Test',
    license: 'MIT',
    runtime: 'declarative-v1',
    capabilities: ['value_expr'],
    riskLevel,
    clinicalDataImpact,
    consentVersion,
    riskSummary: { zh: '非临床', en: 'Non-clinical' },
    files: {
      'payload/rules.json': sha(rules),
      LICENSE: sha(license),
    },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const sigB64 = sign(null, manifestBytes, privKey).toString('base64');
  const sigBytes = Buffer.from(
    JSON.stringify({
      keyId,
      algorithm: 'Ed25519',
      signatureBase64: sigB64,
      signedAt: new Date().toISOString(),
      ...extraSigFields,
    })
  );
  return makeZip({
    'manifest.json': manifestBytes,
    'signature.sig': sigBytes,
    'payload/rules.json': tamper ? Buffer.from('{}') : rules,
    LICENSE: license,
  });
}

test('Desktop DSL extensions: verification, local account isolation, rollback, and 5B audit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desk-ext-'));
  try {
    const store = openStore({ dataDir: dir, loginDelayMs: 0 });
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubRaw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
    const pubB64 = pubRaw.toString('base64');

    const dslExtManager = createDesktopDslExtensionManager(store, {
      trustOptions: { trustedPubkeys: { 'desk-k1': pubB64 } },
    });
    const handlers = createIpcHandlers(store, { dslExtManager });

    // Create two local accounts: docA and docB.
    const docA = store.authCreateUser('docA', 'PassA123!');
    store.authLogout();
    const docB = store.authCreateUser('docB', 'PassB123!');
    store.authLogout();

    // Login as docA
    store.authLogin(docA.user.id, 'PassA123!');

    // Reject tampered package
    const tampered = buildSignedPackage(privateKey, 'desk-k1', { tamper: true });
    assert.throws(
      () => handlers['perio:dslExtImportBase64']({}, tampered.toString('base64')),
      /SHA-256 mismatch/
    );

    // Import valid v1.0.0
    const v1 = buildSignedPackage(privateKey, 'desk-k1', { version: '1.0.0' });
    const imported = handlers['perio:dslExtImportBase64']({}, v1.toString('base64'));
    assert.equal(imported.extension_id, 'desk-ext-demo');
    assert.equal(imported.enabled, false);

    // Enable for docA with 6B single checkbox consent
    assert.throws(
      () => handlers['perio:dslExtEnable']({}, 'desk-ext-demo', { consent_accepted: false, consent_text_sha256: 'a'.repeat(64) }),
      /知情同意/
    );
    handlers['perio:dslExtEnable']({}, 'desk-ext-demo', {
      consent_accepted: true,
      consent_text_sha256: 'a'.repeat(64),
    });

    const listA = handlers['perio:dslExtList']({});
    assert.equal(listA[0].enabled, true);
    assert.equal(listA[0].consented, true);
    const pkgA = handlers['perio:dslExtReadPackage']({}, 'desk-ext-demo');
    assert.equal(pkgA.extension_id, 'desk-ext-demo');

    // Switch to docB -> must be completely isolated (disabled & unconsented)
    store.authLogout();
    store.authLogin(docB.user.id, 'PassB123!');
    const listB = handlers['perio:dslExtList']({});
    assert.equal(listB[0].enabled, false);
    assert.equal(listB[0].consented, false);
    assert.throws(() => handlers['perio:dslExtReadPackage']({}, 'desk-ext-demo'), /未启用/);

    // Upgrade to v1.1.0 & rollback to v1.0.0
    store.authLogout();
    store.authLogin(docA.user.id, 'PassA123!');
    const v11 = buildSignedPackage(privateKey, 'desk-k1', { version: '1.1.0' });
    handlers['perio:dslExtImportBase64']({}, v11.toString('base64'));
    const afterUp = handlers['perio:dslExtList']({});
    assert.equal(afterUp[0].version, '1.1.0');
    assert.equal(afterUp[0].version_changed, true);
    assert.equal(afterUp[0].can_rollback, true);

    const rb = handlers['perio:dslExtRollback']({}, 'desk-ext-demo');
    assert.equal(rb.version, '1.0.0');

    // Decision 5B: charts table has NO extension_tags; dsl_meta stores extensions_used & synthetic_data
    const cols = store.db.prepare('PRAGMA table_info(charts)').all().map((c) => c.name);
    assert.equal(cols.includes('extension_tags'), false);

    const p = store.patientsCreate({ name: '桌面脱敏患者', record_no: 'D-001', gender: 'male' });
    const c = store.chartsCreate(p.id, { chart_date: '2026-12-30', data: {} });
    store.chartsUpdate(c.id, {
      data: {
        16: {
          tooth_type: 'natural',
          probing_depth_buccal: [5, 3, 4],
          probing_depth_lingual: [3, 2, 3],
        },
      },
      audit_source: 'dsl',
      dsl_meta: {
        dsl_version: 2,
        dsl_source: 'manual',
        patch_count: 6,
        extensions_used: [
          { id: 'desk-ext-demo', version: '1.0.0', impact: 'synthetic', patch_count: 6 },
        ],
        synthetic_data: true,
      },
    });
    const audit = store.auditChart(c.id, 20);
    const ev = audit.items.find((x) => x.action === 'chart.dsl_apply');
    assert.ok(ev);
    assert.equal(ev.metadata.synthetic_data, true);
    assert.equal(ev.metadata.extensions_used[0].id, 'desk-ext-demo');

    // Uninstall keeps historical consent rows
    handlers['perio:dslExtUninstall']({}, 'desk-ext-demo');
    assert.equal(handlers['perio:dslExtList']({}).length, 0);
    assert.equal(store.dslExtDb.listConsentsForOwner(docA.user.id).length, 1);

    store.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop DSL extensions: Plan B single-key, rotation, revocation, custom keys, and strict signature schema', () => {
  assert.equal('TRUSTED_EXTENSION_ROOT_PUBKEYS' in dslExtensions, false);

  const keyA = generateKeyPairSync('ed25519');
  const keyB = generateKeyPairSync('ed25519');
  const orgKey = generateKeyPairSync('ed25519');
  const pubB64 = (k) => k.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');

  const trustedPubkeys = {
    'release-2026-a': pubB64(keyA),
    'release-2026-b': pubB64(keyB),
  };

  // Single-key official verification + concurrent keyIds for rotation
  const pkgA = buildSignedPackage(keyA.privateKey, 'release-2026-a');
  const resA = verifyPdslxBuffer(pkgA, { trustedPubkeys });
  assert.equal(resA.trustLevel, 'official');
  assert.equal(resA.signingKeyId, 'release-2026-a');

  const pkgB = buildSignedPackage(keyB.privateKey, 'release-2026-b');
  const resB = verifyPdslxBuffer(pkgB, { trustedPubkeys });
  assert.equal(resB.trustLevel, 'official');
  assert.equal(resB.signingKeyId, 'release-2026-b');

  // Unknown keyId rejected
  const pkgUnknown = buildSignedPackage(orgKey.privateKey, 'unknown-key');
  assert.throws(
    () => verifyPdslxBuffer(pkgUnknown, { trustedPubkeys }),
    (err) => err.code === 'UNTRUSTED_KEY'
  );

  // Revoked keyId rejected even if trusted
  assert.throws(
    () => verifyPdslxBuffer(pkgA, { trustedPubkeys, revokedKeyIds: new Set(['release-2026-a']) }),
    (err) => err.code === 'KEY_REVOKED'
  );

  // Custom org key verified as 'custom', rejected if revoked
  const pkgOrg = buildSignedPackage(orgKey.privateKey, 'org-key-1');
  const resOrg = verifyPdslxBuffer(pkgOrg, {
    extraTrustedPubkeys: { 'org-key-1': pubB64(orgKey) },
  });
  assert.equal(resOrg.trustLevel, 'custom');
  assert.throws(
    () =>
      verifyPdslxBuffer(pkgOrg, {
        extraTrustedPubkeys: { 'org-key-1': pubB64(orgKey) },
        revokedKeyIds: new Set(['org-key-1']),
      }),
    (err) => err.code === 'KEY_REVOKED'
  );

  // Legacy keyCert and unknown signature fields strictly rejected
  const pkgKeyCert = buildSignedPackage(keyA.privateKey, 'release-2026-a', {
    extraSigFields: { keyCert: { schemaVersion: 1 } },
  });
  assert.throws(
    () => verifyPdslxBuffer(pkgKeyCert, { trustedPubkeys }),
    (err) => err.code === 'INVALID_SIGNATURE' && /keyCert/.test(err.message)
  );

  const pkgExtraField = buildSignedPackage(keyA.privateKey, 'release-2026-a', {
    extraSigFields: { unexpectedField: 'boom' },
  });
  assert.throws(
    () => verifyPdslxBuffer(pkgExtraField, { trustedPubkeys }),
    (err) => err.code === 'INVALID_SIGNATURE' && /unexpectedField/.test(err.message)
  );
});

test('Desktop DSL extensions: registry catalog, NAS-first fallback, cache, streaming cap, downgrade guard, 6B escalation, and revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desk-reg-'));
  try {
    const store = openStore({ dataDir: dir, loginDelayMs: 0 });
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubB64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
    const sha = (b) => createHash('sha256').update(b).digest('hex');

    assert.equal(DEFAULT_REGISTRY_SOURCES[0].name, '国内镜像');
    assert.equal(DEFAULT_REGISTRY_SOURCES[1].name, 'GitHub');
    assert.deepEqual(
      prioritizePackageUrls(['https://github.com/a/b.pdslx', 'https://periochart.gingiva.top:18443/api/downloads/b.pdslx']),
      ['https://periochart.gingiva.top:18443/api/downloads/b.pdslx', 'https://github.com/a/b.pdslx']
    );
    assert.equal(
      requiresReconsentOnUpgrade({ consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' }, { consentVersion: 2, riskLevel: 'low', clinicalDataImpact: 'none' }),
      true
    );

    const v10 = buildSignedPackage(privateKey, 'desk-k1', { id: 'desk-cat', version: '1.0.0', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    const v11 = buildSignedPackage(privateKey, 'desk-k1', { id: 'desk-cat', version: '1.1.0', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    const v12 = buildSignedPackage(privateKey, 'desk-k1', { id: 'desk-cat', version: '1.2.0', consentVersion: 2, riskLevel: 'high', clinicalDataImpact: 'synthetic' });

    const remoteFiles = new Map();
    let nasDown = false;
    let offline = false;
    let fetchCalls = 0;

    const mockFetch = async (url) => {
      fetchCalls += 1;
      const u = String(url);
      if (offline) throw new Error('ECONNREFUSED');
      if (nasDown && u.includes('periochart.gingiva.top')) return new Response('down', { status: 502 });
      const data = remoteFiles.get(u);
      if (!data) return new Response('not found', { status: 404 });
      return new Response(data, { status: 200 });
    };

    const setRemote = (ver, pkgBuf, { generatedAt, consentVersion, riskLevel, clinicalDataImpact, shaOverride, tamper = false, revoked } = {}) => {
      const regObj = {
        schemaVersion: 1,
        generatedAt,
        extensions: [
          {
            id: 'desk-cat',
            version: ver,
            extApiVersion: 1,
            coreVersionRange: '>=2.0.0 <3.0.0',
            name: { zh: '目录扩展', en: 'Catalog Ext' },
            description: { zh: '测试', en: 'Test' },
            riskLevel,
            clinicalDataImpact,
            consentVersion,
            sizeBytes: pkgBuf.length,
            sha256: shaOverride || sha(pkgBuf),
            urls: [
              'https://github.com/kqstone/perio-chart/releases/download/tag/desk-cat.pdslx',
              'https://periochart.gingiva.top:18443/api/downloads/desk-cat.pdslx',
            ],
          },
        ],
        ...(revoked ? { revokedExtensions: revoked } : {}),
      };
      const regBytes = Buffer.from(JSON.stringify(regObj));
      const sigBytes = Buffer.from(JSON.stringify({
        keyId: 'desk-k1',
        algorithm: 'Ed25519',
        signatureBase64: sign(null, regBytes, privateKey).toString('base64'),
        signedAt: generatedAt,
      }));
      const outReg = tamper ? Buffer.concat([regBytes, Buffer.from(' ')]) : regBytes;
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[0].registryUrl, outReg);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[0].signatureUrl, sigBytes);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[1].registryUrl, outReg);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[1].signatureUrl, sigBytes);
      remoteFiles.set('https://periochart.gingiva.top:18443/api/downloads/desk-cat.pdslx', pkgBuf);
      remoteFiles.set('https://github.com/kqstone/perio-chart/releases/download/tag/desk-cat.pdslx', pkgBuf);
    };

    const mgr = createDesktopDslExtensionManager(store, {
      trustOptions: { trustedPubkeys: { 'desk-k1': pubB64 } },
      fetchImpl: mockFetch,
    });
    const docA = store.authCreateUser('catDocA', 'PassA123!');
    store.authLogout();
    const docB = store.authCreateUser('catDocB', 'PassB123!');
    store.authLogout();
    store.authLogin(docA.user.id, 'PassA123!');

    // Streaming overflow cap (> maxBytes) aborts immediately
    await assert.rejects(
      () => fetchBufferWithFallback(['https://example.com/big.pdslx'], {
        maxBytes: 1024,
        fetchImpl: async () => new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(600));
            controller.enqueue(new Uint8Array(600));
            controller.close();
          },
        }), { status: 200 }),
      }),
      /ARCHIVE_TOO_LARGE/
    );

    // 1. NAS down -> GitHub fallback; 5-min cache hit
    setRemote('1.0.0', v10, { generatedAt: '2026-12-31T01:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    nasDown = true;
    const cat1 = await mgr.fetchRegistry(docA.user.id);
    assert.equal(cat1.source_name, 'GitHub');
    assert.equal(cat1.from_cache, false);
    assert.equal(cat1.items[0].status, 'not_installed');

    const beforeCalls = fetchCalls;
    const catCached = await mgr.fetchRegistry(docA.user.id);
    assert.equal(catCached.from_cache, true);
    assert.equal(fetchCalls, beforeCalls);
    nasDown = false;

    // 2. Offline falls back to valid cache
    offline = true;
    const catOff = await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    assert.equal(catOff.from_cache, true);
    assert.equal(catOff.verification_failed, false);
    assert.equal(catOff.error_code, 'REGISTRY_OFFLINE');
    offline = false;

    // 3. Tampered signature -> verification_failed=true, falls back to valid cache
    setRemote('1.0.0', v10, { generatedAt: '2026-12-31T02:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none', tamper: true });
    const catTamper = await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    assert.equal(catTamper.verification_failed, true);
    assert.equal(catTamper.from_cache, true);

    // 4. Timestamp rollback rejected
    setRemote('1.0.0', v10, { generatedAt: '2026-12-30T00:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    const catRb = await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    assert.equal(catRb.verification_failed, true);
    assert.equal(catRb.error_code, 'REGISTRY_ROLLBACK_REJECTED');

    // 5. SHA-256 mismatch rejected on install
    setRemote('1.0.0', v10, { generatedAt: '2026-12-31T03:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none', shaOverride: '0'.repeat(64) });
    await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    await assert.rejects(
      () => mgr.installFromRegistry(docA.user.id, 'desk-cat'),
      (err) => err.code === 'HASH_MISMATCH'
    );

    // 6. Install v1.0.0, enable for both docA and docB
    setRemote('1.0.0', v10, { generatedAt: '2026-12-31T04:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    const inst10 = await mgr.installFromRegistry(docA.user.id, 'desk-cat', { expectedVersion: '1.0.0' });
    assert.equal(inst10.version, '1.0.0');
    mgr.enableForOwner(docA.user.id, 'desk-cat', { consent_accepted: true, consent_text_sha256: 'a'.repeat(64) });
    mgr.enableForOwner(docB.user.id, 'desk-cat', { consent_accepted: true, consent_text_sha256: 'b'.repeat(64) });

    // 7. Regular update v1.0.0 -> v1.1.0 keeps enabled=true (6B)
    setRemote('1.1.0', v11, { generatedAt: '2026-12-31T05:00:00Z', consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    const up11 = await mgr.installFromRegistry(docA.user.id, 'desk-cat', { expectedVersion: '1.1.0' });
    assert.equal(up11.enabled, true);
    assert.equal(up11.reconsent_required, false);

    // 8. Downgrade rejected
    assert.throws(
      () => mgr.importFromBase64(docA.user.id, v10.toString('base64')),
      (err) => err.code === 'DOWNGRADE_REJECTED'
    );

    // 9. Escalation update v1.1.0 -> v1.2.0 disables ALL owners (6B) while preserving consents
    setRemote('1.2.0', v12, { generatedAt: '2026-12-31T06:00:00Z', consentVersion: 2, riskLevel: 'high', clinicalDataImpact: 'synthetic' });
    const cat12 = await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    assert.equal(cat12.items[0].reconsent_on_update, true);
    const up12 = await mgr.installFromRegistry(docA.user.id, 'desk-cat', { expectedVersion: '1.2.0' });
    assert.equal(up12.reconsent_required, true);
    assert.equal(up12.enabled, false);
    assert.equal(mgr.listForOwner(docB.user.id)[0].enabled, false);
    assert.equal(store.dslExtDb.listConsentsForOwner(docA.user.id).length, 1);

    // 10. Package-level revocation blocks enable & readPackageBase64
    setRemote('1.2.0', v12, {
      generatedAt: '2026-12-31T07:00:00Z',
      consentVersion: 2,
      riskLevel: 'high',
      clinicalDataImpact: 'synthetic',
      revoked: [{ id: 'desk-cat', version: '1.2.0', reason: { zh: '高危缺陷' }, revokedAt: '2026-12-31T07:00:00Z' }],
    });
    const catRev = await mgr.fetchRegistry(docA.user.id, { forceRefresh: true });
    assert.equal(catRev.items[0].status, 'revoked');
    assert.throws(
      () => mgr.enableForOwner(docA.user.id, 'desk-cat', { consent_accepted: true, consent_text_sha256: 'c'.repeat(64) }),
      (err) => err.code === 'EXTENSION_REVOKED'
    );

    store.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
