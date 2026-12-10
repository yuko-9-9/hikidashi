// 左の欄（今日の予定・Chatwork・Notion）の読み込みと、自動の取り直し。
// 予定は全部の取り込み先をまとめたもの（Claude経由の分は裏で読み、読み終えたら知らせが来る）。
// Chatwork・Notion は選んでいる仕事場の分。トークンがある欄はそのサービスから直接、ない欄はその仕事場の Claude（コネクタ経由）で読む。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { CalData, ChatworkData, DataResult, LeftKind, LoadOpts, NotionList, Profile, PublicSettings, SecretName, SlackData, Via } from '../../../shared/types';
import { desk, errText } from './format';

export type PaneKey = 'cal' | 'cw' | 'notion' | 'slack';
export interface PaneState<T> {
  value: T | null;
  stamp: { at: number; via?: Via; profileId?: string } | null;
  failMsg: string | null;                        // 一時的に読めなかった（前の内容は残し、そのことだけ示す）
  error: { code: string; message: string } | null; // 欄に出す理由
  note: string;                                  // 中身がまだ無いときの案内
  loading: boolean;                              // Claude経由で読み込み中
}
export const PLAIN_LOADING = '読み込み中…';
const FIRST_NOTE = 'Claude経由で読み込み中です（1〜2分かかることがあります）…';
const SECRET: Partial<Record<PaneKey, SecretName>> = { cw: 'chatworkToken', notion: 'notionToken' };
const SHOWN: Partial<Record<PaneKey, LeftKind>> = { cw: 'chatwork', notion: 'notion', slack: 'slack' };
export const activeOf = (s: PublicSettings | null): Profile | undefined => s?.profiles.find((p) => p.id === s.activeProfile);
// 自動更新：トークンで直接読む欄は 予定5分・Chatwork 2分・Notion 10分、Claude経由の欄は30分ごと
// （Claude経由で一時的に読めなかったときは5分後。画面が隠れているときは止める）
const EVERY: Record<PaneKey, number> = { cal: 5, cw: 2, notion: 10, slack: 30 };

const empty = <T,>(note = PLAIN_LOADING): PaneState<T> => ({ value: null, stamp: null, failMsg: null, error: null, note, loading: false });
const isTransient = (r: { code?: string; transient?: boolean }) => r.code === 'network' || !!r.transient;

type Setter<T> = (fn: (p: PaneState<T>) => PaneState<T>) => void;

