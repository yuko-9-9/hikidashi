// Muse Code 欄：会話（LINE風に、左が Muse Code・右が自分）と、端末を切り替えて使う。
// 許可の確認は自動で答えず、Muse Code が出した選択肢をボタンにして選んでもらう。
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import type { ApprovalView, ConvEntry, ConvLog, MuseAttachment, MuseItemView, MuseModel, MuseSendMode, PublicSettings, QuestionAnswer, QuestionSet, SettingsPatch } from '../../../shared/types';
import { answerLines, museDisplayText } from '../../../shared/muse-text';
import type { AnswerLine } from '../../../shared/muse-text';
import { autosize, desk, DOW, hm } from '../lib/format';
import { Markdown } from '../lib/Markdown';
import { HistoryPanel } from './HistoryPanel';
import { ConvTitle } from './ConvTitle';
import { XTerm } from './XTerm';
import type { TermHandle } from './XTerm';

type Row =
  | { k: 'date'; key: number; text: string }
  // steer：考えている途中に割り込んで足した発言。queued：今の返事が終わったら送る予定。edited：直して送り直す前の発言
  // body：自分で書いた本文（text は画像の枚数などを足した、記録と同じ形）。images：添付した画像（この画面だけ）、files：添付したファイルの名前
  | { k: 'me'; key: number; text: string; at: string; retracted: boolean; steer?: boolean; queued?: boolean; edited?: boolean; body?: string; images?: string[]; files?: string[] }
  | { k: 'muse'; key: number; text: string; at: string; sub: boolean; live: boolean; cutOff: boolean }
  | { k: 'tool'; key: number; label: string; detail: string; status: string; reason: string }
  | { k: 'notice'; key: number; text: string }
  | { k: 'err'; key: number; text: string }
  | { k: 'approval'; key: number; a: ApprovalView; closed: string | null }
  // answered：答えた中身（何を選んだか・何と書いたか）
  | { k: 'question'; key: number; q: QuestionSet; closed: string | null; answered?: AnswerLine[] }
  | { k: 'histnote'; key: number; text: string };
interface State { rows: Row[]; ids: Record<string, number>; echoes: { text: string; key: number; body: string }[]; seq: number }
type Action =
  | { t: 'reset' }
  | { t: 'replay'; log: ConvLog }
  | { t: 'echo'; text: string; body: string; steer?: boolean; queued?: boolean; images?: string[]; files?: string[] }
  | { t: 'unqueued' }
  | { t: 'edited'; key: number }
  | { t: 'echoFailed'; text: string }
  | { t: 'item'; v: MuseItemView | ConvEntry; replay: boolean }
  | { t: 'approval'; a: ApprovalView }
  | { t: 'approvalClosed'; id: string; text: string; onlyOpen?: boolean }
  | { t: 'question'; q: QuestionSet }
  | { t: 'questionClosed'; id: string; text: string; onlyOpen?: boolean; answered?: AnswerLine[] }
  | { t: 'notice'; text: string }
  | { t: 'err'; text: string }
  | { t: 'histnote'; text: string }
  | { t: 'idle' };

const MUSE_ST: Record<string, string> = { inProgress: '実行中', completed: '完了', failed: '失敗', rejected: '許可されませんでした', cancelled: '中止', timedOut: '時間切れ' };
const timeOf = (at?: string) => { const d = at ? new Date(at) : new Date(); return hm(Number.isNaN(d.getTime()) ? new Date() : d); };
const isThem = (r: Row) => r.k === 'muse' || r.k === 'tool' || r.k === 'err' || r.k === 'approval' || r.k === 'question';

// 最初の発言の前に、その日の日付を1回だけ出す
function started(s: State, dateIso?: string): State {
  if (s.rows.some((r) => r.k === 'date')) return s;
  const d0 = dateIso ? new Date(dateIso) : new Date();
  const d = Number.isNaN(d0.getTime()) ? new Date() : d0;
  const key = s.seq + 1;
  return { ...s, seq: key, rows: [...s.rows, { k: 'date', key, text: `${d.getMonth() + 1}月${d.getDate()}日（${DOW[d.getDay()]}）` }] };
}
function push(s: State, make: (key: number) => Row, id?: string): State {
  const n = started(s);
  const key = n.seq + 1;
  return { ...n, seq: key, rows: [...n.rows, make(key)], ids: id ? { ...n.ids, [id]: key } : n.ids };
}
function update(s: State, key: number, fn: (r: Row) => Row): State {
  return { ...s, rows: s.rows.map((r) => (r.key === key ? fn(r) : r)) };
}

