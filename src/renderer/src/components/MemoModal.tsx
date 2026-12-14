// Mac の「メモ」（Apple のメモ）を、Hikidashi の中で見る画面。左に新しい順の一覧、右に中身。上で新しいメモを書ける。
// 中身は読むだけ（書き換えはメモのアプリで。「メモで開く」）。外から来た文字は React の {} で入れる。
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MemoItem, MemoNote } from '../../../shared/types';
import { desk, whenLabel } from '../lib/format';

export function MemoModal({ open, onClose }: { open: boolean; onClose(): void }) {
  const [items, setItems] = useState<MemoItem[] | null>(null);
  const [listMsg, setListMsg] = useState('');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string>('');
  const [note, setNote] = useState<MemoNote | null>(null);
  const [noteMsg, setNoteMsg] = useState('');
  const [draft, setDraft] = useState('');
  const [saveMsg, setSaveMsg] = useState<{ text: string; err?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const loaded = useRef(false);

  const load = async () => {
    setListMsg(loaded.current ? '' : '「メモ」に問い合わせています…（初めては、macOSが「メモ」の操作の許可を聞きます。「OK」を押してください）');
    const r = await desk().memo.list();
    loaded.current = true;
    if (!r.ok) { setListMsg(r.message || '「メモ」を読めませんでした。'); return; }
    setItems(r.items);
    setListMsg(r.items.length ? '' : 'メモがありません。');
  };

  useEffect(() => {
    if (!open) return undefined;
    load();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = async (id: string) => {
    setSel(id);
    setNote(null);
    setNoteMsg('読んでいます…');
    const r = await desk().memo.read(id);
    if (!r.ok) { setNoteMsg(r.message); return; }
    setNote(r.value);
    setNoteMsg('');
  };

  const save = async () => {
    if (!draft.trim() || saving) return;
    setSaving(true);
    setSaveMsg({ text: '保存しています…' });
    const r = await desk().memo.create(draft);
    setSaving(false);
    if (!r.ok) { setSaveMsg({ text: r.message, err: true }); return; }
    setDraft('');
    setSaveMsg({ text: '「メモ」に保存しました。' });
    await load();
    if (r.value.id) pick(r.value.id);
  };

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (items || []).filter((m) => words.every((w) => `${m.name} ${m.folder}`.toLowerCase().includes(w)));
  }, [items, q]);

  if (!open) return null;
  return (
    <div className="memo-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="memo" role="dialog" aria-modal="true" aria-label="メモ">
        <div className="memo-head">
          <b>メモ</b>
          <span className="memo-sub">Macの「メモ」アプリのメモ</span>
          <span className="spacer" />
          <button className="btn small" type="button" onClick={load}>最新にする</button>
          <button className="btn small" type="button" onClick={onClose}>閉じる</button>
        </div>
        <div className="memo-new">
          <textarea rows={2} placeholder="新しいメモ（1行目がタイトルになります。⌘Enterで保存）" value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } }} />
          <div className="memo-new-row">
            {saveMsg && <span className={saveMsg.err ? 'err' : 'note'}>{saveMsg.text}</span>}
            <span className="spacer" />
            <button className="btn primary small" type="button" disabled={!draft.trim() || saving} onClick={save}>「メモ」に保存</button>
          </div>
        </div>
        <div className="memo-body">
          <div className="memo-list">
            <input type="search" placeholder="タイトルで絞り込む" value={q} onChange={(e) => setQ(e.target.value)} aria-label="メモをタイトルで絞り込む" />
            {listMsg && <p className="note">{listMsg}</p>}
            <ul>
              {shown.map((m) => (
                <li key={m.id}>
                  <button type="button" className={`memo-item${m.id === sel ? ' on' : ''}`} onClick={() => pick(m.id)}>
                    <span className="memo-title">{m.name}</span>
                    <span className="memo-meta">{[m.mod ? whenLabel(m.mod) : '', m.folder].filter(Boolean).join('・')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="memo-view">
            {!sel && <p className="note">左のメモを選ぶと、ここに中身が出ます。書き換えるときは「メモで開く」から。</p>}
            {noteMsg && <p className={note ? 'note' : 'note err'}>{noteMsg}</p>}
            {note && (
              <>
                <div className="memo-view-head">
                  <div>
                    <div className="memo-view-title">{note.name}</div>
                    <div className="memo-meta">{[note.mod ? whenLabel(note.mod) : '', note.folder].filter(Boolean).join('・')}</div>
                  </div>
                  <span className="spacer" />
                  <button className="btn small" type="button" onClick={() => navigator.clipboard?.writeText(note.text).catch(() => {})}>写す</button>
                  <button className="btn small" type="button" onClick={() => desk().memo.show(note.id)}>メモで開く</button>
                </div>
                <pre className="memo-text">{note.text}</pre>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
