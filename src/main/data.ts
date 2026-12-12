// 左の欄のデータ。Claude を通さず、各サービスの鍵で直接読む。
import ical, { type CalendarResponse, type VEvent } from 'node-ical';
import type { CalEvent, ChatworkData, CwRoom, CwTask, NotionList, NotionProps, NotionSource, NotionTask, PeekData, PeekMsg } from '../shared/types';

export class DataError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const TIMEOUT = 20000;
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const text = (v: unknown): string => (typeof v === 'string' ? v : (v && typeof (v as { val?: unknown }).val === 'string' ? (v as { val: string }).val : ''));

// 予定の説明などに入っている HTML を、ただの文にする（改行は残す）。画面には React の {} で文として入れる
export function plainText(raw: unknown, max = 2000): string {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '・')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

async function request(url: string, opts: RequestInit, label: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    throw new DataError('network', `${label}に接続できませんでした。ネットワークを確認してください。`);
  }
  if (res.status === 401 || res.status === 403) throw new DataError('auth', `${label}の鍵が正しくないか、読む権限がありません（${res.status}）。`);
  if (res.status === 404) throw new DataError('not_found', `${label}で対象が見つかりません（404）。`);
  if (res.status === 429) throw new DataError('rate', `${label}の回数制限に達しました。少し待つと戻ります。`);
  if (!res.ok) {
    let body = '';
    try { body = (await res.text()).slice(0, 200); } catch { /* 本文なし */ }
    throw new DataError('http', `${label}がエラーを返しました（${res.status}）${body ? '：' + body : ''}`);
  }
  return res;
}

// 外のサービスの返事は形がまちまちなので any で受けて、使うところで確かめる
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(url: string, opts: RequestInit, label: string): Promise<any> {
  const res = await request(url, opts, label);
  if (res.status === 204) return null; // Chatwork は該当なしのとき 204 を返す
  try { return await res.json(); } catch { throw new DataError('parse', `${label}の返事を読めませんでした。`); }
}

