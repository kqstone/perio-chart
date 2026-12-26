import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canApplyScanToCurrent,
  clearMergedCollapsed,
  loadMergedCollapsed,
  mergedCollapsedKey,
  mergedViewFromRecord,
  normalizeMergedViewList,
  normalizeMergedViewRecord,
  saveMergedCollapsed,
  validatePatientExportPackage,
  type KeyValueStorage,
} from '../src/mergedViewPersistence';
import * as http from '../src/api/http';
import * as desktop from '../src/api/desktop';

function fakeStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const record = {
  id: 'mv1',
  patientId: 'p1',
  sourceIds: ['c1', 'c2'],
  displayDate: '2026-12-01',
  strategy: 'worst' as const,
  resolutions: { '16.pd.buccal.0': 'c2' },
  version: 3,
};

describe('normalizeMergedViewRecord/List', () => {
  it('passes through the camelCase contract', () => {
    expect(normalizeMergedViewRecord(record)).toEqual(record);
  });

  it('unwraps envelopes and tolerates snake_case on read', () => {
    expect(
      normalizeMergedViewRecord({
        mergedView: {
          id: 'mv2',
          patient_id: 'p1',
          source_ids: ['c1', 'c3'],
          display_date: '2026-11-02',
          strategy: 'latest',
          resolutions: null,
        },
      }),
    ).toEqual({
      id: 'mv2',
      patientId: 'p1',
      sourceIds: ['c1', 'c3'],
      displayDate: '2026-11-02',
      strategy: 'latest',
      resolutions: {},
      version: undefined,
    });
    expect(normalizeMergedViewList([record])).toHaveLength(1);
    expect(normalizeMergedViewList({ items: [record] })).toHaveLength(1);
    expect(normalizeMergedViewList({ mergedViews: [record] })).toHaveLength(1);
    expect(normalizeMergedViewList({ merged_views: [record] })).toHaveLength(1);
    expect(normalizeMergedViewList(null)).toEqual([]);
    expect(normalizeMergedViewList([{ nope: true }])).toEqual([]);
  });

  it('defaults an unknown strategy to worst instead of breaking the UI', () => {
    expect(normalizeMergedViewRecord({ ...record, strategy: 'bogus' })?.strategy).toBe(
      'worst',
    );
  });
});

describe('collapsed localStorage', () => {
  it('is keyed by view id and defaults to collapsed', () => {
    const storage = fakeStorage();
    expect(loadMergedCollapsed('mv1', storage)).toBe(true);
    saveMergedCollapsed('mv1', true, storage);
    expect(storage.map.get(mergedCollapsedKey('mv1'))).toBe('1');
    expect(loadMergedCollapsed('mv1', storage)).toBe(true);
    expect(loadMergedCollapsed('mv2', storage)).toBe(true);
    saveMergedCollapsed('mv1', false, storage);
    expect(loadMergedCollapsed('mv1', storage)).toBe(false);
    clearMergedCollapsed('mv1', storage);
    expect(storage.map.has(mergedCollapsedKey('mv1'))).toBe(false);
    expect(loadMergedCollapsed('mv1', storage)).toBe(true);
  });

  it('mergedViewFromRecord folds collapsed in without touching the record', () => {
    const storage = fakeStorage();
    saveMergedCollapsed('mv1', true, storage);
    const view = mergedViewFromRecord(record, storage);
    expect(view).toMatchObject({
      id: 'mv1',
      patientId: 'p1',
      sourceIds: ['c1', 'c2'],
      displayDate: '2026-12-01',
      collapsed: true,
      strategy: 'worst',
      version: 3,
    });
    expect(view.sourceIds).not.toBe(record.sourceIds);
  });
});

describe('scan guard', () => {
  it('blocks apply-to-current only while a merged view is active', () => {
    expect(canApplyScanToCurrent(null)).toBe(true);
    expect(canApplyScanToCurrent('mv1')).toBe(false);
  });
});

