# PerioChart 安卓版

Capacitor 安卓应用：手机上录入牙周检查表，数据存手机本地，
支持离线语音口述填表。项目总览见仓库根
[README.md](../../README.md)。

## 1.0 要点

- 原版录入优化：无实时预览，松手后一次转写——离线中文识别
  （SenseVoice，模型在应用内下载）→ 同音纠错 → LLM 转成填表
  指令 → 填表；支持有限携带的多轮对话修正。
- 填表 DSL 含可选指标 KTW（角化组织宽度，种植体称 KMW）与
  SUP（溢脓），并支持相对增减（如在已有值上加减）。默认录入
  指标仍原六项，有 KTW/SUP 数据时自动显现。
- 二维码编码一律 v3、解码兼容 v1/v2，可扫码带入桌面/网页版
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
  靠二维码或患者导出文件（导出一律 v3、导入兼容 v1/v2）。
