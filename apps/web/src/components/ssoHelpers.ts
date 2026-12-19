// Pure SSO UI logic (error wording, portal auto-start, callback parsing),
// kept separate from AuthGate so it can be unit-tested without a DOM.

export const SSO_AUTO_FLAG = 'perio_sso_auto_tried';

const ERROR_MESSAGES: Record<string, string> = {
  access_denied: '已取消 Gingiva 账号授权，可改用本地账号登录。',
  SSO_STATE_INVALID: '登录状态已失效，请重新使用 Gingiva 账号登录。',
  SSO_STATE_REQUIRED: '登录状态已失效，请重新使用 Gingiva 账号登录。',
  SSO_CODE_INVALID: '授权码无效或已过期，请重新使用 Gingiva 账号登录。',
  SSO_BIND_TICKET_EXPIRED: '绑定凭证已过期，请重新使用 Gingiva 账号登录。',
  SSO_BIND_TICKET_CONSUMED: '绑定凭证已使用，请重新使用 Gingiva 账号登录。',
  SSO_BIND_TICKET_INVALID: '绑定凭证无效，请重新使用 Gingiva 账号登录。',
  SSO_EMAIL_CONFLICT: '该邮箱已有本地账号，请选择「绑定已有账号」并输入本地密码。',
  EMAIL_TAKEN: '该邮箱已有本地账号，请选择「绑定已有账号」并输入本地密码。',
  SSO_ADMIN_FORBIDDEN: '管理员账号不能使用单点登录，请用本地密码登录。',
  SSO_IDP_UNREACHABLE: 'Gingiva 登录服务暂不可达，请改用本地账号登录。',
  SSO_NOT_CONFIGURED: 'Gingiva 登录服务暂不可达，请改用本地账号登录。',
  SSO_DISABLED: '单点登录未开启，请用本地账号登录。',
  SSO_IDENTITY_ALREADY_BOUND: '该 Gingiva 账号已绑定其他本地账号。',
  SSO_TARGET_ALREADY_BOUND: '该本地账号已绑定其他 Gingiva 身份。',
  SSO_EMAIL_REQUIRED: '该 Gingiva 账号未绑定邮箱，不能使用单点登录。',
  ACCOUNT_PENDING: '账号待管理员审批，通过后即可使用 Gingiva 账号登录。',
  ACCOUNT_REJECTED: '账号审批未通过，请联系管理员。',
  USER_DISABLED: '账号已被禁用，请联系管理员。',
  INVALID_CREDENTIALS: '用户名或密码错误。',
};

export function ssoErrorMessage(code: string | undefined, fallback?: string): string {
  if (code && ERROR_MESSAGES[code]) return ERROR_MESSAGES[code];
  return fallback || 'Gingiva 登录失败，请改用本地账号登录。';
}

export interface SsoCallbackParams {
  code: string;
  state: string;
  error: string;
}

export function isSsoCallbackPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '').endsWith('/sso/callback');
}

export function parseSsoCallback(search: string): SsoCallbackParams {
  const params = new URLSearchParams(search);
  return {
    code: params.get('code') || '',
    state: params.get('state') || '',
    error: params.get('error') || '',
  };
}

export interface AutoSsoInput {
  isDesktop: boolean;
  hasToken: boolean;
  search: string;
  alreadyTried: boolean;
}

/** Portal entry /app/?sso=auto: start SSO once, never loop. */
export function shouldAutoStartSso(input: AutoSsoInput): boolean {
  if (input.isDesktop || input.hasToken || input.alreadyTried) return false;
  return new URLSearchParams(input.search).get('sso') === 'auto';
}
