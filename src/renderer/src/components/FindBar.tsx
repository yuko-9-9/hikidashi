// 会話の中を探す（⌘F）。見つかった文字に色を付ける（CSS の Highlight を使い、画面の中身は書き換えない）。
// Enter・↓で次、Shift+Enter・↑で前、Esc で閉じる。会話が増えたら（返事の途中など）数え直す。
// 色は文書に1つずつしか付けられないので、開いている探す欄は1つだけにする（ほかの欄が開いたら、前のは色を消す）。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const MAX_HITS = 2000;
let owner = 0;   // いま色を付けている探す欄
let seq = 0;

function clearMarks(): void {
  try { CSS.highlights.delete('find-hit'); CSS.highlights.delete('find-cur'); } catch { /* 色を付けられない環境では何もしない */ }
}

// root の中の、画面に出ている文字から q を探す（大文字・小文字は区別しない。文字の区切りをまたぐものは探さない）
export function findRanges(root: HTMLElement, q: string): Range[] {
  const needle = q.toLowerCase();
  if (!needle) return [];
  const out: Range[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n && out.length < MAX_HITS; n = walk.nextNode()) {
    const text = n.nodeValue || '';
    const el = n.parentElement;
    if (!text.trim() || !el || el.closest('[data-nofind]') || !el.getClientRects().length) continue;
    const hay = text.toLowerCase();
    if (hay.length !== text.length) continue;   // 小文字にすると長さが変わる文字があるときは探さない（位置がずれるため）
    for (let i = hay.indexOf(needle); i >= 0 && out.length < MAX_HITS; i = hay.indexOf(needle, i + needle.length)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + needle.length);
      out.push(r);
    }
  }
  return out;
}

export function FindBar({ root, onClose }: { root: RefObject<HTMLElement | null>; onClose(): void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const [tick, setTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const want = useRef(false);   // 次に数え直したら、いまの1つが見えるように送る（打ったとき）
  const me = useRef(0);
  if (!me.current) me.current = ++seq;

  useEffect(() => {
    owner = me.current;
    inputRef.current?.focus();
    return () => { if (owner === me.current) { clearMarks(); owner = 0; } };
  }, []);
  // 会話が増えたり変わったりしたら、少し待って数え直す
  useEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    let t: ReturnType<typeof setTimeout> | undefined;
    const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 250); });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { mo.disconnect(); clearTimeout(t); };
  }, [root]);
  useLayoutEffect(() => {
    const el = root.current;
    const next = el ? findRanges(el, q.trim()) : [];
    setHits(next);
    setAt((i) => (next.length ? Math.min(i, next.length - 1) : 0));
  }, [q, tick, root]);
  // 色を付ける（打ったあとは、いまの1つが見えるように送る）
  useEffect(() => {
    owner = me.current;
    try {
      CSS.highlights.set('find-hit', new Highlight(...hits));
      if (hits[at]) CSS.highlights.set('find-cur', new Highlight(hits[at])); else CSS.highlights.delete('find-cur');
    } catch { /* 色を付けられない環境では、数だけ出す */ }
    if (want.current && hits[at]) { want.current = false; show(at); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hits, at]);
  const show = (i: number) => {
    const el = root.current;
    const r = hits[i];
    if (!el || !r) return;
    const box = r.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    if (box.top < view.top + 24 || box.bottom > view.bottom - 24) el.scrollTop += box.top - view.top - view.height / 2;
  };
  const move = (d: number) => {
    if (!hits.length) return;
    const i = (at + d + hits.length) % hits.length;
    setAt(i);
    show(i);
  };

  const word = q.trim();
  return (
    <div className="find-bar" role="search" data-nofind>
      <input ref={inputRef} type="search" placeholder="会話の中を探す" aria-label="会話の中を探す" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); want.current = true; }}
        onFocus={() => setTick((x) => x + 1)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          else if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); move(e.shiftKey && e.key === 'Enter' ? -1 : 1); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        }} />
      <span className="find-n" aria-live="polite">{!word ? '' : hits.length ? `${at + 1} / ${hits.length}${hits.length >= MAX_HITS ? '+' : ''}` : '見つかりません'}</span>
      <button className="btn small" type="button" disabled={!hits.length} aria-label="前を探す" title="前（Shift+Enter）" onClick={() => move(-1)}>↑</button>
      <button className="btn small" type="button" disabled={!hits.length} aria-label="次を探す" title="次（Enter）" onClick={() => move(1)}>↓</button>
      <button className="btn small" type="button" aria-label="探すのをやめる" title="閉じる（Esc）" onClick={onClose}>×</button>
    </div>
  );
}

// ⌘F で開く（その会話が画面に出ているときだけ）。開いていたら、入っている文字を選び直す
export function useFindKey(root: RefObject<HTMLElement | null>, open: () => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== 'f') return;
      const el = root.current;
      if (!el || !el.getClientRects().length) return;
      e.preventDefault();
      openRef.current();
      const input = el.parentElement?.querySelector<HTMLInputElement>('.find-bar input');
      if (input) { input.focus(); input.select(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [root]);
}
