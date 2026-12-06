// 画面で使う、日付・時刻・名前の整え方。
import type { AccountKind } from '../../../shared/types';

export const desk = () => window.desk;
export const pad = (n: number) => String(n).padStart(2, '0');
export const hm = (d: Date) => `${d.getHours()}:${pad(d.getMinutes())}`;
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const DOW = ['日', '月', '火', '水', '木', '金', '土'];
export const isHttps = (u: unknown): u is string => typeof u === 'string' && /^https:\/\//.test(u);
export const KIND_LABEL: Record<AccountKind, string> = { work: '会社', personal: '個人' };
export const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
export const errText = (e: unknown) => String((e as Error)?.message || e);

// 会話の一覧の日時（今日・昨日・それより前）
export function whenLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `今日 ${hm(d)}`;
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨日 ${hm(d)}`;
  return `${d.getFullYear() === today.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）${hm(d)}`;
}

// 使用状況のリセットの時刻と、あとどれくらいか
export function resetLabel(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  const when = sameDay ? hm(d) : `${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）${hm(d)}`;
  const m = Math.round((ms - Date.now()) / 60000);
  let left = '';
  if (m > 0) {
    if (m < 60) left = `あと${m}分`;
    else if (m < 1440) left = `あと${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`;
    else { const h = Math.floor((m % 1440) / 60); left = `あと${Math.floor(m / 1440)}日${h ? `${h}時間` : ''}`; }
  }
  return `${when}にリセット${left ? `（${left}）` : ''}`;
}
export function stampLabel(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : `${d.toDateString() === new Date().toDateString() ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${hm(d)}`;
}

// Claude のツールの名前を、日本語の短い名前にする
const TOOL_LABEL: Record<string, string> = { Read: 'ファイルを読む', Glob: 'ファイルを探す', Grep: '中身を探す', WebSearch: 'Web検索', WebFetch: 'Webページを読む', Bash: 'コマンド', Write: 'ファイルを書く', Edit: 'ファイルを直す', TodoWrite: '段取りを整理' };
export const toolLabel = (name: string) => TOOL_LABEL[name] || (name.startsWith('mcp__') ? name.replace(/^mcp__/, '').replace(/__/, '：') : name);

// 入力欄の高さを中身に合わせる（200px まで）
export function autosize(t: HTMLTextAreaElement | null): void {
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 200)}px`;
}

// Slack のリアクションの名前を絵文字にする（よく使うものだけ。知らないものとワークスペース独自のものは :名前: のまま）
const EMOJI: Record<string, string> = {
  '+1': '👍', thumbsup: '👍', '-1': '👎', eyes: '👀', pray: '🙏', bow: '🙇', 'man-bowing': '🙇‍♂️', 'woman-bowing': '🙇‍♀️',
  ok: '🆗', ok_hand: '👌', ok_woman: '🙆‍♀️', ok_man: '🙆‍♂️', 'man-gesturing-ok': '🙆‍♂️', 'woman-gesturing-ok': '🙆‍♀️',
  white_check_mark: '✅', heavy_check_mark: '✔️', ballot_box_with_check: '☑️', tada: '🎉', clap: '👏', raised_hands: '🙌',
  joy: '😂', smile: '😄', smiley: '😃', laughing: '😆', sweat_smile: '😅', blush: '😊', relaxed: '☺️', grinning: '😀', innocent: '😇',
  heart: '❤️', sob: '😭', cry: '😢', thinking_face: '🤔', fire: '🔥', sparkles: '✨', star: '⭐', muscle: '💪', '100': '💯',
  bulb: '💡', memo: '📝', rocket: '🚀', wave: '👋', exclamation: '❗', question: '❓', warning: '⚠️', x: '❌', o: '⭕',
  hugging_face: '🤗', sunglasses: '😎', scream: '😱', confused: '😕', bangbang: '‼️', point_up: '☝️', handshake: '🤝',
};
export const emojiOf = (name: string): string => {
  const n = String(name || '').replace(/::skin-tone-\d$/, '');
  return EMOJI[n] || `:${n}:`;
};
