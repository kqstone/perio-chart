import { describe, expect, it } from 'vitest';
import { ScannerWedgeBuffer } from '../example/src/components/scannerWedge';

function typeAll(buffer: ScannerWedgeBuffer, text: string, startAt = 0): string | null {
  let result: string | null = null;
  [...text].forEach((key, i) => {
    result = buffer.feed(key, startAt + i * 5);
  });
  return result;
}

describe('ScannerWedgeBuffer', () => {
  it('yields payload on Enter after fast wedge typing', () => {
    const buffer = new ScannerWedgeBuffer();
    expect(typeAll(buffer, 'PC1:abcDEF123+/=')).toBeNull();
    expect(buffer.feed('Enter', 200)).toBe('PC1:abcDEF123+/=');
  });

  it('yields payload after idle gap when scanner sends no Enter', () => {
    const buffer = new ScannerWedgeBuffer();
    typeAll(buffer, 'PC1:xyz');
    expect(buffer.flushIdle(100)).toBeNull();
    expect(buffer.flushIdle(1000)).toBe('PC1:xyz');
  });

  it('ignores ordinary typing and non-PC1 scans', () => {
    const buffer = new ScannerWedgeBuffer();
    typeAll(buffer, 'hello world');
    expect(buffer.feed('Enter', 200)).toBeNull();
    typeAll(buffer, '6901234567890', 1000);
    expect(buffer.feed('Enter', 1200)).toBeNull();
  });

  it('resets after a long gap so stale fragments do not join a scan', () => {
    const buffer = new ScannerWedgeBuffer();
    typeAll(buffer, 'PC1:stale');
    typeAll(buffer, 'PC1:fresh', 5000);
    expect(buffer.feed('Enter', 5200)).toBe('PC1:fresh');
  });
});
