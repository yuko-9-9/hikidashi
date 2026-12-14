// 会話の一覧（Claude と Muse Code で共通）。新しい順に並べ、選ぶと開いて続きから話せる。
// Hikidashi の外で話した会話（Claude Code・Muse Code の端末など）も出す。外の会話の「削除」は、一覧から外すだけ（元の記録は消さない。「戻す」で一覧に戻る）。
// 名前も Hikidashi の中だけで変えられる（元の記録はそのまま）。「選んで削除」で、いくつかまとめて消せる。
// Claude では上に重ねて出し、Muse Code では左にずっと出しておく（docked）。docked のときは、タブで開いている会話に印を付ける。
// いま動いている会話（Hikidashi の中で返事を書いているもの・Claude のアプリやターミナルで動いているもの）は、うすいマスタード色にする。
import { useEffect, useRef, useState } from 'react';
import type { ConvKind, ConvMeta } from '../../../shared/types';
import { useAccount } from '../lib/account';
import { desk, KIND_LABEL, whenLabel } from '../lib/format';

const EXT_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', muse: 'Muse Code（端末など）' };
const EXT_NAME: Record<ConvKind, string> = { claude: 'Claude Code', muse: 'Muse Code（端末など）' };
const HELP: Record<ConvKind, string> = {
  claude: '新しい順です。選ぶと開いて、続きから話せます。右上で選んでいる仕事場の、Claude Code（Codeタブ・ターミナル）の会話も出ます。いま動いている会話（Claude のアプリやターミナルで動いているものも）は、うすいマスタード色になります。claude.aiのチャットは、いちばん上の「claude.aiのチャット」から、claude.aiの画面で見られます（Anthropic側にあって、ここには取り出せないため）。',
  muse: '新しい順です。選ぶとタブで開いて、続きから話せます（タブで開いている会話は、そのタブに移ります）。いま返事を書いている会話は、うすいマスタード色になります。Muse Codeの端末などで話した過去の会話も出ます。',
};

interface Props {
  kind: ConvKind;
  open: boolean;
  current: string;
  onClose(): void;
  // 選んだ会話を開く。開けなかったときは理由を返す
  // title：一覧に出ている名前（開き終わる前から、タブにその名前を出すため）
  onPick(id: string, title?: string): Promise<string | null>;
  // 消した会話（sessionId：その会話の Claude Code・Muse Code 側の id。タブで開いている会話と結び付けるため）
  onRemoved(id: string, sessionId?: string): void;
  onRenamed(id: string, title: string): void;
  onOpenWeb?(): void;   // claude.ai のチャットの一覧を、claude.ai のタブで開く
  // ---- 左にずっと出しておくとき（Muse Code） ----
  docked?: boolean;
  active?: boolean;     // その欄を見ているか（見ているときだけ、Hikidashi の外の会話も読む）
  stamp?: number;       // 変わったら読み直す（新しい会話ができた・名前が変わった・返事が終わった）
  openIds?: string[];   // タブで開いている会話
  running?: string[];   // いま返事を書いている会話（うすいマスタード色にする）
  // ---- Claude：Hikidashi の外で動いている会話 ----
  live?: Record<string, string>;   // Claude Code の会話の id（sessionId）→「Claude のアプリで動いています」など
  liveGuess?: boolean;             // 外で動いているかを調べられなかった：1〜2分以内に書き込みがあった外の会話を「動いているかも」にする
  onNew?(): void;       // 「＋ 新しい会話」
  onFold?(): void;      // 一覧をたたむ
}

