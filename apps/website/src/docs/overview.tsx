import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

const DOC_CARDS: Array<{ href: string; icon: string; title: string; desc: string; tag: string }> = [
  {
    href: '/docs/npm',
    icon: '📦',
    title: 'npm 组件包与档案包',
    desc: '@kqstone/perio-chart@2.1.0：React 组件、i18n、破坏性变更与 .perio 档案包子路径。',
    tag: 'SDK',
  },
  {
    href: '/docs/dsl',
    icon: '⌨️',
    title: 'PerioDSL 2.0 核心',
    desc: '字段规格、语义红线、严格校验、Flat/Compact 往返序列化与结构化诊断 API。',
    tag: 'DSL',
  },
  {
    href: '/docs/extensions',
    icon: '🧩',
    title: 'DSL 扩展、签名与官方示例',
    desc: '扩展接口 v1、.pdslx 封包、wasm-v1/declarative-v1 运行时、Ed25519 签名目录及官方示例扩展。',
    tag: '扩展',
  },
  {
    href: '/docs/plugin',
    icon: '🔌',
    title: '浏览器插件开发',
    desc: 'Manifest V2 最小权限配置、periochart://open 协议、页面适配与安全红线。',
    tag: '内网',
  },
  {
    href: '/docs/sync',
    icon: '🔄',
    title: '桌面同步与后端契约',
    desc: 'OAuth 2.1 + PKCE、增量拉取/推送、冲突策略、changelog 保留期与关键配置。',
    tag: 'API',
  },
  {
    href: '/docs/deploy',
    icon: '🚀',
    title: '部署与多端开发构建',
    desc: 'Docker Compose 三服务、Windows 一体服务端、桌面端、安卓端与调试页构建说明。',
    tag: '运维',
  },
];

