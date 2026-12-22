import type { Gender } from './api';

export interface ParsedIdCard {
  birthDate: string; // YYYY-MM-DD
  gender: Exclude<Gender, ''>;
}

const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const CHECK_CODES = '10X98765432';

function validDate(y: number, m: number, d: number): string | null {
  if (y < 1900 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  const iso = date.toISOString().slice(0, 10);
  if (iso > new Date().toISOString().slice(0, 10)) return null;
  return iso;
}

/**
 * Parse a mainland ID card number (18-digit with GB 11643 check digit,
 * or legacy 15-digit) into birth date and gender. Returns null for any
 * format / check-digit / birth-date problem; callers must not overwrite
 * hand-entered values in that case.
 */
export function parseIdCard(raw: string): ParsedIdCard | null {
  const value = (raw || '').trim().toUpperCase();
  if (/^\d{17}[\dX]$/.test(value)) {
    let sum = 0;
    for (let i = 0; i < 17; i += 1) sum += Number(value[i]) * WEIGHTS[i];
    if (CHECK_CODES[sum % 11] !== value[17]) return null;
    const birthDate = validDate(
      Number(value.slice(6, 10)),
      Number(value.slice(10, 12)),
      Number(value.slice(12, 14))
    );
    if (!birthDate) return null;
    return { birthDate, gender: Number(value[16]) % 2 === 1 ? 'male' : 'female' };
  }
  if (/^\d{15}$/.test(value)) {
    const birthDate = validDate(
      1900 + Number(value.slice(6, 8)),
      Number(value.slice(8, 10)),
      Number(value.slice(10, 12))
    );
    if (!birthDate) return null;
    return { birthDate, gender: Number(value[14]) % 2 === 1 ? 'male' : 'female' };
  }
  return null;
}