describe('validatePatientExportPackage', () => {
  const chart = (exportId?: string) => ({
    ...(exportId ? { export_id: exportId } : {}),
    chart_date: '2026-12-01',
    data: {},
    bone_loss_percent: null,
    smoking: '',
    systemic: '',
  });
  const pkg = (schemaVersion: number, patients: unknown[]) => ({
    format: 'perio-chart-patient-export',
    schema_version: schemaVersion,
    patients,
  });

  it('accepts v1 charts-only packages', () => {
    expect(
      validatePatientExportPackage(pkg(1, [{ charts: [chart(), chart()] }])),
    ).toBeNull();
  });

  it('accepts v2 with merged views referencing export_ids', () => {
    expect(
      validatePatientExportPackage(
        pkg(2, [
          {
            charts: [chart('c0'), chart('c1'), chart('c2')],
            merged_views: [
              {
                source_refs: ['c0', 'c2'],
                display_date: '2026-11-01',
                strategy: 'worst',
                resolutions: { '16.pd.buccal.0': 'c2' },
              },
            ],
          },
        ]),
      ),
    ).toBeNull();
    // v2 without any merged views is fine too.
    expect(validatePatientExportPackage(pkg(2, [{ charts: [chart('c0')] }]))).toBeNull();
  });

  it('blocks dangling refs, shared sources, bad resolutions, dup export_ids', () => {
    const base = (mergedViews: unknown[], charts = [chart('c0'), chart('c1'), chart('c2')]) =>
      pkg(2, [{ charts, merged_views: mergedViews }]);
    const view = (refs: string[], resolutions: Record<string, string> = {}) => ({
      source_refs: refs,
      display_date: '2026-11-01',
      strategy: 'worst',
      resolutions,
    });
    expect(validatePatientExportPackage(base([view(['c0', 'c9'])]))).toMatch(/不存在/);
    expect(validatePatientExportPackage(base([view(['c0', 'c1']), view(['c1', 'c2'])]))).toMatch(
      /多个合并视图占用/,
    );
    expect(
      validatePatientExportPackage(base([view(['c0', 'c1'], { k: 'c2' })])),
    ).toMatch(/合并范围外/);
    expect(validatePatientExportPackage(base([view(['c0'])]))).toMatch(/少于 2/);
    expect(
      validatePatientExportPackage(base([], [chart('c0'), chart('c0')])),
    ).toMatch(/重复/);
    // merged_views without export_ids cannot resolve refs.
    expect(
      validatePatientExportPackage(
        pkg(2, [{ charts: [chart(), chart()], merged_views: [view(['c0', 'c1'])] }]),
      ),
    ).toMatch(/不存在/);
  });

  it('rejects non-packages and unknown schema versions', () => {
    expect(validatePatientExportPackage(null)).not.toBeNull();
    expect(validatePatientExportPackage(pkg(3, [{ charts: [] }]))).toBeNull();
    expect(validatePatientExportPackage(pkg(4, [{ charts: [] }]))).toBeNull();
    expect(validatePatientExportPackage(pkg(5, [{ charts: [] }]))).not.toBeNull();
    expect(validatePatientExportPackage(pkg(2, []))).not.toBeNull();
    expect(
      validatePatientExportPackage({ format: 'other', schema_version: 2, patients: [{}] }),
    ).not.toBeNull();
  });
});

