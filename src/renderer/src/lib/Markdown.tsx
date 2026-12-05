// Claude・Muse Code の返事は文字として扱い、よく使う書式（見出し・箇条書き・太字・コード）だけ組み立てる。
// HTML としては読まない（外から来た文字列を innerHTML に入れない）。
import type { ReactNode } from 'react';

type Block =
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'p'; lines: string[] }
  | { t: 'h'; text: string }
  | { t: 'pre'; text: string };

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    out.push(tok.startsWith('**') ? <strong key={m.index}>{tok.slice(2, -2)}</strong> : <code key={m.index}>{tok.slice(1, -1)}</code>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  String(text).split(/```[^\n]*\n?/).forEach((part, i) => {
    if (i % 2 === 1) { blocks.push({ t: 'pre', text: part.replace(/\n$/, '') }); return; }
    let list: { t: 'ul' | 'ol'; items: string[] } | null = null;
    let para: { t: 'p'; lines: string[] } | null = null;
    for (const raw of part.split('\n')) {
      const line = raw.replace(/\s+$/, '');
      const bullet = line.match(/^\s*(?:[-*・])\s+(.*)$/);
      const num = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      const head = line.match(/^#{1,6}\s+(.*)$/);
      if (bullet || num) {
        const tag = bullet ? 'ul' : 'ol';
        if (!list || list.t !== tag) { list = { t: tag, items: [] }; blocks.push(list); }
        list.items.push(bullet ? bullet[1] : (num as RegExpMatchArray)[2]);
        para = null;
        continue;
      }
      list = null;
      if (!line.trim()) { para = null; continue; }
      if (head) { blocks.push({ t: 'h', text: head[1] }); para = null; continue; }
      if (!para) { para = { t: 'p', lines: [] }; blocks.push(para); }
      para.lines.push(line);
    }
  });
  return blocks;
}

export function Markdown({ text }: { text: string }) {
  return (
    <>
      {parseBlocks(text).map((b, i) => {
        switch (b.t) {
          case 'pre': return <pre key={i}><code>{b.text}</code></pre>;
          case 'h': return <div key={i} className="h">{inline(b.text)}</div>;
          case 'ul': return <ul key={i}>{b.items.map((x, j) => <li key={j}>{inline(x)}</li>)}</ul>;
          case 'ol': return <ol key={i}>{b.items.map((x, j) => <li key={j}>{inline(x)}</li>)}</ol>;
          default: return <p key={i}>{b.lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l)}</span>)}</p>;
        }
      })}
    </>
  );
}
