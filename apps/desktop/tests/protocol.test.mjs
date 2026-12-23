import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findProtocolUrl, normalizeSex, parseProtocolUrl } from '../protocol.mjs';

test('parses a full open request', () => {
  const req = parseProtocolUrl(
    'periochart://open?card=10265001&name=%E5%BC%A0%E4%B8%89&phone=13800000000&sex=%E7%94%B7&remark=SRP1&visit=%E5%A4%8D%E8%AF%8A'
  );
  assert.deepEqual(req, {
    card: '10265001', name: '张三', phone: '13800000000',
    gender: 'male', remark: 'SRP1', visit: '复诊', idCard: '',
  });
});

test('name-only request is allowed (card filled by hand)', () => {
  const req = parseProtocolUrl('periochart://open?name=李四');
  assert.equal(req.card, '');
  assert.equal(req.name, '李四');
});

test('rejects other actions, protocols and empty requests', () => {
  assert.equal(parseProtocolUrl('periochart://delete?card=1'), null);
  assert.equal(parseProtocolUrl('https://example.com/open?card=1'), null);
  assert.equal(parseProtocolUrl('periochart://open'), null);
  assert.equal(parseProtocolUrl('not a url'), null);
  assert.equal(parseProtocolUrl(null), null);
});

test('rejects malformed card / phone values', () => {
  assert.equal(parseProtocolUrl('periochart://open?card=a%20b&name=x'), null);
  assert.equal(parseProtocolUrl("periochart://open?card=1'OR'1&name=x"), null);
  assert.equal(parseProtocolUrl('periochart://open?card=1&phone=abc'), null);
});

test('caps oversized values and strips control characters', () => {
  const req = parseProtocolUrl(`periochart://open?card=1&name=${'x'.repeat(500)}%01`);
  assert.equal(req.name.length, 128);
});

test('normalizeSex covers hospital encodings', () => {
  assert.equal(normalizeSex('男'), 'male');
  assert.equal(normalizeSex('女'), 'female');
  assert.equal(normalizeSex('1'), 'male');
  assert.equal(normalizeSex('2'), 'female');
  assert.equal(normalizeSex('M'), 'male');
  assert.equal(normalizeSex(''), '');
  assert.equal(normalizeSex('未知'), '');
});

test('findProtocolUrl scans argv', () => {
  assert.equal(findProtocolUrl(['app.exe', '--flag', 'periochart://open?card=1']),
    'periochart://open?card=1');
  assert.equal(findProtocolUrl(['app.exe']), null);
  assert.equal(findProtocolUrl(null), null);
});

test('idCard passes only with a valid check digit', () => {
  // Synthetic ID with a correct GB 11643 check digit.
  const ok = parseProtocolUrl('periochart://open?card=1&idCard=110101199003077758');
  assert.equal(ok.idCard, '110101199003077758');
  const bad = parseProtocolUrl('periochart://open?card=1&idCard=110101199003077750');
  assert.equal(bad.idCard, '');
  const junk = parseProtocolUrl('periochart://open?card=1&idCard=abc');
  assert.equal(junk.idCard, '');
});

test('focus action ignores all query parameters; callback URLs are ignored', () => {
  assert.deepEqual(parseProtocolUrl('periochart://focus'), { action: 'focus' });
  assert.deepEqual(
    parseProtocolUrl('periochart://focus?code=secret&state=xyz&token=tok'),
    { action: 'focus' }
  );
  assert.deepEqual(parseProtocolUrl('periochart:focus?code=abc'), { action: 'focus' });
  assert.equal(
    parseProtocolUrl('periochart://callback?code=secret&state=xyz'),
    null
  );
  assert.equal(parseProtocolUrl('periochart://callback?token=tok'), null);
});
