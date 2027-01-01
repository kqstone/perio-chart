import type { ComponentType } from 'react';
import { SiteHeader } from './components/SiteHeader';
import { SiteFooter } from './components/SiteFooter';
import { OverviewDoc } from './docs/overview';
import { NpmDoc } from './docs/npm';
import { DslDoc } from './docs/dsl';
import { ExtensionsDoc } from './docs/extensions';
import { PluginDoc } from './docs/plugin';
import { SyncDoc } from './docs/sync';
import { DeployDoc } from './docs/deploy';

interface DocRoute {
  path: string;
  slug: string;
  label: string;
  shortDesc: string;
  component: ComponentType;
}

const DOC_ROUTES: readonly DocRoute[] = [
  { path: '/docs', slug: '', label: '文档总览', shortDesc: '架构、命令与入口', component: OverviewDoc },
  { path: '/docs/npm', slug: 'npm', label: 'npm 包与档案包', shortDesc: '@kqstone/perio-chart & /package', component: NpmDoc },
  { path: '/docs/dsl', slug: 'dsl', label: 'PerioDSL 2.0 核心', shortDesc: '字段、API 与诊断', component: DslDoc },
  { path: '/docs/extensions', slug: 'extensions', label: 'DSL 扩展与签名', shortDesc: '.pdslx、Ed25519 与示例', component: ExtensionsDoc },
  { path: '/docs/plugin', slug: 'plugin', label: '浏览器插件', shortDesc: 'Manifest V2 与协议', component: PluginDoc },
  { path: '/docs/sync', slug: 'sync', label: '桌面同步与契约', shortDesc: 'OAuth/PKCE 与增量同步', component: SyncDoc },
  { path: '/docs/deploy', slug: 'deploy', label: '部署与多端构建', shortDesc: 'Docker / 桌面 / 安卓', component: DeployDoc },
];

export function DocsPage({ pathname = '/docs' }: { pathname?: string }) {
  const normalized = pathname.replace(/\/+$/, '') || '/docs';
  const slug = normalized.startsWith('/docs/') ? normalized.slice('/docs/'.length) : '';
  const activeIdx = Math.max(
    0,
    DOC_ROUTES.findIndex((r) => r.slug === slug),
  );
  const current = DOC_ROUTES[activeIdx];
  const prev = activeIdx > 0 ? DOC_ROUTES[activeIdx - 1] : null;
  const next = activeIdx < DOC_ROUTES.length - 1 ? DOC_ROUTES[activeIdx + 1] : null;
  const ActiveDoc = current.component;

  return (
    <>
      <SiteHeader currentPath={current.path} />

      <main className="docs-shell">
        <aside className="docs-sidebar" aria-label="开发文档目录">
          <div className="docs-sidebar-title">开发文档</div>
          <nav className="docs-nav">
            {DOC_ROUTES.map((item) => {
              const isActive = item.path === current.path;
              return (
                <a
                  key={item.path}
                  href={item.path}
                  className={`docs-nav-link${isActive ? ' active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <span className="docs-nav-label">{item.label}</span>
                  <span className="docs-nav-sub">{item.shortDesc}</span>
                </a>
              );
            })}
          </nav>
          <div className="docs-sidebar-foot">
            <a href="/dsl">DSL 双语速查 →</a>
            <a href="/plugin">插件下载页 →</a>
            <a href="https://periochart.gingiva.top:18443" target="_blank" rel="noreferrer">
              在线 Demo ↗
            </a>
          </div>
        </aside>

        <div className="docs-main">
          <nav className="docs-mobile-tabs" aria-label="切换文档章节">
            {DOC_ROUTES.map((item) => {
              const isActive = item.path === current.path;
              return (
                <a
                  key={item.path}
                  href={item.path}
                  className={`docs-mobile-tab${isActive ? ' active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                >
                  {item.label}
                </a>
              );
            })}
          </nav>

          <ActiveDoc />

          <nav className="docs-pager" aria-label="上一章 / 下一章">
            {prev ? (
              <a href={prev.path} className="docs-pager-link">
                <span>← 上一章</span>
                <b>{prev.label}</b>
              </a>
            ) : (
              <div />
            )}
            {next ? (
              <a href={next.path} className="docs-pager-link docs-pager-next">
                <span>下一章 →</span>
                <b>{next.label}</b>
              </a>
            ) : (
              <div />
            )}
          </nav>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
