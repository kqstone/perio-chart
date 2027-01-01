import {
  DSL_EXTENSION_API_VERSION,
  KNOWN_DSL_EXTENSION_CAPABILITIES,
} from '@kqstone/perio-chart/dsl';
import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function ExtensionsDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">PERIODSL EXTENSIONS · API V{DSL_EXTENSION_API_VERSION}</div>
      <h1>PerioDSL 扩展开发、签名与官方示例</h1>
      <p className="docs-lead">
        整合统一扩展接口 v{DSL_EXTENSION_API_VERSION}、<code>@kqstone/dsl-ext-runtime</code> 运行时、
        <code>.pdslx</code> 签名与密钥管理（方案 B）、签名扩展目录以及两款官方可选示例扩展说明。
      </p>

      <div className="plugin-alert docs-alert" role="alert">
        <h3>⚠ 非临床强风险提示</h3>
        <p>
          所有 <code>.pdslx</code> 可选扩展包<b>仅供教学、演示、模拟与个人测试使用</b>，不是真实临床测量工具。
          扩展生成或规则派生的数值<b>严禁冒充真实患者病历</b>。导出的序列化文本始终为 100% 标准确定性 PerioDSL 2.0，
          不依赖任何扩展。
        </p>
      </div>

      <h2 id="ext-api">1. 统一扩展接口 v{DSL_EXTENSION_API_VERSION}</h2>
      <p>
        核心 <code>@kqstone/perio-chart/dsl</code> 不内置任何扩展实现，只定义{' '}
        <code>DslExtension</code> 契约与 <code>@ext.&lt;id&gt;</code>（或短别名 <code>@ext.&lt;alias&gt;</code>）命名空间钩子。
        宿主验签后通过 <code>options.extensions</code> 按次挂载。
      </p>
      <DocsTable
        caption="KNOWN_DSL_EXTENSION_CAPABILITIES 支持的 6 类能力"
        headers={['能力标识', '对应钩子', '说明']}
        rows={[
          [<code>value_expr</code>, <code>parseValue / resolveValue</code>, '自定义指标取值表达式（如扩展语法值）'],
          [<code>delta_expr</code>, <code>parseDelta / resolveDelta</code>, '自定义 PD/GM/KTW 相对增减表达式'],
          [<code>default_expr</code>, <code>parseValue (purpose=default)</code>, '自定义 default 语句表达式'],
          [<code>custom_statement</code>, <code>parseStatement / expandStatement</code>, '自定义命名空间语句，输出标准核心 PerioDSL 2.0 文本'],
          [<code>post_diagnostic</code>, <code>postValidate</code>, '只读后置校验诊断（仅允许 warning/info）'],
          [<code>autofill_provider</code>, <code>resolveValue (purpose=autofill)</code>, '配合宿主 A/B 自动补全开关提供值'],
        ]}
      />
      <p>
        当前核心白名单常量：<code>{KNOWN_DSL_EXTENSION_CAPABILITIES.join(', ')}</code>（未知能力一律 fail-closed 拒绝）。
        所有返回值均经核心强制二次边界校验（禁止 clamp），多扩展抢占同一语法报 <code>EXTENSION_CONFLICT</code>。
      </p>

      <h2 id="pdslx-manifest">2. .pdslx 归档与 manifest.json 规范</h2>
      <p>
        扩展以签名 ZIP 归档 <code>.pdslx</code> 分发，内含 <code>manifest.json</code>、<code>signature.sig</code>{' '}
        与运行产物（<code>wasm-v1</code> 零能力 WebAssembly 或 <code>declarative-v1</code> 纯声明式规则文件）。
        关键字段：
      </p>
      <ul>
        <li>
          <b>身份与兼容</b>：<code>schemaVersion: 1</code>、<code>id</code>（如 <code>my-dsl-ext</code>）、
          <code>version</code>（SemVer）、<code>extApiVersion: {DSL_EXTENSION_API_VERSION}</code>、
          <code>coreVersionRange</code>（如 <code>&gt;=2.0.0 &lt;3.0.0</code>）。
        </li>
        <li>
          <b>运行形态与安全元数据</b>：<code>runtime</code>（<code>'wasm-v1' | 'declarative-v1'</code>）、
          <code>capabilities</code>、<code>riskLevel</code>（<code>low | medium | high</code>）、
          <code>clinicalDataImpact</code>（<code>none | derived | synthetic</code>）、
          <code>consentVersion</code>、<code>riskSummary</code>。
        </li>
        <li>
          <b>宿主 UI 与短别名</b>：可选 <code>alias</code>（启用短写 <code>@ext.&lt;alias&gt;.&lt;verb&gt;</code>）、
          <code>cheatSheet</code>（≤600 字速查卡短版）、<code>promptHints</code>（≤2000 字 LLM 提示）。
        </li>
        <li>
          <b>完整性</b>：<code>files</code> 记录包内每个文件相对路径到 SHA-256 十六进制摘要的映射。
        </li>
      </ul>
      <p>
        <code>wasm-v1</code> 运行时安全边界：零 host imports、线性内存硬限 1 MiB（静态缓冲区零堆分配）、
        超时与调用次数限制。宿主共享运行时 <code>@kqstone/dsl-ext-runtime</code> 提供{' '}
        <code>verifyPdslxPackage</code>、<code>instantiateVerifiedPdslx</code>、<code>verifyAndLoadPdslx</code>、
        <code>buildExtensionCatalog</code>、<code>buildExtensionConsentCopy</code> 等工具。
      </p>

      <h2 id="signing">3. Ed25519 签名、换钥与吊销（方案 B）</h2>
      <p>
        仓库采用<b>单一 CI Secret Ed25519</b> 签名方案，仓库内永远不存放私钥。完整运维文档见仓库{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/docs/dsl-extension-signing.md"
          target="_blank"
          rel="noreferrer"
        >
          docs/dsl-extension-signing.md
        </a>
        。
      </p>
      <ul>
        <li>
          <b>签名信封白名单</b>：<code>signature.sig</code> 与 <code>extensions-registry.sig</code> 仅允许{' '}
          <code>keyId</code>、<code>algorithm: "Ed25519"</code>、<code>signatureBase64</code>、<code>signedAt</code>，
          携带未知字段一律拒绝（<code>INVALID_SIGNATURE</code>）。
        </li>
        <li>
          <b>三处内置官方公钥表必须同步</b>（<code>TRUSTED_EXTENSION_PUBKEYS</code>）：
          <code>packages/dsl-ext-runtime/src/keys.ts</code>、
          <code>apps/api/app/dsl_ext_service.py</code>、
          <code>apps/desktop/dslExtensions.mjs</code>。
        </li>
        <li>
          <b>GitHub Environment Secret</b>：<code>dsl-ext-release</code> 仅配置{' '}
          <code>DSL_EXT_SIGNING_KEY_ID</code> 与 <code>DSL_EXT_SIGNING_PRIVATE_KEY_B64</code>。
        </li>
        <li>
          <b>机构自定义公钥</b>：自部署管理员可通过环境变量 <code>PERIO_EXTRA_EXT_PUBKEYS</code> 注入自有公钥，
          验签通过时标为 <code>trustLevel: 'custom'</code>，仍受 <code>REVOKED_EXTENSION_KEY_IDS</code> 吊销名单约束。
        </li>
      </ul>
      <CodeBlock
        label="bash"
        code={`# 1. 构建共享运行时
pnpm --filter @kqstone/dsl-ext-runtime run build

# 2. 生成密钥对（务必输出到仓库之外的受保护目录）
node scripts/dsl-ext-keys.mjs keygen --key-id release-2026 --out-dir /path/to/secure-keystore

# 3. 打包并签名 .pdslx / 目录索引
node scripts/dsl-ext-keys.mjs sign-pdslx \\
  --manifest extensions/my-ext/manifest.template.json \\
  --files-dir extensions/my-ext \\
  --key-id release-2026 \\
  --priv /path/to/secure-keystore/release-2026.priv.json \\
  --out /tmp/my-ext.pdslx

node scripts/dsl-ext-keys.mjs sign-registry \\
  --registry /tmp/extensions-registry.json \\
  --key-id release-2026 \\
  --priv /path/to/secure-keystore/release-2026.priv.json \\
  --out /tmp/extensions-registry.sig

# 4. 本地验签
node scripts/dsl-ext-keys.mjs verify-pdslx \\
  --file /tmp/my-ext.pdslx \\
  --pubkey release-2026=<publicKeyBase64-or-hex>`}
      />

      <h2 id="registry">4. 签名目录与 NAS 镜像同步</h2>
      <ul>
        <li>
          <b>双层 Release 托管</b>：扩展包发布到不可变版本 Release <code>dsl-ext-&lt;id&gt;-&lt;version&gt;</code>；
          统一目录位于滚动 Release <code>dsl-ext-registry</code>（<code>extensions-registry.json</code> +{' '}
          <code>extensions-registry.sig</code>），默认 NAS 镜像优先、失败回退 GitHub。
        </li>
        <li>
          <b>包/版本级吊销</b>：在 <code>extensions/registry.meta.json</code> 的 <code>revokedExtensions</code>{' '}
          登记 <code>id</code> / 可选 <code>version</code> / <code>sha256</code>，重签目录后客户端刷新即标红禁用，无需发版。
        </li>
        <li>
          <b>NAS 拉取式镜像同步</b>（不在 NAS 改写 JSON，保持原签名）：
          <code>DOWNLOAD_PATH=/path/to/downloads ./scripts/sync-dsl-ext-to-nas.sh</code>。
        </li>
        <li>
          <b>管控策略</b>：Web / Server 端仅管理员可在 <code>/admin/</code> 管理扩展并按用户白名单/全站授权；
          桌面端与移动端用户可在设置页自行开启（含风险知情同意，桌面端按本地账号隔离）。风险或权限升级时强制重新知情同意。
        </li>
      </ul>

      <h2 id="official-examples">5. 官方可选示例扩展（非临床，仅供教学/演示/模拟）</h2>
      <p>
        以下两款扩展均为独立签名的 <code>wasm-v1</code> <code>.pdslx</code> 包，源码在仓库 <code>extensions/</code> 目录，
        不随核心 <code>@kqstone/perio-chart/dsl</code> 打包。在宿主中启用后，均支持完整 ID 或短别名{' '}
        <code>@ext.&lt;alias&gt;</code>。
      </p>

      <h3 id="ext-random">5.1 perio-dsl-random（随机区间模拟扩展 v1.1.1，短别名 random）</h3>
      <p>
        <code>riskLevel: high</code> · <code>clinicalDataImpact: synthetic</code> ·{' '}
        <code>deterministicSeedable: true</code>。原始文档：{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/extensions/dsl-random/docs/zh-CN.md"
          target="_blank"
          rel="noreferrer"
        >
          zh-CN.md
        </a>{' '}
        /{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/extensions/dsl-random/docs/en-US.md"
          target="_blank"
          rel="noreferrer"
        >
          en-US.md
        </a>
        。
      </p>
      <ul>
        <li>
          <b>区间采样</b>：<code>a-b</code>（支持 GM 负区间如 <code>-3-1</code>），稳定后缀{' '}
          <code>~s</code>（位点稳定哈希）、<code>~t</code>（逐牙一致）、<code>~adj</code>（邻牙平滑相关）；
          支持相对增减 <code>@ovr 11 pd-=1-4~s</code> 与默认值 <code>default pd=2-4~adj</code>。
        </li>
        <li>
          <b>随机变化量 <code>.delta</code></b>：支持 <code>pd / gm / mob / ktw</code> 正负变化、
          <code>p</code> 触发概率、<code>mean</code> 三角分布偏置；包含 <code>gm</code> 变化时默认开启{' '}
          <b>GM → KTW/KMW 联动</b>（<code>ktw=off</code> 可关闭，<code>null</code> 不填充，截断至合法范围）。
        </li>
        <li>
          <b>目标阳性率采样 <code>.bop</code> / <code>.pi</code></b>：在指定牙位 ∩ <code>@scope</code>{' '}
          内使用确定性 Fisher-Yates 洗牌精确挑选 <code>round(N * pct / 100)</code> 个阳性位点；
          默认 <code>init=none</code>（仅在已检查侧/位点内采样），显式 <code>init=all</code> 才初始化指定牙位。
        </li>
      </ul>
      <CodeBlock
        label="PerioDSL + perio-dsl-random（仅非临床模拟）"
        code={`@perio 2
default pd=3-5~s gm=-1-2~s
@ext.random.delta pd=-2..1~s gm=-1..2~s p=0.8 mean=-0.5 ktw_p=0.7
@ext.random.delta 16,26 mob=-1..2~t
@ext.random.bop 16-18 50% init=all
@ext.random.pi UPPER 40%`}
      />

      <h3 id="ext-rules">5.2 perio-dsl-rules（声明式联动规则扩展 v1.0.1，短别名 rules）</h3>
      <p>
        <code>riskLevel: medium</code> · <code>clinicalDataImpact: derived</code> ·{' '}
        <code>capabilities: ["custom_statement"]</code>。原始文档：{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/extensions/dsl-rules/docs/zh-CN.md"
          target="_blank"
          rel="noreferrer"
        >
          zh-CN.md
        </a>{' '}
        /{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/extensions/dsl-rules/docs/en-US.md"
          target="_blank"
          rel="noreferrer"
        >
          en-US.md
        </a>
        。
      </p>
      <ul>
        <li>
          <b>语法</b>：<code>@ext.perio-dsl-rules.apply [&lt;teeth&gt;] [&lt;site&gt;] &lt;cond&gt; =&gt; &lt;action&gt;... [; &lt;rule2&gt;]</code>
          （支持短写 <code>@ext.rules</code> 或 <code>.rule</code>）。多规则按顺序执行，后条覆盖前条同字段。
        </li>
        <li>
          <b>条件</b>：数值比较 <code>pd/gm/cal/mob/ktw/furc</code>（<code>&gt; &gt;= &lt; &lt;= = !=</code>，
          <code>CAL=PD+GM</code> 空不触发）；布尔态 <code>pi+/pi-/bop+/bop-/sup+/sup-</code>。
        </li>
        <li>
          <b>动作</b>：<code>bop± / sup± / pi± / mob=0..3 / furc[.b|.l|.ml|.dl]=0..4 / pd=0..19 / gm=-19..19 / ktw=0..15</code>。
          PI 4 位点映射：<code>M→MB+ML</code>、<code>B→BC</code>、<code>D→DB+DL</code>、<code>L→LC</code>；
          <code>furc</code> 自动保护并跳过单根牙、种植体与缺失牙。
        </li>
        <li>
          <b>未查态差异</b>：显式规则触发 <code>bop±/sup±</code> 时会初始化该触发侧（对侧不动）；
          这与 <code>perio-dsl-random</code> 默认 <code>init=none</code> 刻意区分。
        </li>
      </ul>
      <CodeBlock
        label="PerioDSL + perio-dsl-rules（仅非临床模拟）"
        code={`@ext.rules pd>4 => bop+
@ext.rules 16,26 pd.prox>=5 => bop+ ; cal>=5 => mob=2
@ext.rules pi+ => bop+
@ext.rules cal>=5 => furc=2 ; cal.b>=6 => furc.b=3`}
      />
    </article>
  );
}