export function useLeftData(settingsRef: MutableRefObject<PublicSettings | null>) {
  const [cal, setCal] = useState<PaneState<CalData>>(() => empty());
  const [cw, setCw] = useState<PaneState<ChatworkData>>(() => empty());
  const [notion, setNotion] = useState<PaneState<NotionList[]>>(() => empty());
  const [slack, setSlack] = useState<PaneState<SlackData>>(() => empty());
  const last = useRef<Record<PaneKey, number>>({ cal: 0, cw: 0, notion: 0, slack: 0 });           // 最後に読みに行った時刻
  const retrySoon = useRef<Record<PaneKey, boolean>>({ cal: false, cw: false, notion: false, slack: false });

  // その欄を、選んでいる仕事場の Claude 経由で読むか（予定は取り込み先ごとに裏で決まるので、ここでは false）
  const viaClaude = useCallback((k: PaneKey) => {
    const s = settingsRef.current;
    if (k === 'slack') return activeOf(s)?.claude === 'code'; // Slack はトークンでは読まない
    const name = SECRET[k];
    return !!name && !s?.secretsSet?.[name] && activeOf(s)?.claude === 'code';
  }, [settingsRef]);
  // 選んでいる仕事場の左の欄に出すか（予定はいつも出す）
  const shown = useCallback((k: PaneKey) => {
    if (k === 'cal') return activeOf(settingsRef.current)?.showCal !== false;
    const want = SHOWN[k];
    return !want || !!activeOf(settingsRef.current)?.left.includes(want);
  }, [settingsRef]);

  // Claude経由は時間がかかるので、読んでいる間は「読み込み中」と出す
  const fetchPane = useCallback(async <T,>(k: PaneKey, set: Setter<T>, call: () => Promise<DataResult<T>>): Promise<DataResult<T>> => {
    last.current[k] = Date.now();
    const t = viaClaude(k) ? setTimeout(() => set((p) => ({ ...p, loading: true })), 400) : null;
    try {
      const r = await call();
      if (r && r.at) last.current[k] = r.at;
      retrySoon.current[k] = !!r && !r.ok && isTransient(r);
      return r;
    } catch (e) {
      return { ok: false, code: 'error', message: errText(e) };
    } finally {
      if (t) clearTimeout(t);
      set((p) => (p.loading ? { ...p, loading: false } : p));
    }
  }, [viaClaude]);

  // 読んでいるあいだに仕事場を替えたら、その結果は出さない（会社の Claude で読んだ Notion が、個人の仕事場に出てしまうのを防ぐ）。
  // 行き先の仕事場の分は、切り替えたときに読み直している
  const activeId = () => activeOf(settingsRef.current)?.id || '';
  // 予定はどの仕事場の分もまとめて出すので、読んだ仕事場は見ない（読んでいるあいだに替えたかだけ見る）
  const stale = (from: string, r: DataResult<unknown>, own: boolean) => from !== activeId() || (own && !!r.profileId && r.profileId !== activeId());
  // 読めなかったとき：一時的な失敗で前回の内容があれば残す。そうでなければ欄に理由を出す
  const apply = <T,>(set: Setter<T>, r: DataResult<T>, from: string, own = true) => { if (!stale(from, r as DataResult<unknown>, own)) set((p) => {
    if (r.ok) return { value: r.value, stamp: { at: r.at || Date.now(), via: r.via, profileId: r.profileId }, failMsg: null, error: null, note: '', loading: false };
    if (isTransient(r) && p.value) return { ...p, failMsg: r.message || '', loading: false };
    return { ...empty<T>(''), error: { code: r.code || 'error', message: r.message } };
  }); };

  const loadCalendar = useCallback(async (opts?: LoadOpts) => {
    if (!shown('cal')) { last.current.cal = Date.now(); setCal(() => empty('')); return; }
    const from = activeId();
    apply(setCal, await fetchPane('cal', setCal, () => desk().data.calendar(opts)), from, false);
  }, [fetchPane, shown]);
  const loadChatwork = useCallback(async (opts?: LoadOpts) => {
    if (!shown('cw')) { last.current.cw = Date.now(); setCw(() => empty('')); return; }
    const from = activeId();
    apply(setCw, await fetchPane('cw', setCw, () => desk().data.chatwork(opts)), from);
  }, [fetchPane, shown]);
  const loadNotion = useCallback(async (opts?: LoadOpts) => {
    if (!shown('notion')) { last.current.notion = Date.now(); setNotion(() => empty('')); return; }
    if (!settingsRef.current?.notionSources.length) {
      last.current.notion = Date.now();
      setNotion(() => ({ ...empty<NotionList[]>(''), error: { code: 'setup', message: '設定でタスクリストを追加すると、自分が担当の未完了タスクが出ます。' } }));
      return;
    }
    const from = activeId();
    apply(setNotion, await fetchPane('notion', setNotion, () => desk().data.notion(opts)), from);
  }, [fetchPane, settingsRef, shown]);

  const loadSlack = useCallback(async (opts?: LoadOpts) => {
    if (!shown('slack')) { last.current.slack = Date.now(); setSlack(() => empty('')); return; }
    const from = activeId();
    apply(setSlack, await fetchPane('slack', setSlack, () => desk().data.slack(opts)), from);
  }, [fetchPane, shown]);

  // force：Claude経由の欄も、覚えている結果を使わずに取り直す（「左の欄を更新」ボタン）
  const loadAll = useCallback((opts?: LoadOpts) => { loadCalendar(opts); loadChatwork(opts); loadNotion(opts); loadSlack(opts); }, [loadCalendar, loadChatwork, loadNotion, loadSlack]);

  // 起動したとき：Claude経由の欄には時間がかかることを出してから読む
  const start = useCallback(() => {
    const s = settingsRef.current;
    if (viaClaude('cw')) setCw(() => empty(FIRST_NOTE));
    if (shown('slack') && viaClaude('slack')) setSlack(() => empty(FIRST_NOTE));
    if (viaClaude('notion') && s?.notionSources.length) setNotion(() => empty(FIRST_NOTE));
    loadAll();
  }, [loadAll, settingsRef, viaClaude]);

  // アカウントを替えたとき：前のアカウントで読んだ中身が混ざらないよう、Claude 経由の欄は空にしてから読み直す
  // 予定はどの仕事場でも同じものを出すので、そのまま
  const switchAccount = useCallback((name: string) => {
    const note = `「${name}」のClaude経由で読み込み中です…`;
    setCw(() => empty(viaClaude('cw') ? note : PLAIN_LOADING));      // Chatwork のトークンも仕事場ごと
    setNotion(() => empty(viaClaude('notion') ? note : PLAIN_LOADING)); // Notion の設定も仕事場ごと
    setSlack(() => empty(note));
    loadCalendar(); // 予定を出すかは仕事場ごと
    loadChatwork();
    loadNotion();
    loadSlack();
  }, [loadCalendar, loadChatwork, loadNotion, loadSlack, viaClaude]);


  // 自動の取り直しと、画面に戻ったときの読み直し（Claude経由の欄は30分以内なら覚えている結果を使う）
  const loaders = useRef({ cal: loadCalendar, cw: loadChatwork, notion: loadNotion, slack: loadSlack, all: loadAll });
  loaders.current = { cal: loadCalendar, cw: loadChatwork, notion: loadNotion, slack: loadSlack, all: loadAll };
  // Claude経由の予定を読み終えたら、まとめ直したものを読み直す
  useEffect(() => desk().data.onChanged(() => { loaders.current.cal(); }), []);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return;
    const period = (k: PaneKey) => (viaClaude(k) ? (retrySoon.current[k] ? 5 : 30) : EVERY[k]) * 60000;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const k of ['cal', 'cw', 'notion', 'slack'] as PaneKey[]) if (Date.now() - last.current[k] >= period(k)) loaders.current[k]();
    }, 30000);
    const onVis = () => { if (document.visibilityState === 'visible') loaders.current.all(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [running, viaClaude]);

  return {
    cal, cw, notion, slack, viaClaude, shown,
    loadCalendar, loadChatwork, loadNotion, loadSlack, loadAll, switchAccount,
    start: () => { start(); setRunning(true); },
  };
}
export type LeftData = ReturnType<typeof useLeftData>;
