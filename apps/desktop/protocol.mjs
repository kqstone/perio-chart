// periochart:// deep-link parsing for the hospital queue browser
// extension. Kept Electron-free so tests can drive it directly.
//
// Only two actions exist:
//   - periochart://open?card=..&name=..&phone=..&sex=..&remark=..&visit=..&idCard=..
//   - periochart://focus  (focuses the desktop window only; all query params ignored)
// Anything else (other hosts/actions including callback/code/state/token,
// oversized or malformed values) is rejected, so a stray web page invoking
// the protocol cannot stuff arbitrary data or OAuth credentials into the app.

const MAX = { card: 64, name: 128, phone: 32, remark: 200, visit: 32, idCard: 18 };
// Card numbers are alphanumeric with a few separators; anything else
// (spaces, quotes, slashes) is not a card number.
const CARD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9\-_]*$/;
const PHONE_PATTERN = /^[+0-9][0-9\- ]*$/;
const ID_CARD_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CARD_CHECK_CODES = '10X98765432';

/** GB 11643 check-digit validation for 18-digit ID cards (15-digit legacy passes format only). */
export function isValidIdCard(value) {
  const v = String(value || '').trim().toUpperCase();
  if (/^\d{15}$/.test(v)) return true;
  if (!/^\d{17}[\dX]$/.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) sum += Number(v[i]) * ID_CARD_WEIGHTS[i];
  return ID_CARD_CHECK_CODES[sum % 11] === v[17];
}

export function normalizeSex(value) {
  const v = String(value || '').trim().toLowerCase();
  if (['男', 'male', 'm', '1'].includes(v)) return 'male';
  if (['女', 'female', 'f', '2'].includes(v)) return 'female';
  return '';
}

function clean(value, max) {
  // Strip control characters; cap length.
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/**
 * Parse a periochart:// URL into an action object (`{ action: 'focus' }` for
 * `periochart://focus`, ignoring all query parameters, or an open-patient
 * request for `periochart://open`), or null when invalid/unsupported.
 * OAuth callback URLs (`periochart://callback?...`) always return null.
 */
export function parseProtocolUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'periochart:') return null;
  // periochart://open?... -> hostname 'open'; periochart:open?... -> pathname.
  const action = (url.hostname || url.pathname.replace(/^\//, '')).toLowerCase();
  if (action === 'focus') {
    return { action: 'focus' };
  }
  if (action !== 'open') return null;

  const card = clean(url.searchParams.get('card'), MAX.card);
  const name = clean(url.searchParams.get('name'), MAX.name);
  const phone = clean(url.searchParams.get('phone'), MAX.phone);
  if (card && !CARD_PATTERN.test(card)) return null;
  if (phone && !PHONE_PATTERN.test(phone)) return null;
  if (!card && !name) return null;
  // An invalid ID card is dropped, not fatal: the rest of the request
  // (card / name) is still usable and the doctor can type it by hand.
  const rawIdCard = clean(url.searchParams.get('idCard'), MAX.idCard).toUpperCase();
  const idCard = isValidIdCard(rawIdCard) ? rawIdCard : '';

  return {
    card,
    name,
    phone,
    gender: normalizeSex(url.searchParams.get('sex')),
    remark: clean(url.searchParams.get('remark'), MAX.remark),
    visit: clean(url.searchParams.get('visit'), MAX.visit),
    idCard,
  };
}

/** Find the first periochart:// argument in a process argv array. */
export function findProtocolUrl(argv) {
  if (!Array.isArray(argv)) return null;
  return argv.find((arg) => typeof arg === 'string' && arg.startsWith('periochart://')) || null;
}