// ---------- 予定（Googleカレンダーの「iCal形式の非公開アドレス」など .ics のURL） ----------
export async function calendar(url: string, now = new Date()): Promise<CalEvent[]> {
  if (!url) throw new DataError('not_configured', 'カレンダーのURLが未設定です。');
  if (!/^https:\/\//.test(url)) throw new DataError('bad_config', 'カレンダーのURLは https:// で始まるものを入れてください。');
  const res = await request(url, {}, 'カレンダー');
  const body = await res.text();
  let parsed: CalendarResponse;
  try { parsed = ical.sync.parseICS(body); } catch { throw new DataError('parse', 'カレンダーの中身を読めませんでした。URLが .ics のものか確認してください。'); }
  return eventsForDay(parsed, now);
}

export function eventsForDay(parsed: CalendarResponse | null | undefined, now = new Date()): CalEvent[] {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(from.getTime() + 86400000 - 1);
  const today = ymd(from);
  const out: CalEvent[] = [];
  for (const ev of Object.values(parsed || {}) as VEvent[]) {
    if (!ev || ev.type !== 'VEVENT' || ev.status === 'CANCELLED') continue;
    let instances: ReturnType<typeof ical.expandRecurringEvent>;
    try { instances = ical.expandRecurringEvent(ev, { from, to, expandOngoing: true }); } catch { continue; }
    for (const i of instances) {
      if (!i.start) continue;
      if (i.isFullDay) {
        // 終日予定は Mac の現地日付で比べる（終了日は含まない）
        const s = ymd(i.start);
        const e = i.end ? ymd(i.end) : s;
        if (!(s <= today && (today < e || s === e))) continue;
      } else {
        const end = i.end || i.start;
        if (!(i.start <= to && end > from)) continue;
      }
      const src = i.event || ev;
      const desc = text(src.description);
      const meet = (desc.match(/https:\/\/meet\.google\.com\/[a-z0-9-]+/i) || [])[0] || '';
      const zoom = (desc.match(/https:\/\/[a-z0-9.-]*zoom\.us\/j\/[0-9?=a-zA-Z.&-]+/) || [])[0] || '';
      out.push({
        title: text(i.summary) || text(src.summary) || '（タイトルなし）',
        allDay: !!i.isFullDay,
        start: i.start.toISOString(),
        end: i.end ? i.end.toISOString() : null,
        location: text(src.location).trim(),
        join: meet || zoom,
        desc: plainText(desc),
      });
    }
  }
  out.sort((a, b) => (Number(b.allDay) - Number(a.allDay)) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return out;
}

// ---------- Chatwork（APIトークン） ----------
const CW = 'https://api.chatwork.com/v2';
export function cleanChatworkBody(body: unknown): string {
  return String(body || '')
    .replace(/\[(?:To|rp|piconname|picon):[^\]]*\]/g, '')
    .replace(/\[\/?(?:info|title|code|hr|qt|qtmeta[^\]]*)\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export async function chatwork(token: string): Promise<ChatworkData> {
  if (!token) throw new DataError('not_configured', 'ChatworkのAPIトークンが未設定です。');
  const headers = { 'X-ChatWorkToken': token, Accept: 'application/json' };
  const [rooms, tasks] = await Promise.all([
    json(`${CW}/rooms`, { headers }, 'Chatwork'),
    json(`${CW}/my/tasks?status=open`, { headers }, 'Chatwork'),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const roomList: any[] = Array.isArray(rooms) ? rooms : [];
  const unread: CwRoom[] = roomList
    .filter((r) => (r.unread_num || 0) > 0 || (r.mention_num || 0) > 0)
    .map((r) => ({ id: r.room_id, name: String(r.name || ''), unread: r.unread_num || 0, mention: r.mention_num || 0, updated: r.last_update_time || 0 }))
    .sort((a, b) => b.mention - a.mention || b.updated - a.updated);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const taskList: CwTask[] = (Array.isArray(tasks) ? (tasks as any[]) : [])
    .map((t) => ({
      id: t.task_id,
      body: cleanChatworkBody(t.body),
      roomId: t.room && t.room.room_id,
      roomName: (t.room && t.room.name) || '',
      messageId: t.message_id || '',
      limit: t.limit_time || 0,
    }))
    .sort((a, b) => (a.limit || Infinity) - (b.limit || Infinity));
  return { rooms: unread, tasks: taskList, unreadTotal: roomList.reduce((s, r) => s + (r.unread_num || 0), 0) };
}

// 覗き見に出すメッセージの本文。Chatwork の書き方（[To:…]・[info] など）を外し、改行は残す
export function peekChatworkBody(body: unknown): string {
  return String(body || '')
    .replace(/\[(?:To|piconname|picon):[^\]]*\]/g, '')
    .replace(/\[rp [^\]]*\]/g, '↩ ')
    .replace(/\[qtmeta[^\]]*\]/g, '')
    .replace(/\[qt\]/g, '\n〔引用〕').replace(/\[\/qt\]/g, '\n')
    .replace(/\[title\]/g, '').replace(/\[\/title\]/g, '\n')
    .replace(/\[\/?info\]/g, '\n').replace(/\[\/?code\]/g, '\n').replace(/\[hr\]/g, '\n―――\n')
    .replace(/\[download:[^\]]*\]([^[]*)\[\/download\]/g, '〔ファイル〕$1')
    .replace(/\[(?:dtext|preview|deleted)[^\]]*\]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const PEEK_CW_MAX = 30;
// チャットの最近のメッセージ（最大100件を読み、新しい30件を古い順に）。読むだけで、既読にはしない（既読にするのは別の窓口）
export async function chatworkMessages(token: string, roomId: number): Promise<PeekData> {
  if (!token) throw new DataError('not_configured', 'ChatworkのAPIトークンが未設定です。');
  const id = Math.trunc(Number(roomId));
  if (!(id > 0)) throw new DataError('bad_config', 'チャットの指定が正しくありません。');
  const headers = { 'X-ChatWorkToken': token, Accept: 'application/json' };
  const j = await json(`${CW}/rooms/${id}/messages?force=1`, { headers }, 'Chatwork');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const all: any[] = Array.isArray(j) ? j : [];
  const messages: PeekMsg[] = all.slice(-PEEK_CW_MAX).map((m) => ({
    author: String((m && m.account && m.account.name) || '（名前なし）').slice(0, 60),
    at: m && m.send_time ? new Date(Number(m.send_time) * 1000).toISOString() : '',
    text: peekChatworkBody(m && m.body).slice(0, 4000),
  }));
  return { messages, via: 'token', more: all.length > PEEK_CW_MAX };
}

// ---------- Notion（連携トークン） ----------
const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2026-03-11';

// 入れたトークンで、そのサービスを読めるか1回だけ確かめる（保存する前に。読めなければ DataError）
export async function checkToken(name: 'chatworkToken' | 'notionToken', token: string): Promise<void> {
  if (name === 'chatworkToken') await json(`${CW}/me`, { headers: { 'X-ChatWorkToken': token, Accept: 'application/json' } }, 'Chatwork');
  else await json('https://api.notion.com/v1/users/me', { headers: notionHeaders(token) }, 'Notion');
}
const notionHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' });

export function normalizeId(input: unknown): string {
  const m = String(input || '').match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i);
  if (!m) return '';
  const h = m[0].replace(/-/g, '').toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const plain = (rich: unknown): string => (Array.isArray(rich) ? rich.map((t: { plain_text?: string }) => t.plain_text || '').join('') : '');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pageToTask(page: any, props: NotionProps): NotionTask {
  const p = page.properties || {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const titleProp: any = Object.values(p).find((x: any) => x && x.type === 'title');
  const st = p[props.status];
  const due = p[props.due];
  return {
    title: plain(titleProp && titleProp.title) || '（無題）',
    status: (st && (st.status || st.select) && (st.status || st.select).name) || '',
    due: (due && due.date && due.date.start) || '',
    url: typeof page.url === 'string' ? page.url : '',
  };
}

export async function notionTasks(token: string, userId: string, sources: NotionSource[], props: NotionProps): Promise<NotionList[]> {
  if (!token) throw new DataError('not_configured', 'Notionの連携トークンが未設定です。');
  const uid = normalizeId(userId);
  if (!uid) throw new DataError('not_configured', 'NotionのユーザーID（担当者）が未設定です。');
  const list = Array.isArray(sources) ? sources : [];
  return Promise.all(list.map(async (src): Promise<NotionList> => {
    const body = {
      filter: { and: [
        { property: props.assignee, people: { contains: uid } },
        { property: props.status, status: { does_not_equal: props.done } },
      ] },
      sorts: [{ property: props.due, direction: 'ascending' }],
      page_size: 50,
    };
    try {
      const j = await json(`${NOTION}/data_sources/${normalizeId(src.id)}/query`, { method: 'POST', headers: notionHeaders(token), body: JSON.stringify(body) }, 'Notion');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { id: src.id, name: src.name, items: ((j && j.results) || []).map((pg: any) => pageToTask(pg, props)) };
    } catch (err) {
      const e = err as DataError;
      let msg = e.message;
      if (e.code === 'not_found') msg = 'このタスクリストが見つかりません。Notionでこのデータベースに連携を追加したか確認してください。';
      if (e.code === 'http' && /validation/i.test(e.message)) msg = `列の名前（${props.assignee}・${props.status}・${props.due}）がこのタスクリストと合っていない可能性があります。設定で直せます。`;
      return { id: src.id, name: src.name, error: msg };
    }
  }));
}

// ページの中身（いちばん上の段のブロック）を、Markdown に近い書き方の文にする。入れ子の中身は読まない（Notion で見る）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function blocksToText(blocks: any[]): { text: string; nested: boolean } {
  const lines: string[] = [];
  let nested = false;
  let n = 0;
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object') continue;
    const t = b.type;
    const v = (b[t] || {}) as { rich_text?: unknown; checked?: boolean; title?: string; url?: string; caption?: unknown };
    const rt = plain(v.rich_text);
    if (b.has_children) nested = true;
    if (t !== 'numbered_list_item') n = 0;
    switch (t) {
      case 'paragraph': lines.push(rt); break;
      case 'heading_1': lines.push(`# ${rt}`); break;
      case 'heading_2': lines.push(`## ${rt}`); break;
      case 'heading_3': case 'heading_4': lines.push(`### ${rt}`); break;
      case 'bulleted_list_item': case 'toggle': lines.push(`- ${rt}`); break;
      case 'numbered_list_item': n += 1; lines.push(`${n}. ${rt}`); break;
      case 'to_do': lines.push(`- [${v.checked ? 'x' : ' '}] ${rt}`); break;
      case 'quote': case 'callout': lines.push(`> ${rt}`); break;
      case 'code': lines.push('```', rt, '```'); break;
      case 'divider': lines.push('---'); break;
      case 'child_page': lines.push(`〔ページ〕${v.title || ''}`); break;
      case 'child_database': lines.push(`〔データベース〕${v.title || ''}`); break;
      case 'table': lines.push('〔表〕（Notion で見てください）'); break;
      case 'image': case 'file': case 'pdf': case 'video': case 'audio': lines.push(`〔${t === 'image' ? '画像' : 'ファイル'}〕${plain(v.caption)}`); break;
      case 'bookmark': case 'embed': case 'link_preview': lines.push(`〔リンク〕${typeof v.url === 'string' ? v.url : ''}`); break;
      default: if (rt) lines.push(rt);
    }
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), nested };
}
export async function notionPage(token: string, pageUrl: string): Promise<PeekData> {
  if (!token) throw new DataError('not_configured', 'Notionの連携トークンが未設定です。');
  const id = normalizeId(pageUrl);
  if (!id) throw new DataError('bad_config', 'ページの指定が正しくありません。');
  const j = await json(`${NOTION}/blocks/${id}/children?page_size=100`, { headers: notionHeaders(token) }, 'Notion');
  const { text: body, nested } = blocksToText((j && j.results) || []);
  return { text: body.slice(0, 20000), via: 'token', more: !!(j && j.has_more) || nested };
}

export async function notionFindUser(token: string, email: string): Promise<{ id: string; name: string }> {
  if (!token) throw new DataError('not_configured', '先にNotionの連携トークンを保存してください。');
  const want = String(email || '').trim().toLowerCase();
  if (!want) throw new DataError('bad_config', 'メールを入れてください。');
  let cursor: string | undefined;
  let sawEmail = false;
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ page_size: '100' });
    if (cursor) q.set('start_cursor', cursor);
    const j = await json(`${NOTION}/users?${q}`, { headers: notionHeaders(token) }, 'Notion');
    for (const u of (j && j.results) || []) {
      const em = u && u.person && u.person.email;
      if (em) sawEmail = true;
      if (em && em.toLowerCase() === want) return { id: u.id, name: u.name || '' };
    }
    if (!j || !j.has_more) break;
    cursor = j.next_cursor;
  }
  if (!sawEmail) throw new DataError('no_email', 'この連携ではメールを読めませんでした。連携の権限で「ユーザー情報（メールアドレスを含む）」を許可するか、ユーザーIDを直接入れてください。');
  throw new DataError('not_found', 'このメールのNotionユーザーは見つかりませんでした。');
}