function Item({ kind, m, current, isOpen, runNote, selecting, selected, onPick, onToggle, onChanged, onRemoved, onRenamed }: {
  kind: ConvKind; m: ConvMeta; current: string; isOpen?: boolean; runNote?: string;
  selecting: boolean; selected: boolean; onToggle(id: string): void;
  onPick(id: string, title?: string): void; onChanged(): void; onRemoved(id: string): void; onRenamed(id: string, title: string): void;
}) {
  const { kindOf, profileOf } = useAccount();
  const isRunning = !!runNote;
  const [renaming, setRenaming] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const done = useRef(false);
  useEffect(() => {
    if (!confirm) return undefined;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);

  if (renaming) {
    const finish = async (input: HTMLInputElement, save: boolean) => {
      if (done.current) return;
      done.current = true;
      const v = input.value.trim();
      if (save && v && v !== m.title) {
        const r = await desk().history.rename(m.id, input.value);
        if (r.ok && r.title) onRenamed(m.id, r.title);
      }
      setRenaming(false);
      onChanged();
    };
    return (
      <li className="hist-item">
        <input className="hist-rename" type="text" defaultValue={m.title} maxLength={80} aria-label="会話の名前" autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); finish(e.currentTarget, true); }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); finish(e.currentTarget, false); }
          }}
          onBlur={(e) => finish(e.currentTarget, true)} />
      </li>
    );
  }

  // どのアカウントで話した会話か（線の色と、会社／個人の札）
  const acct = kind === 'claude' && m.profileId ? kindOf(m.profileId) : undefined;
  const pr = acct ? profileOf(m.profileId) : null;
  const tip = `${m.title}${m.root ? `\n${m.root}` : ''}${isRunning ? `\n${runNote}` : isOpen ? '\nタブで開いています' : ''}`;
  return (
    <li className={`hist-item${m.id === current ? ' on' : ''}${isOpen ? ' open' : ''}${isRunning ? ' running' : ''}${selected ? ' picked' : ''}`} data-acct={acct}>
      <button className="hist-open" type="button" disabled={selecting && isRunning}
        title={selecting ? (isRunning ? '動いているあいだは消せません' : tip) : tip}
        {...(selecting ? { 'aria-pressed': selected } : {})}
        onClick={() => (selecting ? onToggle(m.id) : onPick(m.id, m.title))}>
        <span className="hist-title">{selecting && <span className={`hist-check${selected ? ' on' : ''}`} aria-hidden="true" />}{isRunning && <span className="run-dot" role="img" aria-label={runNote} />}{m.title}</span>
        <span className="hist-when">
          {whenLabel(m.updatedAt)}
          {acct && <span className={`hist-acct ${acct}`}>{`${KIND_LABEL[acct]}${pr ? `：${pr.name}` : ''}`}</span>}
          {m.source && <span className="hist-src">{EXT_LABEL[m.source] || m.source}</span>}
          {isRunning && m.source && <span className="hist-live">{runNote}</span>}
        </span>
      </button>
      {!selecting && (
        <div className="hist-acts">
          <button className="btn small" type="button" title={m.source ? '名前を変える（Hikidashi の中だけ。元の記録はそのまま）' : '名前を変える'} onClick={() => { done.current = false; setRenaming(true); }}>名前</button>
          {!isRunning && (
            <button className={`btn small${confirm ? ' confirm' : ''}`} type="button"
              title={m.source ? `Hikidashi の一覧から外します（${EXT_NAME[kind]}側の記録は残ります。一覧のいちばん下の「戻す」で戻せます）` : 'この会話の記録を消します'}
              onClick={async () => {
                if (!confirm) { setConfirm(true); return; }
                await desk().history.remove(m.id);
                onRemoved(m.id);
                onChanged();
              }}>{confirm ? '削除する' : '削除'}</button>
          )}
        </div>
      )}
    </li>
  );
}

