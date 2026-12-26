/**
 * GM shortcut entry tiers: digit = value, Ctrl+digit = 10+digit,
 * Alt+digit = -digit, Alt+Ctrl+digit = -10-digit.
 * GM range is -19..19mm.
 */
export function gmShortcutValue(digit: number, ctrlKey: boolean, altKey: boolean): number {
  if (ctrlKey && altKey) return -10 - digit;
  if (ctrlKey) return 10 + digit;
  if (altKey) return -digit;
  return digit;
}
