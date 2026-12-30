import { DEFAULT_DSL_LIMITS } from './constants';
import type { DslDiagnostic, DslLimits, DslParseMode } from './types';

export interface LexToken {
  text: string;
  line: number;
  /** 1-based inclusive start column in the normalized line. */
  column: number;
  /** 1-based exclusive end column in the normalized line. */
  endColumn: number;
}

export interface LexLine {
  line: number;
  raw: string;
  tokens: LexToken[];
}

export interface LexResult {
  lines: LexLine[];
  diagnostics: DslDiagnostic[];
  limitExceeded: boolean;
}

const FULLWIDTH_MAP: Readonly<Record<string, string>> = {
  '：': ':',
  '，': ',',
  '；': ';',
  '＝': '=',
  '＋': '+',
  '－': '-',
  '—': '-',
  '–': '-',
  '／': '/',
  '！': '!',
  '．': '.',
  '（': '(',
  '）': ')',
  '＞': '>',
  '＜': '<',
  '～': '~',
  '　': ' ',
};

function normalizeLenientLine(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    out += FULLWIDTH_MAP[ch] ?? ch;
  }
  return out;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v';
}

/**
 * Hand-written finite-state lexer for PerioDSL 2.0.
 * Enforces hard byte and line limits before tokenization.
 * Strips `#` comments and tracks exact 1-based line/column positions.
 * In `lenient` mode only, strips Markdown code fences (keeping line numbers)
 * and normalizes full-width Chinese punctuation.
 */
export function lexPerioDsl(
  rawText: string,
  options?: { mode?: DslParseMode; limits?: DslLimits },
): LexResult {
  const mode = options?.mode ?? 'strict';
  const maxBytes = options?.limits?.maxBytes ?? DEFAULT_DSL_LIMITS.maxBytes;
  const maxLines = options?.limits?.maxLines ?? DEFAULT_DSL_LIMITS.maxLines;

  const byteLen = utf8ByteLength(rawText);
  if (byteLen > maxBytes) {
    return {
      lines: [],
      limitExceeded: true,
      diagnostics: [
        {
          code: 'INPUT_LIMIT_EXCEEDED',
          severity: 'error',
          line: 1,
          column: 1,
          expected: `<= ${maxBytes} bytes`,
          actual: `${byteLen} bytes`,
          message: `DSL 输入体积（${byteLen} 字节）超过上限（${maxBytes} 字节），已拒绝解析`,
          fixSuggestion: '请拆分批量指令，确保单次输入不超过 64KB',
        },
      ],
    };
  }

  // Normalize CRLF/CR to LF and count lines without allocating excessive intermediate arrays.
  const rawLines = rawText.replace(/\r\n?/g, '\n').split('\n');
  if (rawLines.length > maxLines) {
    return {
      lines: [],
      limitExceeded: true,
      diagnostics: [
        {
          code: 'INPUT_LIMIT_EXCEEDED',
          severity: 'error',
          line: maxLines + 1,
          column: 1,
          expected: `<= ${maxLines} lines`,
          actual: `${rawLines.length} lines`,
          message: `DSL 行数（${rawLines.length} 行）超过上限（${maxLines} 行），已拒绝解析`,
          fixSuggestion: '请合并重复牙位或拆分提交，确保单次输入不超过 1000 行',
        },
      ],
    };
  }

  const lines: LexLine[] = [];
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNum = idx + 1;
    let lineText = rawLines[idx];

    if (mode === 'lenient') {
      const trimmedStart = lineText.trimStart();
      if (trimmedStart.startsWith('```')) {
        // Skip Markdown code fence line while preserving original 1-based line numbers.
        continue;
      }
      lineText = normalizeLenientLine(lineText);
    }

    // Finite-state scan: strip `#` comments and split into positioned tokens.
    const tokens: LexToken[] = [];
    let pos = 0;
    const len = lineText.length;

    while (pos < len) {
      while (pos < len && isWhitespace(lineText[pos])) pos += 1;
      if (pos >= len) break;

      const ch = lineText[pos];
      if (ch === '#') {
        break; // comment runs to EOL
      }

      const start = pos;
      // Treat ':' as a standalone separator when attached to the end of a token in `seq ...:`
      // so `seq pd 16-14 b: 323` and `seq pd 16-14 b : 323` tokenize identically.
      while (pos < len && !isWhitespace(lineText[pos]) && lineText[pos] !== '#') {
        if (lineText[pos] === ':') {
          if (pos === start) pos += 1;
          break;
        }
        pos += 1;
      }

      const text = lineText.slice(start, pos);
      if (text.length > 0) {
        tokens.push({
          text,
          line: lineNum,
          column: start + 1,
          endColumn: pos + 1,
        });
      }
    }

    // Tolerate trailing semicolon `;` on a statement line.
    while (tokens.length > 0 && tokens[tokens.length - 1].text === ';') {
      tokens.pop();
    }
    if (tokens.length > 0) {
      const last = tokens[tokens.length - 1];
      if (last.text.length > 1 && last.text.endsWith(';')) {
        last.text = last.text.slice(0, -1);
        last.endColumn -= 1;
      }
    }

    if (tokens.length > 0) {
      lines.push({
        line: lineNum,
        raw: lineText,
        tokens,
      });
    }
  }

  return {
    lines,
    diagnostics: [],
    limitExceeded: false,
  };
}
