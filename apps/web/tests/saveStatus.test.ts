import { describe, expect, it } from 'vitest';
import { deriveSaveStatusMeta } from '../src/components/SaveStatusBadge';

const base = {
  lastSavedAt: new Date('2027-01-02T14:30:45'),
  readOnly: false,
  hasActiveChart: true,
  isMergedView: false,
  activeTab: 'chart' as const,
};

describe('SaveStatusBadge deriveSaveStatusMeta', () => {
  it('hides badge when there is no active chart or in merged view', () => {
    expect(deriveSaveStatusMeta({ ...base, hasActiveChart: false, status: 'saved' })).toBeNull();
    expect(deriveSaveStatusMeta({ ...base, isMergedView: true, status: 'error' })).toBeNull();
  });

  it('maps readOnly mode', () => {
    const meta = deriveSaveStatusMeta({ ...base, readOnly: true, status: 'idle' });
    expect(meta?.kind).toBe('readonly');
    expect(meta?.label).toBe('只读');
    expect(meta?.clickable).toBe(false);
    expect(
      deriveSaveStatusMeta({ ...base, readOnly: true, status: 'idle', activeTab: 'basic' }),
    ).toBeNull();
  });

  it('maps saved and idle with timestamp tooltip and hides on non-chart tabs', () => {
    const saved = deriveSaveStatusMeta({ ...base, status: 'saved' });
    expect(saved?.kind).toBe('saved');
    expect(saved?.label).toBe('已保存');
    expect(saved?.tooltip).toContain('14:30:45');
    expect(saved?.clickable).toBe(false);

    const idle = deriveSaveStatusMeta({ ...base, status: 'idle', lastSavedAt: null });
    expect(idle?.kind).toBe('saved');
    expect(idle?.label).toBe('已保存');

    expect(deriveSaveStatusMeta({ ...base, status: 'saved', activeTab: 'basic' })).toBeNull();
    expect(deriveSaveStatusMeta({ ...base, status: 'idle', activeTab: 'stats' })).toBeNull();
  });

  it('maps dirty, saving, and retrying and keeps them visible across tabs', () => {
    expect(deriveSaveStatusMeta({ ...base, status: 'dirty', activeTab: 'basic' })).toMatchObject({
      kind: 'dirty',
      label: '未保存',
      clickable: false,
    });
    expect(deriveSaveStatusMeta({ ...base, status: 'saving', activeTab: 'stats' })).toMatchObject({
      kind: 'saving',
      label: '保存中',
      clickable: false,
    });
    expect(deriveSaveStatusMeta({ ...base, status: 'retrying', activeTab: 'basic' })).toMatchObject({
      kind: 'retrying',
      label: '重试中',
      clickable: false,
    });
  });

  it('maps error and conflict as clickable actions', () => {
    expect(deriveSaveStatusMeta({ ...base, status: 'error', activeTab: 'basic' })).toMatchObject({
      kind: 'error',
      label: '保存失败',
      clickable: true,
      action: 'retry',
    });
    expect(deriveSaveStatusMeta({ ...base, status: 'conflict', activeTab: 'stats' })).toMatchObject({
      kind: 'conflict',
      label: '保存冲突',
      clickable: true,
      action: 'conflict',
    });
  });
});
