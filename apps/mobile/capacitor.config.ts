import type { CapacitorConfig } from '@capacitor/cli';

const voiceApp = process.env.VITE_VOICE_APP === '1';
const config: CapacitorConfig = {
  appId: voiceApp ? 'com.kqstone.periochart.voice' : 'com.kqstone.periochart',
  appName: voiceApp ? 'periochart语音录入' : 'periochart辅助录入工具',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;

