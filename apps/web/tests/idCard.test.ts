import { describe, expect, it } from 'vitest';
import { parseIdCard } from '../src/idCard';

// Synthetic numbers only (valid check digits computed for the test).
describe('parseIdCard', () => {
  it('parses birth date and male gender from an 18-digit ID', () => {
    expect(parseIdCard('110101199003077758')).toEqual({
      birthDate: '1990-03-07',
      gender: 'male',
    });
  });

  it('parses female gender and X check digit', () => {
    expect(parseIdCard('11010119900307774X')).toEqual({
      birthDate: '1990-03-07',
      gender: 'female',
    });
    expect(parseIdCard('11010119900307774x')?.gender).toBe('female');
  });

  it('rejects a wrong check digit', () => {
    expect(parseIdCard('110101199003077750')).toBeNull();
  });

  it('rejects impossible birth dates and malformed input', () => {
    expect(parseIdCard('110101199002307750')).toBeNull();
    expect(parseIdCard('12345')).toBeNull();
    expect(parseIdCard('')).toBeNull();
  });

  it('parses legacy 15-digit IDs', () => {
    expect(parseIdCard('110101900307775')).toEqual({
      birthDate: '1990-03-07',
      gender: 'male',
    });
  });
});
