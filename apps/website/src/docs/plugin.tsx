import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function PluginDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">BROWSER EXTENSION</div>
      <h1>浏览器插件开发文档</h1>
      <p className="docs-lead">
        适配自有受控内网页面时查阅本页。插件安装包下载与用户安装步骤见 <a href="/plugin">/plugin</a>。
        示例均为占位符，严禁填入真实地址或真实个人数据。
      </p>

      <div className="plugin-alert docs-alert" role="alert">
        <h3>⚠ 仅限受控内网使用</h3>
        <p>
          插件会读取页面中的姓名、卡号、电话、身份证号等隐私信息，仅经本机 <code>periochart://</code>{' '}
          协议传给同一台电脑上的桌面版，<b>不上传任何服务器</b>。严禁用于外网、公网页面或不受信任的网络环境。
        </p>
      </div>

      <h2 id="structure">1. 目录结构与前提</h2>
      <CodeBlock
        label="text"
        code={`browser-extension/
├─ manifest.json    Manifest V2 配置：注入规则与可访问资源（兼容旧 Chromium 内核）
├─ content.js       注入图标、读身份证、拼协议唤起桌面版
├─ page-bridge.js   注入页面环境，读取 Vue 组件的 card 对象
└─ README.md        安装说明`}
      />
      <p>
        前提：360 安全/极速浏览器（极速模式）或 Chrome / Edge，开发者模式「加载已解压的扩展程序」；
        本机已安装 PerioChart Windows 桌面版并注册 <code>periochart://</code> 协议。
      </p>

      <h2 id="matches">2. matches 配置（最小权限）</h2>
      <p>
        默认只锁定单个受控内网地址。目标地址变更时修改 <code>manifest.json</code> 的 <code>matches</code>，
        在扩展页重载扩展后刷新目标页面。多个内网入口逐条列出，禁止宽泛通配。
      </p>
      <CodeBlock
        label="json"
        code={`"content_scripts": [{
  "matches": ["http://<内网主机地址>/*"],
  "js": ["content.js"],
  "run_at": "document_idle"
}],
"web_accessible_resources": ["page-bridge.js"]`}
      />

      <h2 id="protocol">3. 数据流与 periochart:// 协议参数</h2>
      <p>
        数据流：页面 Vue <code>card</code> 对象 + 左侧信息栏（身份证）→ <code>page-bridge.js</code> →{' '}
        <code>content.js</code> → 本机 <code>periochart://open</code> → 桌面版。参数经 URL 编码，空字段不传。
      </p>
      <DocsTable
        caption="periochart://open 协议参数映射"
        headers={['协议参数', '来源字段', '说明']}
        rows={[
          [<code>card</code>, <code>icCardNo</code>, '卡号，桌面版按此查找已有患者'],
          [<code>name</code>, <code>patientName</code>, '姓名，新患者预填'],
          [<code>phone</code>, <code>telephone</code>, '电话'],
          [<code>sex</code>, <code>sex</code>, '性别'],
          [<code>remark</code>, <code>remark</code>, '备注'],
          [<code>visit</code>, <code>returnVisitState</code>, '初 / 复诊'],
          [<code>idCard</code>, '左侧信息栏', '身份证号（敏感字段），核对姓名 / 卡号一致才带入'],
        ]}
      />
      <CodeBlock label="uri" code="periochart://open?card=<卡号>&name=<姓名>&idCard=<身份证号>" />

      <h2 id="adapt">4. 适配新页面与配套行为</h2>
      <ul>
        <li>卡片容器选择器决定图标挂载点；动态渲染 / 翻页靠 <code>MutationObserver</code> 补注入并防重复。</li>
        <li>Vue 数据经卡片元素 <code>__vue__.$props.card</code> 读取；字段名不同时修改 <code>page-bridge.js</code> 字段表。</li>
        <li>身份证不在 card 对象里：程序化选中患者后读取左侧信息栏（先去全角空格再匹配标签），核对一致才带入，最多等待 5 秒。</li>
        <li>Vue 读不到时降级为只带卡片显示姓名，桌面版提示手填卡号。</li>
        <li>桌面版未登录时先暂存该患者，登录后自动继续打开并随同步上行（管理员账号不可登录工作台）。</li>
      </ul>

      <h2 id="debug-security">5. 调试排查与安全红线</h2>
      <ul>
        <li>图标不出现：确认极速模式、插件已启用、<code>matches</code> 与协议/主机/端口完全一致，重载扩展并刷新页面。</li>
        <li>桌面版未唤起：确认已安装桌面版、协议已注册，首次点击在浏览器确认框选「打开」。</li>
        <li><b>禁止</b>把 <code>matches</code> 改为 <code>&lt;all_urls&gt;</code>、泛匹配或任何外网/公网地址。</li>
        <li><b>禁止</b>新增远程上报、统计脚本或任何外部网络请求。</li>
        <li><b>禁止</b>把身份证等敏感字段写入本地/扩展存储或控制台日志截图传播。</li>
        <li><b>禁止</b>在文档、示例、截图中出现真实内网地址与真实个人数据。</li>
      </ul>
    </article>
  );
}
