// 左の欄の「Claude経由」の処理の試験（Claude もネットも呼ばず、整形と決まりごとを確かめる）。npm test で実行。
import assert from 'node:assert';
import * as claude from '../src/main/claude';
const t = claude._test;

// ---------- 環境変数：親の Claude Code やAPIキーの変数は渡さない ----------
const env = claude.cleanEnv({
  PATH: '/usr/bin', HOME: '/Users/x', LANG: 'ja_JP.UTF-8',
  ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDE_CODE_ENTRYPOINT: 'sdk', CLAUDECODE: '1', CLAUDE_AGENT_SDK_MCP_NO_PREFIX: '1',
  USE_STAGING_OAUTH: '1', ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: '/tmp/c',
});
assert.deepStrictEqual(Object.keys(env).sort(), ['CLAUDE_CONFIG_DIR', 'HOME', 'LANG', 'PATH']);

// ---------- ツール名：claude.ai <名前> → mcp__claude_ai_<名前>__<ツール> ----------
assert.strictEqual(t.toolFullName('claude.ai Google Calendar', 'list_events'), 'mcp__claude_ai_Google_Calendar__list_events');
assert.strictEqual(t.toolFullName('claude.ai Notion', 'notion-query-data-sources'), 'mcp__claude_ai_Notion__notion-query-data-sources');

// ---------- コネクタの選び方と、欄に出す理由 ----------
const tools = (...names) => names.map((name) => ({ name }));
const servers = [
  { name: 'claude.ai Google Calendar', status: 'connected', source: 'claudeai', tools: tools('list_events', 'create_event') },
  { name: 'claude.ai Notion', status: 'needs-auth', source: 'claudeai', tools: [] },
  { name: 'chatwork', status: 'connected', source: 'user', tools: tools('list_rooms', 'list_my_tasks') }, // claude.ai のものではない
];
assert.strictEqual(t.pickServer(servers, { key: 'calendar', ...t.SERVICES.calendar }).server.name, 'claude.ai Google Calendar');
const cw = t.pickServer(servers, { key: 'chatwork', ...t.SERVICES.chatwork });
assert.ok(!cw.server && cw.error.code === 'no_connector' && /Chatwork のコネクタがつながっていません/.test(cw.error.message) && /API トークン/.test(cw.error.message));
const nt = t.pickServer(servers, { key: 'notion', ...t.SERVICES.notion });
assert.ok(!nt.server && nt.error.code === 'no_connector' && /認証が切れています/.test(nt.error.message));
const pend = t.pickServer([{ name: 'claude.ai Notion', status: 'pending', source: 'claudeai' }], { key: 'notion', ...t.SERVICES.notion });
assert.ok(pend.error.transient, 'つながる途中は一時的な失敗');

