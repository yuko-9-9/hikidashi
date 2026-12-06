// 使用状況：Claude（右上で選んでいる仕事場）と Muse Code（Muse Code を出す仕事場だけ）の利用枠と、いつリセットされるか。
import { useEffect, useRef, useState } from 'react';
import type { UsageResult, UsageRow } from '../../../shared/types';
import { AcctChip, useAccount } from '../lib/account';
import { desk, errText, resetLabel, stampLabel } from '../lib/format';

type Kind = 'claude' | 'muse';

function Row({ w }: { w: UsageRow }) {
  const pct = Math.max(0, Math.min(100, Number(w.percent) || 0));
  return (
    <div className="usage-row">
      <div className="usage-top"><span className="usage-label">{w.label}</span><span className="usage-pct">{w.percent == null ? '—' : `${w.percent}%使用`}</span></div>
      <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={w.label}>
        <div className={`fill${pct >= 80 ? ' high' : ''}`} style={{ width: `${pct}%` }} />
      </div>
      {w.resetsAt ? <div className="usage-reset">{resetLabel(w.resetsAt)}</div> : null}
    </div>
  );
}

function Body({ r }: { r: UsageResult }) {
  const rows = r.ok ? (r.rows || []) : (r.last ? [r.last] : []);
  let stamp = '';
  if (r.ok && r.observedAt) stamp = `${stampLabel(r.observedAt)}時点の情報（最新にした時刻：${stampLabel(r.at)}）`;
  else if (r.ok) stamp = `${stampLabel(r.at)}に取得`;
  else if (r.last && r.last.at) stamp = `最後の返事のとき（${stampLabel(r.last.at)}）の情報です`;
  const ex = r.ok ? r.extra : null;
  const money = ex && ex.used != null && ex.limit != null ? `（${ex.used} / ${ex.limit}${ex.currency ? ` ${ex.currency}` : ''}）` : '';
  return (
    <>
      {!r.ok && <p className={r.info ? 'note' : 'err'}>{r.message}</p>}
      {r.plan && <p className="note">{`プラン：${r.plan}`}</p>}
      {r.ok && !rows.length && <p className="note">利用枠の情報はありませんでした。</p>}
      {rows.map((w, i) => <Row key={i} w={w} />)}
      {ex && <p className="note">{`追加の利用：${ex.percent == null ? '—' : `${ex.percent}%`}${money}`}</p>}
      {r.ok && r.note && <p className="note">{r.note}</p>}
      {stamp && <div className="usage-stamp">{stamp}</div>}
    </>
  );
}

// epoch：アカウントを替えたら増える。そのときは Claude の使用状況を取り直す
export function UsagePopover({ open, onClose, epoch }: { open: boolean; onClose(): void; epoch: number }) {
  const { profileOf } = useAccount();
  const [res, setRes] = useState<Record<Kind, UsageResult | null>>({ claude: null, muse: null });
  const [loading, setLoading] = useState<Record<Kind, boolean>>({ claude: false, muse: false });
  const done = useRef<Record<Kind, boolean>>({ claude: false, muse: false });
  const box = useRef<HTMLDivElement>(null);

  // again：「最新にする」を押したとき（Muse Code は、古ければ短く問い合わせて取り直す）
  const refresh = async (kind: Kind, again = false) => {
    setLoading((l) => ({ ...l, [kind]: true }));
    let r: UsageResult;
    try { r = kind === 'muse' ? await desk().muse.usage({ refresh: again }) : await desk().claude.usage(); } catch (e) { r = { ok: false, at: Date.now(), message: `使用状況を取れませんでした：${errText(e)}` }; }
    setRes((x) => ({ ...x, [kind]: r }));
    setLoading((l) => ({ ...l, [kind]: false }));
    done.current[kind] = true;
  };

  // Muse Code の使用状況は、Muse Code のタブを出す仕事場（個人）でだけ出す
  const museOn = !!profileOf()?.muse;
  useEffect(() => {
    if (!open) return;
    for (const k of ['claude', 'muse'] as Kind[]) if (!done.current[k] && (k === 'claude' || museOn)) refresh(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!epoch) return;
    done.current.claude = false;
    setRes((x) => ({ ...x, claude: null }));
    if (open) refresh('claude');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);

  // 外を押す・Esc で閉じる
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t && !t.closest('#usage-pop') && !t.closest('#usage-btn')) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, onClose]);

  const p = profileOf();
  const section = (kind: Kind) => (
    <section className="usage-sec">
      <div className="usage-head">
        <h3>{kind === 'claude' ? 'Claude' : 'Muse Code'}</h3>
        {kind === 'claude' && <AcctChip text={(k) => k} />}
        {kind === 'claude' && <span className="usage-who">{p ? `（${p.name}）` : ''}</span>}
        <span className="spacer" />
        <button className="btn small" type="button" disabled={loading[kind]} onClick={() => refresh(kind, true)}>{loading[kind] ? '取得中…' : '最新にする'}</button>
      </div>
      <div className="usage-body">
        {loading[kind] ? <p className="note">{kind === 'claude' ? 'Claudeに問い合わせています（数秒〜十数秒）…' : 'Muse Codeに問い合わせています…'}</p>
          : res[kind] ? <Body r={res[kind] as UsageResult} /> : null}
      </div>
    </section>
  );

  return (
    <div className="usage-pop" id="usage-pop" role="dialog" aria-label="使用状況" hidden={!open} ref={box}>
      {section('claude')}
      {museOn && section('muse')}
    </div>
  );
}