function item(s: State, v: MuseItemView | ConvEntry, replay: boolean): State {
  const id = v.id || '';
  const key = id ? s.ids[id] : undefined;
  if (v.role === 'user') {
    if (key != null) return update(s, key, (r) => (r.k === 'me' ? { ...r, retracted: !!v.retracted } : r));
    // 自分が送った発言が Muse Code から戻ってきたら、出してある吹き出しと結びつける（順番待ちだったものは、ここで送られた）
    // 割り込みの発言は、ファイルの場所などを足した形で戻ってくるので、本文の書き出しでも結びつける
    const i = s.echoes.findIndex((e) => e.text === v.text || (!!e.body && (v.text || '').startsWith(e.body)));
    if (i >= 0) {
      const echo = s.echoes[i];
      const n = { ...s, echoes: s.echoes.filter((_, j) => j !== i), ids: id ? { ...s.ids, [id]: echo.key } : s.ids };
      return update(n, echo.key, (r) => (r.k === 'me' ? { ...r, queued: false, retracted: !!v.retracted } : r));
    }
    return push(s, (k) => ({ k: 'me', key: k, text: v.text || '', at: v.at || '', retracted: !!v.retracted, steer: !!v.steered }), id); // ここ以外から送られた発言
  }
  if (v.role === 'muse') {
    const live = !replay && v.status === 'inProgress';
    if (key != null) return update(s, key, (r) => (r.k === 'muse' ? { ...r, text: v.text || '…', live, cutOff: r.cutOff || !!v.cutOff } : r));
    return push(s, (k) => ({ k: 'muse', key: k, text: v.text || '…', at: v.at || '', sub: !!v.sub, live, cutOff: !!v.cutOff }), id);
  }
  if (v.role === 'tool') {
    const patch = { label: v.label || 'ツール', detail: v.detail || '', status: v.status || '', reason: v.reason || '' };
    if (key != null) return update(s, key, (r) => (r.k === 'tool' ? { ...r, ...patch } : r));
    return push(s, (k) => ({ k: 'tool', key: k, ...patch }), id);
  }
  if (v.role === 'notice') {
    if (key != null) return update(s, key, (r) => (r.k === 'notice' ? { ...r, text: v.text || '' } : r));
    return push(s, (k) => ({ k: 'notice', key: k, text: v.text || '' }), id);
  }
  return s;
}

function reducer(s: State, a: Action): State {
  switch (a.t) {
    case 'reset': return { rows: [], ids: {}, echoes: [], seq: s.seq };
    case 'replay': {
      let n: State = started({ rows: [], ids: {}, echoes: [], seq: s.seq }, a.log.createdAt);
      for (const e of a.log.entries) n = item(n, e, true);
      return n;
    }
    case 'echo': {
      const n = push(s, (k) => ({ k: 'me', key: k, text: a.text, body: a.body, at: new Date().toISOString(), retracted: false, steer: !!a.steer, queued: !!a.queued, images: a.images, files: a.files }));
      return { ...n, echoes: [...n.echoes, { text: a.text, key: n.seq, body: a.body }] };
    }
    // 順番待ちを取り消した：まだ送られていない吹き出しを消す
    case 'unqueued': {
      const gone = new Set(s.rows.filter((r) => r.k === 'me' && r.queued).map((r) => r.key));
      return { ...s, rows: s.rows.filter((r) => !gone.has(r.key)), echoes: s.echoes.filter((e) => !gone.has(e.key)) };
    }
    case 'edited': return update(s, a.key, (r) => (r.k === 'me' ? { ...r, edited: true } : r));
    case 'echoFailed': return { ...s, echoes: s.echoes.filter((e) => e.text !== a.text) };
    case 'item': return item(s, a.v, a.replay);
    case 'approval': return push(s, (k) => ({ k: 'approval', key: k, a: a.a, closed: null }));
    case 'approvalClosed':
      return { ...s, rows: s.rows.map((r) => (r.k === 'approval' && r.a.id === a.id && (!a.onlyOpen || r.closed == null) ? { ...r, closed: a.text } : r)) };
    case 'question': return push(s, (k) => ({ k: 'question', key: k, q: a.q, closed: null }));
    case 'questionClosed':
      return { ...s, rows: s.rows.map((r) => (r.k === 'question' && r.q.id === a.id && (!a.onlyOpen || r.closed == null) ? { ...r, closed: a.text, ...(a.answered ? { answered: a.answered } : {}) } : r)) };
    case 'notice': return push(s, (k) => ({ k: 'notice', key: k, text: a.text }));
    case 'err': return push(s, (k) => ({ k: 'err', key: k, text: a.text }));
    case 'histnote': return { ...s, seq: s.seq + 1, rows: [...s.rows, { k: 'histnote', key: s.seq + 1, text: a.text }] };
    case 'idle': return { ...s, rows: s.rows.map((r) => (r.k === 'muse' && r.live ? { ...r, live: false } : r)) };
    default: return s;
  }
}

// Muse Code 側の行。続けて話すときは、LINEのようにアイコンと名前を最初の1回だけ出す
function Them({ cls, cont, live, children }: { cls?: string; cont: boolean; live?: boolean; children: ReactNode }) {
  return (
    <div className={`line them${cls ? ` ${cls}` : ''}${cont ? ' cont' : ''}`} data-live={live == null ? undefined : live ? '1' : '0'}>
      <div className="avatar" aria-hidden="true">M</div>
      <div className="line-main">
        {!cont && <div className="line-name">Muse Code</div>}
        {children}
      </div>
    </div>
  );
}

function ApprovalCard({ a, closed, onClosed }: { a: ApprovalView; closed: string | null; onClosed(text: string): void }) {
  const [pending, setPending] = useState(false);
  if (closed != null) return <div className="ask-card done" data-id={a.id}><div className="status">{closed}</div></div>;
  return (
    <div className="ask-card" data-id={a.id}>
      <div className="what">{`Muse Codeが${a.title}`}</div>
      {a.detail && <pre>{a.detail}</pre>}
      {a.reason && <div className="note">{a.reason}</div>}
      {a.protectedWrite && <div className="note">守られているファイルへの書き込みです。</div>}
      <div className="row wrap">
        {a.choices.map((c) => {
          const tip = [c.raw, c.preview].filter(Boolean).join(' / ');
          return (
            <button key={c.id} className={c.approve ? 'btn primary' : 'btn'} type="button" title={tip || undefined} disabled={pending}
              onClick={async () => {
                setPending(true);
                const res = await desk().muse.answer(a.id, c.id);
                onClosed(res.ok ? `「${c.label}」を選びました。` : res.message || '答えを送れませんでした。');
              }}>{c.label}</button>
          );
        })}
      </div>
    </div>
  );
}

