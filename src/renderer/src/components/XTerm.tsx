// アプリの中の端末（Muse Code とログイン用）。中身は裏方の node-pty とつながっている。
import { useEffect, useImperativeHandle, useRef } from 'react';
import type { Ref } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TermId, TermStartOpts } from '../../../shared/types';
import { desk } from '../lib/format';

export interface TermHandle {
  start(opts: TermStartOpts): Promise<boolean>;
  kill(): Promise<void>;
  clear(): void;
  focus(): void;
  refit(): void;
  isRunning(): boolean;
}

const cssVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const termTheme = () => ({ background: cssVar('--term-bg'), foreground: cssVar('--term-fg'), cursor: cssVar('--term-cursor'), selectionBackground: 'rgba(151,177,205,.35)' });

export function XTerm({ id, ref, onExit }: { id: TermId; ref?: Ref<TermHandle>; onExit?: (code: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const inst = useRef<{ t: Terminal; fit: FitAddon } | null>(null);
  const running = useRef(false);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;

  const refit = () => {
    const x = inst.current;
    if (!x) return;
    try { x.fit.fit(); desk().term.resize(id, x.t.cols, x.t.rows); } catch { /* 非表示中 */ }
  };

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const t = new Terminal({ fontFamily: cssVar('--term-mono'), fontSize: 13, lineHeight: 1.2, cursorBlink: true, theme: termTheme(), scrollback: 5000 });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(el);
    inst.current = { t, fit };
    const input = t.onData((d) => desk().term.write(id, d));
    const ro = new ResizeObserver(() => refit());
    ro.observe(el);
    const offData = desk().term.onData(({ id: tid, data }) => { if (tid === id) t.write(data); });
    const offExit = desk().term.onExit(({ id: tid, exitCode }) => {
      if (tid !== id) return;
      running.current = false;
      t.write(`\r\n[終了しました（${exitCode}）]\r\n`);
      onExitRef.current?.(exitCode);
    });
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => { t.options.theme = termTheme(); };
    mq.addEventListener('change', onScheme);
    return () => {
      mq.removeEventListener('change', onScheme);
      offData(); offExit(); ro.disconnect(); input.dispose(); t.dispose();
      inst.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useImperativeHandle(ref, () => ({
    async start(opts) {
      const x = inst.current;
      if (!x) return false;
      refit();
      const r = await desk().term.start(id, { ...opts, cols: x.t.cols, rows: x.t.rows });
      if (!r.ok) { x.t.write(`\r\n${r.message || '端末を開けませんでした。'}\r\n`); return false; }
      running.current = true;
      x.t.focus();
      return true;
    },
    async kill() { await desk().term.kill(id); },
    clear() { inst.current?.t.clear(); },
    focus() { inst.current?.t.focus(); },
    refit,
    isRunning: () => running.current,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [id]);

  return <div className="term" id={`term-${id}`} ref={box} />;
}
