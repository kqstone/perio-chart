import { beforeEach, describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  generateEd25519Keypair,
  utf8Encode,
} from '@kqstone/dsl-ext-runtime';
import { signAndBuildPdslx } from '@kqstone/dsl-ext-runtime/node';
import {
  disableMobileExtension,
  enableMobileExtensionWithConsent,
  installMobileExtensionBytes,
  listMobileConsents,
  listMobileExtensions,
  loadActiveMobileExtensions,
  uninstallMobileExtension,
} from '../src/storage/extensionStore';

// Minimal in-memory localStorage mock for Node Vitest environment.
function installMemoryStorage() {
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
      store.set(k, v);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mock, configurable: true });
}

function makeSignedDeclPdslx(version: string, priv: Uint8Array, keyId: string): Uint8Array {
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
      riskLevel: 'high',
      clinicalDataImpact: 'synthetic',
      consentVersion: 1,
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
    enableMobileExtensionWithConsent('mobile-demo-ext', 'c'.repeat(64));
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

    // Disable & uninstall -> consent log preserved
    disableMobileExtension('mobile-demo-ext');
    expect(loadActiveMobileExtensions(trust).extensions).toEqual([]);
    uninstallMobileExtension('mobile-demo-ext');
    expect(listMobileExtensions()).toEqual([]);
    expect(listMobileConsents()).toHaveLength(1);
  });
});
