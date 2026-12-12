// 左の欄のデータ処理の試験（ネットにはつながず、返事を作って確かめる）。npm test で実行。
import assert from 'node:assert';
import ical from 'node-ical';
import * as data from '../src/main/data';

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
DTSTART;TZID=Asia/Tokyo:20240205T100000
DTEND;TZID=Asia/Tokyo:20240205T101500
RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR
UID:rec1
SUMMARY:MTG
LOCATION:CIC Fukuoka
DESCRIPTION:Join https://meet.google.com/abc-defg-hij
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261125
DTEND;VALUE=DATE:20261126
UID:allday-today
SUMMARY:締め日
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261124
DTEND;VALUE=DATE:20261125
UID:allday-yesterday
SUMMARY:昨日の終日
END:VEVENT
BEGIN:VEVENT
DTSTART:20261125T050000Z
DTEND:20261125T060000Z
UID:single
SUMMARY:打ち合わせ
END:VEVENT
BEGIN:VEVENT
DTSTART:20261126T050000Z
DTEND:20261126T060000Z
UID:tomorrow
SUMMARY:明日の予定
END:VEVENT
END:VCALENDAR`;

(async () => {
  // 予定：今日の分だけ、終日が先頭
  const now = new Date(2026, 10, 25, 12, 0, 0); // 現地時間 11/25 12:00
  const evs = data.eventsForDay(ical.sync.parseICS(ICS), now);
  const titles = evs.map((e) => e.title);
  assert.deepStrictEqual(titles.includes('締め日'), true);
  assert.deepStrictEqual(titles.includes('昨日の終日'), false);
  assert.deepStrictEqual(titles.includes('明日の予定'), false);
  assert.strictEqual(evs[0].title, '締め日');
  const mtg = evs.find((e) => e.title === 'MTG');
  assert.ok(mtg, '繰り返し予定が今日に出る');
  assert.strictEqual(mtg.join, 'https://meet.google.com/abc-defg-hij');
  assert.strictEqual(mtg.location, 'CIC Fukuoka');

  // Chatwork：本文のタグ除去、204（該当なし）
  assert.strictEqual(data.cleanChatworkBody('[To:123]鳴海さん\n[info][title]確認[/title]資料を見る[/info]'), '鳴海さん 確認 資料を見る');
  const realFetch = global.fetch;
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/rooms')) return new Response(JSON.stringify([
      { room_id: 1, name: 'A', unread_num: 2, mention_num: 0, last_update_time: 10 },
      { room_id: 2, name: 'B', unread_num: 0, mention_num: 0, last_update_time: 20 },
      { room_id: 3, name: 'C', unread_num: 1, mention_num: 1, last_update_time: 5 },
    ]), { status: 200 });
    if (url.includes('/my/tasks')) return new Response(null, { status: 204 });
    throw new Error('unexpected ' + url);
  };
  const cw = await data.chatwork('token');
  assert.deepStrictEqual(cw.rooms.map((r) => r.name), ['C', 'A']);
  assert.strictEqual(cw.tasks.length, 0);
  assert.strictEqual(cw.unreadTotal, 3);

  // Chatwork：鍵が違う
  global.fetch = async () => new Response('{"errors":["Invalid API token"]}', { status: 401 });
  await assert.rejects(data.chatwork('bad'), (e: data.DataError) => e.code === 'auth');
  // 保存する前の確かめ：鍵が違えば auth。読めればそのまま（Chatwork は /me、Notion は /users/me を1回だけ読む）
  await assert.rejects(data.checkToken('notionToken', 'bad'), (e: data.DataError) => e.code === 'auth');
  const seen: string[] = [];
  global.fetch = async (input) => { seen.push(String(input)); return new Response('{"account_id":1,"object":"user"}', { status: 200 }); };
  await data.checkToken('chatworkToken', 'ok');
  await data.checkToken('notionToken', 'ok');
  assert.deepStrictEqual(seen, ['https://api.chatwork.com/v2/me', 'https://api.notion.com/v1/users/me']);

  // Notion：ID の整形、送る条件、返事の読み取り
  assert.strictEqual(data.normalizeId('https://app.notion.com/p/3cea2d515076809184b0db42fe84a2ce?pvs=204'), '3cea2d51-5076-8091-84b0-db42fe84a2ce');
  assert.strictEqual(data.normalizeId('collection://54aa2d51-5076-8355-9ded-87ffdd9eed9a'), '54aa2d51-5076-8355-9ded-87ffdd9eed9a');
  let sent;
  global.fetch = async (url, opts) => {
    sent = { url: String(url), body: JSON.parse(String(opts.body)), headers: opts.headers };
    return new Response(JSON.stringify({ results: [{
      url: 'https://www.notion.so/x',
      properties: {
        Name: { type: 'title', title: [{ plain_text: 'Figma詳細設計' }] },
        'ステータス': { type: 'status', status: { name: '対応中' } },
        '対応期日': { type: 'date', date: { start: '2026-12-01' } },
      },
    }] }), { status: 200 });
  };
  const props = { assignee: '担当者', status: 'ステータス', done: '完了', due: '対応期日' };
  const nt = await data.notionTasks('tok', '119d872b594c810b99cd0002f424b85f', [{ id: '54aa2d51-5076-8355-9ded-87ffdd9eed9a', name: 'ISO' }], props);
  assert.ok(sent.url.endsWith('/data_sources/54aa2d51-5076-8355-9ded-87ffdd9eed9a/query'));
  assert.strictEqual(sent.headers['Notion-Version'], '2026-03-11');
  assert.deepStrictEqual(sent.body.filter.and[0], { property: '担当者', people: { contains: '119d872b-594c-810b-99cd-0002f424b85f' } });
  assert.deepStrictEqual(sent.body.filter.and[1], { property: 'ステータス', status: { does_not_equal: '完了' } });
  assert.deepStrictEqual(nt[0].items[0], { title: 'Figma詳細設計', status: '対応中', due: '2026-12-01', url: 'https://www.notion.so/x' });

  // Notion：見つからないときはリスト単位でエラー
  global.fetch = async () => new Response('{}', { status: 404 });
  const nt2 = await data.notionTasks('tok', '119d872b594c810b99cd0002f424b85f', [{ id: '54aa2d51-5076-8355-9ded-87ffdd9eed9a', name: 'ISO' }], props);
  assert.ok(nt2[0].error.includes('見つかりません'));

  // 未設定
  await assert.rejects(data.calendar(''), (e: data.DataError) => e.code === 'not_configured');
  await assert.rejects(data.notionTasks('', 'x', [], props), (e: data.DataError) => e.code === 'not_configured');

  // 覗き見：予定の説明の HTML をただの文に、Chatwork の本文は改行を残す、Notion のブロックを文に
  assert.strictEqual(data.plainText('<p>議題</p><ul><li>見積</li><li>日程 &amp; 場所</li></ul><br>以上'), '議題\n・見積\n・日程 & 場所\n\n以上');
  assert.strictEqual(data.plainText('<b>x</b>a'), 'xa', 'タグは外す（中身は文として残る）');
  assert.strictEqual(data.peekChatworkBody('[To:123]鳴海さん\n[info][title]確認[/title]資料を見る[/info]\n[rp aid=1 to=2-3]了解'), '鳴海さん\n\n確認\n資料を見る\n\n↩ 了解');
  const doc = data.blocksToText([
    { type: 'heading_2', heading_2: { rich_text: [{ plain_text: '背景' }] } },
    { type: 'paragraph', paragraph: { rich_text: [{ plain_text: '一段目' }] } },
    { type: 'to_do', to_do: { rich_text: [{ plain_text: '確認する' }], checked: true } },
    { type: 'numbered_list_item', numbered_list_item: { rich_text: [{ plain_text: 'A' }] } },
    { type: 'numbered_list_item', numbered_list_item: { rich_text: [{ plain_text: 'B' }] }, has_children: true },
    { type: 'divider', divider: {} },
  ]);
  assert.strictEqual(doc.text, '## 背景\n一段目\n- [x] 確認する\n1. A\n2. B\n---');
  assert.strictEqual(doc.nested, true, '入れ子があることを知らせる');
  global.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/rooms/42/messages?force=1')) return new Response(JSON.stringify(Array.from({ length: 35 }, (_, i) => ({ message_id: String(i), account: { name: `人${i}` }, body: `本文${i}`, send_time: 1796366492 + i }))), { status: 200 });
    if (url.includes('/blocks/')) return new Response(JSON.stringify({ results: [{ type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'こんにちは' }] } }], has_more: false }), { status: 200 });
    throw new Error('unexpected ' + url);
  };
  const msgs = await data.chatworkMessages('token', 42);
  assert.strictEqual(msgs.messages?.length, 30, '新しい30件だけ');
  assert.strictEqual(msgs.messages?.[29].author, '人34', '古い順で、最後が新しい');
  assert.strictEqual(msgs.more, true);
  await assert.rejects(data.chatworkMessages('token', -1), (e: data.DataError) => e.code === 'bad_config');
  const pg = await data.notionPage('token', 'https://www.notion.so/x-0123456789abcdef0123456789abcdef');
  assert.strictEqual(pg.text, 'こんにちは');

  global.fetch = realFetch;
  console.log('ok: すべての試験に通りました');
})().catch((e) => { console.error(e); process.exit(1); });