export function HistoryPanel({ kind, open, current, onClose, onPick, onRemoved, onRenamed, onOpenWeb, docked, active, stamp, openIds, running, live, liveGuess, onNew, onFold }: Props) {
  const [items, setItems] = useState<ConvMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const seq = useRef(0);
  const openRef = useRef(open || !!docked);
  openRef.current = open || !!docked;
  const ext = useRef<ConvMeta[]>([]);   // 前に読んだ、Hikidashi の外の会話（docked で、外を読まないときに使う）
  const [hiddenN, setHiddenN] = useState(0);   // 一覧から外した外の会話の数
  // まとめて削除：選んでいるか・選んだ会話・「もう一度押すと消します」
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Hikidashi の記録をすぐに出し、Hikidashi の外で話した会話を読めたら足す（withExt=false なら、前に読んだ外の会話を使う）
  const refresh = async (withExt = true) => {
    const my = ++seq.current;
    const own = await desk().history.list(kind);
    if (my !== seq.current) return;
    // 外の会話のうち、続きを送って Hikidashi の記録になったもの（同じ会話の id）は、Hikidashi の方だけ出す
    const sorted = (list: ConvMeta[]) => {
      const mine = new Set(own.map((m) => m.id));
      const sids = new Set(own.map((m) => m.sessionId).filter(Boolean));
      return [...own, ...list.filter((m) => !mine.has(m.id) && !(m.sessionId && sids.has(m.sessionId)))].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    };
    if (!withExt) { setItems(sorted(ext.current)); return; }
    if (!docked) setNotes([]);
    setItems(sorted(ext.current)); setLoading(true); setError('');
    const r = await desk().history.external(kind).catch(() => ({ ok: false, message: '', items: [] as ConvMeta[] }));
    if (my !== seq.current || !openRef.current) { setLoading(false); return; }
    // 読めなかったときは、前に読んだ外の会話をそのまま出しておく（一覧から急に消えないように）
    if (r.ok) {
      ext.current = r.items || [];
      setHiddenN((r as { hidden?: number }).hidden || 0);
    }
    setItems(sorted(ext.current)); setLoading(false); setError(r.ok ? '' : r.message || '');
  };

  // 左にずっと出しておくとき：Hikidashi の記録はすぐ読む。外の会話は、その欄を見ているときだけ読む（Muse Code を起動するため）
  useEffect(() => {
    if (!docked) return;
    refresh(!!active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docked, active, stamp]);

  // 閉じたら、選んでいるのをやめる
  const endSelect = () => { setSelecting(false); setPicked(new Set()); setBulkConfirm(false); };
  useEffect(() => { if (!open && !docked) endSelect(); }, [open, docked]);
  useEffect(() => {
    if (!bulkConfirm) return undefined;
    const t = setTimeout(() => setBulkConfirm(false), 5000);
    return () => clearTimeout(t);
  }, [bulkConfirm]);

  useEffect(() => {
    if (!open || docked) return undefined;
    refresh();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = async (id: string, title?: string) => {
    const msg = await onPick(id, title);
    if (msg) setNotes((n) => [msg, ...n].slice(0, 3));
    else if (docked) setNotes([]);
  };

  const opened = new Set(openIds || []);
  const runs = new Set(running || []);
  // 動いている会話か（印の横に出す説明。動いていなければ空）
  const runNoteOf = (m: ConvMeta): string => {
    if (runs.has(m.id)) return 'いま返事を書いています';
    if (m.sessionId && live?.[m.sessionId]) return live[m.sessionId];
    if (liveGuess && m.source && Date.now() - Date.parse(m.updatedAt) < 120000) return '1〜2分以内に書き込みがありました（動いているかもしれません）';
    return '';
  };
  // 消したら、前に読んだ外の会話からも除く（読み直すまで残らないように）
  const removed = (id: string) => {
    const m = items.find((x) => x.id === id);
    ext.current = ext.current.filter((x) => x.id !== id);
    setItems((cur) => cur.filter((x) => x.id !== id));
    onRemoved(id, m?.sessionId || '');
  };
  const toggle = (id: string) => {
    setBulkConfirm(false);
    setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };
  // 名前（と、外の会話のフォルダ）で絞り込む
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const shown = f ? items.filter((m) => `${m.title}\n${m.root || ''}`.toLowerCase().includes(f)) : items;
  const choosable = shown.filter((m) => !runNoteOf(m));
  const pickedExt = items.some((m) => picked.has(m.id) && m.source);
  // 選んだ会話を消す（外の会話は一覧から外す）
  const removePicked = async () => {
    if (!picked.size || bulkBusy) return;
    if (!bulkConfirm) { setBulkConfirm(true); return; }
    setBulkBusy(true);
    const fails: string[] = [];
    for (const id of picked) {
      const mm = items.find((x) => x.id === id);
      if (mm && runNoteOf(mm)) continue;
      const r = await desk().history.remove(id).catch(() => ({ ok: false, message: '' }));
      if (r.ok) removed(id);
      else fails.push(items.find((m) => m.id === id)?.title || id);
    }
    setBulkBusy(false);
    endSelect();
    if (fails.length) setNotes([`消せなかった会話があります：${fails.slice(0, 3).join('、')}${fails.length > 3 ? ` ほか${fails.length - 3}件` : ''}`]);
    refresh(!docked || !!active);
  };
  const unhide = async () => {
    const r = await desk().history.unhide(kind);
    if (!r.ok) { setNotes([r.message || '戻せませんでした。']); return; }
    refresh(true);
  };
  const selectBtn = (
    <button className="btn small" type="button" aria-pressed={selecting}
      title="会話をいくつか選んで、まとめて消します（Hikidashi の外の会話は、一覧から外すだけ）"
      onClick={() => (selecting ? endSelect() : setSelecting(true))}>{selecting ? 'やめる' : '選んで削除'}</button>
  );
  return (
    <aside className={`hist${docked ? ' docked' : ''}`} id={`${kind}-hist`} hidden={!open && !docked} aria-label={kind === 'claude' ? 'Claudeの会話の一覧' : 'Muse Codeの会話の一覧'}>
      {docked ? (
        <>
          <div className="hist-head" title={HELP[kind]}>
            <b>会話の一覧</b><span className="spacer" />
            {selectBtn}
            {onFold && !selecting && <button className="btn small" type="button" title="一覧をたたんで、会話を広く見ます" onClick={onFold}>たたむ</button>}
          </div>
          {onNew && !selecting && <div className="hist-new"><button className="btn primary" type="button" title="最初に送る内容を書いて、新しい会話をタブで始めます" onClick={onNew}>＋ 新しい会話</button></div>}
        </>
      ) : (
        <>
          <div className="hist-head"><b>会話の一覧</b><span className="spacer" />{selectBtn}<button className="btn small" type="button" onClick={onClose}>閉じる</button></div>
          <p className="hist-help">{HELP[kind]}</p>
        </>
      )}
      <div className="hist-filter">
        <input type="search" placeholder="名前で絞り込む" aria-label="会話を名前で絞り込む" value={filter}
          onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && filter) { e.stopPropagation(); setFilter(''); } }} />
      </div>
      <ul className="hist-list">
        {onOpenWeb && !selecting && !f && (
          <li className="hist-item hist-web">
            <button type="button" className="hist-open" onClick={onOpenWeb}>
              <span className="hist-title">claude.aiのチャット</span>
              <span className="hist-when">claude.ai（ブラウザやデスクトップアプリ）で話した会話を、claude.aiのタブで開きます</span>
            </button>
          </li>
        )}
        {notes.map((n, i) => <li key={`n${i}`} className="err">{n}</li>)}
        {loading && <li className="note hist-loading">{kind === 'claude' ? 'Claude Code（Codeタブ・ターミナル）の会話も読み込んでいます…' : 'Muse Code（端末など）の会話も読み込んでいます…'}</li>}
        {error && <li className="note">{error}</li>}
        {!items.length && !loading && <li className="note">まだ会話がありません。送ると、ここに残ります。</li>}
        {!!items.length && f && !shown.length && <li className="note">{`「${filter.trim()}」が名前に入っている会話はありません。`}</li>}
        {shown.map((m) => (
          <Item key={m.id} kind={kind} m={m} current={current} isOpen={opened.has(m.id)} runNote={runNoteOf(m)}
            selecting={selecting} selected={picked.has(m.id)} onToggle={toggle}
            onPick={pick} onChanged={() => refresh(!docked || !!active)} onRemoved={removed} onRenamed={onRenamed} />
        ))}
      </ul>
      {selecting ? (
        <div className="hist-bulk" role="region" aria-label="まとめて削除">
          <div className="row">
            <span className="hist-bulk-n">{picked.size ? `${picked.size}件を選んでいます` : '消す会話を選んでください'}</span>
            <span className="spacer" />
            <button className="btn small" type="button" disabled={!choosable.length}
              onClick={() => { setBulkConfirm(false); setPicked(picked.size === choosable.length ? new Set() : new Set(choosable.map((m) => m.id))); }}>
              {picked.size && picked.size === choosable.length ? '選ぶのをやめる' : 'すべて選ぶ'}
            </button>
          </div>
          {pickedExt && <p className="hist-bulk-note">{`${EXT_NAME[kind]}の会話は、Hikidashi の一覧から外すだけです（元の記録は残ります）。`}</p>}
          <button className={`btn${bulkConfirm ? ' confirm' : ''}`} type="button" disabled={!picked.size || bulkBusy} onClick={removePicked}>
            {bulkBusy ? '消しています…' : bulkConfirm ? `もう一度押すと${picked.size}件を消します` : `選んだ${picked.size || ''}件を削除`}
          </button>
        </div>
      ) : (hiddenN > 0 || docked) && (
        <div className="hist-foot">
          {hiddenN > 0 && (
            <span className="hist-hidden">{`一覧から外した${EXT_NAME[kind]}の会話：${hiddenN}件`}
              <button className="linkish" type="button" title="外した会話を、全部一覧に戻します" onClick={unhide}>戻す</button>
            </span>
          )}
          {docked && <button className="linkish" type="button" title="Hikidashi の外で話した会話も読み直します" onClick={() => refresh(true)}>読み直す</button>}
        </div>
      )}
    </aside>
  );
}
