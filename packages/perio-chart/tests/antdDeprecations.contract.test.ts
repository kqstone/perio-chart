import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../src');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : walk(full);
    return full.endsWith('.tsx') && !full.includes('.test.') ? [full] : [];
  });

// antd 6 deprecated APIs (keeps console clean)
const banned: [string, RegExp][] = [
  ['Space direction -> orientation', /<Space(?:\.Compact)?\b[^>]*\sdirection=/],
  ['Alert message -> title', /<Alert\b[^>]*\smessage=/],
  ['Spin tip -> description', /<Spin\b[^>]*\stip=/],
  ['destroyOnClose -> destroyOnHidden', /\bdestroyOnClose\b/],
  ['maskClosable -> mask.closable', /\bmaskClosable\b/],
  ['Tabs tabPosition -> tabPlacement', /<Tabs\b[^>]*\stabPosition=/],
  ['Progress trailColor -> railColor', /\btrailColor=/],
  ['overlayInnerStyle/overlayClassName -> styles/classNames', /\boverlay(?:InnerStyle|ClassName)=/],
  ['Statistic valueStyle -> styles.content', /\bvalueStyle=/],
];

describe('antd 6 deprecated API contract', () => {
  const files = walk(root);
  it.each(banned)('does not use %s', (_name, re) => {
    const hits = files.filter((file) => re.test(readFileSync(file, 'utf8')));
    expect(hits).toEqual([]);
  });
});