// ---------- 入力は Claude が何を書いても、アプリが決めたものにする ----------
const now = new Date(2026, 10, 25, 12, 0, 0);
assert.deepStrictEqual(t.calendarInput(now), { startTime: '2026-11-25T00:00:00', endTime: '2026-11-26T00:00:00', orderBy: 'startTime', pageSize: 50 });
assert.deepStrictEqual(t.calendarInput(new Date(2026, 11, 31, 9)), { startTime: '2026-12-31T00:00:00', endTime: '2027-01-01T00:00:00', orderBy: 'startTime', pageSize: 50 });
const props = { assignee: '担当者', status: 'ステータス', done: '完了', due: '対応期日' };
const plan = {
  now,
  profileId: 'default',
  kinds: { calendar: { key: 'c', fetch: true }, chatwork: { key: 'w', fetch: true }, notion: { key: 'n', fetch: true, userId: '119d872b-594c-810b-99cd-0002f424b85f', props, sources: [{ id: '54aa2d51-5076-8355-9ded-87ffdd9eed9a', name: 'ISO' }] } },
};
const canon = t.leftCanonical(plan);
assert.deepStrictEqual(canon('calendar', 'list_events', { startTime: '2020-01-01' }), t.calendarInput(now));
assert.deepStrictEqual(canon('chatwork', 'list_rooms', { anything: 1 }), {});
assert.deepStrictEqual(canon('chatwork', 'list_my_tasks', {}), { query: { status: 'open' } });
const nq = canon('notion', 'notion-query-data-sources', { data: { mode: 'sql', data_source_url: 'collection://54aa2d51-5076-8355-9ded-87ffdd9eed9a', query: 'x' } });
assert.deepStrictEqual(nq, { data: {
  mode: 'rows', data_source_url: 'collection://54aa2d51-5076-8355-9ded-87ffdd9eed9a', limit: 50,
  filter: { type: 'group', operator: 'and', filters: [
    { type: 'property', property: '担当者', propertyType: 'person', operator: 'person_contains', value: { type: 'exact', value: 'user://119d872b-594c-810b-99cd-0002f424b85f' } },
    { type: 'property', property: 'ステータス', propertyType: 'status', operator: 'status_is_not', value: { type: 'is_option', value: '完了' } },
  ] },
  sort: [{ property: '対応期日', direction: 'ascending' }],
} });
assert.strictEqual(canon('notion', 'notion-query-data-sources', { data: { data_source_url: 'collection://00000000-0000-0000-0000-000000000000' } }), null, '設定にないタスクリストは断る');
assert.strictEqual(canon('notion', 'notion-create-pages', {}), null, '書き込みのツールは断る');

// ---------- 答えの形と質問文 ----------
const schema = t.leftSchema(['calendar', 'notion']);
assert.deepStrictEqual(schema.required, ['calendar', 'notion']);
assert.strictEqual((schema.properties as Record<string, unknown>).chatwork, undefined);
assert.ok(t.leftValidate({ calendar: { events: [] }, notion: { sources: [] } }, ['calendar', 'notion']));
assert.ok(!t.leftValidate({ calendar: { events: [] } }, ['calendar', 'notion']));
const p = t.leftPrompt(plan, ['calendar', 'notion']);
assert.ok(p.includes('"startTime":"2026-11-25T00:00:00"') && p.includes('user://119d872b-594c-810b-99cd-0002f424b85f'));
assert.ok(/【Chatwork】この欄はつながっていない/.test(p), 'つながっていない欄は ok:false で返させる');

// ---------- 予定：キャンセル・辞退を除き、今日の分を data.js と同じ形に ----------
const cal = t.toCalendar({ events: [
  { title: 'MTG', start: '2026-11-25T10:00:00+09:00', end: '2026-11-25T10:15:00+09:00', allDay: false, location: ' CIC ', conferenceUrl: 'https://meet.google.com/abc-defg-hij', status: 'confirmed', myResponse: 'accepted' },
  { title: '締め日', start: '2026-11-25', end: '2026-11-26', allDay: true, location: '', conferenceUrl: '', status: 'confirmed', myResponse: '' },
  { title: '中止', start: '2026-11-25T13:00:00+09:00', end: '2026-11-25T14:00:00+09:00', allDay: false, location: '', conferenceUrl: '', status: 'cancelled', myResponse: '' },
  { title: '辞退', start: '2026-11-25T15:00:00+09:00', end: '2026-11-25T16:00:00+09:00', allDay: false, location: '', conferenceUrl: '', status: 'confirmed', myResponse: 'declined' },
  { title: '昨日', start: '2026-11-24', end: '2026-11-25', allDay: true, location: '', conferenceUrl: '', status: 'confirmed', myResponse: '' },
  { title: 'http', start: '2026-11-25T17:00:00+09:00', end: '2026-11-25T18:00:00+09:00', allDay: false, location: '', conferenceUrl: 'http://example.com/x', status: '', myResponse: '' },
] }, now);
assert.deepStrictEqual(cal.map((e) => e.title), ['締め日', 'MTG', 'http']);
assert.deepStrictEqual(Object.keys(cal[1]).sort(), ['allDay', 'desc', 'end', 'join', 'location', 'start', 'title']);
assert.strictEqual(cal[1].join, 'https://meet.google.com/abc-defg-hij');
assert.strictEqual(cal[1].location, 'CIC');
assert.strictEqual(cal[1].start, new Date('2026-11-25T10:00:00+09:00').toISOString());
assert.strictEqual(cal[0].allDay, true);
assert.strictEqual(cal[0].start, new Date(2026, 10, 25).toISOString());
assert.strictEqual(cal[2].join, '', 'https 以外のURLは残さない');

