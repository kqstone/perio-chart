import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { PlaygroundApp } from './PlaygroundApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN}>
      <AntdApp>
        <PlaygroundApp />
      </AntdApp>
    </ConfigProvider>
  </StrictMode>,
);
