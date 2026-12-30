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
          <a href="/dsl">DSL</a>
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
          <div className="plugin-alert" role="alert">
            <h3>⚠ 仅限内网使用</h3>
            <p>
              本插件<b>仅限在受控内网环境中使用，严禁用于外网、公网页面或不受信任的网络环境</b>。
              插件会读取页面中的姓名、卡号、电话、身份证号等个人隐私信息。擅自放宽注入范围、
              改用于外网系统或二次修改传输逻辑的，由此造成的<b>隐私数据泄露及相关责任，
              由使用者与部署方自行承担</b>。下载、安装或继续使用，即视为已阅读并同意本条。
            </p>
          </div>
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

          <div className="plugin-dev" id="plugin-dev">
            <div className="kicker">DEVELOPER DOCS</div>
            <h2>插件开发文档</h2>
            <p className="lead">适配自有内网页面时看这里。示例均为占位符，请勿填入真实地址与真实个人数据。</p>

            <h3>1. 目录结构</h3>
            <pre>{`browser-extension/
├─ manifest.json    Manifest V2 配置：注入规则与可访问资源
├─ content.js       注入图标、读身份证、拼协议唤起桌面版
├─ page-bridge.js   注入页面环境，读 Vue 组件的 card 对象
└─ README.md        安装说明`}</pre>
            <p>前提：360 极速模式或 Chrome / Edge，开发者模式「加载已解压的扩展程序」；本机已装桌面版并注册 <code>periochart://</code> 协议。</p>

            <h3>2. matches 配置（最小权限）</h3>
            <p>默认只锁定单个内网地址。地址变更时改 <code>manifest.json</code> 的 <code>matches</code>，在扩展页重新加载，再刷新目标页面。多个内网入口逐条列出，禁止宽泛通配。</p>
            <pre>{`"content_scripts": [{
  "matches": ["http://<内网主机地址>/*"],
  "js": ["content.js"],
  "run_at": "document_idle"
}],
"web_accessible_resources": ["page-bridge.js"]`}</pre>

            <h3>3. 数据字段与协议参数</h3>
            <p>数据流：页面 Vue <code>card</code> 对象 + 左侧信息栏（身份证）→ page-bridge → content → 本机 <code>periochart://open</code> → 桌面版。参数经 URL 编码，空字段不传。</p>
            <table className="plugin-table">
              <thead><tr><th>协议参数</th><th>来源字段</th><th>说明</th></tr></thead>
              <tbody>
                <tr><td><code>card</code></td><td><code>icCardNo</code></td><td>卡号，桌面版按此查已有患者</td></tr>
                <tr><td><code>name</code></td><td><code>patientName</code></td><td>姓名，新患者预填</td></tr>
                <tr><td><code>phone</code></td><td><code>telephone</code></td><td>电话</td></tr>
                <tr><td><code>sex</code></td><td><code>sex</code></td><td>性别</td></tr>
                <tr><td><code>remark</code></td><td><code>remark</code></td><td>备注</td></tr>
                <tr><td><code>visit</code></td><td><code>returnVisitState</code></td><td>初 / 复诊</td></tr>
                <tr><td><code>idCard</code></td><td>左侧信息栏</td><td>身份证号，敏感字段；核对姓名 / 卡号一致才带入</td></tr>
              </tbody>
            </table>
            <pre>{'periochart://open?card=<卡号>&name=<姓名>&idCard=<身份证号>'}</pre>

            <h3>4. 适配新页面</h3>
            <ul>
              <li>卡片容器选择器决定图标挂载点；动态渲染 / 翻页靠 MutationObserver 补注入，防重复。</li>
              <li>Vue 数据经卡片元素 <code>__vue__.$props.card</code> 读取；字段名不同时改 page-bridge 的字段表。</li>
              <li>身份证不在 card 对象里：程序化选中患者后读左侧信息栏，标签需先去掉全角空格再匹配，姓名 / 卡号核对一致才带入，最多等 5 秒，超时无身份证打开。</li>
              <li>Vue 读不到时降级为只带卡片上显示的姓名，桌面版提示手填卡号。</li>
            </ul>

            <h3>5. 调试排查</h3>
            <ul>
              <li>图标不出现：确认极速模式、插件已启用、<code>matches</code> 与页面协议 / 主机 / 端口完全一致，改后重载扩展并刷新页面。</li>
              <li>字段为空：核对 card 对象字段名与左侧信息栏标签格式。</li>
              <li>桌面版未唤起：确认桌面版已安装、协议已注册，首次点击在浏览器确认框选「打开」。</li>
              <li>日志纪律：禁止留存或截图传播含完整身份证号的控制台日志，反馈问题前先脱敏。</li>
            </ul>

            <h3>6. 安全红线</h3>
            <ul>
              <li><b>禁止</b>把 <code>matches</code> 改为 <code>&lt;all_urls&gt;</code>、泛匹配或任何外网 / 公网地址。</li>
              <li><b>禁止</b>新增远程上报、统计脚本或任何外部网络请求。</li>
              <li><b>禁止</b>把身份证等敏感字段写入本地 / 扩展存储或日志。</li>
              <li><b>禁止</b>在文档、示例、截图中出现真实内网地址与真实个人数据。</li>
              <li>二次开发上线前，先做隐私与安全评估；外网使用造成的隐私泄露由使用者与部署方自行承担。</li>
            </ul>
          </div>
        </section>
      </main>
      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/dsl">DSL</a>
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
