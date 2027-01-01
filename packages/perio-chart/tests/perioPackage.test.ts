import { describe, expect, it } from 'vitest';
import { gzipSync } from 'fflate';
import {
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  type ChartData,
} from '@kqstone/perio-chart';
import {
  decodePerioPackage,
  decodeSingleChartPerio,
  encodePerioPackage,
  encodeSingleChartPerio,
  generateAuditDslPatch,
  generateAuditDslPatchAsync,
  replayAuditDslPatches,
  sha256HexText,
  sniffPerioFormat,
  type PerioPatientExportPackage,
} from '@kqstone/perio-chart/package';

function buildVirtualFixture(): PerioPatientExportPackage {
  const c1Data = createDefaultChartData();
  c1Data['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  c1Data['26'] = {
    ...createDefaultToothData(),
    tooth_type: 'implant',
    probing_depth_buccal: [0, null, 19],
    probing_depth_lingual: [4, 3, 5],
    recession_buccal: [-19, 0, 19],
    recession_lingual: [0, null, -2],
    bleeding_buccal: [false, false, false],
    bleeding_lingual: null,
    suppuration_buccal: null,
    suppuration_lingual: [true, false, false],
    plaque: [true, false, null, null],
    mobility: 0,
    keratinized_tissue_width: 0,
  };
  c1Data['16'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [6, 4, 7],
    probing_depth_lingual: [5, 3, 6],
    recession_buccal: [1, 0, 2],
    recession_lingual: [0, 0, 1],
    bleeding_buccal: [true, false, true],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, true, false, false],
    mobility: 2,
    furcation_buccal: [2],
    furcation_lingual: [1, null],
    keratinized_tissue_width: 3,
  };

  const c2Data = createDefaultChartData();
  c2Data['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  c2Data['16'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [4, 3, 5],
    probing_depth_lingual: [4, 2, 4],
    recession_buccal: [0, 0, 1],
    recession_lingual: [0, 0, 0],
    bleeding_buccal: [false, false, false],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [false, false, false, false],
    mobility: 0,
    furcation_buccal: [0],
    furcation_lingual: [0, 0],
    keratinized_tissue_width: null,
  };

  return {
    format: 'perio-chart-patient-export',
    schema_version: 4,
    exported_at: '2027-01-01T00:00:00.000Z',
    patients: [
      {
        record_no: 'DEMO-001',
        name: '虚拟患者甲',
        gender: 'male',
        birth_date: '1980-05-12',
        phone: '000-0000-0001',
        id_card: '000000198005120001',
        charts: [
          {
            export_id: 'c0',
            chart_date: '2026-03-10',
            data: buildChartData(c1Data, { legacyZeroBlank: false }),
            bone_loss_percent: 33.5,
            smoking: 'light',
            smoking_cigs_per_day: 8,
            systemic: 'present',
            hba1c: 6.5,
            visible_items: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'],
          },
          {
            export_id: 'c1',
            chart_date: '2026-09-15',
            data: buildChartData(c2Data, { legacyZeroBlank: false }),
            bone_loss_percent: 0,
            smoking: 'none',
            smoking_cigs_per_day: 0,
            systemic: 'none',
            hba1c: null,
            visible_items: null,
          },
        ],
        merged_views: [
          {
            source_refs: ['c0', 'c1'],
            display_date: '2026-03-10',
            strategy: 'worst',
            resolutions: {
              '16.pd.buccal.0': 'c0',
              'pra.smoking': 'c1',
              'pra.hba1c': 'c0',
            },
          },
        ],
      },
      {
        record_no: 'SIM-"002"\\=== patient\n--- chart id=x',
        name: '虚拟患者乙 "引号" \\斜杠',
        gender: 'female',
        birth_date: '1992-11-23',
        charts: [
          {
            export_id: 'c_only',
            chart_date: '2026-12-01',
            data: buildChartData(c2Data, { legacyZeroBlank: false }),
            bone_loss_percent: null,
            smoking: 'heavy',
            smoking_cigs_per_day: 25,
            systemic: 'present',
            hba1c: 8.2,
            visible_items: ['pd', 'gm', 'bop'],
          },
        ],
        merged_views: [],
      },
    ],
  };
}

