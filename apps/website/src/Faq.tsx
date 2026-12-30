import type { ReactNode } from 'react';

const FAQS: Array<{ q: string; a: ReactNode }> = [
  {
    q: '桌面端忘记本地用户密码怎么办？',
    a: (
      <>
        本地单机没有找回功能。受控重置：关闭应用后，凭文件系统权限用 SQLite 工具打开数据库{' '}
        <code>C:\Users\&lt;用户名&gt;\AppData\Roaming\@kqstone\perio-chart-desktop\perio-v2.sqlite</code>
        ，将该用户 <code>local_user</code> 记录的 <code>password_salt</code> /{' '}
        <code>password_hash</code> 置空，即可改为无密码登录；患者数据不受影响。操作前建议先复制一份数据库留底。
      </>
    ),
  },
  {
    q: '患者数据存在哪里？会上传吗？',
    a: '本地使用时客户端数据只存在本机 SQLite，不出电脑；网页端数据保存在本站服务器账号下；自部署数据在你自己的服务器上。客户端登录绑定服务器账号后，本地与服务器自动双向增量同步，断网先存本地、联网补推。',
  },
  {
    q: '有哪几种使用方式？Client 和 Server 有什么区别？',
    a: '四种：①网页端打开浏览器注册即用；②本地使用，Windows 客户端离线录入、数据只存本机；③客户端登录，绑定服务器账号后自动双向同步，多台电脑可绑同一账号；④自部署，Docker 部署或 Windows 服务安装一体包，装在自己的服务器/电脑上，局域网内用 IP 访问注册登录。Client 是录入端，Server 是供多人访问的服务端。',
  },
  {
    q: '客户端怎么登录服务器同步？服务器地址能改吗？',
    a: '先给本地用户设置密码（未设密码不能绑定），再在客户端点登录服务器，跳转网页登录成功后自动返回并绑定，之后自动双向增量同步。默认服务器为本站；自部署或内网使用时，在设置 → 开发者选项里改服务器地址。',
  },
  {
    q: '网页版忘记密码怎么办？',
    a: '在登录页点「忘记密码」，用注册邮箱接收验证码后重置。若部署未配置邮件发送（常见于内网自部署），请联系管理员在后台重置密码。',
  },
  {
    q: '自部署在内网、没有外网发信，注册不了怎么办？',
    a: (
      <>
        在部署的 <code>.env</code> 中设置 <code>PERIO_REQUIRE_EMAIL_CODE=false</code>{' '}
        后重建后端容器：注册不再需要邮箱验证码、无需配置 SMTP，邮箱仍必填、只是不验证；忘记密码无法邮箱重置，由管理员在后台重置。详见仓库部署文档。
      </>
    ),
  },
  {
    q: '如何自部署？需要准备什么？',
    a: (
      <>
        两种装法：Windows 电脑可直接装 Server 一体包（注册为系统服务，首启设置管理员，局域网 IP 访问）；或用 Docker：一台能跑 Docker 的主机，克隆仓库，<code>cp example.env .env</code> 改掉其中的密码与密钥后{' '}
        <code>docker compose up -d</code>。compose 含三服务——db（PostgreSQL）、api（FastAPI）、web（nginx
        托管官网与工作台并反代 API），镜像为 <code>ghcr.io/kqstone/perio-chart-api</code> 与{' '}
        <code>ghcr.io/kqstone/perio-chart-web</code>，只有 web 暴露一个端口（默认 8080，可用{' '}
        <code>PERIO_HTTP_PORT</code> 改）。浏览器打开 <code>http://&lt;主机&gt;:8080/app/</code>{' '}
        即可注册使用；数据在 <code>perio-db</code> 数据卷，升级镜像保留该卷、api 启动自动跑迁移。首个管理员由{' '}
        <code>.env</code> 的 <code>BOOTSTRAP_ADMIN_*</code> 创建。细节见仓库 README 部署文档。
      </>
    ),
  },
  {
    q: '自部署放在内网使用要注意什么？',
    a: (
      <>
        运行时不需要外网（仅首次拉镜像需要，或提前把镜像导入内网）。诊室电脑用局域网地址访问，如{' '}
        <code>http://192.168.1.10:8080/app/</code>，建议给服务器固定 IP 并放行防火墙的 8080
        端口。无外网发信时在 <code>.env</code> 设 <code>PERIO_REQUIRE_EMAIL_CODE=false</code>{' '}
        关闭注册验证码（见上一条）；SSO 等外网功能不配即可，本地账号登录不受影响。数据不出内网，备份用{' '}
        <code>pg_dump</code> 导出数据库卷。
      </>
    ),
  },
  {
    q: '自部署要 HTTPS 吗？怎么配？',
    a: (
      <>
        容器本身只提供 HTTP。纯局域网或 Tailscale 内使用可直接用 HTTP；但浏览器在裸 HTTP
        下会限制麦克风、摄像头等安全上下文功能（扫码、语音相关），且登录凭据明文传输。要挂域名或公网访问，在前面加一层反向代理做
        TLS，例如 Caddy：<code>perio.example.com {'{'} reverse_proxy 127.0.0.1:8080 {'}'}</code>
        ，证书自动签发续期；Nginx 同理反代到 8080 并配证书。公网域名在国内提供服务还涉及 ICP
        备案等合规要求，请自行确认。
      </>
    ),
  },
  {
    q: '手机上的数据怎么带进检查表？扫码枪能用吗？',
    a: 'Android 辅助录入工具可扫码、语音口述生成检查表二维码，网页版/桌面端扫码导入即可；桌面端也支持 USB 扫码枪（HID 键盘模式）直接读入二维码。导入内容会作为一次操作，可整批撤销。',
  },
  {
    q: '触摸屏上怎么录入？鼠标点击为什么不弹面板？',
    a: '手指或触控笔点任意录入格会弹出触摸键盘面板（PD/GM 数字、BOP/PI 阳性阴性、MOB 0–III、FURC 0–IV），面板会自动避开正在录入的行；鼠标点击不弹面板，改用物理键盘录入（Ctrl+数字 = +10，GM 用 Alt+数字录负数）。',
  },
  {
    q: '没点保存，数据会丢吗？两个人同时打开同一患者怎么办？',
    a: '录入自动保存，工具栏有保存状态指示，切换患者/检查表前会先落盘。同一患者同一时间只有一个设备可编辑，其他设备打开为只读，确认后可强制接管，被接管设备会收到提示并转为只读；后台切回时会自动续锁，不会误报只读。',
  },
  {
    q: '打印出来是什么样？能一次打印历次检查吗？',
    a: 'A4 纵向一页：检查表（含 CAL 行）、当次统计与 PRA 参考分层，患者信息空字段显示「未知」。患者页可「打印全部」，历次检查逐页打印并带页码。',
  },
  {
    q: '怎么备份或迁移患者数据？',
    a: '患者列表长按或右键进入多选，可批量导出为 JSON 文件，另一台电脑/网页版批量导入（冲突默认跳过，也可选覆盖或改名）。桌面端还可直接备份数据目录中的 perio-v2.sqlite 文件。',
  },
  {
    q: '能把牙周检查表集成到自己的系统里吗？',
    a: (
      <>
        可以。检查表组件已发布为 npm 包 <code>@kqstone/perio-chart</code>（MIT，当前
        v0.8.0），宿主系统负责账号、鉴权与数据持久化，组件本身不带账号体系；录入项目、舌侧倒置、隐藏牙位图与 PD
        颜色分级均有可选接口可单独引用。用法见仓库 README。
      </>
    ),
  },
  {
    q: '只想录部分项目，可以隐藏其他项目吗？',
    a: '可以。检查表右上角「录入项目」浮窗可勾选 PD/GM/BOP/PI/MOB/FURC，默认全选；取消的项目录入行、牙位图标记与打印同步隐藏，已录数据保留，重新勾选即恢复。设置只作用于本张检查表、随表保存；不想看到浮窗入口，可在个人设置中开启「隐藏选择录入项目浮窗」。',
  },
  {
    q: '隐藏牙位图、舌侧倒置在哪里设置？',
    a: '用户菜单「设置 → 偏好设置」：可开启「录入页隐藏牙位图」（只影响录入页，打印仍含牙位图）和「倒置舌侧牙位图与录入」（切回旧的舌侧反向显示；默认舌侧录入与颊侧同序）。按用户保存、即时生效。',
  },
  {
    q: 'PRA 分层能直接当诊断或治疗建议吗？',
    a: '不能。PRA 是 Lang & Tonetti 文献模型的风险因素参考分层与复查间隔参考，不构成诊断或治疗建议，临床决策须由医生结合检查判断。',
  },
];

export function FaqPage() {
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
        <section id="faq">
          <div className="kicker">FAQ</div>
          <h2>常见问题</h2>
          <p className="lead">数据、账号、录入与部署的常见疑问</p>
          <div className="faq-list">
            {FAQS.map((item, i) => (
              <details className="faq-item" key={item.q} open={i === 0}>
                <summary>{item.q}</summary>
                <div className="faq-answer">{item.a}</div>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/dsl">DSL</a>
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
