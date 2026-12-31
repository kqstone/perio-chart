import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REGISTRY_SOURCES,
  bytesToBase64,
  generateEd25519Keypair,
  sha256Hex,
  signEd25519,
  utf8Encode,
  type ExtensionRegistry,
} from '@kqstone/dsl-ext-runtime';
import { signAndBuildPdslx } from '@kqstone/dsl-ext-runtime/node';
import {
  disableMobileExtension,
  enableMobileExtensionWithConsent,
  fetchMobileExtensionRegistry,
  installMobileExtensionBytes,
  installMobileExtensionFromRegistry,
  listMobileConsents,
  listMobileExtensions,
  loadActiveMobileExtensions,
  uninstallMobileExtension,
} from '../src/storage/extensionStore';

// Minimal in-memory localStorage mock for Node Vitest environment.
function installMemoryStorage(options: { failQuota?: boolean } = {}) {
  const store = new Map<string, string>();
  const mock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      if (options.failQuota) {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(k, v);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mock, configurable: true });
}

function makeSignedDeclPdslx(
  version: string,
  priv: Uint8Array,
  keyId: string,
  overrides: { consentVersion?: number; riskLevel?: 'low' | 'medium' | 'high'; clinicalDataImpact?: 'none' | 'derived' | 'synthetic' } = {},
): Uint8Array {
  return signAndBuildPdslx({
    manifestTemplate: {
      schemaVersion: 1,
      id: 'mobile-demo-ext',
      version,
      extApiVersion: 1,
      coreVersionRange: '>=2.0.0 <3.0.0',
      name: { zh: '移动测试扩展', en: 'Mobile Test Ext' },
      description: { zh: '测试', en: 'Test' },
      author: 'Test',
      license: 'MIT',
      runtime: 'declarative-v1',
      capabilities: ['value_expr'],
      riskLevel: overrides.riskLevel ?? 'high',
      clinicalDataImpact: overrides.clinicalDataImpact ?? 'synthetic',
      consentVersion: overrides.consentVersion ?? 1,
      riskSummary: { zh: '非临床', en: 'Non-clinical' },
      promptHints: { zh: '支持演示扩展别名 deep' },
    },
    payloadFiles: {
      'payload/rules.json': utf8Encode(JSON.stringify({ schemaVersion: 1, valueAliases: { PD: { deep: 6 } } })),
      LICENSE: utf8Encode('MIT'),
    },
    keyId,
    privateKey: priv,
  });
}

