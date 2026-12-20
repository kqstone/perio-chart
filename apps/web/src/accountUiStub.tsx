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

export function createAccountClient(): never {
  throw new Error('桌面端不使用该模块');
}
