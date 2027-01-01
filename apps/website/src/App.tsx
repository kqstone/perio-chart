import { useEffect, useRef, useState } from 'react';
import { LegalPage } from './Legal';
import { FaqPage } from './Faq';
import { PluginPage } from './Plugin';
import { DslPage } from './Dsl';
import { DocsPage } from './Docs';
import { SiteHeader } from './components/SiteHeader';
import { SiteFooter } from './components/SiteFooter';
import { LightboxImage } from './components/LightboxImage';
import { DEMO_SUMMARY } from './demoSummary';

const APP_URL = '/app/';
const DOWNLOADS_URL = '#editions';
const REPO_URL = 'https://github.com/kqstone/perio-chart';

function VideoCard({
  src,
  poster,
  captions,
  title,
  meta,
  note,
  dark,
}: {
  src: string;
  poster: string;
  captions?: string;
  title: string;
  meta: string;
  note?: string;
  dark?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  return (
    <div className={`vcard${dark ? ' vcard-dark' : ''}`}>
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
        >
          {captions && <track kind="captions" srcLang="zh-CN" label="中文字幕" src={captions} default />}
        </video>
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
      {note && <div className="vnote">{note}</div>}
    </div>
  );
}

// Chapter starts match tutorial-full.mp4 (264.28s, 10 chapters, narration only, zero BGM)
const TUTORIAL_CHAPTERS: Array<{ title: string; start: number }> = [
  { title: '注册登录与新建检查表', start: 19.48 },
  { title: '键盘快录与游标跟随高亮', start: 36.94 },
  { title: '自定义录入顺序与走位', start: 61.5 },
  { title: '触摸键盘与八项指标勾选', start: 81.74 },
  { title: 'PerioDSL 2.0 快录与签名扩展', start: 104.2 },
  { title: '自动保存、撤销、合并检查与同步', start: 126.58 },
  { title: '当次统计、PRA 参考分层与双栏趋势', start: 151.14 },
  { title: 'A4 一页打印 v4', start: 186.64 },
  { title: '移动端二维码交换与扫码枪', start: 207.14 },
  { title: '.perio 档案包、后台管理与开发文档', start: 229.67 },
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
    <div className="vcard">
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
        >
          <track kind="captions" srcLang="zh-CN" label="中文字幕" src="/videos/tutorial-full.zh.vtt" default />
        </video>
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
        <b>使用指导（完整版 · 10 章）</b>
        <span>4 分 24 秒 · 约 6.0 MB · 纯中文旁白 · 含字幕</span>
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
      <div className="vnote">按需点击加载；纯中文旁白无背景音乐；管理员 /admin/ 与医生工作台角色互斥。</div>
    </div>
  );
}

interface DownloadItem {
  kind: 'desktop' | 'client' | 'server' | 'android' | 'extension';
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
  const pathname = window.location.pathname;
  if (/^\/(terms|privacy)(\/en)?\/?$/.test(pathname)) {
    return <LegalPage pathname={pathname} />;
  }
  if (/^\/faq\/?$/.test(pathname)) {
    return <FaqPage />;
  }
  if (/^\/plugin\/?$/.test(pathname)) {
    return <PluginPage />;
  }
  if (/^\/dsl(\/en)?\/?$/.test(pathname)) {
    return <DslPage pathname={pathname} />;
  }
  if (/^\/docs(\/.*)?$/.test(pathname)) {
    return <DocsPage pathname={pathname} />;
  }

  const clientPkg = downloads.client || downloads.desktop;

