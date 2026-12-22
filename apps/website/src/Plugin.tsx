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
          <a href="/#features">功能</a>
          <a href="/#videos">视频</a>
          <a href="/#editions">版本</a>
          <a href="/plugin">医院插件</a>
          <a href="/faq">FAQ</a>
          <div className="sp" />
          <a href="/app/">登录</a>
          <a className="btn" href="/app/">
            进入工作台
          </a>
        </div>
      </header>
      <main>
        <section id="plugin">
          <div className="kicker">BROWSER EXTENSION</div>
          <h2>医院叫号插件</h2>
          <p className="lead">
            不修改医院叫号系统，在每个患者卡片右上角加一个 PerioChart 图标，
            一点直达本地桌面版对应患者。
          </p>

          <div className="show">
            <div>
              <h3>点卡片，打开牙周表</h3>
              <p>
                插件读取卡片上的姓名、卡号、电话、性别与备注，点击图标后经本机
                <code> periochart:// </code>
                协议唤起 Perio Chart Windows 桌面版。身份证号从左侧患者信息栏读取，
                自动带出出生日期与性别。
              </p>
              <ul>
                <li>按卡号查找：已有患者直接打开</li>
                <li>没有患者：弹新建窗口，自动预填姓名、卡号、电话、性别、身份证</li>
                <li>桌面版未登录时先暂存，登录后自动继续</li>
                <li>不改医院系统、不影响叫号操作</li>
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
              <img src="/plugin.png" alt="患者卡片右上角的 PerioChart 图标按钮（示意）" />
              <p>患者卡片右上角图标，悬停提示「牙周表」（示意数据）</p>
            </div>
          </div>

          <div className="grid plugin-grid">
            <div className="card">
              <i>1</i>
              <h3>先装桌面版</h3>
              <p>
                在诊室 Windows 电脑安装 Perio Chart 桌面版并登录一次，
                安装程序会注册 <code>periochart://</code> 协议供插件唤起。
              </p>
            </div>
            <div className="card">
              <i>2</i>
              <h3>360 加载插件</h3>
              <p>
                下载插件包并解压（文件夹不要删）。360 浏览器地址栏打开
                <code> se://extensions/ </code>（极速版为 <code>chrome://extensions/</code>），
                打开「开发者模式」，点「加载已解压的扩展程序」，选择解压出的插件文件夹。
                Chrome / Edge 同样适用。
              </p>
            </div>
            <div className="card">
              <i>3</i>
              <h3>刷新叫号页使用</h3>
              <p>
                打开或刷新叫号系统页面（须为极速模式），患者卡片右上角出现图标。
                首次点击会弹「打开 Perio Chart？」确认框，勾选记住选择后免弹。
              </p>
            </div>
          </div>

          <div className="plugin-note">
            <h3>隐私说明</h3>
            <p>
              插件只在配置的医院叫号系统内网页面注入，其他网站不运行；
              患者信息只经本机协议传给同一台电脑上的桌面版，
              <b>不上传任何服务器</b>，插件本身不联网、不收集数据。
              点击图标时插件会选中该患者以读取左侧身份证信息，
              因此左侧选中患者会变为被点击者。
            </p>
            <p>
              若图标不出现：确认页面为极速模式、插件已启用并刷新页面；
              医院系统地址变更时，按插件包内 README 修改匹配地址后在扩展页刷新。
            </p>
          </div>
        </section>
      </main>
      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/plugin">医院插件</a>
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
