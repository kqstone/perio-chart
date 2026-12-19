import React from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import AuthGate from './components/AuthGate';
import './workbench.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#0d9488', borderRadius: 8 } }}>
      <AntdApp>
        <AuthGate>{(headerExtra) => <App headerExtra={headerExtra} />}</AuthGate>
      </AntdApp>
    </ConfigProvider>
  </React.StrictMode>
);
