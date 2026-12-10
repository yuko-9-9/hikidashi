// claude.ai の画面。claude.ai の画面の仕事場では Claude のタブ（無料のアカウントでも使える）、Claude Code の仕事場では「claude.ai」のタブ（チャットの履歴・続き）。
// 下の枠の場所を裏方に伝えると、そこに claude.ai（仕事場ごとに別のログイン）が重なって出る。
// 設定や使用状況を開いているあいだは、それが隠れないよう claude.ai を引っ込める（active が false）。
// slot が duet のときは「Claude Duet」のタブ：同じ仕事場のログインのまま、claude.ai のタブとは別の画面で Claude Duet を開く。
import { useEffect, useRef, useState } from 'react';
import type { Profile, WebState } from '../../../shared/types';
import { AcctChip } from '../lib/account';
import { desk } from '../lib/format';

export function WebClaudePanel({ active, visible, profile, onUseCode, slot = 'chat', onSaved }: {
  active: boolean; visible: boolean; profile: Profile; onUseCode(): void; slot?: 'chat' | 'duet'; onSaved?(): void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<WebState | null>(null);
  const [notice, setNotice] = useState('');
  const duet = slot === 'duet';
  const key = duet ? `${profile.id}~duet` : profile.id;

  useEffect(() => {
    const offs = [
      desk().web.onState((s) => { if (s.profileId === key) setSt(s); }),
      desk().web.onNotice((n) => { if (n.profileId === key) setNotice(n.message); }),
    ];
    return () => { for (const off of offs) off(); };
  }, [key]);

  useEffect(() => {
    setSt(null);
    setNotice('');
  }, [key]);

  useEffect(() => {
    const el = frame.current;
    if (!active || !visible || !el) { desk().web.hide(key); return undefined; }
    let raf = 0;
    const place = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        desk().web.show(key, { x: r.left, y: r.top, width: r.width, height: r.height });
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('resize', place); desk().web.hide(key); };
  }, [active, visible, key]);

  const loginPage = !!st && /^https:\/\/claude\.ai\/(login|magic-link|signup)/.test(st.url);
  const nav = (a: 'back' | 'forward' | 'reload' | 'home' | 'recents' | 'closePopup') => { setNotice(''); desk().web.nav(key, a); };
  const [homeMsg, setHomeMsg] = useState('');
  const setHome = async () => {
    const r = await desk().web.setHome(key);
    setHomeMsg(r.ok ? 'このページを、次からこのタブで最初に開きます。' : r.message || '選べませんでした。');
    if (r.ok) onSaved?.();
  };
  useEffect(() => { setHomeMsg(''); }, [key]);
  // リンクで開く：デスクトップアプリの会話などのリンク（https://claude.ai/…）を貼って、このタブで開く
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');
  const [linkMsg, setLinkMsg] = useState('');
  const linkRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setLinkOpen(false); setLink(''); setLinkMsg(''); }, [key]);
  const openLinkBox = async () => {
    setLinkOpen((v) => !v);
    setLinkMsg('');
    // コピーしてあるのが claude.ai のリンクなら、最初から入れておく
    try { const t = (await navigator.clipboard.readText()).trim(); if (/^https:\/\/([a-z0-9-]+\.)*claude\.ai\//i.test(t)) setLink(t); } catch { /* 読めなければ空のまま */ }
    setTimeout(() => linkRef.current?.focus(), 0);
  };
  const goLink = async () => {
    const u = link.trim();
    if (!u) return;
    const r = await desk().web.go(key, u);
    if (!r.ok) { setLinkMsg(r.message || '開けませんでした。'); return; }
    setLinkOpen(false); setLink(''); setLinkMsg('');
  };

  return (
    <section className={`panel${active ? ' on' : ''}`} id={duet ? 'p-duet' : 'p-claude-web'} role="tabpanel" aria-labelledby={duet ? 'tab-duet' : profile.claude === 'web' ? 'tab-claude' : 'tab-web'}>
      <div className="web-bar">
        <button className="btn small" type="button" disabled={!st?.canBack} onClick={() => nav('back')} aria-label="戻る">←</button>
        <button className="btn small" type="button" disabled={!st?.canForward} onClick={() => nav('forward')} aria-label="進む">→</button>
        <button className="btn small" type="button" onClick={() => nav('reload')}>再読み込み</button>
        {duet ? (
          <>
            <button className="btn small" type="button" title="このタブで最初に開くページに戻ります" onClick={() => nav('home')}>最初のページ</button>
            <button className="btn small" type="button" title="いま開いているページを、次からこのタブで最初に開きます" onClick={setHome}>このページを最初に開く</button>
          </>
        ) : (
          <>
            <button className="btn small" type="button" onClick={() => nav('home')}>新しいチャット</button>
            <button className="btn small" type="button" onClick={() => nav('recents')}>チャットの一覧</button>
          </>
        )}
        <button className="btn small" type="button" aria-expanded={linkOpen} title="claude.ai のリンク（デスクトップアプリの会話のリンクなど）を貼って、このタブで開きます" onClick={openLinkBox}>リンクで開く</button>
        <span className="web-title">{st ? (st.loading ? '読み込み中…' : st.title || 'claude.ai') : 'claude.ai を開いています…'}</span>
        {st?.popup && <button className="btn small primary" type="button" onClick={() => nav('closePopup')}>ログインの画面を閉じる</button>}
        <span className="spacer" />
        <AcctChip text={(k, p) => `${k}の${duet ? 'Claude Duet' : 'claude.ai'}${p && p.name !== k ? `（${p.name}）` : ''}`} />
      </div>
      {linkOpen && (
        <form className="web-hint web-hint-row web-link" onSubmit={(e) => { e.preventDefault(); goLink(); }}>
          <input ref={linkRef} type="url" value={link} placeholder="https://claude.ai/code/session_…" aria-label="開く claude.ai のリンク"
            onChange={(e) => { setLink(e.target.value); setLinkMsg(''); }} onKeyDown={(e) => { if (e.key === 'Escape') setLinkOpen(false); }} />
          <button className="btn small primary" type="submit" disabled={!link.trim()}>開く</button>
          <button className="btn small" type="button" onClick={() => setLinkOpen(false)}>やめる</button>
          {linkMsg && <p className="err" role="alert">{linkMsg}</p>}
        </form>
      )}
      {duet && (homeMsg || !profile.duetUrl) && (
        <div className="web-hint" role="status">
          <p>{homeMsg || 'このタブは claude.ai の Claude Duet を開くためのタブです（ログインは「claude.ai」のタブと同じ）。Claude Duet の画面を開いたら「このページを最初に開く」を押すと、次からここが開きます。'}</p>
        </div>
      )}
      {!duet && profile.kind === 'work' && profile.claude === 'web' && (
        <div className="web-hint web-hint-row" role="note">
          <p>{`会社の仕事場「${profile.name}」が「claude.ai の画面」になっています。会社のClaude Code（コネクタでNotion・Slack・カレンダーなどを読む）で使うなら、切り替えてください。`}</p>
          <button className="btn small primary" type="button" onClick={onUseCode}>Claude Code にする</button>
        </div>
      )}
      {(loginPage || notice) && (
        <div className="web-hint" role="status">
          {notice && <p className="err">{notice}</p>}
          {loginPage && (
            <p>{`「${profile.name}」で使うアカウントでログインします。「Google で続ける」「Apple で続ける」は、この画面の上にログインの画面が重なって開きます（Google に断られることがあります。やめるときは上の「ログインの画面を閉じる」）。そのときは、メールアドレスを入れて「メールで続ける」→ 届いたメールの「Sign in with Claude.ai」をスマホかブラウザで開く → 出た確認コードをこの画面に入れます。ログインはこの仕事場だけに残り、ほかの仕事場やブラウザとは混ざりません。`}</p>
          )}
        </div>
      )}
      <div className="web-frame" ref={frame}>
        <p className="note">claude.ai を開いています…</p>
      </div>
    </section>
  );
}