  return (
    <>
      <SiteHeader currentPath="/" />

      <main>
        {/* Scheme B Hero: Centered editorial headline + full-width real chart */}
        <div className="hero">
          <div className="hero-b">
            <span className="tag">
              <i className="tag-dot" aria-hidden="true" />
              为牙周专科医生打造的记录与统计工具
            </span>
            <h1>
              牙周检查，录得快、<em>看得清</em>
            </h1>
            <p className="sub">
              全口 32 牙六位点 PD、GM、BOP、PI、MOB、FURC 与可选 KTW、SUP，游标跟随连录；内置 PerioDSL 2.0 确定性文本、当次统计、PRA 参考分层与双栏复查趋势，A4 一页打印。
            </p>
            <div className="cta">
              <a className="primary" href={APP_URL}>
                免费开始使用
              </a>
              <a className="ghost" href={DOWNLOADS_URL}>
                下载客户端 / 服务端
              </a>
            </div>
            <div className="hero-pills" aria-label="示例病例关键指标">
              <span className="mini-pill">
                虚拟病例 <b>{DEMO_SUMMARY.date}</b>
              </span>
              <span className="mini-pill">
                PD 均值 <b>{DEMO_SUMMARY.pdMean}mm</b>
              </span>
              <span className="mini-pill">
                BOP <b>{DEMO_SUMMARY.bopPercent}%</b>
              </span>
              <span className="mini-pill">
                SUP <b>{DEMO_SUMMARY.supPercent}%</b>
              </span>
              <span className="mini-pill">
                PRA <b>{DEMO_SUMMARY.praOverallLabel}（参考）</b>
              </span>
            </div>
            <div className="shot shot-wide">
              <LightboxImage
                png="/chart.png"
                webp="/chart.webp"
                alt={`牙周检查表全口六位点与游标高亮（${DEMO_SUMMARY.patientLabel} · ${DEMO_SUMMARY.date}）`}
                width={1864}
                height={2312}
                priority
                caption={`点击放大查看 192 位点细节 · ${DEMO_SUMMARY.patientLabel}（${DEMO_SUMMARY.recordNo}，非真实患者记录）`}
              />
            </div>
            <p className="note">
              网页端注册即用 · 客户端本地离线或登录同步 · 可内网自部署
            </p>
          </div>
        </div>

        {/* Promo video band */}
        <section id="promo" className="promo-sec">
          <div className="promo-band">
            <div>
              <div className="kicker promo-kicker">PROMO VIDEO</div>
              <h2 className="promo-title">快速看懂 PerioChart</h2>
              <p className="promo-lead">
                八项指标一张表录完、游标跟随与录入顺序自定义、PerioDSL 2.0、当次统计与 PRA 参考分层、双栏趋势与 A4 一页打印——牙周检查，快人一步。
              </p>
              <div className="promo-chips">
                <span className="promo-chip">按需点击加载</span>
                <span className="promo-chip">无真人患者</span>
                <span className="promo-chip">虚拟示例数据</span>
              </div>
              <a className="promo-link" href="#videos">
                查看完整使用指导视频 →
              </a>
            </div>
            <VideoCard
              src="/videos/promo.mp4"
              poster="/videos/promo-poster.jpg"
              captions="/videos/promo.zh.vtt"
              title="PerioChart 2.0 宣传片"
              meta="48 秒 · 约 4.3 MB · 含字幕"
              note="动态青色毛玻璃氛围镜头与真实组件录屏（含实时游标跟随）混剪，配中文旁白、轻快明亮 120 BPM 原创 BGM 与 WebVTT 字幕。"
              dark
            />
          </div>
        </section>

        {/* Clinical 4-step workflow (#workflow + #features anchor compatibility) */}
        <section id="workflow">
          <div id="features" />
          <div className="kicker">CLINICAL WORKFLOW</div>
          <h2>从录入到复查，四步闭环</h2>
          <p className="lead">
            每一步截图与数字均源自同一份脱敏虚拟病例（{DEMO_SUMMARY.recordNo}），跨图 100% 自洽。
          </p>

          {/* Step 01 */}
          <div className="step-head">
            <span className="step-no">STEP 01 · 录入与规范</span>
            <h3>顺手快录，用结构化语言无损表达</h3>
            <p>
              录入游标实时高亮整牙列与当前指标行；设置中可预设八项默认录入指标、自定义走位顺序与管理可选签名扩展目录，PerioDSL 2.0 让快录与文本读写统一无损。
            </p>
          </div>
          <div className="wf-grid-2" style={{ marginBottom: 56 }}>
            <div className="frame">
              <div className="frame-head">
                <h4>个人设置、录入顺序与扩展目录</h4>
                <span className="demo-pill">真实设置界面</span>
              </div>
              <LightboxImage
                png="/settings.png"
                webp="/settings.webp"
                alt="个人设置、八项默认录入指标、录入顺序自定义与 DSL 扩展目录入口"
                width={1960}
                height={4024}
                caption="点击放大查看完整设置项与录入走位预览"
              />
            </div>
            <div className="frame">
              <div className="frame-head">
                <h4>PerioDSL 2.0 紧凑文本</h4>
                <span className="demo-pill">strict 严格校验通过</span>
              </div>
              <p className="frame-copy">
                内置核心语法无损序列化全口检查表：空（<code>_</code>）≠ 0，支持{' '}
                <code>preset normal</code>（<code>pd=212</code>，<code>gm=-2,-1,-2</code>）、相对增减与签名{' '}
                <code>.pdslx</code> 可选扩展目录（仅供教学、演示与模拟）。
              </p>
              <pre className="dsl-pre">{`${DEMO_SUMMARY.compactDslSnippet}\n# …（由 serializeChartToDsl 实时导出，共 ${DEMO_SUMMARY.compactDslLines} 行）`}</pre>
              <a className="text-link" href="/dsl">
                查看 PerioDSL 2.0 双语文档与规范 →
              </a>
            </div>
          </div>

          {/* Step 02 */}
          <div className="step-head">
            <span className="step-no">STEP 02 · 当次汇总</span>
            <h3>录完即得当次统计与 PRA 参考分层</h3>
            <p>
              当次结果与首屏检查表完全一致：PD 均值 {DEMO_SUMMARY.pdMean}mm、BOP{' '}
              {DEMO_SUMMARY.bopPercent}%（{DEMO_SUMMARY.bopSites}/{DEMO_SUMMARY.bopTotalSites}）、PD≥5 共{' '}
              {DEMO_SUMMARY.pd5Plus} 位点、缺失牙 {DEMO_SUMMARY.missingTeeth} 颗、KTW 覆盖{' '}
              {DEMO_SUMMARY.ktwRecordedTeeth}/{DEMO_SUMMARY.ktwEligibleTeeth}。
            </p>
          </div>
          <div className="wf-grid-2" style={{ marginBottom: 56 }}>
            <div className="frame">
              <div className="frame-head">
                <h4>当次统计（{DEMO_SUMMARY.date}）</h4>
                <span className="demo-pill">{DEMO_SUMMARY.patientLabel}</span>
              </div>
              <LightboxImage
                png="/stats-current.png"
                webp="/stats-current.webp"
                alt={`当次统计（${DEMO_SUMMARY.patientLabel} · ${DEMO_SUMMARY.date}）`}
                width={1960}
                height={1244}
                caption="含 PD 四色分布、BOP/PCR 环、KTW、SUP 与简化 PSR 六分区"
              />
            </div>
            <div className="frame">
              <div className="frame-head">
                <h4>PRA 风险因素参考分层</h4>
                <span className={`pra-badge ${DEMO_SUMMARY.praOverall}`}>
                  {DEMO_SUMMARY.praOverallLabel}（参考）
                </span>
              </div>
              <div className="pra-grid">
                <LightboxImage
                  png="/pra-radar.png"
                  webp="/pra-radar.webp"
                  alt={`PRA 参考分层雷达图（${DEMO_SUMMARY.patientLabel} · ${DEMO_SUMMARY.praOverallLabel}）`}
                  width={840}
                  height={720}
                />
                <div>
                  <table className="pra-table">
                    <tbody>
                      {DEMO_SUMMARY.praRows.map((row) => (
                        <tr key={row.key}>
                          <td>{row.label}</td>
                          <td>{row.value}</td>
                          <td
                            className={`lv ${
                              row.level === 'high'
                                ? 'lv-high'
                                : row.level === 'moderate'
                                  ? 'lv-mid'
                                  : 'lv-low'
                            }`}
                          >
                            {row.levelText}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="pra-recall">
                    <b>文献建议复查间隔参考：{DEMO_SUMMARY.recallMonths} 个月</b>
                    <br />
                    <span>按虚拟检查日期推算：{DEMO_SUMMARY.recallDate} 前（非临床医嘱）</span>
                  </div>
                </div>
              </div>
              <p className="pra-disclaimer">
                基于 Lang &amp; Tonetti 文献模型的风险因素参考分层与复查间隔参考，不构成诊断或治疗建议；临床决策由医生结合检查判断。
              </p>
            </div>
          </div>

          {/* Step 03 */}
          <div className="step-head">
            <span className="step-no">STEP 03 · 复查追踪</span>
            <h3>双栏指标变化，点选单牙追踪历次对照</h3>
            <p>
              顶部精简指标带汇总历次趋势，左侧切换检查日期，右侧只读牙位图点击单牙即可高亮游标框并展开单牙对比（示例 16 牙最深 PD：
              {DEMO_SUMMARY.tooth16MaxPdSeries.join(' → ')} mm）。
            </p>
          </div>
          <div className="frame" style={{ marginBottom: 56 }}>
            <div className="frame-head">
              <h4>指标变化双栏工作台 &amp; 单牙历次对比</h4>
              <span className="demo-pill">3 次复查时间线 · 虚拟病例</span>
            </div>
            <LightboxImage
              png="/stats-trends.png"
              webp="/stats-trends.webp"
              alt={`指标变化双栏工作台与单牙 16 历次对比（${DEMO_SUMMARY.patientLabel}）`}
              width={2304}
              height={3684}
              caption="点击放大查看 9 项趋势卡、16 牙游标框与历次对比表"
            />
          </div>

          {/* Step 04 */}
          <div className="step-head">
            <span className="step-no">STEP 04 · 打印与协同</span>
            <h3>A4 一页成表，多端数据在自己手里</h3>
            <p>从单机诊室电脑到内网多人自部署，全流程注重数据隔离、脱敏与可备份。</p>
          </div>
          <div className="wf-grid-4">
            <div className="card">
              <i>⎙</i>
              <h3>A4 打印 v4</h3>
              <p>检查表、推导 CAL 行、当次统计与 PRA 参考分层一页纯白排版；桌面端自绘预览单弹窗控制。</p>
            </div>
            <div className="card">
              <i>⧉</i>
              <h3>合并检查落库</h3>
              <p>多次检查可合并为独立视图（读时派生），打印与趋势只计算合并项不重复计数。</p>
            </div>
            <div className="card">
              <i>▦</i>
              <h3>二维码与移动辅助</h3>
              <p>Android 端本机离线转写（SenseVoice）+ 自配 LLM 转 PerioDSL 2.0，二维码 v3 扫码带入。</p>
            </div>
            <div className="card">
              <i>⚿</i>
              <h3>同步与独立后台</h3>
              <p>桌面离线 SQLite 或登录双向增量同步；独立 /admin/ 角色互斥管理、自动备份恢复与 SSO。</p>
            </div>
          </div>
        </section>

        {/* Tutorial videos */}
        <section id="videos">
          <div className="kicker">VIDEOS</div>
          <h2>使用指导</h2>
          <p className="lead">完整流程一支看完，点击下方标签直达对应章节</p>
          <div className="tutorial-wrap">
            <TutorialVideo />
          </div>
        </section>

        {/* Editions & downloads */}
        <section id="editions">
          <div className="kicker">EDITIONS</div>
          <h2>选择适合你的版本</h2>
          <p className="lead">
            网页即开即用、Windows 离线或双向同步、内网自部署（Docker 或 Windows 一体服务）、Android 辅助录入
          </p>
          <div className="versions">
            <div className="ver hot">
              <h3>网页版</h3>
              <p>打开浏览器即用，多设备同步。</p>
              <ul>
                <li>注册账号，各医生数据隔离</li>
                <li>支持 Gingiva / Course SSO 登录</li>
                <li>免安装、随发版自动更新</li>
              </ul>
              <a href={APP_URL}>进入工作台 →</a>
            </div>
            <div className="ver">
              <h3>Windows 客户端 / 服务端</h3>
              <p>诊室电脑离线录，或局域网多人共享。</p>
              <ul>
                <li>Client 离线 SQLite，可绑账号同步</li>
                <li>Server 一体包，免 Docker</li>
                <li>支持插件本机协议唤起</li>
              </ul>
              <div className="dl-btns">
                {clientPkg ? (
                  <a href={clientPkg.url}>
                    下载 Client{clientPkg.version ? ` v${clientPkg.version}` : ''}（
                    {formatSize(clientPkg.size)}）
                  </a>
                ) : (
                  <span className="dl-none">Client 暂未上传</span>
                )}
                {downloads.server ? (
                  <a href={downloads.server.url}>
                    下载 Server{downloads.server.version ? ` v${downloads.server.version}` : ''}（
                    {formatSize(downloads.server.size)}）
                  </a>
                ) : (
                  <span className="dl-none">Server 暂未上传</span>
                )}
              </div>
            </div>
            <div className="ver">
              <h3>自部署与管理后台</h3>
              <p>数据留在自有服务器或受控内网。</p>
              <ul>
                <li>Docker Compose 三服务部署</li>
                <li>独立 /admin/ 角色互斥管理</li>
                <li>自动备份、校验与一键恢复</li>
              </ul>
              <a href={`${REPO_URL}/releases`}>查看 Release 与部署文件 →</a>
            </div>
            <div className="ver">
              <h3>辅助录入工具（Android）</h3>
              <p>随身录入，生成二维码回传桌面/网页。</p>
              <ul>
                <li>本机离线中文转写（SenseVoice）</li>
                <li>自配 LLM 转 PerioDSL 2.0 填表</li>
                <li>数据存本地，二维码 v3 交换</li>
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

          <div className="npm-bar">
            <div>
              <b>开发者接入：</b>
              <code>@kqstone/perio-chart@2.0.0</code>（MIT）· 内置确定性 <code>/dsl</code> 子路径与扩展规范
            </div>
            <div className="npm-bar-links">
              <a href="/docs">查看开发文档 →</a>
              <a href="/dsl">PerioDSL 2.0 速查 →</a>
            </div>
          </div>
        </section>

        <div className="banner">
          <div className="banner-in">
            <h2>现在就开始记录第一张牙周表</h2>
            <p>网页端注册即用 · 客户端可本地离线或同步 · 支持自部署与内网管理</p>
            <a href={APP_URL}>免费开始使用</a>
          </div>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
