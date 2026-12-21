import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LegalPage } from './Legal';

const APP_URL = '/app/';
const DOWNLOADS_URL = '#editions';
const REPO_URL = 'https://github.com/kqstone/perio-chart';

const FEATURES: Array<[string, string, string]> = [
  ['✎', '快速录入', '点选、键盘与扫码枪录入，自动填规则补齐未提及位点，语音口述生成检查表。'],
  ['◔', '统计与 PRA', '当次 BOP%、深袋位点、菌斑率自动汇总；Lang & Tonetti 文献模型参考分层与复查间隔参考一并算出。'],
  ['↗', '复查趋势', '同一患者历次检查指标趋势对比，变化一目了然。'],
  ['⎙', 'A4 打印', '检查表、统计与 PRA 一页打完，患者信息齐全，空字段显示「未知」。'],
  ['▦', '二维码交换', '检查表生成二维码，手机扫码带入、桌面扫码枪直接读入。'],
  ['⚿', '多用户与数据隔离', '网页版账号注册登录，各医生数据互不可见；管理员可控注册审批。'],
];

const PRA_ROWS: Array<[string, string, string, string]> = [
  ['BOP', '26%', '高', 'lv-high'],
  ['残余袋', '28 位点', '高', 'lv-high'],
  ['失牙', '0 颗', '低', 'lv-low'],
  ['骨吸收/年龄', '30% / 47 = 0.64', '中', 'lv-mid'],
  ['全身/遗传', '无', '低', 'lv-low'],
  ['吸烟', '不吸烟/戒烟>5年', '低', 'lv-low'],
];

