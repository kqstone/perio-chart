import { App as AntdApp, ConfigProvider } from 'antd';
import '@kqstone/perio-chart/css';
import './mobile.css';
import { StandardMobileWorkspace } from './StandardMobileWorkspace';
import { VoiceMobileWorkspace } from './VoiceMobileWorkspace';

const IS_VOICE_APP = import.meta.env.VITE_VOICE_APP === '1';

export default function App() {
  return (
    <ConfigProvider>
      <AntdApp>
        {IS_VOICE_APP ? <VoiceMobileWorkspace /> : <StandardMobileWorkspace />}
      </AntdApp>
    </ConfigProvider>
  );
}