function QuestionCard({ q, closed, answered, onAnswered }: { q: QuestionSet; closed: string | null; answered?: AnswerLine[]; onAnswered(lines: AnswerLine[]): void }) {
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [frees, setFrees] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  if (closed != null) {
    return (
      <div className="ask-card done" data-qid={q.id}>
        <div className="status">{closed}</div>
        {answered && answered.map((l, i) => (
          <div key={i} className="q-done">
            {l.question && <div className="q-q">{l.question}</div>}
            <div className="q-a">
              {l.picked.map((p) => <span key={p} className="q-pick">{p}</span>)}
              {l.free && <span className="q-free">{l.free}</span>}
            </div>
          </div>
        ))}
      </div>
    );
  }
  const toggle = (qid: string, label: string, multiple: boolean) => setPicks((p) => {
    const cur = p[qid] || [];
    if (!multiple) return { ...p, [qid]: [label] };
    return { ...p, [qid]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
  });
  const go = async () => {
    const answers = q.questions.map((x): QuestionAnswer => {
      const set = picks[x.id] || [];
      const ft = (frees[x.id] || '').trim();
      const a: QuestionAnswer = { questionId: x.id };
      if (!set.length) { if (ft) a.freeText = ft; } else {
        if (x.mode === 'multiple') a.selectedLabels = set; else a.selectedLabel = set[0];
        if (ft) a.note = ft;
      }
      return a;
    });
    setSending(true);
    const res = await desk().muse.answerQuestion(q.id, answers);
    if (res.ok) onAnswered(answerLines(q.questions, answers));
    else { setSending(false); setErr(res.message || '答えを送れませんでした。'); }
  };
  return (
    <div className="ask-card" data-qid={q.id}>
      {q.questions.map((x) => (
        <div key={x.id} className="q">
          {x.header && <div className="what">{x.header}</div>}
          <div>{x.question}</div>
          <div className="row wrap">
            {x.options.map((o) => (
              <button key={o.label} className="btn opt" type="button" aria-pressed={(picks[x.id] || []).includes(o.label)} title={o.description || undefined}
                onClick={() => toggle(x.id, o.label, x.mode === 'multiple')}>{o.label}</button>
            ))}
          </div>
          <input className="free" type="text" placeholder="ほかの答え（自由に入力）" value={frees[x.id] || ''}
            onChange={(e) => setFrees((f) => ({ ...f, [x.id]: e.target.value }))} />
        </div>
      ))}
      <div className="row"><button className="btn primary" type="button" disabled={sending} onClick={go}>答える</button></div>
      {err && <div className="err">{err}</div>}
    </div>
  );
}

type View = 'chat' | 'term';
function savedView(): View {
  try { return localStorage.getItem('museView') === 'term' ? 'term' : 'chat'; } catch { return 'chat'; }
}

export interface MuseHandle { focusView(): void; isBusy(): boolean }

// 考える深さの呼び名（Muse Code の深さの名前はそのまま出し、目安を添える）
const EFFORT_LABEL: Record<string, string> = {
  none: 'none（考えない）', minimal: 'minimal（最小）', low: 'low（軽め）', medium: 'medium（ふつう）', high: 'high（深め）',
  xhigh: 'xhigh（かなり深く・利用枠を多く使う）', max: 'max（最大・利用枠を多く使う）', ultra: 'ultra（いちばん深く・利用枠を多く使う）',
};

// Muse Code のモデルと考える深さ。一覧は Muse Code を起動したときか、選ぶ欄を開いたときに読む（モデルは呼ばない）
function MuseModelPick({ settings, onPrefs, disabled }: { settings: PublicSettings; onPrefs(p: SettingsPatch): Promise<string | null>; disabled: boolean }) {
  const [models, setModels] = useState<MuseModel[] | null>(null);
  const [note, setNote] = useState('');
  const loading = useRef(false);
  const load = async () => {
    if (loading.current) return;
    loading.current = true;
    setNote('モデルの一覧を読んでいます…');
    const r = await desk().muse.models().catch((e) => ({ ok: false, models: [], message: String(e) }));
    loading.current = false;
    if (r.ok) { setModels(r.models); setNote(''); } else setNote(r.message || 'モデルの一覧を読めませんでした。');
  };
  useEffect(() => desk().muse.onHost(() => { load(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  // モデルが断られて既定に戻ったら、一覧を読み直す（断られたモデルに印が付く）
  useEffect(() => desk().muse.onModelReset(() => { load(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const want = settings.museModel || '';
  const def = models?.find((m) => m.isDefault);
  const cur = models ? (want ? models.find((m) => m.id === want) : def || models.find((m) => m.isActive)) : undefined;
  const efforts = cur ? cur.efforts : [];
  const first = () => { if (!models) load(); };
  return (
    <>
      <label className="model-pick">
        <span>モデル</span>
        <select aria-label="Muse Code のモデル" value={want} disabled={disabled} onFocus={first} onMouseDown={first} title={cur?.description || ''}
          onChange={async (e) => setNote((await onPrefs({ museModel: e.target.value, museEffort: '' })) || '')}>
          <option value="">{`既定${def ? `（${def.label}）` : ''}`}</option>
          {(models || []).map((m) => <option key={m.id} value={m.id} disabled={m.denied}>{m.denied ? `${m.label}（呼べませんでした）` : m.label}</option>)}
          {want && !(models || []).some((m) => m.id === want) && <option value={want}>{want}</option>}
        </select>
      </label>
      <label className="model-pick">
        <span>考える深さ</span>
        <select aria-label="Muse Code の考える深さ" value={settings.museEffort || ''} disabled={disabled || (!!cur && !efforts.length)} onFocus={first} onMouseDown={first}
          title={cur && !efforts.length ? 'このモデルは、考える深さを選べません。' : ''}
          onChange={async (e) => setNote((await onPrefs({ museEffort: e.target.value })) || '')}>
          <option value="">{`既定${cur?.defaultEffort ? `（${cur.defaultEffort}）` : ''}`}</option>
          {efforts.map((x) => <option key={x.tier} value={x.tier}>{EFFORT_LABEL[x.tier] || x.tier}</option>)}
          {settings.museEffort && !efforts.some((x) => x.tier === settings.museEffort) && <option value={settings.museEffort}>{EFFORT_LABEL[settings.museEffort] || settings.museEffort}</option>}
        </select>
      </label>
      {note && <span className="model-note">{note}</span>}
    </>
  );
}

// 添付：画像は大きければ縮めて（長い辺2000px・JPEG）base64 に、ほかのファイルは Mac の中の場所だけ
type Att = MuseAttachment & { url?: string };
const MAX_EDGE = 2000;
const blobToBase64 = (b: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result || '').replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(b);
});
async function toAtt(f: File): Promise<Att | null> {
  if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) {
    try {
      const bmp = await createImageBitmap(f);
      let w = bmp.width;
      let h = bmp.height;
      let blob: Blob = f;
      let type = f.type;
      if (f.size > 3 * 1024 * 1024 || Math.max(w, h) > MAX_EDGE) {
        const k = Math.min(1, MAX_EDGE / Math.max(w, h));
        w = Math.max(1, Math.round(w * k));
        h = Math.max(1, Math.round(h * k));
        const c = new OffscreenCanvas(w, h);
        c.getContext('2d')?.drawImage(bmp, 0, 0, w, h);
        blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
        type = 'image/jpeg';
      }
      bmp.close();
      const base64 = await blobToBase64(blob);
      return { kind: 'image', name: f.name || '画像', mediaType: type, base64, width: w, height: h, url: `data:${type};base64,${base64}` };
    } catch { return null; }
  }
  const p = desk().pathOf(f);
  return p ? { kind: 'file', name: f.name || p.split('/').pop() || 'ファイル', path: p } : null;
}

// 添付した画像を大きく見る画面。← → で前後の画像、Esc か外側を押すと閉じる
function Lightbox({ zoom, onClose, onMove }: { zoom: { list: string[]; i: number } | null; onClose(): void; onMove(d: number): void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!zoom) return undefined;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') onMove(-1);
      else if (e.key === 'ArrowRight') onMove(1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [zoom, onClose, onMove]);
  if (!zoom || !zoom.list[zoom.i]) return null;
  const many = zoom.list.length > 1;
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="添付した画像" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <img src={zoom.list[zoom.i]} alt={`添付した画像 ${zoom.i + 1}`} />
      {many && <button className="lb-nav prev" type="button" aria-label="前の画像" onClick={() => onMove(-1)}>‹</button>}
      {many && <button className="lb-nav next" type="button" aria-label="次の画像" onClick={() => onMove(1)}>›</button>}
      {many && <div className="lb-count">{`${zoom.i + 1} / ${zoom.list.length}`}</div>}
      <button className="lb-close" type="button" ref={closeRef} aria-label="閉じる" onClick={onClose}>×</button>
    </div>
  );
}

// 新しい会話：最初に送る内容を書くと、新しい会話を始めてそのまま送る（claude.ai の「新しいチャット」のように）
function NewChatModal({ open, busy, settings, onPrefs, onClose, onStart }: {
  open: boolean; busy: boolean; settings: PublicSettings; onPrefs(p: SettingsPatch): Promise<string | null>; onClose(): void; onStart(text: string): void;
}) {
  const [t, setT] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    setT('');
    setTimeout(() => ref.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  const go = () => { const q = t.trim(); if (q) onStart(q); };
  return (
    <div className="memo-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="newchat" role="dialog" aria-modal="true" aria-labelledby="newchat-title">
        <h3 id="newchat-title">新しい会話</h3>
        <p className="help">{`最初に送る内容を書くと、新しい会話を始めて Muse Code に送ります。${busy ? 'いま考えている返事は止めます。' : ''}`}</p>
        <textarea ref={ref} rows={5} value={t} placeholder="何をしますか？（⌘Enterで始める）"
          onChange={(e) => setT(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } }} />
        <div className="row">
          <MuseModelPick settings={settings} onPrefs={onPrefs} disabled={false} />
          <span className="spacer" />
          <button className="btn" type="button" onClick={onClose}>やめる</button>
          <button className="btn primary" type="button" disabled={!t.trim()} onClick={go}>始める</button>
        </div>
      </div>
    </div>
  );
}

export function MusePanel({ ref, active, museOn, settings, onShowMe, onPrefs }: {
  ref?: Ref<MuseHandle>;
  active: boolean;
  museOn: boolean;   // 選んでいる仕事場で Muse Code のタブを出しているか
  settings: PublicSettings;
  onShowMe(): void;
  onPrefs(p: SettingsPatch): Promise<string | null>;
}) {
  const [st, dispatch] = useReducer(reducer, { rows: [], ids: {}, echoes: [], seq: 0 });
  const [busy, setBusy] = useState(false);
  const [conn, setConn] = useState({ connected: false, version: '' });
  const [text, setText] = useState('');
  const [hist, setHist] = useState({ current: '', readonly: false, title: '' });
  const [histOpen, setHistOpen] = useState(false);
  const [view, setViewState] = useState<View>(savedView);
  const [term, setTerm] = useState({ text: '停止中', running: false });
  // 返事のあとに送る予定の数・止めている途中か・直して送り直す元の発言・新しい会話の画面
  const [queued, setQueued] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [editKey, setEditKey] = useState<number | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [hint, setHint] = useState('');
  const [atts, setAtts] = useState<Att[]>([]);
  const [zoom, setZoom] = useState<{ list: string[]; i: number } | null>(null);
  const closeZoom = useCallback(() => setZoom(null), []);
  const moveZoom = useCallback((d: number) => setZoom((z) => (z ? { ...z, i: (z.i + d + z.list.length) % z.list.length } : z)), []);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);
  const termRef = useRef<TermHandle>(null);
  const noted = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const viewRef = useRef(view);
  viewRef.current = view;

  const last = st.rows[st.rows.length - 1];
  const streaming = !!last && last.k === 'muse' && last.live;
  // 許可や質問の答えを待っているあいだは「入力中」を出さない
  const waiting = st.rows.some((r) => (r.k === 'approval' || r.k === 'question') && r.closed == null);
  const typing = busy && !streaming && !waiting;
  const stateText = busy
    ? (waiting ? '許可・答えを待っています' : conn.connected ? '返事を書いています…' : 'Muse Codeを起動しています…')
    : (conn.connected ? `つながっています${conn.version ? `（Muse Code ${conn.version}）` : ''}` : '未接続');

  useLayoutEffect(() => { const c = chatRef.current; if (c) c.scrollTop = c.scrollHeight; }, [st.rows, typing]);

  const focusView = () => setTimeout(() => {
    if (viewRef.current === 'chat') askRef.current?.focus();
    else { termRef.current?.refit(); termRef.current?.focus(); }
  }, 0);
  useImperativeHandle(ref, () => ({ focusView, isBusy: () => busyRef.current }));

  // 会話と端末の切り替え（どちらを見ていたかは、この Mac だけで覚えておく）
  const setView = (v: View) => {
    setViewState(v);
    try { localStorage.setItem('museView', v); } catch { /* 覚えられなくても切り替えはする */ }
    viewRef.current = v;
    focusView();
  };

  useEffect(() => {
    const m = desk().muse;
    const offs = [
      m.onItem((v) => dispatch({ t: 'item', v, replay: false })),
      m.onApproval((a) => dispatch({ t: 'approval', a })),
      m.onApprovalClosed(({ id, decision }) => dispatch({
        t: 'approvalClosed', id, onlyOpen: true,
        text: /^approved/.test(decision) ? '許可されました。' : decision === 'timedOut' ? '時間切れで取り消されました。' : '取り消されました。',
      })),
      m.onQuestion((q) => dispatch({ t: 'question', q })),
      m.onQuestionClosed(({ id }) => dispatch({ t: 'questionClosed', id, text: '取り消されました。', onlyOpen: true })),
      m.onDone(({ ok, cancelled, message }) => {
        if (ok) return;
        dispatch(cancelled ? { t: 'notice', text: message || '止めました。' } : { t: 'err', text: message || '途中で止まりました。' });
      }),
      m.onQueue(({ count }) => setQueued(count)),
      // 選んだモデルが断られて既定に戻ったら、画面の設定もそろえる
      m.onModelReset(() => { onPrefs({ museModel: '' }); }),
      m.onIdle(() => {
        setBusy(false);
        setStopping(false);
        setQueued(0);
        dispatch({ t: 'idle' });
        if (viewRef.current === 'chat') askRef.current?.focus();
      }),
      m.onHost(({ version, sdk, mismatch }) => {
        setConn({ connected: true, version: version || '' });
        if (mismatch && !noted.current) {
          noted.current = true;
          dispatch({ t: 'notice', text: `Muse Code（${version}）と、このアプリの部品（${sdk}）の版が違うため、表示が崩れることがあります。` });
        }
      }),
      m.onEnded(({ message }) => { setConn({ connected: false, version: '' }); setBusy(false); dispatch({ t: 'notice', text: message }); }),
      m.onProblem(({ message }) => dispatch({ t: 'err', text: message })),
      m.onNotice(({ message }) => dispatch({ t: 'notice', text: message })),
      m.onHistory(({ id, title }) => setHist((h) => ({ ...h, current: id, title }))),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  // 送る。mode を渡さなければ、返事を待っていないときはふつうに、考えている途中なら割り込む。
  // 直して送り直すときは、考えている途中なら今の考えを止めてこれで考え直し（replace）、そうでなければふつうに送る
  const addFiles = async (list: FileList | File[] | null) => {
    const files = Array.from(list || []);
    if (!files.length) return;
    const got = (await Promise.all(files.map(toAtt))).filter((a): a is Att => !!a);
    if (got.length < files.length) setHint('読めないファイルがあったので、外しました（画像は PNG・JPEG・GIF・WebP）。');
    setAtts((cur) => [...cur, ...got].slice(0, 16));
    askRef.current?.focus();
  };
  const send = async (how?: MuseSendMode, override?: string) => {
    const q = (override ?? text).trim();
    const sendAtts = override == null ? atts : [];
    if ((!q && !sendAtts.length) || hist.readonly) return;
    const wasBusy = busyRef.current;
    let mode: MuseSendMode = how || (wasBusy ? 'steer' : 'new');
    const fromEdit = override == null ? editKey : null;
    if (fromEdit != null) mode = wasBusy ? 'replace' : 'new';
    if (!wasBusy && (mode === 'steer' || mode === 'queue' || mode === 'replace')) mode = 'new';
    const imgs = sendAtts.filter((a) => a.kind === 'image');
    const fileNames = sendAtts.filter((a) => a.kind === 'file').map((a) => a.name);
    dispatch({ t: 'echo', text: museDisplayText(q, imgs.length, fileNames), body: q, steer: mode === 'steer', queued: mode === 'queue', images: imgs.map((a) => a.url || ''), files: fileNames });
    if (override == null) setAtts([]);
    if (fromEdit != null) dispatch({ t: 'edited', key: fromEdit });
    setEditKey(null);
    setHint('');
    if (override == null) { setText(''); requestAnimationFrame(() => autosize(askRef.current)); }
    setBusy(true);
    const r = await desk().muse.send({ text: q, mode, attachments: sendAtts.map(({ url: _u, ...a }) => a as MuseAttachment) });
    if (!r.ok) {
      dispatch({ t: 'echoFailed', text: museDisplayText(q, imgs.length, fileNames) });
      if (override == null && sendAtts.length) setAtts((cur) => (cur.length ? cur : sendAtts));
      if (!wasBusy) setBusy(false);
      dispatch({ t: 'err', text: r.message || '送れませんでした。' });
      if (override == null) setText((cur) => cur || q);
    }
  };

  // 止める：考えを止め、返事のあとに送る予定だったものは入力欄に戻す
  const stopNow = async () => {
    setStopping(true);
    const r = await desk().muse.stop();
    if (r.restored) {
      dispatch({ t: 'unqueued' });
      setText((cur) => (cur ? `${cur}\n\n${r.restored}` : r.restored || ''));
      setHint('送る予定だったものを、入力欄に戻しました。');
    }
    if (!busyRef.current) setStopping(false);
  };
  const takeBack = async () => {
    const r = await desk().muse.unqueue();
    dispatch({ t: 'unqueued' });
    if (r.restored) { setText((cur) => (cur ? `${cur}\n\n${r.restored}` : r.restored || '')); setHint('送る予定だったものを、入力欄に戻しました。'); }
    askRef.current?.focus();
  };
  const startEdit = (key: number, body: string) => {
    setEditKey(key);
    setText(body);
    setHint('');
    setTimeout(() => { const el = askRef.current; if (el) { el.focus(); autosize(el); el.setSelectionRange(el.value.length, el.value.length); } }, 0);
  };

  // 止めたとき、まだ返事が出ていなければ、送った発言は取り下げられる。入力欄が空なら、その中身を戻して直せるようにする
  const restoredKeys = useRef(new Set<number>());
  useEffect(() => {
    for (const r of st.rows) {
      if (r.k !== 'me' || !r.retracted || restoredKeys.current.has(r.key)) continue;
      restoredKeys.current.add(r.key);
      setText((cur) => {
        if (cur.trim()) return cur;
        setHint('止めたので、送った内容を入力欄に戻しました。直して送れます。');
        return r.text;
      });
    }
  }, [st.rows]);

  const reset = async () => {
    await desk().muse.newChat();
    dispatch({ t: 'reset' });
    setHist({ current: '', readonly: false, title: '' });
    setBusy(false);
    setStopping(false);
    setQueued(0);
    setEditKey(null);
    setHint('');
    setAtts([]);
    askRef.current?.focus();
  };
  // 新しい会話の画面から：新しい会話を始めて、書いた内容をそのまま送る
  const startNew = async (first: string) => {
    setNewOpen(false);
    await reset();
    await send('new', first);
  };

  const pick = async (id: string): Promise<string | null> => {
    if (busy) return '返事の途中なので開けません。止めてから選んでください。';
    const r = await desk().muse.open(id);
    if (!r.ok || !r.log) return r.message || 'この会話は開けませんでした。';
    dispatch({ t: 'replay', log: r.log });
    if (r.note) dispatch({ t: 'histnote', text: r.note });
    setHist({ current: r.log.id, title: r.log.title, readonly: !!r.readonly });
    setHistOpen(false);
    if (!r.readonly) setTimeout(() => askRef.current?.focus(), 0);
    return null;
  };

  const startTerm = async () => {
    setView('term');
    onShowMe();
    setTerm({ text: '起動中…', running: true });
    await new Promise((r) => setTimeout(r, 0));
    const ok = await termRef.current?.start({ kind: 'muse' });
    setTerm(ok ? { text: '動いています', running: true } : { text: '停止中', running: false });
  };

  // 開いたとき：端末で使っているなら、Muse Code の端末を自動で起動する（タブは切り替えない。しごと机を開いているあいだに1回だけ）
  const autoTried = useRef(false);
  useEffect(() => {
    if (!museOn || settings.museAuto === false || autoTried.current || term.running || viewRef.current !== 'term') return;
    autoTried.current = true;
    (async () => {
      setTerm({ text: '起動中…', running: true });
      await new Promise((r) => setTimeout(r, 300));
      const ok = await termRef.current?.start({ kind: 'muse' });
      setTerm(ok ? { text: '動いています', running: true } : { text: '停止中', running: false });
    })();
  }, [museOn, settings.museAuto]); // eslint-disable-line react-hooks/exhaustive-deps

  // 行を並べる。Muse Code 側の行が続くときは、2つ目から名前とアイコンを省く
  const rows: ReactNode[] = [];
  const lastMe = [...st.rows].reverse().find((r) => r.k === 'me' && !r.queued)?.key;
  let prevThem = false;
  for (const r of st.rows) {
    const cont = prevThem && isThem(r);
    prevThem = isThem(r);
    switch (r.k) {
      case 'date': rows.push(<div key={r.key} className="line-date">{r.text}</div>); break;
      case 'notice': rows.push(<div key={r.key} className="line-notice">{r.text}</div>); break;
      case 'histnote': rows.push(<div key={r.key} className="hist-note">{r.text}</div>); break;
      case 'me': {
        const canEdit = r.key === lastMe && !r.queued && !r.edited && !hist.readonly && !r.text.startsWith('〔質問への答え〕');
        const tag = r.edited ? '直す前' : r.queued ? '返事のあとに送ります' : r.steer ? '割り込み' : r.retracted ? '取り下げました' : '';
        rows.push(
          <div key={r.key} className={`line me${r.retracted ? ' retracted' : ''}${r.edited ? ' edited' : ''}${r.queued ? ' queued' : ''}`}>
            {canEdit && <button className="me-edit" type="button" title="この発言を直して送り直します（添付は付け直してください）" onClick={() => startEdit(r.key, r.body != null ? r.body : r.text)}>直して送り直す</button>}
            <span className="line-time">{tag ? <span className="me-tag">{tag}</span> : null}{timeOf(r.at)}</span>
            <div className="bubble">
              {r.images && r.images.some(Boolean) && (
                <div className="me-imgs">
                  {r.images.filter(Boolean).map((u, i, all) => (
                    <button key={i} type="button" className="img-btn" title="大きく見る" onClick={() => setZoom({ list: all, i })}><img src={u} alt={`添付した画像 ${i + 1}`} /></button>
                  ))}
                </div>
              )}
              {r.files && r.files.length > 0 && <div className="me-files">{r.files.map((f) => <span key={f} className="att-file">{f}</span>)}</div>}
              {r.body != null ? r.body : r.text}
            </div>
          </div>,
        );
        break;
      }
      case 'muse':
        rows.push(
          <Them key={r.key} cls={r.sub ? 'sub' : ''} cont={cont} live={r.live}>
            <div className="line-row"><div className="bubble"><Markdown text={r.text} /></div><span className="line-time">{timeOf(r.at)}</span></div>
            {r.cutOff && <div className="err">返事が途中で切れました。</div>}
          </Them>,
        );
        break;
      case 'tool': {
        const stText = MUSE_ST[r.status] || r.status;
        rows.push(
          <Them key={r.key} cls="tool" cont={cont}>
            <div className="tool-line" title={r.reason}>
              <span className="tool-name">{r.label}</span>
              {r.detail && <span className="tool-detail">{r.detail}</span>}
              {stText && <span className={`tool-st st-${r.status}`}>{stText}</span>}
            </div>
          </Them>,
        );
        break;
      }
      case 'err': rows.push(<Them key={r.key} cont={cont}><div className="err">{r.text}</div></Them>); break;
      case 'approval':
        rows.push(
          <Them key={r.key} cls="ask" cont={cont}>
            <ApprovalCard a={r.a} closed={r.closed} onClosed={(t) => dispatch({ t: 'approvalClosed', id: r.a.id, text: t })} />
          </Them>,
        );
        break;
      case 'question':
        rows.push(
          <Them key={r.key} cls="ask" cont={cont}>
            <QuestionCard q={r.q} closed={r.closed} answered={r.answered} onAnswered={(lines) => dispatch({ t: 'questionClosed', id: r.q.id, text: '答えました', answered: lines })} />
          </Them>,
        );
        break;
      default: break;
    }
  }
  // 「入力中…」の吹き出し。返事を待っていて、まだ文字が流れてきていないときだけ出す
  if (typing) {
    rows.push(
      <Them key="typing" cls="typing" cont={prevThem}>
        <div className="bubble dots" aria-label="返事を書いています"><i /><i /><i /></div>
      </Them>,
    );
  }

  return (
    <section className={`panel${active ? ' on' : ''}`} id="p-muse" role="tabpanel" aria-labelledby="tab-muse">
      <div className="term-bar">
        <div className="seg" role="group" aria-label="Muse Codeの表示">
          <button className="seg-btn" type="button" aria-pressed={view === 'chat'} onClick={() => setView('chat')}>会話</button>
          <button className="seg-btn" type="button" aria-pressed={view === 'term'} onClick={() => setView('term')}>端末</button>
        </div>
        <button className="btn small primary chat-only" type="button" hidden={view !== 'chat'} title="最初に送る内容を書いて、新しい会話を始めます" onClick={() => setNewOpen(true)}>＋ 新しい会話</button>
        <button className="btn small chat-only" type="button" hidden={view !== 'chat'} aria-expanded={histOpen} aria-controls="muse-hist" onClick={() => setHistOpen((o) => !o)}>会話の一覧</button>
        {view === 'chat' && <ConvTitle domId="muse-title" convId={hist.current} title={hist.title} onRenamed={(title) => setHist((h) => ({ ...h, title }))} />}
        <button className="btn primary term-only" type="button" hidden={view !== 'term'} disabled={term.running} onClick={startTerm}>Muse Codeを起動</button>
        <button className="btn term-only" type="button" hidden={view !== 'term'} disabled={!term.running} onClick={() => termRef.current?.kill()}>終了</button>
        <span className="where" id="muse-where">{settings.museDir}</span>
        <span className="state chat-only" hidden={view !== 'chat'}>{stateText}</span>
        <span className="state term-only" hidden={view !== 'term'}>{term.text}</span>
      </div>
      <div className="muse-chatview" hidden={view !== 'chat'}>
        <div className="chat line-chat" id="muse-chat" aria-live="polite" ref={chatRef}>
          {!st.rows.length && !typing && (
            <div className="empty-chat">
              <p>ここでMuse Codeと会話できます。左がMuse Code、右が自分の発言です。</p>
              <p>設定の「開くフォルダ」で動きます。ファイルの変更やコマンドの実行など、許可が必要なときはその都度ここで聞きます。</p>
              <p>Muse Codeにまだログインしていないときは、上の「端末」に切り替えて起動し、ログインしてください。</p>
            </div>
          )}
          {rows}
        </div>
        <div className={`composer${hist.readonly ? ' readonly' : ''}${dragOver ? ' drag' : ''}`}
          onDragOver={(e) => { if (hist.readonly || !e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setDragOver(true); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
          onDrop={(e) => { if (hist.readonly) return; e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}>
          {editKey != null && (
            <div className="compose-note edit">
              <span>{busy ? '直して送り直します。送ると、今の考えを止めて、この内容で考え直します。' : '直して送り直します。送ると、この内容で送ります（前の発言は「直す前」と出ます）。'}</span>
              <button className="btn small" type="button" onClick={() => { setEditKey(null); setText(''); }}>やめる</button>
            </div>
          )}
          {queued > 0 && (
            <div className="compose-note">
              <span>{`返事のあとに送る予定：${queued}件`}</span>
              <button className="btn small" type="button" onClick={takeBack}>取り消して入力欄に戻す</button>
            </div>
          )}
          {hint && <div className="compose-note"><span>{hint}</span></div>}
          {atts.length > 0 && (
            <div className="att-row" aria-label="添付">
              {atts.map((a, i) => (
                <span key={i} className={`att ${a.kind}`} title={a.kind === 'file' ? a.path : a.name}>
                  {a.kind === 'image'
                    ? <button type="button" className="img-btn" title="大きく見る" onClick={() => { const imgs = atts.filter((x) => x.kind === 'image').map((x) => x.url || ''); setZoom({ list: imgs, i: imgs.indexOf(a.url || '') }); }}><img src={a.url} alt={a.name} /></button>
                    : <span className="att-file">{a.name}</span>}
                  <button type="button" aria-label={`${a.name} を外す`} onClick={() => setAtts((cur) => cur.filter((_, j) => j !== i))}>×</button>
                </span>
              ))}
            </div>
          )}
          <textarea id="muse-ask" ref={askRef} rows={2} value={text} disabled={hist.readonly}
            placeholder={busy ? '考えている途中でも書けます（⌘Enterで割り込む・「終わったら送る」で返事のあとに送る）' : 'Muse Codeに送る（Enterで改行、⌘Enterで送る）'}
            onChange={(e) => { setText(e.target.value); autosize(e.target); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }}
            onPaste={(e) => { const fs = Array.from(e.clipboardData.files || []); if (fs.length) { e.preventDefault(); addFiles(fs); } }} />
          <div className="row">
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            <button className="btn small" type="button" disabled={hist.readonly} title="画像やファイルを添付します（ここにドラッグ・⌘V で貼り付けても）" onClick={() => fileRef.current?.click()}>添付</button>
            <MuseModelPick settings={settings} onPrefs={onPrefs} disabled={busy} />
            <span className="spacer" />
            {busy && <button className="btn" type="button" disabled={stopping} title="考えるのを止めます。返事のあとに送る予定のものも取り消して、入力欄に戻します" onClick={stopNow}>{stopping ? '止めています…' : '止める'}</button>}
            {busy && editKey == null && <button className="btn" type="button" disabled={(!text.trim() && !atts.length) || hist.readonly} title="今の返事が終わったら、続けて送ります" onClick={() => send('queue')}>終わったら送る</button>}
            {busy
              ? <button className="btn primary" id="muse-send" type="button" disabled={(!text.trim() && !atts.length) || hist.readonly} title={editKey != null ? '今の考えを止めて、この内容で考え直します' : '考えている途中に、このコメントを足します（止めずに、足した内容も入れて考え続けます）'} onClick={() => send()}>{editKey != null ? '止めて送り直す' : '割り込む'}</button>
              : <button className="btn primary" id="muse-send" type="button" disabled={hist.readonly} onClick={() => send()}>{editKey != null ? '送り直す' : '送る'}</button>}
          </div>
        </div>
      </div>
      <div className="termwrap" hidden={view !== 'term'}>
        <XTerm id="muse" ref={termRef} onExit={() => setTerm({ text: '停止中', running: false })} />
      </div>
      <Lightbox zoom={zoom} onClose={closeZoom} onMove={moveZoom} />
      <NewChatModal open={newOpen} busy={busy} settings={settings} onPrefs={onPrefs} onClose={() => setNewOpen(false)} onStart={startNew} />
      <HistoryPanel kind="muse" open={histOpen} current={hist.current} onClose={() => setHistOpen(false)} onPick={pick}
        onRemoved={(id) => { if (id === hist.current) reset(); }}
        onRenamed={(id, title) => { if (id === hist.current) setHist((h) => ({ ...h, title })); }} />
    </section>
  );
}
