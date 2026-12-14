// 仕事場（Profile）の作り方と、Claude の使い方を替えるときの中身。設定・右上の切り替え・claude.ai の画面から使う。
import type { AccountKind, Profile } from '../../../shared/types';

// 新しい仕事場。会社：Claude Code・Chatwork／Notion／Slack・カレンダーあり・Muse Code なし。個人：claude.ai の画面・Notion・Muse Code あり
export function newWorkspace(kind: AccountKind, name?: string): Profile {
  const id = `p${Date.now().toString(36)}`;
  const work = kind === 'work';
  return {
    id, name: name || (work ? '会社' : '個人'), configDir: `~/.claude-hikidashi-${id}`, kind,
    claude: work ? 'code' : 'web', muse: !work, left: work ? ['chatwork', 'notion', 'slack'] : ['notion'], calendar: work, model: '', effort: '', chat: true, showCal: true, term: true, duet: true, duetUrl: '', tabOrder: [],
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

// ---------- タブの並び ----------
// その仕事場で出すタブ：Claude Code の仕事場は「Claude Code」（出す設定のとき）と「claude.ai」、claude.ai の画面の仕事場は「claude.ai」。
// 「Claude Duet」「ターミナル」は設定でオンのとき、「Muse Code」は個人の仕事場。
// 並びは仕事場の tabOrder（ドラッグで変えたもの）。入っていないタブは、決まった並び（Muse Code はターミナルの右）のところに足す
export type TabKey = 'claude' | 'web' | 'duet' | 'shell' | 'muse';
export const TAB_DEFAULT: TabKey[] = ['claude', 'web', 'duet', 'shell', 'muse'];
export function orderOf(p: Profile): TabKey[] {
  const mine = (p.tabOrder || []).filter((t): t is TabKey => (TAB_DEFAULT as string[]).includes(t));
  const out = [...new Set(mine)];
  // 並びに無いタブは、決まった並びで1つ前のタブのすぐ右に入れる
  for (const t of TAB_DEFAULT) {
    if (out.includes(t)) continue;
    const before = TAB_DEFAULT.slice(0, TAB_DEFAULT.indexOf(t)).reverse().find((x) => out.includes(x));
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, t);
  }
  return out;
}
export function tabsOf(p: Profile): TabKey[] {
  const shown: Record<TabKey, boolean> = { claude: p.claude !== 'web' && p.chat !== false, web: true, duet: p.duet !== false, shell: p.term !== false, muse: !!p.muse };
  return orderOf(p).filter((t) => shown[t]);
}
// t を target の前（after なら後ろ）に動かした並び。見えていないタブの場所はそのまま
export function moveTab(order: TabKey[], t: TabKey, target: TabKey, after: boolean): TabKey[] {
  if (t === target) return order;
  const rest = order.filter((x) => x !== t);
  const i = rest.indexOf(target);
  if (i < 0) return order;
  rest.splice(after ? i + 1 : i, 0, t);
  return rest;
}
