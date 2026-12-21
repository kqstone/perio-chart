/* eslint-disable react-refresh/only-export-components */
// Desktop build stub: vite aliases @kqstone/account-ui-react here when
// VITE_DESKTOP=1 so the package never enters the Electron bundle.
// Desktop uses the local multi-user gate and never renders these.
import React from 'react';

const Null = () => null;

export const AccountKitProvider = ({ children }: { children: React.ReactNode }) => <>{children}</>;
export const LoginForm = Null;
export const RegisterForm = Null;
export const ResetPasswordForm = Null;
export const BindExistingAccountForm = Null;
export const ProfileFields = Null;

// accountClient.ts creates the client at module top level, and AuthGate
// imports it statically even on desktop. Creating the stub client must
// therefore be harmless; only actually calling a web-auth method (which
// the desktop local gate never does) may fail.
const unavailable = (): never => {
  throw new Error('桌面端不使用该模块');
};

export function createAccountClient() {
  return {
    register: unavailable,
    roles: unavailable,
    sendCode: unavailable,
    ssoBindExisting: unavailable,
  };
}
