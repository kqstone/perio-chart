import { CodeBlock } from './CodeBlock';
import { DocsTable } from './DocsTable';

export function SyncDoc() {
  return (
    <article className="docs-article">
      <div className="kicker left">DESKTOP SYNC &amp; API CONTRACT</div>
      <h1>桌面同步与后端契约概览</h1>
      <p className="docs-lead">
        浓缩自仓库{' '}
        <a
          href="https://github.com/kqstone/perio-chart/blob/main/docs/desktop-sync-contract.md"
          target="_blank"
          rel="noreferrer"
        >
          docs/desktop-sync-contract.md
        </a>
        （完整 1100+ 行 DDL、OAuth 2.1 + PKCE 时序与错误码请直接查阅该文件）。
      </p>

      <h2 id="strategy">1. 核心同步策略</h2>
      <DocsTable
        caption="桌面同步已冻结的产品与协议策略"
        headers={['策略项', '说明']}
        rows={[
          ['默认服务器地址', '桌面端开发者选项默认指向 https://periochart.gingiva.top:18443；服务端保持 origin 无关'],
          ['同步方式', '增量双向推拉（列级/字段级 patch + 按 owner 严格单调无空洞的 after_seq 游标）'],
          ['charts 冲突策略', '最新胜留在原 UUID，旧版另存副本（新 UUIDv5 + conflict_of_id）并提示用户'],
          ['patients 冲突策略', '字段级合并，同字段最新胜并提示，不自动复制患者档案'],
          ['编辑 vs 删除冲突', '数据安全优先：编辑较新则保留/恢复原行；删除较新则原行保持软删、编辑另存副本'],
          ['用户偏好（user_settings）', '协议层沿用 entity_type="app_setting"，按键 LWW（最新覆盖）'],
          ['Changelog 保留期', '默认 90 天（存入站点级 app_settings，管理员可在 7..3650 天范围调整）'],
          ['解绑 / 换绑', '主动解绑保留本地数据仅暂停同步；换绑强二次确认后清空本地该用户数据再拉取快照'],
          ['Outbox 退避策略', '5s → 15s → 60s → 300s（±20% 抖动）'],
        ]}
      />

      <h2 id="oauth">2. OAuth 2.1 + PKCE 与令牌隔离</h2>
      <ul>
        <li>
          公共客户端 <code>client_id = "perio-chart-desktop"</code>，无 <code>client_secret</code>，
          强制 <code>code_challenge_method=S256</code>。
        </li>
        <li>
          回环地址严格校验：仅允许 <code>http://127.0.0.1:&lt;port&gt;/callback</code>，
          拒绝 <code>localhost</code>、<code>[::1]</code>、<code>0.0.0.0</code> 与多余 query/fragment。
        </li>
        <li>
          可轮换 Refresh Token 配合宽限窗（默认 <code>SYNC_REFRESH_GRACE_SECONDS=20</code>）应对弱网重试，
          重用检测触发整族吊销。
        </li>
        <li>
          改密、禁用、退出全部设备、删除账号时自动吊销设备与刷新令牌；
          管理员账号与普通工作台账号角色互斥，不可用于桌面同步登录。
        </li>
      </ul>

      <h2 id="endpoints">3. 关键 API 路由前缀</h2>
      <DocsTable
        caption="后端主要路由前缀"
        headers={['前缀', '职责', '鉴权']}
        rows={[
          [<code>/api/patients, /api/charts</code>, '患者、检查表、合并视图、编辑锁、批量导入导出', 'account-kit Bearer JWT'],
          [<code>/api/v1/auth/*</code>, '注册、登录、找回密码、SSO 绑定', '公开 / Bearer JWT'],
          [<code>/api/v1/oauth/*</code>, '桌面端授权确认、换票与刷新', 'Cookie 会话（确认页）/ PKCE'],
          [<code>/api/v1/sync/*</code>, '全量 snapshot、增量 pull/push（SYNC_ENABLED=false 返回 503）', 'sync_access Bearer JWT'],
          [<code>/api/admin/*, /api/v1/admin/*</code>, '用户管理、注册/同步设置、备份恢复、DSL 扩展目录与同步维护', 'require_admin（角色互斥）'],
          [<code>/api/downloads/*</code>, '安装包与签名扩展目录分发', '公开只读'],
        ]}
      />

      <h2 id="env-sync">4. 服务端同步关键环境变量</h2>
      <CodeBlock
        label="env"
        code={`# 总开关（根 example.env 默认 false；Windows 一体服务端默认 true）
SYNC_ENABLED=true
SYNC_OAUTH_CLIENT_ID=perio-chart-desktop
SYNC_AUTH_CODE_TTL_SECONDS=60
SYNC_ACCESS_TOKEN_TTL_SECONDS=900
SYNC_REFRESH_TOKEN_SLIDING_DAYS=30
SYNC_REFRESH_TOKEN_MAX_DAYS=90
SYNC_REFRESH_GRACE_SECONDS=20

# Changelog 保留期种子值与限流
SYNC_CHANGELOG_RETENTION_DAYS=90
SYNC_PUSH_MAX_MUTATIONS=50
SYNC_PUSH_MAX_BYTES=524288
SYNC_PULL_DEFAULT_LIMIT=200
SYNC_PULL_MAX_LIMIT=500`}
      />

      <h2 id="tests">5. 双数据库后端测试</h2>
      <CodeBlock
        label="bash"
        code={`cd apps/api
uv run pytest                        # PostgreSQL (via TEST_DATABASE_URL，会重建测试库)
TEST_DB_BACKEND=sqlite uv run pytest # 临时 SQLite（对应 Windows 一体服务端形态）`}
      />
    </article>
  );
}