// ---------- Chatwork：未読のある部屋だけ、本文のタグ除去、data.js と同じ形に ----------
const cwv = t.toChatwork({
  rooms: [
    { room_id: 1, name: 'A', unread_num: 2, mention_num: 0, last_update_time: 10 },
    { room_id: 2, name: 'B', unread_num: 0, mention_num: 0, last_update_time: 20 },
    { room_id: 3, name: 'C', unread_num: 1, mention_num: 1, last_update_time: 5 },
  ],
  tasks: [
    { task_id: 9, body: '[To:123]鳴海さん\n資料を見る', room_id: 3, room_name: 'C', message_id: '1234567890123456789', limit_time: 0 },
    { task_id: 8, body: '先にやる', room_id: 1, room_name: 'A', message_id: '', limit_time: 1764000000 },
  ],
});
assert.deepStrictEqual(cwv.rooms.map((r) => r.name), ['C', 'A']);
assert.deepStrictEqual(cwv.rooms[0], { id: 3, name: 'C', unread: 1, mention: 1, updated: 5 });
assert.strictEqual(cwv.unreadTotal, 3);
assert.deepStrictEqual(cwv.tasks.map((x) => x.id), [8, 9]);
assert.deepStrictEqual(cwv.tasks[1], { id: 9, body: '鳴海さん 資料を見る', roomId: 3, roomName: 'C', messageId: '1234567890123456789', limit: 0 });
assert.deepStrictEqual(t.toChatwork({ rooms: [], tasks: [] }), { rooms: [], tasks: [], unreadTotal: 0 });

// ---------- Notion：設定のタスクリスト順に、data.js と同じ形に ----------
const sources = [{ id: '54aa2d51-5076-8355-9ded-87ffdd9eed9a', name: 'ISO' }, { id: '11112222-3333-4444-5555-666677778888', name: '別' }];
const nv = t.toNotion({ sources: [
  { id: 'collection://54aa2d51-5076-8355-9ded-87ffdd9eed9a', ok: true, error: '', rows: [
    { title: '期日なし', url: 'https://app.notion.com/p/b', status: '', due: '' },
    { title: 'Figma詳細設計', url: 'https://app.notion.com/p/a', status: '対応中', due: '2026-12-01' },
    { title: '終わった', url: 'https://app.notion.com/p/c', status: '完了', due: '2026-11-01' },
    { title: '', url: 'javascript:alert(1)', status: '', due: '2026-11-30' },
  ] },
] }, sources, props);
assert.strictEqual(nv.length, 2);
assert.deepStrictEqual(nv[0].items.map((x) => x.title), ['（無題）', 'Figma詳細設計', '期日なし']);
assert.deepStrictEqual(nv[0].items[1], { title: 'Figma詳細設計', status: '対応中', due: '2026-12-01', url: 'https://app.notion.com/p/a' });
assert.strictEqual(nv[0].items[0].url, '', 'https 以外のURLは残さない');
assert.ok(nv[1].error, '答えに無いタスクリストはエラーとして出す');
const nerr = t.toNotion({ sources: [{ id: '54aa2d51-5076-8355-9ded-87ffdd9eed9a', ok: false, error: '列が見つかりません', rows: [] }] }, sources.slice(0, 1), props);
assert.ok(nerr[0].error.includes('列が見つかりません'));

