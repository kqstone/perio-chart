import { useState } from 'react';

export function CodeBlock({
  code,
  label = '代码',
  id,
}: {
  code: string;
  label?: string;
  id?: string;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="docs-code-wrap" id={id}>
      <div className="docs-code-bar">
        <span className="docs-code-lang">{label}</span>
        <button
          type="button"
          className="dsl-copy-btn docs-copy-btn"
          onClick={onCopy}
          aria-live="polite"
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="docs-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}
