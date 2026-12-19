import { describe, expect, it } from 'vitest';
import {
  isSsoCallbackPath,
  parseSsoCallback,
  shouldAutoStartSso,
  ssoErrorMessage,
} from '../src/components/ssoHelpers';

describe('ssoErrorMessage', () => {
  it('maps known codes to actionable Chinese', () => {
    expect(ssoErrorMessage('access_denied')).toContain('取消');
    expect(ssoErrorMessage('SSO_STATE_INVALID')).toContain('失效');
    expect(ssoErrorMessage('SSO_BIND_TICKET_EXPIRED')).toContain('过期');
    expect(ssoErrorMessage('SSO_EMAIL_CONFLICT')).toContain('绑定已有账号');
    expect(ssoErrorMessage('SSO_ADMIN_FORBIDDEN')).toContain('管理员');
    expect(ssoErrorMessage('SSO_IDP_UNREACHABLE')).toContain('本地账号');
    expect(ssoErrorMessage('ACCOUNT_PENDING')).toContain('审批');
  });

  it('falls back for unknown codes', () => {
    expect(ssoErrorMessage('WHATEVER', '后端消息')).toBe('后端消息');
    expect(ssoErrorMessage(undefined)).toContain('本地账号');
  });
});

describe('callback parsing', () => {
  it('recognizes the callback path under /app/', () => {
    expect(isSsoCallbackPath('/app/sso/callback')).toBe(true);
    expect(isSsoCallbackPath('/app/sso/callback/')).toBe(true);
    expect(isSsoCallbackPath('/app/')).toBe(false);
    expect(isSsoCallbackPath('/sso/callbackx')).toBe(false);
  });

  it('extracts code/state/error', () => {
    expect(parseSsoCallback('?code=abc&state=xyz')).toEqual({
      code: 'abc',
      state: 'xyz',
      error: '',
    });
    expect(parseSsoCallback('?error=access_denied&state=xyz').error).toBe(
      'access_denied'
    );
    expect(parseSsoCallback('')).toEqual({ code: '', state: '', error: '' });
  });
});

describe('shouldAutoStartSso', () => {
  const base = {
    isDesktop: false,
    hasToken: false,
    search: '?sso=auto',
    alreadyTried: false,
  };

  it('starts once for portal entry without a token', () => {
    expect(shouldAutoStartSso(base)).toBe(true);
  });

  it('never starts on desktop, with a token, or twice', () => {
    expect(shouldAutoStartSso({ ...base, isDesktop: true })).toBe(false);
    expect(shouldAutoStartSso({ ...base, hasToken: true })).toBe(false);
    expect(shouldAutoStartSso({ ...base, alreadyTried: true })).toBe(false);
    expect(shouldAutoStartSso({ ...base, search: '' })).toBe(false);
    expect(shouldAutoStartSso({ ...base, search: '?sso=manual' })).toBe(false);
  });
});
