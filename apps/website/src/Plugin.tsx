import { useEffect, useState } from 'react';

interface DownloadItem {
  kind: string;
  filename: string;
  version: string | null;
  size: number;
  url: string;
}

function usePluginDownloads() {
  const [items, setItems] = useState<Record<string, DownloadItem>>({});
  useEffect(() => {
    fetch('/api/downloads')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.items) return;
        const byKind: Record<string, DownloadItem> = {};
        for (const item of data.items as DownloadItem[]) byKind[item.kind] = item;
        setItems(byKind);
      })
      .catch(() => undefined);
  }, []);
  return items;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function PluginPage() {
  const downloads = usePluginDownloads();
  const plugin = downloads.extension;
  const desktop = downloads.desktop;
  return (
    <>
      <header>
        <div className="nav">
          <a className="logo" href="/" style={{ color: 'inherit', textDecoration: 'none' }}>
            <img src="/logo.svg" alt="" />
            PerioChart 牙周检查表
          </a>
          <div className="sp" />
          <a href="/#features">功能特点</a>
          <a href="/#videos">使用指导</a>
          <a href="/#editions">下载使用</a>
          <a href="/plugin">插件</a>
          <a href="/faq">FAQ</a>
          <a className="btn" href="/app/">
            进入工作台
          </a>
        </div>
      </header>
      <main>
        <section id="plugin">
          <div className="kicker">BROWSER EXTENSION</div>
          <h2>浏览器插件</h2>
          <p className="lead">
            在患者卡片上加一个 PerioChart 图标，点击直达本机桌面版对应患者。
          </p>
          <div className="show">
            <div>
              <h3>点图标，打开牙周表</h3>
              <ul>
                <li>已有患者：按卡号直接打开</li>
                <li>新患者：自动预填姓名、卡号、电话、性别、身份证</li>
                <li>桌面版未登录时暂存，登录后继续</li>
              </ul>
              <div className="plugin-dl">
                {plugin ? (
                  <a className="primary plugin-btn" href={plugin.url}>
                    下载插件包（{formatSize(plugin.size)}）→
                  </a>
                ) : (
                  <span className="dl-none">插件包暂未上传</span>
                )}
                {desktop && (
                  <a className="ghost plugin-btn" href={desktop.url}>
                    下载桌面版{desktop.version ? ` v${desktop.version}` : ''}（
                    {formatSize(desktop.size)}）
                  </a>
                )}
              </div>
            </div>
            <div className="frame plugin-shot">
              <img src="/plugin.png" alt="患者卡片上的 PerioChart 图标（示意）" />
              <p>患者卡片右上角图标（示意数据）</p>
            </div>
          </div>
          <div className="grid plugin-grid">
            <div className="card">
              <i>1</i>
              <h3>装桌面版</h3>
              <p>Windows 安装 Perio Chart 桌面版并登录一次。</p>
            </div>
            <div className="card">
              <i>2</i>
              <h3>加载插件</h3>
              <p>
                插件包解压后，在浏览器扩展页打开「开发者模式」，
                选择「加载已解压的扩展程序」并选插件文件夹。360 / Chrome / Edge 均可。
              </p>
            </div>
            <div className="card">
              <i>3</i>
              <h3>刷新页面</h3>
              <p>刷新患者列表页面，卡片上出现图标即可使用；首次点击确认打开桌面版。</p>
            </div>
          </div>
          <div className="plugin-note">
            <h3>隐私</h3>
            <p>
              插件只在配置的页面运行，信息只经本机传给同一台电脑上的桌面版，
              <b>不上传任何服务器</b>。
            </p>
          </div>
        </section>
      </main>
      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/plugin">插件</a>
          <a href="/faq">FAQ</a>
          <a href="/terms">用户协议</a>
          <a href="/privacy">隐私政策</a>
          <div className="sp" />
          <span>periochart.gingiva.top</span>
        </div>
      </footer>
    </>
  );
}
