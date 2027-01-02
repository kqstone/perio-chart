import { useState } from 'react';

const APP_URL = '/app/';

export function SiteHeader({
  currentPath = '/',
  en = false,
}: {
  currentPath?: string;
  en?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const normalized = currentPath.replace(/\/+$/, '') || '/';
  const isHome = normalized === '/';
  const isDsl = normalized === '/dsl' || normalized === '/dsl/en';
  const isPlugin = normalized === '/plugin';
  const isDocs = normalized === '/docs' || normalized.startsWith('/docs/');
  const isFaq = normalized === '/faq';

  const links: Array<{ href: string; label: string; active?: boolean }> = [
    { href: isHome ? '#workflow' : '/#workflow', label: en ? 'Features' : '功能' },
    { href: isHome ? '#videos' : '/#videos', label: en ? 'Guide' : '视频指导' },
    { href: isHome ? '#editions' : '/#editions', label: en ? 'Downloads' : '下载' },
    { href: '/dsl', label: 'DSL', active: isDsl },
    { href: '/plugin', label: en ? 'Plugin' : '插件', active: isPlugin },
    { href: '/docs', label: en ? 'Docs' : '开发文档', active: isDocs },
    { href: '/faq', label: 'FAQ', active: isFaq },
  ];

  return (
    <header className="site-header">
      <div className="nav">
        <a className="logo" href="/">
          <img src="/logo.svg" alt="" width={34} height={34} />
          <span>PerioChart 牙周检查表</span>
        </a>

        <nav className="nav-links" aria-label={en ? 'Primary navigation' : '主导航'}>
          {links.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className={item.active ? 'active' : undefined}
              aria-current={item.active ? 'page' : undefined}
            >
              {item.label}
            </a>
          ))}
          <a className="btn" href={APP_URL}>
            {en ? 'Open workbench' : '进入工作台'}
          </a>
        </nav>

        <button
          type="button"
          className="nav-toggle"
          aria-expanded={menuOpen}
          aria-controls="site-mobile-menu"
          aria-label={menuOpen ? (en ? 'Close menu' : '收起菜单') : en ? 'Open menu' : '展开菜单'}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {menuOpen ? (en ? 'Close ✕' : '收起 ✕') : en ? 'Menu ▾' : '菜单 ▾'}
        </button>
      </div>

      {menuOpen && (
        <nav
          id="site-mobile-menu"
          className="nav-mobile-drawer"
          aria-label={en ? 'Mobile navigation' : '移动端导航'}
        >
          {links.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className={item.active ? 'active' : undefined}
              onClick={() => setMenuOpen(false)}
            >
              {item.label}
            </a>
          ))}
          <a className="btn nav-mobile-cta" href={APP_URL} onClick={() => setMenuOpen(false)}>
            {en ? 'Open workbench' : '进入工作台'}
          </a>
        </nav>
      )}
    </header>
  );
}
