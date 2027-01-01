# PerioChart 安卓版

Capacitor 安卓应用：手机上录入牙周检查表，数据存手机本地，
支持离线语音口述填表。项目总览见仓库根
[README.md](../../README.md)。

## 现行要点（2.0）

- 语音录入（main 已发布能力）：无实时预览，松手后一次转写——离线中文
  识别（SenseVoice，模型在应用内下载）→ LLM 转成 **PerioDSL 2.0**
  填表指令 → 填表；支持有限携带的多轮对话修正。
- 填表 DSL 2.0：支持 `preset normal`（`PD 2,1,2`、`GM -2,-1,-2`，
  不含 KTW）、全 8 项指标（PD/GM/BOP/PI/MOB/FURC/KTW/SUP，空不等于 0、
  未检查态语义）与相对增减，禁用旧别名。默认录入指标仍原六项，有
  KTW/SUP 数据时自动显现。
- DSL 扩展机制：移动端可自行开启签名 `.pdslx` 扩展（含加强提示与
  知情同意），扩展目录自动加载可安装/更新列表（NAS 镜像优先，回退
  GitHub），支持启用/停用/卸载并保留同意审计，同时保留离线与 URL 下载。
- 二维码编码现行输出 `PC1:` v4、解码兼容 v1–v4，可扫码带入桌面/网页版
  生成的检查表，也可生成二维码回传。
- 随统一 bundle 正式版发布（GitHub Latest，非预发布），
  安装包 `perio-chart-mobile-*.apk`，直接安装。

## 开发与构建

在 pnpm workspace 内（仓库根先 `pnpm install`）：

```bash
pnpm --filter @kqstone/perio-chart-mobile run dev        # vite 开发服务器（127.0.0.1:5175）
pnpm --filter @kqstone/perio-chart-mobile run build      # vite build 到 dist/
pnpm --filter @kqstone/perio-chart-mobile run cap:sync   # 构建并 cap sync android
pnpm --filter @kqstone/perio-chart-mobile run typecheck
```

APK 用 Android 工程构建（需 Android SDK / JDK，CI 同此路径）：

```bash
cd apps/mobile/android
./gradlew assembleRelease
```

## 注意

- 语音转文字在本机离线完成；把转写文字转成填表指令需要自己
  在应用设置里配置 OpenAI 兼容的 LLM 接口地址与 API Key，
  口述文字会发到该接口。不配 LLM 时只能手录和文字输入。
- 离线识别模型需在应用内下载后才能用语音；无模型/无 LLM 时
  其余录入功能不受影响。
- 数据只存手机本地，不自动同步到服务器；与桌面/网页版交换
  靠二维码或单表 `.perio` 文件（纯临床 DSL、无隐私）交换，患者档案包导入兼容 `.perio` 与 JSON v1–v4。