describe('.perio package codec (Decisions 1B/2B/5A/6A)', () => {
  it('round-trips plaintext packages losslessly and is idempotent', async () => {
    const fixture = buildVirtualFixture();
    const enc1 = await encodePerioPackage(fixture, {
      compact: true,
      source: 'perio-chart/test',
      exportedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(enc1.encrypted).toBe(false);
    expect(enc1.compressed).toBe(false);
    expect(enc1.text.startsWith('@perio-pkg 1\n')).toBe(true);
    expect(enc1.text.endsWith(`@end sha256:${enc1.sha256}\n`)).toBe(true);
    expect(sniffPerioFormat(enc1.text).format).toBe('perio-pkg-v1');

    const dec1 = await decodePerioPackage(enc1.text, { fileName: 'demo.perio' });
    expect(dec1.ok).toBe(true);
    expect(dec1.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(dec1.package).toEqual(fixture);

    // Idempotency
    const enc2 = await encodePerioPackage(dec1.package!, {
      compact: true,
      source: 'perio-chart/test',
      exportedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(enc2.text).toBe(enc1.text);
  });

  it('encrypts ONLY the 5 PII keys with AES-256-GCM while keeping clinical body plaintext', async () => {
    const fixture = buildVirtualFixture();
    const passphrase = 'Test-Only-Passphrase-!@#';
    const enc = await encodePerioPackage(fixture, {
      compact: true,
      exportedAt: '2027-01-01T00:00:00.000Z',
      passphrase,
      kdfIterations: 10_000,
    });
    expect(enc.encrypted).toBe(true);
    expect(enc.text).toContain('@pii-enc v1 kdf=pbkdf2-sha256 iter=10000 salt=');
    expect(enc.text).toContain('alg=aes-256-gcm');

    // None of the 5 PII values or passphrase appear in plaintext.
    expect(enc.text).not.toContain('DEMO-001');
    expect(enc.text).not.toContain('虚拟患者甲');
    expect(enc.text).not.toContain('1980-05-12');
    expect(enc.text).not.toContain('000-0000-0001');
    expect(enc.text).not.toContain('000000198005120001');
    expect(enc.text).not.toContain(passphrase);

    // Gender & clinical DSL body remain readable plaintext.
    expect(enc.text).toContain('gender=male');
    expect(enc.text).toContain('gender=female');
    expect(enc.text).toContain('@perio 2');
    expect(enc.text).toContain('cigs=8');
    expect(enc.text).toContain('hba1c=6.5');
    expect(enc.text).toContain('--- merged_view display_date=2026-03-10 strategy=worst sources=c0,c1');

    // Missing passphrase -> requiresPassphrase, no partial data.
    const noPass = await decodePerioPackage(enc.text);
    expect(noPass.ok).toBe(false);
    expect(noPass.requiresPassphrase).toBe(true);
    expect(noPass.package).toBeNull();
    expect(noPass.diagnostics.some((d) => d.code === 'PII_PASSPHRASE_REQUIRED')).toBe(true);

    // Wrong passphrase -> explicit error, zero partial import.
    const badPass = await decodePerioPackage(enc.text, { passphrase: 'wrong-password' });
    expect(badPass.ok).toBe(false);
    expect(badPass.requiresPassphrase).toBe(true);
    expect(badPass.package).toBeNull();
    expect(badPass.diagnostics.some((d) => d.code === 'PII_DECRYPT_FAILED')).toBe(true);
    expect(badPass.diagnostics.map((d) => d.message).join(' ')).not.toContain('wrong-password');

    // Correct passphrase -> full lossless round-trip.
    const okDec = await decodePerioPackage(enc.text, { passphrase });
    expect(okDec.ok).toBe(true);
    expect(okDec.encrypted).toBe(true);
    expect(okDec.package).toEqual(fixture);
  });

  it('rejects AAD-swapped ciphertext between patients/fields even with valid checksum', async () => {
    const fixture = buildVirtualFixture();
    const passphrase = 'aad-swap-test-pass';
    const enc = await encodePerioPackage(fixture, {
      passphrase,
      kdfIterations: 10_000,
    });
    const lines = enc.text.split('\n');
    const p0Idx = lines.findIndex((l) => l.startsWith('=== patient '));
    const p1Idx = lines.findIndex((l, i) => i > p0Idx && l.startsWith('=== patient '));
    const p0Match = /name="([^"]+)"/.exec(lines[p0Idx]);
    const p1Match = /name="([^"]+)"/.exec(lines[p1Idx]);
    expect(p0Match && p1Match).toBeTruthy();

    // Swap encrypted names between patient 0 and patient 1 and recompute SHA-256.
    lines[p0Idx] = lines[p0Idx].replace(`name="${p0Match![1]}"`, `name="${p1Match![1]}"`);
    const endIdx = lines.findIndex((l) => l.startsWith('@end '));
    const body = `${lines.slice(0, endIdx).join('\n')}\n`;
    const newSha = await sha256HexText(body);
    const tampered = `${body}@end sha256:${newSha}\n`;

    const res = await decodePerioPackage(tampered, { passphrase });
    expect(res.ok).toBe(false);
    expect(res.package).toBeNull();
    expect(res.diagnostics.some((d) => d.code === 'PII_DECRYPT_FAILED')).toBe(true);
  });

  it('rejects tampered checksum, missing checksum, and out-of-bounds clinical values', async () => {
    const fixture = buildVirtualFixture();
    const enc = await encodePerioPackage(fixture, { compact: false });

    // Tampered body without updating checksum
    const tampered = enc.text.replace('cigs=8', 'cigs=9');
    const rTampered = await decodePerioPackage(tampered);
    expect(rTampered.ok).toBe(false);
    expect(rTampered.package).toBeNull();
    expect(rTampered.diagnostics.some((d) => d.code === 'CHECKSUM_MISMATCH')).toBe(true);

    // Missing @end trailer
    const noEnd = enc.text.slice(0, enc.text.indexOf('@end '));
    const rNoEnd = await decodePerioPackage(noEnd);
    expect(rNoEnd.ok).toBe(false);
    expect(rNoEnd.diagnostics.some((d) => d.code === 'CHECKSUM_MISSING')).toBe(true);

    // Re-signed file with out-of-bounds PD=20 must fail with exact fileLine & dslCode
    const badBody = enc.text
      .slice(0, enc.text.indexOf('@end '))
      .replace('pd=647/536', 'pd=20,4,7/5,3,6');
    const badSha = await sha256HexText(badBody);
    const rBounds = await decodePerioPackage(`${badBody}@end sha256:${badSha}\n`);
    expect(rBounds.ok).toBe(false);
    expect(rBounds.package).toBeNull();
    const diag = rBounds.diagnostics.find((d) => d.dslCode === 'VALUE_OUT_OF_RANGE');
    expect(diag).toBeDefined();
    expect(diag?.patientRecordNo).toBe('DEMO-001');
    expect(diag?.chartExportId).toBe('c0');
    expect(diag?.fileLine).toBeGreaterThan(1);

    // Re-signed file with PII inside @meta must fail
    const piiBody = enc.text
      .slice(0, enc.text.indexOf('@end '))
      .replace('bl=33.5', 'bl=33.5 name=leak');
    const piiSha = await sha256HexText(piiBody);
    const rPii = await decodePerioPackage(`${piiBody}@end sha256:${piiSha}\n`);
    expect(rPii.ok).toBe(false);
    expect(rPii.diagnostics.some((d) => d.dslCode === 'PII_FIELD_FORBIDDEN')).toBe(true);
  });

  it('supports .perio.gz transparent decompression and blocks gzip bombs', async () => {
    const fixture = buildVirtualFixture();
    const enc = await encodePerioPackage(fixture, { compress: true });
    expect(enc.compressed).toBe(true);
    expect(sniffPerioFormat(enc.bytes)).toEqual({
      format: 'perio-pkg-v1',
      majorVersion: 1,
      compressed: true,
    });
    const dec = await decodePerioPackage(enc.bytes);
    expect(dec.ok).toBe(true);
    expect(dec.compressed).toBe(true);
    expect(dec.package).toEqual(fixture);

    // High-ratio repetitive payload triggers ratio guard
    const bomb = gzipSync(new Uint8Array(200_000).fill(0x41));
    const rBomb = await decodePerioPackage(bomb, {
      limits: { maxCompressionRatio: 10 },
    });
    expect(rBomb.ok).toBe(false);
    expect(rBomb.diagnostics.some((d) => d.code === 'GZIP_BOMB_DETECTED')).toBe(true);

    // Nested gzip is forbidden
    const nested = gzipSync(enc.bytes);
    const rNested = await decodePerioPackage(nested);
    expect(rNested.ok).toBe(false);
    expect(rNested.diagnostics.some((d) => d.code === 'GZIP_NESTED_FORBIDDEN')).toBe(true);
  });

  it('encodes/decodes single-chart pure @perio 2 and rejects @perio-pkg', async () => {
    const chart: ChartData = createDefaultChartData();
    chart['16'].probing_depth_buccal = [0, null, 6];
    chart['16'].bleeding_lingual = null;
    chart['16'].plaque = [true, false, null, null];
    const single = encodeSingleChartPerio(chart, { date: '2026-12-30', cigs: 5, hba1c: 6.1 });
    expect(single.startsWith('@perio 2\n')).toBe(true);
    expect(sniffPerioFormat(single).format).toBe('perio-dsl-v2');
    const dec = decodeSingleChartPerio(single);
    expect(dec.ok).toBe(true);
    expect(dec.chartData?.['16'].probing_depth_buccal).toEqual([0, null, 6]);
    expect(dec.chartData?.['16'].bleeding_lingual).toBeNull();
    expect(dec.chartData?.['16'].plaque).toEqual([true, false, null, null]);
    expect(dec.meta.cigs).toBe(5);
    expect(dec.meta.smoking).toBe('light');
    expect(dec.meta.hba1c).toBe(6.1);

    const pkg = await encodePerioPackage(buildVirtualFixture());
    const rejected = decodeSingleChartPerio(pkg.text);
    expect(rejected.ok).toBe(false);
    expect(rejected.diagnostics.some((d) => d.code === 'MULTI_PATIENT_PACKAGE')).toBe(true);
  });

  it('generates and deterministically replays PII-free audit DSL patches', async () => {
    const before = createDefaultChartData();
    const after = createDefaultChartData();
    after['18'].tooth_type = 'missing';
    after['16'].probing_depth_buccal = [5, 4, 6];
    after['16'].bleeding_buccal = [true, false, true];
    after['16'].bleeding_lingual = null;
    after['16'].plaque = [true, null, false, false];
    after['16'].mobility = 1;
    after['16'].keratinized_tissue_width = 0;

    const patch1 = await generateAuditDslPatchAsync(
      { data: before, meta: { date: '2026-12-01', smoking: 'none', cigs: 0 } },
      { data: after, meta: { date: '2026-12-01', smoking: 'light', cigs: 12, hba1c: 7.3 } },
    );
    expect(patch1.hasChanges).toBe(true);
    expect(patch1.truncated).toBe(false);
    expect(patch1.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(patch1.dslPatch).toContain('cigs=12');
    expect(patch1.dslPatch).toContain('hba1c=7.3');

    // Step 2: clear fields back to null / unexamined & recover missing tooth
    const after2 = createDefaultChartData();
    after2['16'].probing_depth_buccal = [null, null, null];
    after2['16'].bleeding_buccal = null;
    after2['16'].keratinized_tissue_width = null;
    const patch2 = generateAuditDslPatch(
      { data: after, meta: { date: '2026-12-01', smoking: 'light', cigs: 12, hba1c: 7.3 } },
      { data: after2, meta: { date: '2026-12-01', smoking: '', cigs: null, systemic: '', hba1c: null } },
    );
    expect(patch2.hasChanges).toBe(true);

    const replay = replayAuditDslPatches(
      before,
      { date: '2026-12-01', smoking: 'none', cigs: 0 },
      [patch1.dslPatch, patch2.dslPatch],
    );
    expect(replay.ok).toBe(true);
    expect(replay.chartData).toEqual(after2);
    expect(replay.meta.cigs).toBeNull();
    expect(replay.meta.hba1c).toBeNull();
  });
});
