// 会話の一覧（Claude と Muse Code で共通）。新しい順に並べ、選ぶと開いて続きから話せる。
// しごと机の外で話した会話（Claude Code・Muse Code の端末など）も出す。外の会話は削除しない。名前はしごと机の中だけで変えられる（元の記録はそのまま）。
import { useEffect, useRef, useState } from 'react';
import type { ConvKind, ConvMeta } from '../../../shared/types';
import { useAccount } from '../lib/account';
import { desk, KIND_LABEL, whenLabel } from '../lib/format';

const EXT_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', muse: 'Muse Code（端末など）' };
const HELP: Record<ConvKind, string> = {
  claude: '新しい順です。選ぶと開いて、続きから話せます。右上で選んでいる仕事場の、Claude Code（Codeタブ・ターミナル）の会話も出ます。claude.aiのチャットは、いちばん上の「claude.aiのチャット」から、claude.aiの画面で見られます（Anthropic側にあって、ここには取り出せないため）。',
  muse: '新しい順です。選ぶと開いて、続きから話せます。Muse Codeの端末などで話した過去の会話も出ます。',
};

interface Props {
  kind: ConvKind;
  open: boolean;
  current: string;
  onClose(): void;
  // 選んだ会話を開く。開けなかったときは理由を返す
  onPick(id: string): Promise<string | null>;
  onRemoved(id: string): void;
  onRenamed(id: string, title: string): void;
  onOpenWeb?(): void;   // claude.ai のチャットの一覧を、claude.ai のタブで開く
}

function Item({ kind, m, current, onPick, onChanged, onRemoved, onRenamed }: {
  kind: ConvKind; m: ConvMeta; current: string;
  onPick(id: string): void; onChanged(): void; onRemoved(id: string): void; onRenamed(id: string, title: string): void;
}) {
  const { kindOf, profileOf } = useAccount();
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
  return (
    <li className={`hist-item${m.id === current ? ' on' : ''}`} data-acct={acct}>
      <button className="hist-open" type="button" title={m.root ? `${m.title}\n${m.root}` : m.title} onClick={() => onPick(m.id)}>
        <span className="hist-title">{m.title}</span>
        <span className="hist-when">
          {whenLabel(m.updatedAt)}
          {acct && <span className={`hist-acct ${acct}`}>{`${KIND_LABEL[acct]}${pr ? `：${pr.name}` : ''}`}</span>}
          {m.source && <span className="hist-src">{EXT_LABEL[m.source] || m.source}</span>}
        </span>
      </button>
      <div className="hist-acts">
        <button className="btn small" type="button" title={m.source ? '名前を変える（しごと机の中だけ。元の記録はそのまま）' : '名前を変える'} onClick={() => { done.current = false; setRenaming(true); }}>名前</button>
        {!m.source && (
          <button className={`btn small${confirm ? ' confirm' : ''}`} type="button" onClick={async () => {
            if (!confirm) { setConfirm(true); return; }
            await desk().history.remove(m.id);
            onRemoved(m.id);
            onChanged();
          }}>{confirm ? '削除する' : '削除'}</button>
        )}
      </div>
    </li>
  );
}

export function HistoryPanel({ kind, open, current, onClose, onPick, onRemoved, onRenamed, onOpenWeb }: Props) {
  const [items, setItems] = useState<ConvMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const seq = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;

  // しごと机の記録をすぐに出し、しごと机の外で話した会話を読めたら足す
  const refresh = async () => {
    const my = ++seq.current;
    setNotes([]);
    const own = await desk().history.list(kind);
    if (my !== seq.current) return;
    setItems(own); setLoading(true); setError('');
    const ext = await desk().history.external(kind).catch(() => ({ ok: false, message: '', items: [] as ConvMeta[] }));
    if (my !== seq.current || !openRef.current) return;
    const all = [...own, ...(ext.items || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    setItems(all); setLoading(false); setError(ext.ok ? '' : ext.message || '');
  };

  useEffect(() => {
    if (!open) return undefined;
    refresh();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = async (id: string) => {
    const msg = await onPick(id);
    if (msg) setNotes((n) => [msg, ...n]);
  };

  return (
    <aside className="hist" id={`${kind}-hist`} hidden={!open} aria-label={kind === 'claude' ? 'Claudeの会話の一覧' : 'Muse Codeの会話の一覧'}>
      <div className="hist-head"><b>会話の一覧</b><span className="spacer" /><button className="btn small" type="button" onClick={onClose}>閉じる</button></div>
      <p className="hist-help">{HELP[kind]}</p>
      <ul className="hist-list">
        {onOpenWeb && (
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
        {items.map((m) => (
          <Item key={m.id} kind={kind} m={m} current={current} onPick={pick} onChanged={refresh} onRemoved={onRemoved} onRenamed={onRenamed} />
        ))}
      </ul>
    </aside>
  );
}
