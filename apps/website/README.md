# PerioChart 官网（apps/website）

官网单页应用：产品介绍、四种使用方式（网页端/本地桌面/
客户端登录同步/自部署 Docker 与 Windows 服务）、下载入口、
教程视频、插件页、用户协议与隐私政策。Docker 版与一体服务端
都托管在站点根 `/`，工作台在 `/app/`。项目总览见仓库根
[README.md](../../README.md)。

## 1.0 要点

- 下载区提供 Client / Server 双按钮与 Android APK，版本来自
  服务器 `/api/downloads`（统一 bundle 正式版，GitHub Latest、
  非预发布；未改动的包复制上一版）。
- 文案口径：可选指标 KTW/SUP、默认录入指标、合并检查、打印
  v4、二维码/导出 v3 等与根 README 一致；PRA 只写参考分层，
  不写成诊断；插件页公开文案只叫「插件」，不提具体使用
  场景，并带仅受控内网使用的严格警示。
- 页面路由：`/` 首页、`/dsl` 与 `/dsl/en`（PerioDSL 2.0 语法与扩展机制文档页）、
  `/plugin` 插件页、`/faq`、`/terms` 与 `/privacy`（含 `/en` 英文版）。

## 开发与构建

在 pnpm workspace 内（仓库根先 `pnpm install`）：

```bash
pnpm dev:website     # 仓库根脚本：vite 开发服务器 127.0.0.1:3030
pnpm build:website   # vite build 到 apps/website/dist
pnpm --filter @kqstone/perio-chart-website run typecheck
```

## 注意

- 截图与教程视频素材在 `public/`，示例病例须为虚拟病例；
  换图时保持等比完整、不裁切关键信息。
- 宣传片 `public/videos/promo.mp4` 由 `scripts/make-promo.py`
  生成：时长随分镜内容自然决定、不硬凑固定秒数；背景音乐为
  脚本程序合成（无第三方音频素材）；输出 H.264 yuv420p +
  AAC + faststart，保证手机浏览器可播。换截图后重跑脚本即可
  同步更新视频与 poster。
- 指导视频 `public/videos/tutorial-full.mp4` 由
  `scripts/make-tutorial.py` 生成：8 章结构，中文旁白为
  edge-tts 神经语音（zh-CN-XiaoxiaoNeural）合成、无背景音乐
  （2026-12-26 用户定：只留旁白）；时长随旁白自然决定。
  脚本带音轨时长校验，旁白混音失败会直接报错不产出。
  重跑后须把脚本输出的章节起始时间同步到 `src/App.tsx`。
- 下载按钮依赖部署侧 `/api/downloads` 返回的安装包清单，
  本地纯前端开发时下载区可能为空，属正常。
- 改功能文案前先对根 README 与实际行为核对，不把小修包装
  成新功能，不承诺未发布的能力。
