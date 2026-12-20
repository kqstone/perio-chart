// account-kit React client (web only; desktop build aliases the package to
// a stub and never renders these forms). Token storage stays in http.ts
// under the existing perio_access_token key, so live sessions survive.
import { createAccountClient } from '@kqstone/account-ui-react';
import { getToken } from './http';

export { getToken as getAuthToken, setToken as setAuthToken } from './http';

export const accountClient = createAccountClient('/api/v1/auth', {
  getToken,
  getLocale: () => 'zh-CN',
});
