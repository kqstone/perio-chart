import { describe, expect, it } from 'vitest';
import { createAccountClient } from '../src/accountUiStub';

// Regression: build.26/27 desktop started blank because the stub's
// createAccountClient threw at module top level (accountClient.ts runs it
// on import, AuthGate imports it statically). Creating must not throw.
describe('desktop account-ui stub', () => {
  it('creates a client without throwing', () => {
    expect(() => createAccountClient()).not.toThrow();
  });

  it('only fails if a web-auth method is actually called', () => {
    const client = createAccountClient();
    expect(() => client.register()).toThrow('桌面端不使用该模块');
  });
});
