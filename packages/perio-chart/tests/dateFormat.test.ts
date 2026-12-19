import { describe, expect, it } from 'vitest';
import { formatShortDateTime } from '../src/dateFormat';

describe('formatShortDateTime', () => {
  it('formats valid date strings as MM-DD HH:mm', () => {
    const dt = new Date(2026, 4, 9, 7, 5);
    expect(formatShortDateTime(dt.toISOString())).toBe('05-09 07:05');
  });

  it('returns fallback for nullish or invalid inputs', () => {
    expect(formatShortDateTime(null)).toBe('记录');
    expect(formatShortDateTime(undefined)).toBe('记录');
    expect(formatShortDateTime('not-a-date')).toBe('记录');
    expect(formatShortDateTime('', 'N/A')).toBe('N/A');
  });
});
