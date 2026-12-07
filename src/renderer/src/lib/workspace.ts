// 仕事場（Profile）の作り方と、Claude の使い方を替えるときの中身。設定・右上の切り替え・claude.ai の画面から使う。
import type { AccountKind, Profile } from '../../../shared/types';

// 新しい仕事場。会社：Claude Code・Chatwork／Notion／Slack・カレンダーあり・Muse Code なし。個人：claude.ai の画面・Notion・Muse Code あり
export function newWorkspace(kind: AccountKind, name?: string): Profile {
  const id = `p${Date.now().toString(36)}`;
  const work = kind === 'work';
  return {
    id, name: name || (work ? '会社' : '個人'), configDir: `~/.claude-shigoto-${id}`, kind,
    claude: work ? 'code' : 'web', muse: !work, left: work ? ['chatwork', 'notion', 'slack'] : ['notion'], calendar: work, model: '', effort: '', chat: true, showCal: true, term: true, duet: true, duetUrl: '',
  };
}

// Claude Code にする。会社の仕事場は、コネクタで読むもの（Chatwork・Notion・Slack・カレンダー）も初めの形に戻す
export function toCode(p: Profile): Partial<Profile> {
  return p.kind === 'work' ? { claude: 'code', calendar: true, left: ['chatwork', 'notion', 'slack'] } : { claude: 'code' };
}
// claude.ai の画面にする。コネクタが使えないので、Slack とカレンダー（Claude 経由）は外す
export function toWeb(p: Profile): Partial<Profile> {
  return { claude: 'web', calendar: false, left: p.left.filter((k) => k !== 'slack') };
}
