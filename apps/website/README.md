# PerioChart 官网（apps/website）

官网单页应用：产品介绍、四种使用方式（网页端/本地桌面/
客户端登录同步/自部署 Docker 与 Windows 服务）、下载入口、
教程视频、插件页、用户协议与隐私政策。Docker 版与一体服务端
都托管在站点根 `/`，工作台在 `/app/`。项目总览见仓库根
[README.md](../../README.md)。

## 现行要点（方案 B 改版）

- 首页采用方案 B 布局（居中标题 + 全宽真实检查表 + 四步工作流闭环 + 下载区与版本对比），所有示例病例与跨图数据源自同一份脱敏虚拟病例。
- 下载区提供 Client / Server 双按钮与 Android APK，版本来自
  服务器 `/api/downloads`（统一 bundle 正式版，GitHub Latest、
  非预发布；未改动的包复制上一版）。
- 文案口径：npm `@kqstone/perio-chart@2.0.0`（含 `/dsl` 子路径）、
  八项指标（PD/GM/BOP/PI/MOB/FURC/KTW/SUP，空不等于 0、未检查态语义）、
  默认录入指标、游标与录入顺序自定义、指标变化双栏、合并检查落库、
  A4 打印 v4、二维码交换与 PerioDSL 2.0（`preset normal` 为 PD 2,1,2、
  GM -2,-1,-2）等与根 README 一致；PRA 只写参考分层，不写成诊断；
  插件页公开文案只叫「插件」，不涉及具体场景，并带仅受控内网使用的严格警示。
- 页面路由：`/` 首页、`/docs` 开发文档中心（`/docs/npm`、`/docs/dsl`、`/docs/extensions`、`/docs/plugin`、`/docs/sync`、`/docs/deploy`）、`/dsl` 与 `/dsl/en`（PerioDSL 2.0 语法与扩展机制文档页）、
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
- 宣传片 `public/videos/promo.mp4`（48 秒，含 WebVTT 字幕
  `public/videos/promo.zh.vtt`）由 `scripts/rebuild-videos.py` 与
  `scripts/compose_bgm.py` 合成：动态毛玻璃青色光环镜头与真实组件录屏
  （含实时 `CursorOutlineOverlay` 游标跟随高亮、PerioDSL 2.0 落表与
  双栏趋势单牙点击）混剪，背景音乐为程序合成的 120 BPM 轻快明亮配乐
  （旁白期间自动 ducking 压低，无第三方音频素材）；输出 H.264 High
  yuv420p + AAC + faststart，保证手机浏览器可播。脚本预留 `--flow-dir`
  参数，可将外部 Google Flow 片段一键替换进 S1/S5/S6。
- 指导视频 `public/videos/tutorial-full.mp4`（10 章结构，4 分 24 秒 /
  264.3 秒，含 `public/videos/tutorial-full.zh.vtt` 中文字幕）由
  `scripts/rebuild-videos.py` 合成：中文旁白为 edge-tts 神经语音
  （zh-CN-XiaoxiaoNeural）合成、无背景音乐（只留纯中文旁白）。
  重跑后须把脚本输出的章节起始时间同步到 `src/App.tsx`。
- 下载按钮依赖部署侧 `/api/downloads` 返回的安装包清单，
  本地纯前端开发时下载区可能为空，属正常。
- 改功能文案前先对根 README 与实际行为核对，不把小修包装
  成新功能，不承诺未发布的能力。
