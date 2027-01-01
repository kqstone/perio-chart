# PerioChart 桌面版（Windows 客户端）

Electron 桌面端：复用 [apps/web](../web/README.md) 工作台构建产物，
数据存本机 SQLite，不注册也能用；也可登录自部署服务器
（Docker 版或 [Windows 一体服务端](../windows-server/README.md)）
双向增量同步。项目总览见仓库根 [README.md](../../README.md)。

## 现行要点（2.0）

- 八项指标与未检查态语义：PD（0–19 mm）、GM（-19–19 mm）、BOP、
  PI、MOB（0–3）、FURC（0–4）及可选 KTW（角化组织宽度，种植体显示
  标签为 KMW，0–15 mm）与 SUP（溢脓）；默认录入指标仍原六项，设置
  页八项勾选建表套用、单表右上角「录入指标」逐表改，有数据的表自动
  显现。空不等于 0（统一 `null`），BOP/SUP 为单侧未检查态、PI 为位点
  未检查态。
- 检查表游标、PerioDSL 2.0 与扩展目录：内置 `@kqstone/perio-chart/dsl`
  （`preset normal` 默认 `PD 2,1,2`、`GM -2,-1,-2`，禁用旧别名）；
  桌面端可自行开启签名 `.pdslx` 扩展（含加强提示与知情同意），扩展
  目录自动加载可安装/更新列表（NAS 镜像优先，回退 GitHub），支持
  启用/停用/卸载并保留同意审计，同时保留离线与 URL 下载。
- 新建检查表选「新建」仅带入最近一次牙齿类型、指标空白；
  「复制」整表不变。合并检查落库，打印与指标变化双栏趋势只算合并项。
- 打印布局 v4（A4 一页纯白、检查表填满、PRA 蛛网左六指标右、
  缺失牙与 PSR 3×2 右侧上下）；桌面打印为 pdfjs 自绘预览
  单弹窗，打印机/份数/页码/彩色黑白/双面/纸张同弹窗控制，
  PDF 不落盘，审计回调按实际打印精准记录。
- 二维码编码现行输出 `PC1:` v4、解码兼容 v1–v4，支持 USB 扫码枪
  （键盘模式）读入；导出默认 `.perio` 档案包（隐私键默认口令加密、JSON 导出已下线）；导入兼容 `.perio` 与患者 JSON v1–v4（含多文件与
  `periochart.flat.v3`、撞病历号弹窗覆盖或改号）。
- 登录服务器同步：患者与检查表双向增量同步，合并视图作为独立
  实体同步，支持 SSO 登录（保留本地登录）；管理员账号只能进服务器
  `/admin/`、不能登录工作台，桌面同步请用普通账号。注册
  `periochart://` 协议，供[插件](../browser-extension/README.md)唤起
  并带入患者；未登录时先暂存，登录后继续打开。
- 随统一 bundle 正式版发布（GitHub Latest，非预发布），
  安装包 `perio-chart-client-*-setup.exe`，无代码签名，
  首次运行可能弹 SmartScreen。

## 开发与构建

桌面端独立 npm 安装，不在 pnpm workspace 里；界面来自 web
构建产物，打包前先在仓库根构建 web：

```bash
pnpm install
pnpm build:web          # 产出 apps/web/dist，打包时作为资源带入
cd apps/desktop
npm ci                  # 独立安装 electron / electron-builder
npm start               # electron . 本地运行
npm run build           # electron-builder --win，产出 NSIS 安装包到 release/
```

Node 层测试（SQLite 存储、同步、协议、打印选项等，不需要
Electron GUI），在仓库根运行：

```bash
node --test "apps/desktop/tests/*.test.mjs"
```

## 注意

- 本地数据在 Electron userData 目录的 SQLite 文件里；升级
  安装包不动数据。旧版本数据目录的自动检测导入在启动时处理，
  迁移前不要手动改库文件。
- 同步的服务器地址在桌面端设置里填，自部署请改成自己的
  服务器地址；服务器侧须开启 `SYNC_ENABLED`（Docker 版
  默认关、一体服务端默认开）。
- 打印走自绘预览而非系统打印对话框，打印机列表/双面等能力
  以弹窗内选项为准；PDF 只在内存生成，不落盘。
