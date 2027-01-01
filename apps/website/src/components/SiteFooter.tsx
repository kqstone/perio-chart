const REPO_URL = 'https://github.com/kqstone/perio-chart';

export function SiteFooter({ en = false }: { en?: boolean }) {
  return (
    <footer className="site-footer">
      <div className="foot">
        <span>© 2026 PerioChart</span>
        <a href="/dsl">DSL</a>
        <a href="/plugin">{en ? 'Plugin' : '插件'}</a>
        <a href="/docs">{en ? 'Dev Docs' : '开发文档'}</a>
        <a href="/faq">FAQ</a>
        <a href={en ? '/terms/en' : '/terms'}>{en ? 'Terms' : '用户协议'}</a>
        <a href={en ? '/privacy/en' : '/privacy'}>{en ? 'Privacy' : '隐私政策'}</a>
        <a href={`${REPO_URL}#readme`}>{en ? 'GitHub README' : '使用说明'}</a>
        <a href={`${REPO_URL}/releases`}>{en ? 'Releases' : '更新日志'}</a>
        <a href={REPO_URL}>GitHub</a>
        <div className="sp" />
        <span className="foot-note">
          {en
            ? 'Recording & statistics tool · Not a medical device · periochart.gingiva.top'
            : '记录与统计工具 · 非医疗器械 · 示例均为虚拟数据 · periochart.gingiva.top'}
        </span>
      </div>
    </footer>
  );
}
