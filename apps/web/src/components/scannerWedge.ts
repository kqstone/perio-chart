/**
 * USB barcode/QR scanners usually work as a keyboard wedge: they "type"
 * the payload very fast, often followed by Enter. They are not cameras,
 * so getUserMedia cannot see them. This buffer collects wedge keystrokes
 * and yields a complete PC1: payload on Enter, or after a short idle gap
 * for scanners configured without an Enter suffix.
 */
export class ScannerWedgeBuffer {
  private text = '';
  private lastKeyAt = 0;

  constructor(
    private readonly prefix = 'PC1:',
    private readonly idleResetMs = 300,
  ) {}

  /** Feed one key; returns the completed payload when Enter ends a scan. */
  feed(key: string, now: number): string | null {
    if (now - this.lastKeyAt > this.idleResetMs) {
      this.text = '';
    }
    this.lastKeyAt = now;
    if (key === 'Enter') {
      const payload = this.text;
      this.text = '';
      return payload.startsWith(this.prefix) && payload.length > this.prefix.length
        ? payload
        : null;
    }
    if (key.length === 1) {
      this.text += key;
      // Keep only a plausible payload; drop leading junk before the prefix.
      const prefixAt = this.text.indexOf(this.prefix);
      if (prefixAt > 0) {
        this.text = this.text.slice(prefixAt);
      } else if (prefixAt < 0 && this.text.length > this.prefix.length) {
        this.text = this.text.slice(-this.prefix.length);
      }
    }
    return null;
  }

  /** Payload ready after an idle gap (scanner without Enter suffix). */
  flushIdle(now: number): string | null {
    if (now - this.lastKeyAt < this.idleResetMs) return null;
    const payload = this.text;
    this.text = '';
    return payload.startsWith(this.prefix) && payload.length > this.prefix.length
      ? payload
      : null;
  }

  reset(): void {
    this.text = '';
    this.lastKeyAt = 0;
  }
}