describe('mobile extensionStore (6B consent & 3-state lifecycle)', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it('tracks uninstalled -> installed-disabled -> enabled, version change notice, and keeps consent log on uninstall', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { 'mob-k1': bytesToBase64(kp.publicKey) } };

    // State 1: uninstalled
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);

    // State 2: installed but disabled
    const v1 = makeSignedDeclPdslx('1.0.0', kp.privateKey, 'mob-k1');
    installMobileExtensionBytes(v1, trust);
    expect(listMobileExtensions()).toHaveLength(1);
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);

    // State 3: enabled with 6B single-checkbox consent
    enableMobileExtensionWithConsent('mobile-demo-ext', 'c'.repeat(64), trust);
    const active1 = loadActiveMobileExtensions(trust);
    expect(active1.extensions).toHaveLength(1);
    expect(active1.extensions[0].manifest.promptHints?.zh).toContain('deep');
    expect(active1.versionChanges).toEqual([]);

    // Upgrade to v1.1.0 -> stays enabled per 6B, surfaces version change notice
    const v11 = makeSignedDeclPdslx('1.1.0', kp.privateKey, 'mob-k1');
    installMobileExtensionBytes(v11, trust);
    const active2 = loadActiveMobileExtensions(trust);
    expect(active2.extensions).toHaveLength(1);
    expect(active2.versionChanges).toEqual([
      { id: 'mobile-demo-ext', name: '移动测试扩展', from: '1.0.0', to: '1.1.0' },
    ]);

    // Downgrade v1.0.0 over v1.1.0 rejected
    expect(() => installMobileExtensionBytes(v1, trust)).toThrow(/DOWNGRADE_REJECTED/);

    // Disable & uninstall -> consent log preserved (5A)
    disableMobileExtension('mobile-demo-ext');
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);
    uninstallMobileExtension('mobile-demo-ext');
    expect(listMobileExtensions()).toEqual([]);
    expect(listMobileConsents()).toHaveLength(1);
  });

  it('fetches signed registry with NAS->GitHub fallback, cache, tamper/rollback rejection, 6B escalation, and revocation skip', async () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { 'mob-k2': bytesToBase64(kp.publicKey) } };

    const v10 = makeSignedDeclPdslx('1.0.0', kp.privateKey, 'mob-k2', { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    const v11 = makeSignedDeclPdslx('1.1.0', kp.privateKey, 'mob-k2', { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    const v12 = makeSignedDeclPdslx('1.2.0', kp.privateKey, 'mob-k2', { consentVersion: 2, riskLevel: 'high', clinicalDataImpact: 'synthetic' });

    const remoteFiles = new Map<string, Uint8Array>();
    let nasDown = false;
    let offline = false;
    let calls = 0;

    const mockFetch: typeof fetch = async (input) => {
      calls += 1;
      const u = String(input);
      if (offline) throw new Error('ECONNREFUSED');
      if (nasDown && u.includes('periochart.gingiva.top')) return new Response('down', { status: 502 });
      const data = remoteFiles.get(u);
      if (!data) return new Response('404', { status: 404 });
      return new Response(new Uint8Array(data), { status: 200 });
    };

    const makeEntry = (ver: string, bytes: Uint8Array, overrides: { consentVersion: number; riskLevel: 'low' | 'medium' | 'high'; clinicalDataImpact: 'none' | 'derived' | 'synthetic'; shaOverride?: string }) => ({
      id: 'mobile-demo-ext',
      version: ver,
      extApiVersion: 1,
      coreVersionRange: '>=2.0.0 <3.0.0',
      name: { zh: '移动测试扩展', en: 'Mobile Test Ext' },
      description: { zh: '测试', en: 'Test' },
      riskLevel: overrides.riskLevel,
      clinicalDataImpact: overrides.clinicalDataImpact,
      consentVersion: overrides.consentVersion,
      sizeBytes: bytes.byteLength,
      sha256: overrides.shaOverride ?? sha256Hex(bytes),
      urls: [
        'https://github.com/kqstone/perio-chart/releases/download/tag/mobile-demo-ext.pdslx',
        'https://periochart.gingiva.top:18443/api/downloads/mobile-demo-ext.pdslx',
      ],
    });

    const setRemote = (reg: ExtensionRegistry, pkgBytes: Uint8Array, tamper = false) => {
      const regBytes = utf8Encode(JSON.stringify(reg));
      const sigBytes = utf8Encode(JSON.stringify({
        keyId: 'mob-k2',
        algorithm: 'Ed25519',
        signatureBase64: bytesToBase64(signEd25519(regBytes, kp.privateKey)),
        signedAt: reg.generatedAt,
      }));
      const outReg = tamper ? utf8Encode(JSON.stringify({ ...reg, extensions: [] })) : regBytes;
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[0].registryUrl, outReg);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[0].signatureUrl, sigBytes);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[1].registryUrl, outReg);
      remoteFiles.set(DEFAULT_REGISTRY_SOURCES[1].signatureUrl, sigBytes);
      remoteFiles.set('https://periochart.gingiva.top:18443/api/downloads/mobile-demo-ext.pdslx', pkgBytes);
      remoteFiles.set('https://github.com/kqstone/perio-chart/releases/download/tag/mobile-demo-ext.pdslx', pkgBytes);
    };

    // 1. NAS down -> GitHub fallback; 5-min cache hit
    const e10 = makeEntry('1.0.0', v10, { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    setRemote({ schemaVersion: 1, generatedAt: '2026-12-31T01:00:00Z', extensions: [e10] }, v10);
    nasDown = true;
    const r1 = await fetchMobileExtensionRegistry({ trustOptions: trust, fetchImpl: mockFetch });
    expect(r1.sourceName).toBe('GitHub');
    expect(r1.fromCache).toBe(false);
    const beforeCalls = calls;
    const r2 = await fetchMobileExtensionRegistry({ trustOptions: trust, fetchImpl: mockFetch });
    expect(r2.fromCache).toBe(true);
    expect(calls).toBe(beforeCalls);
    nasDown = false;

    // 2. Offline falls back to cache
    offline = true;
    const rOff = await fetchMobileExtensionRegistry({ forceRefresh: true, trustOptions: trust, fetchImpl: mockFetch });
    expect(rOff.fromCache).toBe(true);
    expect(rOff.verificationFailed).toBe(false);
    expect(rOff.errorCode).toBe('REGISTRY_OFFLINE');
    offline = false;

    // 3. Tampered signature rejected
    setRemote({ schemaVersion: 1, generatedAt: '2026-12-31T02:00:00Z', extensions: [e10] }, v10, true);
    const rBad = await fetchMobileExtensionRegistry({ forceRefresh: true, trustOptions: trust, fetchImpl: mockFetch });
    expect(rBad.verificationFailed).toBe(true);
    expect(rBad.fromCache).toBe(true);

    // 4. Timestamp rollback rejected
    setRemote({ schemaVersion: 1, generatedAt: '2026-12-30T00:00:00Z', extensions: [e10] }, v10);
    const rRb = await fetchMobileExtensionRegistry({ forceRefresh: true, trustOptions: trust, fetchImpl: mockFetch });
    expect(rRb.verificationFailed).toBe(true);
    expect(rRb.errorCode).toBe('REGISTRY_ROLLBACK_REJECTED');

    // 5. SHA-256 mismatch rejected
    const badEntry = makeEntry('1.0.0', v10, { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none', shaOverride: '0'.repeat(64) });
    await expect(
      installMobileExtensionFromRegistry(badEntry, { trustOptions: trust, fetchImpl: mockFetch }),
    ).rejects.toThrow(/HASH_MISMATCH/);

    // 6. Install v1.0.0, enable, normal update v1.1.0 stays enabled
    await installMobileExtensionFromRegistry(e10, { trustOptions: trust, fetchImpl: mockFetch });
    enableMobileExtensionWithConsent('mobile-demo-ext', 'd'.repeat(64), trust);
    const e11 = makeEntry('1.1.0', v11, { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' });
    setRemote({ schemaVersion: 1, generatedAt: '2026-12-31T03:00:00Z', extensions: [e11] }, v11);
    const rec11 = await installMobileExtensionFromRegistry(e11, { trustOptions: trust, fetchImpl: mockFetch });
    expect(rec11.enabled).toBe(true);
    expect(rec11.reconsentRequired).toBe(false);

    // 7. Escalation update v1.2.0 auto-pauses (6B)
    const e12 = makeEntry('1.2.0', v12, { consentVersion: 2, riskLevel: 'high', clinicalDataImpact: 'synthetic' });
    setRemote({ schemaVersion: 1, generatedAt: '2026-12-31T04:00:00Z', extensions: [e12] }, v12);
    const rec12 = await installMobileExtensionFromRegistry(e12, { trustOptions: trust, fetchImpl: mockFetch });
    expect(rec12.enabled).toBe(false);
    expect(rec12.reconsentRequired).toBe(true);
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);

    // Re-enable then revoke in cached registry -> loader skips fail-closed & enable blocked
    enableMobileExtensionWithConsent('mobile-demo-ext', 'e'.repeat(64), trust);
    expect(loadActiveMobileExtensions(trust).extensions).toHaveLength(1);
    setRemote({
      schemaVersion: 1,
      generatedAt: '2026-12-31T05:00:00Z',
      extensions: [e12],
      revokedExtensions: [{ id: 'mobile-demo-ext', version: '1.2.0', reason: { zh: '问题版本' }, revokedAt: '2026-12-31T05:00:00Z' }],
    }, v12);
    await fetchMobileExtensionRegistry({ forceRefresh: true, trustOptions: trust, fetchImpl: mockFetch });
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);
    expect(() => enableMobileExtensionWithConsent('mobile-demo-ext', 'f'.repeat(64), trust)).toThrow(/EXTENSION_REVOKED/);
  });

  it('surfaces friendly Chinese error on localStorage QuotaExceededError (7A)', () => {
    const kp = generateEd25519Keypair();
    const trust = { trustedPubkeys: { 'mob-k3': bytesToBase64(kp.publicKey) } };
    const v1 = makeSignedDeclPdslx('1.0.0', kp.privateKey, 'mob-k3');
    installMemoryStorage({ failQuota: true });
    expect(() => installMobileExtensionBytes(v1, trust)).toThrow(/本地存储空间不足/);
  });
});
