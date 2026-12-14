// 「ターミナル」のタブ：Hikidashi の中で使うシェル（ふだんのターミナルと同じログインシェル）。仕事場ごとに別々で、タブを替えても続きのまま。
// 上の帯に、外のターミナル（Warp など）で同じフォルダを開くボタン。
import { useEffect, useRef, useState } from 'react';
import type { PublicSettings, TermAppInfo } from '../../../shared/types';
import { desk } from '../lib/format';
import { XTerm } from './XTerm';
import type { TermHandle } from './XTerm';

function Shell({ wsId, on, restart }: { wsId: string; on: boolean; restart: number }) {
  const ref = useRef<TermHandle>(null);
  const [state, setState] = useState<'idle' | 'run' | 'ended' | 'failed'>('idle');
  const restarting = useRef(false);
  const start = async () => {
    const ok = await ref.current?.start({ kind: 'shell', profileId: wsId });
    setState(ok ? 'run' : 'failed');
  };
  // 「開き直す」：動いていれば終わらせて、終わったのを待ってから開く（設定のフォルダで開き直す）
  useEffect(() => {
    if (!restart || !on) return;
    ref.current?.clear();
    if (ref.current?.isRunning()) { restarting.current = true; ref.current.kill(); } else start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restart]);
  const onExit = () => {
    if (restarting.current) { restarting.current = false; ref.current?.clear(); start(); return; }
    setState('ended');
  };
  // タブを開いたとき：まだ動いていなければ起動、動いていれば大きさを合わせて入力できるように
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => {
      if (state === 'idle') start();
      else { ref.current?.refit(); ref.current?.focus(); }
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
  return (
    <div className="shell-one" hidden={!on}>
      <XTerm id={`shell:${wsId}`} ref={ref} onExit={onExit} />
      {on && (state === 'ended' || state === 'failed') && (
        <div className="shell-ended">
          <span>{state === 'failed' ? 'シェルを開けませんでした（理由は上に出ています）。' : 'シェルが終わりました。'}</span>
          <button className="btn small primary" type="button" onClick={() => { ref.current?.clear(); start(); }}>もう一度開く</button>
        </div>
      )}
    </div>
  );
}

export function ShellPanel({ active, settings, onSettings }: { active: boolean; settings: PublicSettings; onSettings(): void }) {
  const ws = settings.activeProfile;
  // 開いたことのある仕事場のシェルは、見えなくても残しておく（戻ったら続きのまま）
  const [opened, setOpened] = useState<string[]>([]);
  useEffect(() => { if (active && !opened.includes(ws)) setOpened((o) => [...o, ws]); }, [active, ws, opened]);
  const [app, setApp] = useState<TermAppInfo | null>(null);
  const [msg, setMsg] = useState('');
  const [restart, setRestart] = useState(0);
  useEffect(() => { desk().term.apps().then((r) => setApp(r.chosen)).catch(() => setApp(null)); }, [settings.termApp]);
  const openOutside = async () => {
    setMsg('');
    const r = await desk().term.outside();
    if (!r.ok) setMsg(r.message || '開けませんでした。');
  };
  return (
    <section className={`panel${active ? ' on' : ''}`} id="p-shell" role="tabpanel" aria-labelledby="tab-shell">
      <div className="web-bar shell-bar">
        <span className="shell-dir" title="最初に開くフォルダ（設定の「AI・ターミナル」で変えられます）">{`フォルダ：${settings.termDir || '~'}`}</span>
        <span className="spacer" />
        {msg && <span className="note err">{msg}</span>}
        <button className="btn small" type="button" title="このシェルを終わらせて、最初のフォルダで開き直します" onClick={() => setRestart((n) => n + 1)}>開き直す</button>
        {app
          ? <button className="btn small" type="button" title={`${app.name} の新しい窓で、同じフォルダを開きます`} onClick={openOutside}>{`${app.name}で開く ↗`}</button>
          : <button className="btn small" type="button" onClick={onSettings}>外のターミナルの設定</button>}
      </div>
      <div className="shell-wrap">
        {opened.map((id) => <Shell key={id} wsId={id} on={active && id === ws} restart={id === ws ? restart : 0} />)}
      </div>
    </section>
  );
}
