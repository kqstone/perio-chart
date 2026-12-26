import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    dsl: 'src/dsl/index.ts',
    'dsl-random': 'src/dsl/extensions/random.ts',
  },
  format: ['esm'],
  target: 'es2022',
  platform: 'browser',
  tsconfig: 'tsconfig.build.json',
  dts: true,
  clean: true,
  treeshake: true,
  splitting: true,
  external: ['react', 'react-dom', 'react/jsx-runtime', 'antd', '@ant-design/icons'],
});