export async function notionDescribeSource(token: string, input: string): Promise<NotionSource> {
  if (!token) throw new DataError('not_configured', '先にNotionの連携トークンを保存してください。');
  const id = normalizeId(input);
  if (!id) throw new DataError('bad_config', 'NotionのURLかIDを貼ってください。');
  try {
    const ds = await json(`${NOTION}/data_sources/${id}`, { headers: notionHeaders(token) }, 'Notion');
    return { id: ds.id || id, name: plain(ds.title) || 'タスクリスト' };
  } catch (err) {
    const e = err as DataError;
    if (e.code !== 'not_found' && e.code !== 'http') throw e;
  }
  // データベースのURLだった場合は、その中の最初のデータソースを使う
  try {
    const db = await json(`${NOTION}/databases/${id}`, { headers: notionHeaders(token) }, 'Notion');
    const first = db && Array.isArray(db.data_sources) && db.data_sources[0];
    if (!first) throw new DataError('not_found', 'このデータベースにデータソースがありません。');
    return { id: first.id, name: first.name || plain(db.title) || 'タスクリスト' };
  } catch (err) {
    const e = err as DataError;
    if (e.code === 'not_found') throw new DataError('not_found', '見つかりませんでした。Notionでこのデータベースに連携を追加したか確認してください。');
    throw e;
  }
}

