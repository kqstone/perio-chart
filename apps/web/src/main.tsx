import './polyfills';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { AccountKitProvider } from '@kqstone/account-ui-react';
import App from './App';
import AuthGate from './components/AuthGate';
import { isDesktopApp } from './api';
import './workbench.css';

const tree = (
  <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#0d9488', borderRadius: 8 } }}>
    <AntdApp>
      <AuthGate>
        {(headerExtra, preferences, registerSyncCallbacks, onPreferencesChange, voiceContext) => (
          <App
            headerExtra={headerExtra}
            preferences={preferences}
            onPreferencesChange={onPreferencesChange}
            onRegisterSyncCallbacks={registerSyncCallbacks}
            voiceContext={voiceContext}
          />
        )}
      </AuthGate>
    </AntdApp>
  </ConfigProvider>
);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isDesktopApp ? tree : <AccountKitProvider locale="zh-CN">{tree}</AccountKitProvider>}
  </React.StrictMode>
);
