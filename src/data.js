'use strict';
// 左の欄のデータ。Claude を通さず、各サービスの鍵で直接読む。
const ical = require('node-ical');

class DataError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const TIMEOUT = 20000;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const text = (v) => (typeof v === 'string' ? v : (v && typeof v.val === 'string' ? v.val : ''));

async function request(url, opts, label) {
  let res;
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

async function json(url, opts, label) {
  const res = await request(url, opts, label);
  if (res.status === 204) return null; // Chatwork は該当なしのとき 204 を返す
  try { return await res.json(); } catch { throw new DataError('parse', `${label}の返事を読めませんでした。`); }
}

// ---------- 予定（Googleカレンダーの「iCal形式の非公開アドレス」など .ics のURL） ----------
async function calendar(url, now = new Date()) {
  if (!url) throw new DataError('not_configured', 'カレンダーのURLが未設定です。');
  if (!/^https:\/\//.test(url)) throw new DataError('bad_config', 'カレンダーのURLは https:// で始まるものを入れてください。');
  const res = await request(url, {}, 'カレンダー');
  const body = await res.text();
  let parsed;
  try { parsed = ical.sync.parseICS(body); } catch { throw new DataError('parse', 'カレンダーの中身を読めませんでした。URLが .ics のものか確認してください。'); }
  return eventsForDay(parsed, now);
}

function eventsForDay(parsed, now = new Date()) {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(from.getTime() + 86400000 - 1);
  const today = ymd(from);
  const out = [];
  for (const ev of Object.values(parsed || {})) {
    if (!ev || ev.type !== 'VEVENT' || ev.status === 'CANCELLED') continue;
    let instances;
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
      });
    }
  }
  out.sort((a, b) => (b.allDay - a.allDay) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return out;
}

// ---------- Chatwork（APIトークン） ----------
const CW = 'https://api.chatwork.com/v2';
function cleanChatworkBody(body) {
  return String(body || '')
    .replace(/\[(?:To|rp|piconname|picon):[^\]]*\]/g, '')
    .replace(/\[\/?(?:info|title|code|hr|qt|qtmeta[^\]]*)\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
async function chatwork(token) {
  if (!token) throw new DataError('not_configured', 'ChatworkのAPIトークンが未設定です。');
  const headers = { 'X-ChatWorkToken': token, Accept: 'application/json' };
  const [rooms, tasks] = await Promise.all([
    json(`${CW}/rooms`, { headers }, 'Chatwork'),
    json(`${CW}/my/tasks?status=open`, { headers }, 'Chatwork'),
  ]);
  const roomList = Array.isArray(rooms) ? rooms : [];
  const unread = roomList
    .filter((r) => (r.unread_num || 0) > 0 || (r.mention_num || 0) > 0)
    .map((r) => ({ id: r.room_id, name: String(r.name || ''), unread: r.unread_num || 0, mention: r.mention_num || 0, updated: r.last_update_time || 0 }))
    .sort((a, b) => b.mention - a.mention || b.updated - a.updated);
  const taskList = (Array.isArray(tasks) ? tasks : [])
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

// ---------- Notion（連携トークン） ----------
const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2026-03-11';
const notionHeaders = (token) => ({ Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' });

function normalizeId(input) {
  const m = String(input || '').match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i);
  if (!m) return '';
  const h = m[0].replace(/-/g, '').toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const plain = (rich) => (Array.isArray(rich) ? rich.map((t) => t.plain_text || '').join('') : '');

function pageToTask(page, props) {
  const p = page.properties || {};
  const titleProp = Object.values(p).find((x) => x && x.type === 'title');
  const st = p[props.status];
  const due = p[props.due];
  return {
    title: plain(titleProp && titleProp.title) || '（無題）',
    status: (st && (st.status || st.select) && (st.status || st.select).name) || '',
    due: (due && due.date && due.date.start) || '',
    url: typeof page.url === 'string' ? page.url : '',
  };
}

async function notionTasks(token, userId, sources, props) {
  if (!token) throw new DataError('not_configured', 'Notionの連携トークンが未設定です。');
  const uid = normalizeId(userId);
  if (!uid) throw new DataError('not_configured', 'NotionのユーザーID（担当者）が未設定です。');
  const list = Array.isArray(sources) ? sources : [];
  return Promise.all(list.map(async (src) => {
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
      return { id: src.id, name: src.name, items: ((j && j.results) || []).map((pg) => pageToTask(pg, props)) };
    } catch (e) {
      let msg = e.message;
      if (e.code === 'not_found') msg = 'このタスクリストが見つかりません。Notionでこのデータベースに連携を追加したか確認してください。';
      if (e.code === 'http' && /validation/i.test(e.message)) msg = `列の名前（${props.assignee}・${props.status}・${props.due}）がこのタスクリストと合っていない可能性があります。設定で直せます。`;
      return { id: src.id, name: src.name, error: msg };
    }
  }));
}

async function notionFindUser(token, email) {
  if (!token) throw new DataError('not_configured', '先にNotionの連携トークンを保存してください。');
  const want = String(email || '').trim().toLowerCase();
  if (!want) throw new DataError('bad_config', 'メールを入れてください。');
  let cursor;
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

async function notionDescribeSource(token, input) {
  if (!token) throw new DataError('not_configured', '先にNotionの連携トークンを保存してください。');
  const id = normalizeId(input);
  if (!id) throw new DataError('bad_config', 'NotionのURLかIDを貼ってください。');
  try {
    const ds = await json(`${NOTION}/data_sources/${id}`, { headers: notionHeaders(token) }, 'Notion');
    return { id: ds.id || id, name: plain(ds.title) || 'タスクリスト' };
  } catch (e) {
    if (e.code !== 'not_found' && e.code !== 'http') throw e;
  }
  // データベースのURLだった場合は、その中の最初のデータソースを使う
  try {
    const db = await json(`${NOTION}/databases/${id}`, { headers: notionHeaders(token) }, 'Notion');
    const first = db && Array.isArray(db.data_sources) && db.data_sources[0];
    if (!first) throw new DataError('not_found', 'このデータベースにデータソースがありません。');
    return { id: first.id, name: first.name || plain(db.title) || 'タスクリスト' };
  } catch (e) {
    if (e.code === 'not_found') throw new DataError('not_found', '見つかりませんでした。Notionでこのデータベースに連携を追加したか確認してください。');
    throw e;
  }
}

module.exports = { DataError, calendar, eventsForDay, chatwork, cleanChatworkBody, notionTasks, notionFindUser, notionDescribeSource, normalizeId, pageToTask };