function VideoCard({
  src,
  poster,
  title,
  meta,
  large,
}: {
  src: string;
  poster: string;
  title: string;
  meta: string;
  large?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  return (
    <div className={`vcard${large ? ' vcard-large' : ''}`}>
      <div className="vwrap">
        <video
          ref={ref}
          src={src}
          poster={poster}
          preload="none"
          controls={playing}
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
        {!playing && (
          <button
            type="button"
            className="vplay"
            aria-label={`播放：${title}`}
            onClick={() => void ref.current?.play()}
          >
            <span>▶</span>
          </button>
        )}
      </div>
      <div className="vmeta">
        <b>{title}</b>
        <span>{meta}</span>
      </div>
    </div>
  );
}

// Chapter starts verified from tutorial production segments (work/build.py seg durations, cumulative)
const TUTORIAL_CHAPTERS: Array<{ title: string; start: number }> = [
  { title: '注册与新建患者', start: 15.5 },
  { title: '键盘快速录入', start: 48.4 },
  { title: '触摸键盘录入', start: 68.8 },
  { title: '自动保存与撤销', start: 87.8 },
  { title: '指标统计与 PRA', start: 104.9 },
  { title: '打印检查表', start: 122.8 },
  { title: '二维码导入', start: 138.3 },
  { title: '批量导出与导入', start: 153.8 },
];

function formatTime(seconds: number): string {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function TutorialVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState(-1);
  const seek = (index: number) => {
    const video = ref.current;
    if (!video) return;
    const target = TUTORIAL_CHAPTERS[index].start;
    setActive(index);
    const apply = () => {
      video.currentTime = target;
      void video.play();
    };
    if (video.readyState >= 1) apply();
    else {
      video.addEventListener('loadedmetadata', apply, { once: true });
      video.load();
    }
  };
  return (
    <div className="vcard vcard-large">
      <div className="vwrap">
        <video
          ref={ref}
          src="/videos/tutorial-full.mp4"
          poster="/videos/tutorial-full-poster.jpg"
          preload="none"
          controls={playing}
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={() => {
            const cur = ref.current?.currentTime ?? 0;
            let idx = -1;
            TUTORIAL_CHAPTERS.forEach((ch, i) => {
              if (cur >= ch.start) idx = i;
            });
            setActive(idx);
          }}
        />
        {!playing && (
          <button
            type="button"
            className="vplay"
            aria-label="播放：使用指导（完整版）"
            onClick={() => void ref.current?.play()}
          >
            <span>▶</span>
          </button>
        )}
      </div>
      <div className="vmeta">
        <b>使用指导（完整版）</b>
        <span>3 分 06 秒 · 带旁白字幕</span>
      </div>
      <div className="chapters" role="tablist" aria-label="使用指导视频章节">
        {TUTORIAL_CHAPTERS.map((ch, i) => (
          <button
            key={ch.title}
            type="button"
            role="tab"
            aria-selected={active === i}
            className={`chapter-chip${active === i ? ' active' : ''}`}
            onClick={() => seek(i)}
          >
            <span className="chapter-no">{i + 1}</span>
            <span className="chapter-title">{ch.title}</span>
            <span className="chapter-time">{formatTime(ch.start)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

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
    a: '桌面端数据只存在本机 SQLite 数据库中，不出电脑；网页版数据保存在本站服务器账号下，各用户数据隔离；自部署版数据在你自己的服务器上。三种版本互不自动同步，跨版本迁移可用批量导出/导入或二维码。',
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
        一台能跑 Docker 的主机即可：克隆仓库，<code>cp example.env .env</code> 改掉其中的密码与密钥后{' '}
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
    a: '录入自动保存，工具栏有保存状态指示，切换患者/检查表前会先落盘。同一患者同一时间只有一个设备可编辑，其他设备打开为只读并可申请接管；后台切回时会自动续锁，不会误报只读。',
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
        可以。检查表组件已发布为 npm 包 <code>@kqstone/perio-chart</code>
        （MIT），宿主系统负责账号、鉴权与数据持久化，组件本身不带账号体系；PD 颜色分级等规则也可单独引用。用法见仓库 README。
      </>
    ),
  },
  {
    q: 'PRA 分层能直接当诊断或治疗建议吗？',
    a: '不能。PRA 是 Lang & Tonetti 文献模型的风险因素参考分层与复查间隔参考，不构成诊断或治疗建议，临床决策须由医生结合检查判断。',
  },
];

interface DownloadItem {
  kind: 'desktop' | 'android';
  filename: string;
  version: string | null;
  size: number;
  url: string;
}

function formatSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function useDownloads(): Record<string, DownloadItem> {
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

export function App() {
  const downloads = useDownloads();
  if (/^\/(terms|privacy)(\/en)?\/?$/.test(window.location.pathname)) {
    return <LegalPage pathname={window.location.pathname} />;
  }
  return (
    <>
      <header>
        <div className="nav">
          <div className="logo">
            <img src="/logo.svg" alt="" />PerioChart 牙周检查表
          </div>
          <a href="#features">功能</a>
          <a href="#videos">视频</a>
          <a href="#pra">PRA 与趋势</a>
          <a href="#editions">版本</a>
          <a href="#faq">FAQ</a>
          <a href={DOWNLOADS_URL}>下载</a>
          <div className="sp" />
          <a href={APP_URL}>登录</a>
          <a className="btn" href={APP_URL}>
            进入工作台
          </a>
        </div>
      </header>

      <div className="hero">
        <div className="hero-in">
          <div>
            <span className="tag">为牙周专科医生打造</span>
            <h1>
              牙周检查，
              <br />
              录得快、<em>看得清</em>
            </h1>
            <p className="sub">
              全口六位点 PD、GM、BOP、PI、MOB 与 FURC，一张表录完，打印时附 CAL；当次统计、PRA 参考分层与历次趋势自动生成，A4 一页打印。
            </p>
            <div className="cta">
              <a className="primary" href={APP_URL}>
                免费开始使用
              </a>
              <a className="ghost" href={DOWNLOADS_URL}>
                下载桌面端
              </a>
            </div>
            <p className="note">网页版注册即用 · 桌面端本地离线、数据不出电脑</p>
          </div>
          <div className="shot">
            <img src="/chart.png" alt="牙周检查表" />
          </div>
        </div>
      </div>

      <div className="strip">
        <div className="strip-in">
          <div>
            <b>192 位点</b>
            <span>全口六位点完整记录</span>
          </div>
          <div>
            <b>6 参数</b>
            <span>PRA 文献模型参考分层</span>
          </div>
          <div>
            <b>4 指标</b>
            <span>历次变化趋势对比</span>
          </div>
          <div>
            <b>A4 一页</b>
            <span>检查表+统计+PRA 打印</span>
          </div>
        </div>
      </div>

      <section id="promo" className="promo-sec">
        <div className="promo-row">
          <div>
            <div className="kicker promo-kicker">PROMO</div>
            <h2 className="promo-title">20 秒看懂 PerioChart</h2>
            <p className="promo-lead">
              键盘极速录入、触摸点选、自动保存、统计与 PRA
              分层、一键打印——牙周检查，快人一步。
            </p>
            <a className="promo-link" href="#videos">
              查看使用指导与特性视频 →
            </a>
          </div>
          <VideoCard
            src="/videos/promo.mp4"
            poster="/videos/promo-poster.jpg"
            title="PerioChart 宣传片"
            meta="20 秒"
            large
          />
        </div>
      </section>

      <section id="features">
        <div className="kicker">FEATURES</div>
        <h2>核心功能</h2>
        <p className="lead">从录入到复查，一条链走完</p>
        <div className="grid">
          {FEATURES.map(([icon, title, desc]) => (
            <div className="card" key={title}>
              <i>{icon}</i>
              <h3>{title}</h3>
              <p>{desc}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="pra">
        <div className="kicker">PRA &amp; TRENDS</div>
        <h2>PRA 参考分层与指标变化</h2>
        <p className="lead">每次检查自动统计，历次趋势一目了然</p>

        <div className="frame pra-frame">
          <div className="pra-row">
            <div>
              <h3>PRA 雷达图</h3>
              <p>
                基于 Lang &amp; Tonetti
                模型的六个参数逐项对照文献阈值，给出风险因素参考分层与文献建议的复查间隔参考。不构成诊断或治疗建议，临床决策由医生结合检查判断。
              </p>
              <table className="pra-table">
                <tbody>
                  {PRA_ROWS.map(([name, value, level, cls]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>{value}</td>
                      <td className={`lv ${cls}`}>{level}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="pra-recall">
                <b>文献建议复查间隔参考：3 个月</b>
                <br />
                <span>按文献间隔推算：2026-04-15 前</span>
              </div>
            </div>
            <div>
              <div className="pra-head">
                <b>PRA 风险因素参考分层</b>
                <span className="pra-badge">高风险</span>
              </div>
              <img src="/pra-radar.png" alt="PRA 参考分层雷达图（虚拟病例）" style={{ width: '100%', display: 'block' }} />
            </div>
          </div>
        </div>

        <div className="show rev">
          <div className="frame">
            <img src="/stats.png" alt="指标变化趋势" />
          </div>
          <div>
            <h3>指标变化趋势</h3>
            <p>
              BOP 出血位点、PD≥4mm 与 ≥6mm 位点、菌斑 PI
              四项指标历次对比，变化多少一眼看清。
            </p>
            <ul>
              <li>四张趋势图 + 历次对比表</li>
              <li>较上次变化自动标注</li>
              <li>示例：BOP 53% → 26%，深袋 57 → 4</li>
            </ul>
          </div>
        </div>
      </section>

      <section id="videos">
        <div className="kicker">VIDEOS</div>
        <h2>使用指导</h2>
        <p className="lead">完整流程一支看完，点下方标签直达相应章节</p>
        <div className="tutorial-wrap">
          <TutorialVideo />
        </div>
      </section>

      <section id="editions">
        <div className="kicker">EDITIONS</div>
        <h2>选择适合你的版本</h2>
        <p className="lead">网页、桌面、自部署三种版本，外加全端可用的辅助录入工具</p>
        <div className="versions">
          <div className="ver hot">
            <h3>网页版</h3>
            <p>打开浏览器即用，多设备同步。</p>
            <ul>
              <li>注册账号，数据云端保存</li>
              <li>多用户、数据隔离</li>
              <li>免安装、自动更新</li>
            </ul>
            <a href={APP_URL}>进入工作台 →</a>
          </div>
          <div className="ver">
            <h3>桌面端（Windows）</h3>
            <p>本地离线使用，适合诊室电脑。</p>
            <ul>
              <li>SQLite 本地存储，数据不出电脑</li>
              <li>本地多用户，数据按用户隔离</li>
              <li>扫码枪与打印优化</li>
            </ul>
            {downloads.desktop ? (
              <a href={downloads.desktop.url}>
                下载安装包{downloads.desktop.version ? ` v${downloads.desktop.version}` : ''}（
                {formatSize(downloads.desktop.size)}）→
              </a>
            ) : (
              <span className="dl-none">安装包暂未上传</span>
            )}
          </div>
          <div className="ver">
            <h3>自部署</h3>
            <p>装在自己的服务器上，数据自己掌控。</p>
            <ul>
              <li>Docker Compose 三服务：前端、后端、PostgreSQL</li>
              <li>GHCR 官方镜像，拉取即用</li>
              <li>多用户、注册审批、数据隔离</li>
              <li>内网无外网发信时可关闭注册邮箱验证码（见部署文档）</li>
            </ul>
            <a href={REPO_URL}>查看仓库与部署文档 →</a>
          </div>
          <div className="ver">
            <h3>辅助录入工具（Android）</h3>
            <p>periochart辅助录入工具，所有版本通用。</p>
            <ul>
              <li>手机扫码、语音口述快捷录入</li>
              <li>与网页版、桌面端、自部署联动</li>
              <li>生成二维码带入检查表</li>
            </ul>
            {downloads.android ? (
              <a href={downloads.android.url}>
                下载 APK{downloads.android.version ? ` v${downloads.android.version}` : ''}（
                {formatSize(downloads.android.size)}）→
              </a>
            ) : (
              <span className="dl-none">APK 暂未上传</span>
            )}
          </div>
        </div>
      </section>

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

      <div className="banner">
        <div className="banner-in">
          <h2>现在就开始记录第一张牙周表</h2>
          <p>注册即用，无需安装；桌面端离线版同样免费。</p>
          <a href={APP_URL}>免费开始使用</a>
        </div>
      </div>

      <footer>
        <div className="foot">
          <span>© 2026 PerioChart</span>
          <a href="/terms">用户协议</a>
          <a href="/privacy">隐私政策</a>
          <a href={REPO_URL}>使用说明</a>
          <a href={REPO_URL}>更新日志</a>
          <a href={REPO_URL}>GitHub</a>
          <div className="sp" />
          <span>periochart.gingiva.top</span>
        </div>
      </footer>
    </>
  );
}