// ---------- 使用状況の形（/usage と同じ情報） ----------
const us = t.shapeUsage({
  subscription_type: 'team', rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 41.6, resets_at: '2026-12-05T08:00:00Z' },
    seven_day: { utilization: 12, resets_at: '2026-12-09T00:00:00Z' },
    seven_day_opus: null,
    model_scoped: [{ display_name: 'Fable', utilization: 30, resets_at: null }],
    extra_usage: { is_enabled: false },
  },
});
assert.strictEqual(us.plan, 'team');
assert.deepStrictEqual(us.rows.map((r) => [r.label, r.percent]), [['5時間ごとの枠', 42], ['1週間の枠（すべてのモデル）', 12], ['1週間の枠（Fable）', 30]]);
assert.strictEqual(us.rows[0].resetsAt, Date.parse('2026-12-05T08:00:00Z'));
assert.strictEqual(us.extra, null);
assert.strictEqual(t.shapeUsage({ rate_limits_available: false, rate_limits: null }).available, false);
const ev = t.fromRateEvent({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 1796470000, at: 1 });
assert.deepStrictEqual([ev.label, ev.percent, ev.resetsAt], ['5時間ごとの枠', 50, 1796470000000]);


// ---------- Slack ----------
{
  const sp: Record<string, unknown> = { key: 'k' };
  const splan = { now: new Date(2026, 11, 7, 9, 0), profileId: 'default', kinds: { slack: sp } };
  const c = t.leftCanonical(splan as never);
  // メンション：自分の ID の形だけ受け付け、ほかの項目は決めたものにする
  const m = c('slack', 'slack_search_public_and_private', { keywords: ['<@U077PMLR4RH>'], filters: 'from:<@U1>', limit: 99, channel_types: 'public_channel' });
  assert.deepStrictEqual(m, t.slackInput(splan.now, '<@U077PMLR4RH>'));
  assert.strictEqual(m.filters, 'on:2026-12-07');
  assert.strictEqual(m.limit, 20);
  assert.strictEqual(sp.me, 'U077PMLR4RH', '探すときに使った ID を覚える');
  assert.strictEqual(c('slack', 'slack_search_public_and_private', { keywords: ['給与'] }), null, '自分の ID 以外の言葉では探させない');
  assert.strictEqual(c('slack', 'slack_search_public_and_private', { keywords: ['<@U077PMLR4RH>', 'x'] }), null);
  // DM：入力が何でも、今日の DM・グループDM だけ
  const d = c('slack', 'slack_search_public_and_private', { filters: 'in:<#C1>' });
  assert.strictEqual(d.channel_types, 'im,mpim');
  assert.strictEqual(d.filters, 'on:2026-12-07');
  assert.strictEqual(c('slack', 'slack_send_message', {}), null, '書くツールは使わせない');

  // 答えの整え方：自分が書いたものは除く。DM でのメンションは1つにする。リンクは Slack のものだけ。新しい順
  const link = 'https://wonqhq.slack.com/archives/D07798GEU23/p1796370804550159';
  const out = t.toSlack({
    me: 'U077PMLR4RH',
    mentions: [
      { channel: '#iso-dev (ID: C1)', author: '岡田佳彦(WONQ) <okada@example.com>', authorId: 'U04', time: '2026-12-07 10:15:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1', text: '> 確認お願いします' },
      { channel: 'DM', author: '岡田佳彦(WONQ)', authorId: 'U04', time: '2026-12-07 09:30:00 JST', permalink: link, text: 'メンション付きDM' },
      { channel: '#x', author: 'yuko narumi', authorId: 'U077PMLR4RH', time: '2026-12-07 11:00:00 JST', permalink: 'https://wonqhq.slack.com/archives/C2/p2', text: '自分の発言' },
    ],
    dms: [
      { channel: 'DM', author: '岡田佳彦(WONQ)', authorId: 'U04', time: '2026-12-07 09:30:00 JST', permalink: link, text: 'メンション付きDM' },
      { channel: 'DM', author: '山田', authorId: 'U05', time: '2026-12-07 08:00:00 JST', permalink: 'https://evil.example.com/archives/D1/p1', text: 'あやしいリンク' },
    ],
  });
  assert.deepStrictEqual(out.items.map((x) => [x.kind, x.author, x.text]), [
    ['mention', '岡田佳彦(WONQ)', '確認お願いします'],
    ['mention', '岡田佳彦(WONQ)', 'メンション付きDM'],
    ['dm', '山田', 'あやしいリンク'],
  ]);
  assert.strictEqual(out.items[0].at, '2026-12-07T01:15:00.000Z', 'JST の時刻');
  assert.strictEqual(out.items[0].channel, '#iso-dev');
  assert.strictEqual(out.items[2].url, '', 'Slack 以外のリンクは開かない');
  assert.strictEqual(out.items[2].channel, '', 'DM は相手の名前だけ');
  const one = t.toSlack({ me: 'U077PMLR4RH', dms: [], mentions: [{ channel: '#a', author: 'x', authorId: 'U9', time: '', permalink: '', text: '> <@U077PMLR4RH|鳴海由子(WONQ)>さん\n> <@U0C9UHEN9QC|井手> と <#C0BTXTUV7KQ|iso> を見て <https://example.com|資料>' }] });
  assert.strictEqual(one.items[0].text, '@井手 と #iso を見て 資料', '自分あての呼びかけは省き、Slack の書き方を読める形に');
}
// ---------- Slack のアクティビティ（スレッドの返信・リアクション）と覗き見 ----------
{
  const sp: Record<string, unknown> = { key: 'k' };
  const splan = { now: new Date(2026, 11, 7, 9, 0), profileId: 'default', kinds: { slack: sp } };
  const c = t.leftCanonical(splan as never);
  const th = c('slack', 'slack_search_public_and_private', { filters: 'is:thread with:<@U077PMLR4RH> in:<#C1>', limit: 99 });
  assert.strictEqual(th.filters, 'is:thread with:<@U077PMLR4RH> on:2026-12-07', 'スレッドの返信は今日の分');
  assert.strictEqual(th.limit, 20);
  const re = c('slack', 'slack_search_public_and_private', { filters: 'from:<@U077PMLR4RH> has:reaction' });
  assert.strictEqual(re.filters, 'from:<@U077PMLR4RH> has:reaction after:2026-12-05', 'リアクションは昨日と今日の投稿');
  assert.strictEqual(re.limit, 5);
  assert.strictEqual(c('slack', 'slack_search_public_and_private', { filters: 'from:<@U0SOMEONE1> has:reaction' }), null, '別の人の ID は混ぜない');
  assert.strictEqual(c('slack', 'slack_search_public_and_private', { keywords: ['<@U0SOMEONE1>'] }), null);
  assert.deepStrictEqual(c('slack', 'slack_get_reactions', { channel_id: 'C0BTXTUV7KQ', message_ts: '1796364840.851669', extra: 1 }), { channel_id: 'C0BTXTUV7KQ', message_ts: '1796364840.851669' });
  assert.strictEqual(c('slack', 'slack_get_reactions', { channel_id: 'x', message_ts: '1' }), null, '形の合わないものは読まない');
  for (let i = 0; i < 9; i++) c('slack', 'slack_get_reactions', { channel_id: 'C0BTXTUV7KQ', message_ts: '1796364840.851669' });
  assert.strictEqual(c('slack', 'slack_get_reactions', { channel_id: 'C0BTXTUV7KQ', message_ts: '1796364840.851669' }), null, '決まった回数まで');

  const out = t.toSlack({
    me: 'U077PMLR4RH',
    mentions: [{ channel: '#iso (ID: C1)', author: '井手', authorId: 'U0C', time: '2026-12-07 10:00:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1796600000000001', text: '<@U077PMLR4RH|鳴海>さん 見てください' }],
    dms: [],
    threads: [
      { channel: '#iso (ID: C1)', author: '井手', authorId: 'U0C', time: '2026-12-07 10:00:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1796600000000001', text: '重複' },
      { channel: '#iso (ID: C1)', author: '山下', authorId: 'U0A', time: '2026-12-07 11:00:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1796600000000002?thread_ts=1796500000.000001&cid=C1', text: '一行目\n二行目' },
      { channel: '#iso (ID: C1)', author: 'yuko', authorId: 'U077PMLR4RH', time: '2026-12-07 11:30:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1796600000000003', text: '自分' },
    ],
    reactions: [
      { channel: '#iso (ID: C1)', time: '2026-12-06 15:00:00 JST', permalink: 'https://wonqhq.slack.com/archives/C1/p1796500000000009', text: '資料です', reactions: [
        { emoji: 'eyes', count: 2, users: ['山下玲央 (U0A)', 'yuko'], userIds: ['U0A', 'U077PMLR4RH'] },
        { emoji: '+1', count: 1, users: ['yuko'], userIds: ['U077PMLR4RH'] },
      ] },
      { channel: 'DM', time: '2026-12-06 16:00:00 JST', permalink: '', text: '自分だけ', reactions: [{ emoji: 'pray', count: 1, users: ['yuko'], userIds: ['U077PMLR4RH'] }] },
    ],
  });
  assert.deepStrictEqual(out.items.map((x) => x.kind), ['thread', 'mention', 'reaction'], '重複と自分の分は除き、新しい順');
  assert.strictEqual(out.items[0].text, '一行目\n二行目', '改行は残す');
  const r0 = out.items[2];
  assert.deepStrictEqual(r0.react, [{ emoji: 'eyes', count: 1, users: ['山下玲央'] }], '自分で付けたリアクションは数えない');
  assert.strictEqual(r0.author, '山下玲央');

  assert.deepStrictEqual(t.slackRef('https://wonqhq.slack.com/archives/C0BTXTUV7KQ/p1796366492526129'), { channel: 'C0BTXTUV7KQ', ts: '1796366492.526129' });
  assert.deepStrictEqual(t.slackRef('https://wonqhq.slack.com/archives/C0BTXTUV7KQ/p1796364840851669?thread_ts=1796344717.924629&cid=C0BTXTUV7KQ'), { channel: 'C0BTXTUV7KQ', ts: '1796344717.924629' }, '返信のリンクはスレッドの親');
  assert.strictEqual(t.slackRef('https://evil.example.com/archives/C1/p1796366492526129'), null);
}
// ---------- モデルの一覧の名前 ----------
{
  const lv = ['low', 'medium', 'high', 'xhigh', 'max'];
  assert.deepStrictEqual(t.toChoice({ value: 'default', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', supportedEffortLevels: lv }),
    { value: 'default', name: '既定（Opus 5.5）', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', efforts: lv });
  assert.strictEqual(t.toChoice({ value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok' }).name, 'Sonnet 5.5');
  assert.deepStrictEqual(t.toChoice({ value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5.5 · x' }).efforts, [], '深さの情報が無ければ空');
  assert.strictEqual(t.toChoice({ value: 'x', displayName: 'Custom', description: 'A model without numbers · y', supportedEffortLevels: ['low', 'bogus'] }).name, 'Custom');
  assert.deepStrictEqual(t.toChoice({ value: 'x', displayName: 'Custom', description: '', supportedEffortLevels: ['low', 'bogus'] }).efforts, ['low']);
}
console.log('ok: Claude経由の試験に通りました');
