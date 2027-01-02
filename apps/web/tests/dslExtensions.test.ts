import { describe, expect, it } from 'vitest';
import {
  buildExtensionCatalog,
  buildExtensionConsentCopy,
  computeConsentTextSha256,
  requiresReconsentOnUpgrade,
} from '@kqstone/dsl-ext-runtime';
import { buildAuditExtensionMeta } from '../src/dslExtensions';

describe('web dslExtensions helpers (5B audit & 6B consent)', () => {
  it('builds audit-only extension provenance without chart badges', () => {
    const meta = buildAuditExtensionMeta(
      [
        {
          extensionId: 'demo-synth-ext',
          extensionVersion: '1.0.0',
          clinicalDataImpact: 'synthetic',
          patchCount: 12,
        },
      ],
      [],
    );
    expect(meta).toEqual({
      extensions_used: [
        {
          id: 'demo-synth-ext',
          version: '1.0.0',
          impact: 'synthetic',
          patch_count: 12,
        },
      ],
      synthetic_data: true,
    });
    expect(buildAuditExtensionMeta([], [])).toBeNull();
  });

  it('produces unified 6B single-checkbox consent copy with risk disclosures', () => {
    const copy = buildExtensionConsentCopy('教学模拟扩展', '1.2.0', 'zh');
    expect(copy.paragraphs.join('')).toContain('非临床用途');
    expect(copy.paragraphs.join('')).toContain('数据真实性风险');
    expect(copy.paragraphs.join('')).toContain('责任归属');
    expect(copy.checkboxLabel.length).toBeGreaterThan(10);
    expect(computeConsentTextSha256(copy)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('integrates 6B upgrade re-consent escalation and catalog state projection', () => {
    expect(
      requiresReconsentOnUpgrade(
        { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'none' },
        { consentVersion: 1, riskLevel: 'low', clinicalDataImpact: 'derived' },
      ),
    ).toBe(true);
    const items = buildExtensionCatalog(
      {
        schemaVersion: 1,
        generatedAt: '2026-12-31T00:00:00Z',
        extensions: [
          {
            id: 'demo-ext',
            version: '1.0.0',
            extApiVersion: 1,
            coreVersionRange: '>=2.0.0 <3.0.0',
            name: { zh: '演示扩展', en: 'Demo' },
            description: { zh: '说明', en: 'Desc' },
            riskLevel: 'low',
            clinicalDataImpact: 'none',
            sizeBytes: 2048,
            sha256: 'a'.repeat(64),
            urls: ['https://periochart.gingiva.top:18443/api/downloads/demo-ext-1.0.0.pdslx'],
          },
        ],
      },
      [],
    );
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('not_installed');
  });
});
