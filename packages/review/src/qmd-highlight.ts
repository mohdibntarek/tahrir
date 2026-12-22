import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import diff from 'highlight.js/lib/languages/diff';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import julia from 'highlight.js/lib/languages/julia';
import python from 'highlight.js/lib/languages/python';
import r from 'highlight.js/lib/languages/r';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import yaml from 'highlight.js/lib/languages/yaml';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('julia', julia);
hljs.registerLanguage('python', python);
hljs.registerLanguage('r', r);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('yaml', yaml);

const LANGUAGE_ALIASES: Record<string, string> = {
  py: 'python',
  python: 'python',
  r: 'r',
  julia: 'julia',
  jl: 'julia',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  js: 'javascript',
  javascript: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  diff: 'diff',
  patch: 'diff',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const INLINE_RE =
  /(`+)([\s\S]*?)\1|<!--[\s\S]*?-->|\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+\$|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|!?\[[^\]\n]*\]\([^)\n]*\)|@[A-Za-z][\w:-]*|\{#[^}\n]+\}|\{\.[^}\n]+\}/g;

function highlightInline(line: string): string {
  let result = '';
  let last = 0;
  for (const match of line.matchAll(INLINE_RE)) {
    const start = match.index ?? 0;
    if (start > last) result += escapeHtml(line.slice(last, start));
    const token = match[0];
    let cls = 'hljs-symbol';
    if (token.startsWith('`')) cls = 'hljs-code';
    else if (token.startsWith('<!--')) cls = 'hljs-comment';
    else if (token.startsWith('$')) cls = 'hljs-meta';
    else if (token.startsWith('**') || token.startsWith('__')) cls = 'hljs-strong';
    else if (token.startsWith('*') || token.startsWith('_')) cls = 'hljs-emphasis';
    else if (token.includes('](') || token.startsWith('![')) cls = 'hljs-link';
    else if (token.startsWith('{')) cls = 'hljs-attr';
    result += `<span class="${cls}">${escapeHtml(token)}</span>`;
    last = start + token.length;
  }
  if (last < line.length) result += escapeHtml(line.slice(last));
  return result;
}

function highlightMarkdownLine(line: string): string {
  const heading = line.match(/^(\s{0,3})(#{1,6})(\s+)(.*)$/);
  if (heading) {
    return `${escapeHtml(heading[1])}<span class="hljs-meta">${heading[2]}</span>${escapeHtml(
      heading[3],
    )}<span class="hljs-section">${highlightInline(heading[4])}</span>`;
  }
  const list = line.match(/^(\s*)([-*+]|\d+\.)(\s+)(.*)$/);
  if (list) {
    return `${escapeHtml(list[1])}<span class="hljs-bullet">${escapeHtml(list[2])}</span>${escapeHtml(
      list[3],
    )}${highlightInline(list[4])}`;
  }
  const quote = line.match(/^(\s*(?:>\s?)+)(.*)$/);
  if (quote) {
    return `<span class="hljs-quote">${escapeHtml(quote[1])}</span>${highlightInline(quote[2])}`;
  }
  if (/^\s*\|.*\|\s*$/.test(line)) {
    return `<span class="hljs-table">${highlightInline(line)}</span>`;
  }
  if (/^\s*(\$\$|\\\[|\\\])/.test(line)) {
    return `<span class="hljs-meta">${highlightInline(line)}</span>`;
  }
  return highlightInline(line);
}

function languageFromInfo(info: string): string {
  const match = info.match(/\{?\s*\.?([A-Za-z][\w+-]*)/);
  if (!match) return '';
  const name = match[1].toLowerCase();
  return LANGUAGE_ALIASES[name] ?? '';
}

export function highlightQmd(source: string): string {
  const lines = source.split('\n');
  const out: string[] = [];
  let i = 0;

  if (lines[0]?.trim() === '---') {
    let j = 1;
    while (j < lines.length && !['---', '...'].includes(lines[j].trim())) j += 1;
    if (j < lines.length) {
      const block = lines.slice(0, j + 1).join('\n');
      out.push(hljs.highlight(block, { language: 'yaml', ignoreIllegals: true }).value);
      i = j + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const [, indent, marker, info] = fence;
      const fenceChar = marker[0];
      const fenceLength = marker.length;
      out.push(
        `${escapeHtml(indent)}<span class="hljs-meta">${escapeHtml(marker)}</span><span class="hljs-title">${escapeHtml(
          info,
        )}</span>`,
      );
      i += 1;
      const codeLines: string[] = [];
      let closed = false;
      while (i < lines.length) {
        const close = lines[i].match(new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLength},}\\s*$`));
        if (close) {
          closed = true;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      if (codeLines.length > 0) {
        const code = codeLines.join('\n');
        const language = languageFromInfo(info);
        if (language && hljs.getLanguage(language)) {
          out.push(hljs.highlight(code, { language, ignoreIllegals: true }).value);
        } else {
          out.push(escapeHtml(code));
        }
      }
      if (closed) {
        out.push(`<span class="hljs-meta">${escapeHtml(lines[i])}</span>`);
        i += 1;
      }
      continue;
    }
    out.push(highlightMarkdownLine(line));
    i += 1;
  }

  return out.join('\n');
}
