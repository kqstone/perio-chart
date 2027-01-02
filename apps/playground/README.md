# PerioChart 组件调试页（apps/playground）

npm 包 [packages/perio-chart](../../packages/perio-chart/README.md)
的本地调试页：以宿主应用的方式挂载 `PerioChartWorkspace`、
识别对照与纸质表模板管理等组件，用模拟数据验证组件行为，
不连后端、不存真实数据。项目总览见仓库根
[README.md](../../README.md)。

## 现行要点（2.0）

- 可验证八项指标（PD 0–19、GM -19–19、BOP、PI、MOB 0–3、FURC 0–4、
  KTW 0–15、SUP）的录入、游标与显现（默认六项、有数据自动显现、
  `DEFAULT_PERIO_ITEMS` / `autoRevealDataItems`、空不等于 0 与未检查态
  语义）、`@kqstone/perio-chart/dsl`（PerioDSL 2.0 核心引擎与扩展接口）、
  二维码 `PC1:` v4 编解码（兼容 v1–v4）、中英双语 `locale` /
  `messages` 覆盖等包级行为。
- 模板管理组件（`PerioTemplatesPage` / `PerioTemplateEditor`）
  在此用模拟布局调试坐标微调。

## 开发与构建

在 pnpm workspace 内（仓库根先 `pnpm install`）。调试页经
vite alias 直连包源码 `packages/perio-chart/src/index.ts`，
改包源码即时生效，不需要先构建包产物：

```bash
pnpm dev:playground   # 仓库根脚本：vite 开发服务器 127.0.0.1:3020
pnpm build:playground # vite build 到 apps/playground/dist
pnpm --filter @kqstone/perio-chart-playground run typecheck
```

## 注意

- 这里只有模拟数据，不要录入真实患者信息，也不要把调试页
  当生产入口部署。
- 组件问题先在此复现，再回包里修；工作台层功能（患者管理、
  PRA、趋势、合并、打印）在 [apps/web](../web/README.md)，
  不在本页范围。
