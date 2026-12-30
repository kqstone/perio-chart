import { describe, expect, it } from 'vitest';
import {
  buildExtensionConsentCopy,
  computeConsentTextSha256,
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
});