export function OverviewDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">DEVELOPER DOCUMENTATION</div>
      <h1>PerioChart 开发文档中心</h1>
      <p className="docs-lead">
        综合 PerioChart 仓库内分散的开发文档：涵盖 <code>@kqstone/perio-chart</code> npm 组件包、
        <code>.perio</code> 档案包、PerioDSL 2.0 核心与签名扩展、浏览器插件、桌面同步协议及多端部署构建。
      </p>

      <div className="plugin-note docs-callout">
        <h3>定位与边界声明</h3>
        <p>
          PerioChart 是牙周检查数据的记录与统计工具，<b>不是医疗器械</b>，不提供诊断或治疗服务。
          文档中的示例与虚拟病例（<code>DEMO-001</code>）均为脱敏占位数据；可选 DSL 扩展仅供教学、演示、模拟与测试使用。
        </p>
      </div>

      <h2 id="quick-links">文档导航</h2>
      <div className="docs-card-grid">
        {DOC_CARDS.map((c) => (
          <a key={c.href} href={c.href} className="docs-nav-card">
            <div className="docs-nav-card-top">
              <span className="docs-nav-icon" aria-hidden="true">
                {c.icon}
              </span>
              <span className="demo-pill">{c.tag}</span>
            </div>
            <h3>{c.title}</h3>
            <p>{c.desc}</p>
          </a>
        ))}
      </div>

      <h2 id="monorepo">仓库结构（Monorepo）</h2>
      <DocsTable
        caption="Monorepo 子包与应用目录说明"
        headers={['目录 / 包', '职责说明', '备注']}
        rows={[
          [
            <code>packages/perio-chart</code>,
            'npm 包本体：React 检查表组件、/dsl 核心、/package 档案编解码与样式',
            'v2.1.0 · MIT · 零网络请求',
          ],
          [
            <code>packages/dsl-ext-runtime</code>,
            'DSL 扩展运行时：.pdslx 验签、Ed25519、WASM 沙箱、声明式引擎、签名目录与同意文案',
            '内部共享包（Web / Mobile / CLI）',
          ],
          [
            <code>extensions/*</code>,
            '官方可选签名 .pdslx 扩展源码（含独立 docs/、manifest.template.json、WASM 构建脚本）',
            '独立 Release 发布，不进入核心',
          ],
          [
            <code>apps/web</code>,
            '患者工作台前端（React + Antd），Docker 版托管于 /app/，桌面端与 Windows 一体服务端复用',
            '开发端口 5174',
          ],
          [
            <code>apps/api</code>,
            'FastAPI + account-kit 后端：业务 API、/admin/ 管理台、桌面同步、扩展目录与备份恢复',
            'PostgreSQL / SQLite 双形态',
          ],
          [
            <code>apps/website</code>,
            '官网 SPA（托管于 /），含 /dsl、/plugin、/docs、/faq、/terms、/privacy',
            '开发端口 3030',
          ],
          [
            <code>apps/desktop</code>,
            'Electron 桌面客户端：本地 SQLite 存储、pdfjs 打印预览、USB 扫码枪与可选登录同步',
            '独立 npm 安装，不在 pnpm workspace',
          ],
          [
            <code>apps/mobile</code>,
            'Capacitor 安卓应用：离线中文转写（SenseVoice）+ 自配 LLM 转 PerioDSL 2.0、二维码交换',
            '开发端口 5175',
          ],
          [
            <code>apps/windows-server</code>,
            'Windows 前后端一体服务端（PyInstaller + SQLite + WinSW 系统服务，免 Docker）',
            '附首次向导 /setup',
          ],
          [
            <code>apps/browser-extension</code>,
            '受控内网浏览器插件（Manifest V2），经 periochart:// 唤起本机桌面版',
            '仅限内网使用',
          ],
          [
            <code>apps/playground</code>,
            '组件本地调试页，alias 直连 packages/perio-chart/src',
            '开发端口 3020',
          ],
        ]}
      />

      <h2 id="local-dev">本地开发常用命令</h2>
      <p>
        仓库锁定 <code>pnpm@10.34.10</code>，安装依赖后可按需启动各模块：
      </p>
      <CodeBlock
        label="bash"
        code={`pnpm install
pnpm dev:web         # 患者工作台前端 (http://127.0.0.1:5174)
pnpm dev:api         # FastAPI 后端 (需本地 PostgreSQL，见 /docs/deploy)
pnpm dev:website     # 官网与开发文档 (http://127.0.0.1:3030)
pnpm dev:playground  # 组件调试页 (http://127.0.0.1:3020)

pnpm typecheck
pnpm lint
pnpm test
pnpm build           # 构建 @kqstone/perio-chart 到 packages/perio-chart/dist/
pnpm build:web       # 构建工作台前端到 apps/web/dist/
pnpm build:website   # 构建官网到 apps/website/dist/`}
      />

      <h2 id="core-semantics">跨端统一数据语义</h2>
      <ul>
        <li>
          <b>空不等于 0</b>：未录入 / 未检查状态统一使用 <code>null</code>，与实测 <code>0</code> 或已查阴性严格区分。
        </li>
        <li>
          <b>显示缩写与存储字段映射</b>（字段名保持不变）：<code>GM</code> → <code>recession_buccal/lingual</code>，
          <code>PI</code> → <code>plaque</code>，<code>MOB</code> → <code>mobility</code>，
          <code>FURC</code> → <code>furcation_buccal/lingual</code>，<code>KTW</code>（种植体显示 <code>KMW</code>）→{' '}
          <code>keratinized_tissue_width</code>，<code>SUP</code> → <code>suppuration_buccal/lingual</code>。
        </li>
        <li>
          <b>数值合法边界（2.0.0）</b>：<code>PD 0..19</code> mm、<code>GM -19..19</code> mm、<code>MOB 0..3</code>、
          <code>FURC 0..4</code>、<code>KTW 0..15</code> mm。
        </li>
        <li>
          <b>角色互斥与隐私边界</b>：管理员账号仅能进入 <code>/admin/</code>、不可登录医生工作台；
          npm 组件本身不联网、不含账号体系，也绝不读取 <code>localStorage</code>。
        </li>
      </ul>

      <h2 id="external-refs">在线入口与源码链接</h2>
      <ul>
        <li>
          在线演示站：{' '}
          <a href="https://periochart.gingiva.top:18443" target="_blank" rel="noreferrer">
            https://periochart.gingiva.top:18443
          </a>
        </li>
        <li>
          独立页面入口：<a href="/dsl">PerioDSL 2.0（中文）</a> · <a href="/dsl/en">PerioDSL 2.0 (EN)</a> ·{' '}
          <a href="/plugin">浏览器插件下载与说明</a> · <a href="/faq">常见问题</a>
        </li>
        <li>
          源码仓库：{' '}
          <a href="https://github.com/kqstone/perio-chart" target="_blank" rel="noreferrer">
            github.com/kqstone/perio-chart
          </a>{' '}
          ·{' '}
          <a href="https://www.npmjs.com/package/@kqstone/perio-chart" target="_blank" rel="noreferrer">
            npm: @kqstone/perio-chart
          </a>
        </li>
      </ul>
    </article>
  );
}
