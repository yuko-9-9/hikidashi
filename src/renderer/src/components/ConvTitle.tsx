// 会話の上の名前。押すと、その場で名前を変えられる（Hikidashi の記録に保存。外の会話は、Hikidashi の中でだけ名前を持つ）
import { useState } from 'react';
import { desk } from '../lib/format';

export function ConvTitle({ id, domId, convId, title, onRenamed }: { id?: string; domId: string; convId: string; title: string; onRenamed(title: string): void }) {
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState('');
  const shown = title || '新しい会話';
  if (!convId) return <span className="conv-title" id={domId}>{shown}</span>;
  if (editing) {
    let done = false;
    const finish = async (input: HTMLInputElement, save: boolean) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      setEditing(false);
      if (!save || !v || v === title) return;
      const r = await desk().history.rename(convId, v);
      if (r.ok && r.title) { setErr(''); onRenamed(r.title); } else setErr(r.message || '名前を変えられませんでした。');
    };
    return (
      <input className="conv-title-input" id={id} type="text" defaultValue={title} maxLength={80} aria-label="会話の名前" autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); finish(e.currentTarget, true); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); finish(e.currentTarget, false); }
        }}
        onBlur={(e) => finish(e.currentTarget, true)} />
    );
  }
  return (
    <button type="button" className="conv-title conv-title-btn" id={domId} title={err || '押すと名前を変えられます'} onClick={() => setEditing(true)}>
      {shown}<span className="conv-edit" aria-hidden="true">✎</span>
    </button>
  );
}
