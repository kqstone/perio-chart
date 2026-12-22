import { useEffect, useRef, useState } from 'react';
import { LegalPage } from './Legal';
import { FaqPage } from './Faq';
import { PluginPage } from './Plugin';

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
  ['☑', '录入项目可勾选', '每张检查表可勾选要录的项目（PD/GM/BOP/PI/MOB/FURC），取消的录入行、牙位图标记与打印同步隐藏，数据保留。'],
  ['◐', '显示偏好可调', '舌侧牙位图与录入可倒置、录入页可隐藏牙位图，按个人习惯在设置中切换，打印效果不受隐藏影响。'],
  ['●', 'PD 四档颜色', '探诊深度按程度分色：≤4 且 BOP 阴性绿色、4 且 BOP 阳性黄色、5 浅红、≥6 深红，格子与牙位图一致。'],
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
  if (/^\/faq\/?$/.test(window.location.pathname)) {
    return <FaqPage />;
  }
  if (/^\/plugin\/?$/.test(window.location.pathname)) {
    return <PluginPage />;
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
          <a href="/plugin">医院插件</a>
          <a href="/faq">FAQ</a>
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
              键盘极速录入、录入项目勾选、显示偏好可调、统计与 PRA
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
        <div className="show" style={{ marginTop: 56 }}>
          <div>
            <h3>按你的习惯显示</h3>
            <p>
              个人设置里可倒置舌侧牙位图与录入顺序、隐藏录入页牙位图、隐藏录入项目浮窗，按用户保存、即时生效。
            </p>
            <ul>
              <li>舌侧录入默认与颊侧同序，习惯旧视图可切回倒置</li>
              <li>隐藏牙位图只影响录入页，打印仍含牙位图</li>
              <li>每张表录入项目单独勾选，互不影响</li>
            </ul>
          </div>
          <div className="frame">
            <img src="/settings.png" alt="个人设置偏好" />
          </div>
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
        <p className="lead">网页、桌面、自部署三种版本，外加全端可用的辅助录入工具（当前 npm 包 v0.7.0 · 桌面端 build.33）</p>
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
          <a href="/plugin">医院插件</a>
          <a href="/faq">FAQ</a>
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
