// claude.ai の画面。claude.ai の画面の仕事場では Claude のタブ（無料のアカウントでも使える）、Claude Code の仕事場では「claude.ai」のタブ（チャットの履歴・続き）。
// 下の枠の場所を裏方に伝えると、そこに claude.ai（仕事場ごとに別のログイン）が重なって出る。
// 設定や使用状況を開いているあいだは、それが隠れないよう claude.ai を引っ込める（active が false）。
import { useEffect, useRef, useState } from 'react';
import type { Profile, WebState } from '../../../shared/types';
import { AcctChip } from '../lib/account';
import { desk } from '../lib/format';

export function WebClaudePanel({ active, visible, profile, onUseCode }: { active: boolean; visible: boolean; profile: Profile; onUseCode(): void }) {
  const frame = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<WebState | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const offs = [
      desk().web.onState((s) => { if (s.profileId === profile.id) setSt(s); }),
      desk().web.onNotice((n) => { if (n.profileId === profile.id) setNotice(n.message); }),
    ];
    return () => { for (const off of offs) off(); };
  }, [profile.id]);

  useEffect(() => {
    setSt(null);
    setNotice('');
  }, [profile.id]);

  useEffect(() => {
    const el = frame.current;
    if (!active || !visible || !el) { desk().web.hide(); return undefined; }
    let raf = 0;
    const place = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        desk().web.show(profile.id, { x: r.left, y: r.top, width: r.width, height: r.height });
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('resize', place); desk().web.hide(); };
  }, [active, visible, profile.id]);

  const loginPage = !!st && /^https:\/\/claude\.ai\/(login|magic-link|signup)/.test(st.url);
  const nav = (a: 'back' | 'forward' | 'reload' | 'home' | 'recents' | 'closePopup') => { setNotice(''); desk().web.nav(profile.id, a); };

  return (
    <section className={`panel${active ? ' on' : ''}`} id="p-claude-web" role="tabpanel" aria-labelledby={profile.claude === 'web' ? 'tab-claude' : 'tab-web'}>
      <div className="web-bar">
        <button className="btn small" type="button" disabled={!st?.canBack} onClick={() => nav('back')} aria-label="戻る">←</button>
        <button className="btn small" type="button" disabled={!st?.canForward} onClick={() => nav('forward')} aria-label="進む">→</button>
        <button className="btn small" type="button" onClick={() => nav('reload')}>再読み込み</button>
        <button className="btn small" type="button" onClick={() => nav('home')}>新しいチャット</button>
        <button className="btn small" type="button" onClick={() => nav('recents')}>チャットの一覧</button>
        <span className="web-title">{st ? (st.loading ? '読み込み中…' : st.title || 'claude.ai') : 'claude.ai を開いています…'}</span>
        {st?.popup && <button className="btn small primary" type="button" onClick={() => nav('closePopup')}>ログインの画面を閉じる</button>}
        <span className="spacer" />
        <AcctChip text={(k, p) => `${k}のclaude.ai${p && p.name !== k ? `（${p.name}）` : ''}`} />
      </div>
      {profile.kind === 'work' && profile.claude === 'web' && (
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
