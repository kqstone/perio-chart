# PerioChart 工作台前端（apps/web）

患者工作台单页应用：患者管理、检查表录入、统计与 PRA 参考
分层、历次趋势、合并检查、打印、二维码与导入导出。Docker 版
由 nginx 托管在 `/app/` 并反代 `/api/`；桌面版复用同一构建
产物；Windows 一体服务端由 FastAPI 同源托管。检查表组件本体
在 [packages/perio-chart](../../packages/perio-chart/README.md)，
后端在 [apps/api](../api/README.md)。项目总览见仓库根
[README.md](../../README.md)。

## 1.0 要点

- 可选指标 KTW（角化组织宽度，种植体称 KMW，颊侧每牙一值
  0–15mm，未录≠0，牙位图粉色虚线膜龈联合）与 SUP（溢脓，
  六位点，未检查≠已查阴性，黄菱形/双阳红圆叠黄标）。默认
  录入指标仍原六项：设置页八项 checkbox 建表套用，单表
  右上角「录入指标」逐表改，有数据的表自动显现。
- 新建检查表选「新建」仅带入最近一次牙齿类型、指标空白；
  「复制」整表不变。
- 当次统计含 BOP%/PCR、PD≥4/5/6 位点、缺失牙、简化 PSR
  六分区（无总分/风险等级），有数据时加 KTW/SUP 统计；
  PRA 为参考分层，不是诊断。趋势含 KTW/SUP 等指标。
- 合并检查落库（`merged_views` 存定义、读时派生，冲突默认
  最严重可改），打印与趋势只算合并项；合并视图可导出
  二维码快照，不支持扫码导入。
- 打印布局 v4：A4 一页纯白，检查表等比放大填满，PRA 蛛网
  左、六指标右居中，缺失牙与 PSR（3×2）右侧上下；空患者
  字段打印「未知」，推导行 CAL 只在打印显示。
- 二维码编码一律 v3、解码兼容 v1/v2；患者导出一律 v3、
  导入兼容 v1/v2，支持多文件与 `periochart.flat.v3`，同患者
  多次检查聚类、PD=0 按未录入、撞病历号弹窗覆盖或改号。
- 管理员只能进 `/admin/`、不能登录工作台；桌面同步、备份
  恢复等服务器侧行为见 [apps/api/README.md](../api/README.md)。

## 开发与构建

在 pnpm workspace 内（仓库根先 `pnpm install`）：

```bash
pnpm dev:web     # 仓库根脚本：vite 开发服务器 127.0.0.1:5174，/api 代理到 localhost:8000
pnpm build:web   # vite build 到 apps/web/dist（桌面打包与一体服务端都用这份产物）
pnpm --filter @kqstone/perio-chart-web run typecheck
```

本地联调需后端在 8000 端口运行（仓库根 `pnpm dev:api`，
见 [apps/api/README.md](../api/README.md)）。

## 注意

- 工作台不直连数据库，所有数据经 `/api`；同一构建产物在
  Docker（nginx 反代）、一体服务端（FastAPI 同源）、桌面
  （本机 SQLite 桥）三种宿主下运行，改接口调用时三处都要想。
- 录入语义不要改口径：未录≠0（PD/GM/MOB/FURC/KTW）、
  SUP 未检查≠已查阴性、PSR 不做总分、PRA 不写成诊断。
- 打印页是独立布局（v4），改检查表行高/指标行时要验 A4
  一页不溢出、纯白底。