describe('http mergedViews CRUD contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(body: unknown) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('localStorage', fakeStorage());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => body };
      }),
    );
    return calls;
  }

  it('GET/POST /patients/{id}/merged-views, PATCH/DELETE /merged-views/{id}', async () => {
    let calls = stubFetch({ items: [record] });
    await expect(http.fetchMergedViews('p1')).resolves.toEqual([record]);
    expect(calls[0].url).toBe('/api/patients/p1/merged-views');
    expect(calls[0].init?.method).toBeUndefined();

    calls = stubFetch(record);
    await http.createMergedView('p1', {
      sourceIds: ['c1', 'c2'],
      displayDate: '2026-12-01',
      strategy: 'worst',
      resolutions: {},
      lockHolderId: 'holder-1',
    });
    expect(calls[0].url).toBe('/api/patients/p1/merged-views');
    expect(calls[0].init?.method).toBe('POST');
    // camelCase contract keys plus snake_case aliases for the current
    // backend (extra keys are ignored server-side).
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      sourceIds: ['c1', 'c2'],
      source_ids: ['c1', 'c2'],
      displayDate: '2026-12-01',
      display_date: '2026-12-01',
      strategy: 'worst',
      resolutions: {},
      lockHolderId: 'holder-1',
      lock_holder_id: 'holder-1',
    });

    calls = stubFetch({ ...record, displayDate: '2026-12-02', version: 4 });
    const updated = await http.updateMergedView('mv1', {
      displayDate: '2026-12-02',
      expectedVersion: 3,
      lockHolderId: 'holder-1',
    });
    expect(updated.version).toBe(4);
    expect(calls[0].url).toBe('/api/merged-views/mv1');
    expect(calls[0].init?.method).toBe('PATCH');

    calls = stubFetch({ deleted: true });
    await http.deleteMergedView('mv1', { expectedVersion: 4, lockHolderId: 'holder-1' });
    expect(calls[0].url).toBe('/api/merged-views/mv1');
    expect(calls[0].init?.method).toBe('DELETE');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      expectedVersion: 4,
      expected_version: 4,
      lockHolderId: 'holder-1',
      lock_holder_id: 'holder-1',
    });
  });

  it('falls back to the patient-nested PATCH/DELETE route on 404', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('localStorage', fakeStorage());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url === '/api/merged-views/mv1') {
          return {
            ok: false,
            status: 404,
            json: async () => ({ detail: { code: 'NOT_FOUND', message: '未找到' } }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ...record, version: 4 }) };
      }),
    );
    const updated = await http.updateMergedView('mv1', {
      displayDate: '2026-12-02',
      expectedVersion: 3,
      patientId: 'p1',
    });
    expect(updated.version).toBe(4);
    expect(calls.map((c) => c.url)).toEqual([
      '/api/merged-views/mv1',
      '/api/patients/p1/merged-views/mv1',
    ]);
  });
});

describe('desktop mergedViews CRUD contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('delegates to window.perioApi same-name methods', async () => {
    const perioApi = {
      fetchMergedViews: vi.fn(async () => [record]),
      createMergedView: vi.fn(async () => record),
      updateMergedView: vi.fn(async () => ({ ...record, version: 4 })),
      deleteMergedView: vi.fn(async () => ({ deleted: true })),
    };
    vi.stubGlobal('window', { perioApi });

    await expect(desktop.fetchMergedViews('p1')).resolves.toEqual([record]);
    expect(perioApi.fetchMergedViews).toHaveBeenCalledWith('p1');

    const createPayload = {
      sourceIds: ['c1', 'c2'],
      displayDate: '2026-12-01',
      strategy: 'worst' as const,
      resolutions: {},
    };
    await desktop.createMergedView('p1', createPayload);
    expect(perioApi.createMergedView).toHaveBeenCalledWith('p1', createPayload);

    await desktop.updateMergedView('mv1', { displayDate: '2026-12-02', expectedVersion: 3 });
    expect(perioApi.updateMergedView).toHaveBeenCalledWith('mv1', {
      displayDate: '2026-12-02',
      expectedVersion: 3,
      expected_version: 3,
    });

    await desktop.deleteMergedView('mv1', { expectedVersion: 4 });
    expect(perioApi.deleteMergedView).toHaveBeenCalledWith('mv1', { expectedVersion: 4 });
  });

  it('accepts the current preload mergedViews* names and snake records', async () => {
    const snake = {
      id: 'mv1',
      patient_id: 'p1',
      source_ids: ['c1', 'c2'],
      display_date: '2026-12-01',
      strategy: 'worst',
      resolutions: {},
      version: 1,
    };
    const perioApi = {
      mergedViewsList: vi.fn(async () => [snake]),
      mergedViewsCreate: vi.fn(async () => snake),
      mergedViewsUpdate: vi.fn(async () => ({ ...snake, version: 2 })),
      mergedViewsDelete: vi.fn(async () => ({ deleted: true })),
    };
    vi.stubGlobal('window', { perioApi });
    await expect(desktop.fetchMergedViews('p1')).resolves.toMatchObject([
      { id: 'mv1', patientId: 'p1', sourceIds: ['c1', 'c2'] },
    ]);
    await expect(
      desktop.createMergedView('p1', {
        sourceIds: ['c1', 'c2'],
        displayDate: '2026-12-01',
        strategy: 'worst',
        resolutions: {},
      }),
    ).resolves.toMatchObject({ id: 'mv1', displayDate: '2026-12-01' });
    await expect(desktop.deleteMergedView('mv1')).resolves.toEqual({ deleted: true });
    expect(perioApi.mergedViewsDelete).toHaveBeenCalledWith('mv1');
  });
});
