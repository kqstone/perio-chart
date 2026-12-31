import { describe, expect, it } from 'vitest';
import {
  VoiceAuditStore,
  exportAuditJsonl,
  exportSessionDslTrail,
  sanitizeAuditRecord,
} from '../src/storage/voiceAuditStore';

describe('VoiceAuditStore (P8A)', () => {
  it('redacts secrets/PII and respects saveTranscript toggle', () => {
    const kept = sanitizeAuditRecord(
      {
        timestamp: 1000,
        sessionId: 's1',
        utteranceId: 1,
        chartSessionKey: 'cs-1',
        eventType: 'llm_apply',
        asrMode: 'cloud',
        rawText: '电话13812345678 16颊侧444 sk-secretkey1234567890 Bearer tok12345',
        calibratedText: '电话13812345678 16颊侧444',
        source: 'voice_llm',
        dslVersion: 2,
        dslText: '16 pd.b=444',
        patchCount: 3,
        affectedTeeth: [16],
        extensionsUsed: [],
        riskLevel: 'low',
        riskReasons: [],
      },
      { saveTranscript: true },
    );
    expect(kept.rawText).not.toContain('13812345678');
    expect(kept.rawText).not.toContain('sk-secretkey');
    expect(kept.rawText).not.toContain('tok12345');
    expect(kept.rawText).toContain('[已脱敏]');
    expect(kept.rawText).toContain('[REDACTED]');

    const stripped = sanitizeAuditRecord(kept, { saveTranscript: false });
    expect(stripped.rawText).toBeUndefined();
    expect(stripped.calibratedText).toBeUndefined();
  });

  it('prunes by both maxRecords and maxAgeMs and exports JSONL / DSL trail safely', async () => {
    const store = new VoiceAuditStore({ maxRecords: 3, maxAgeMs: 10_000 });
    const now = 100_000;

    // Too old -> pruned
    await store.append(
      {
        timestamp: now - 20_000,
        sessionId: 's1',
        utteranceId: 1,
        chartSessionKey: 'cs-1',
        eventType: 'rule_apply',
        asrMode: 'cloud',
        source: 'voice_rule',
        dslVersion: 2,
        dslText: '18 pd.b=333',
        patchCount: 3,
        affectedTeeth: [18],
        extensionsUsed: [],
        riskLevel: 'low',
        riskReasons: [],
      },
      { saveTranscript: true, now },
    );
    for (let i = 2; i <= 5; i += 1) {
      await store.append(
        {
          timestamp: now - (6 - i) * 100,
          sessionId: 's1',
          utteranceId: i,
          chartSessionKey: 'cs-1',
          eventType: i === 4 ? 'llm_apply' : 'rule_apply',
          asrMode: 'cloud',
          source: i === 4 ? 'voice_llm' : 'voice_rule',
          dslVersion: 2,
          dslText: `1${i} pd.b=333`,
          patchCount: 3,
          affectedTeeth: [10 + i],
          extensionsUsed: [],
          riskLevel: 'low',
          riskReasons: [],
        },
        { saveTranscript: true, now },
      );
    }

    const pruned = await store.prune(now);
    expect(pruned).toBe(2);
    const list = await store.list();
    expect(list).toHaveLength(3);
    expect(list[0].utteranceId).toBe(5);

    const llmOnly = await store.list({ category: 'llm' });
    expect(llmOnly).toHaveLength(1);
    expect(llmOnly[0].utteranceId).toBe(4);

    const jsonl = exportAuditJsonl(list);
    expect(jsonl.split('\n')).toHaveLength(3);
    const trail = exportSessionDslTrail(list);
    expect(trail.startsWith('@perio 2\n')).toBe(true);
    expect(trail).toContain('15 pd.b=333');
  });
});
