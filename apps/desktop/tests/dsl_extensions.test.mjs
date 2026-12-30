import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { openStore } from '../db/sqlite.mjs';
import * as dslExtensions from '../dslExtensions.mjs';
import { createDesktopDslExtensionManager, verifyPdslxBuffer } from '../dslExtensions.mjs';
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

function buildSignedPackage(privKey, keyId, { id = 'desk-ext-demo', version = '1.0.0', tamper = false, extraSigFields = {} } = {}) {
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
    riskLevel: 'high',
    clinicalDataImpact: 'synthetic',
    consentVersion: 1,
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
