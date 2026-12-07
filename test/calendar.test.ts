// 今日の予定のまとめ方（calendar.ts）の試験。npm test で実行。
import assert from 'node:assert';
import * as calendar from '../src/main/calendar';
import type { CalEvent, DataResult, Profile } from '../src/shared/types';

const ev = (title: string, start: string, extra: Partial<CalEvent> = {}): CalEvent => ({ title, allDay: false, start, end: null, location: '', join: '', ...extra });
const ws = (id: string, kind: 'work' | 'personal', claude: 'code' | 'web', cal: boolean): Profile => ({ id, name: id === 'default' ? '会社' : '個人', configDir: '', kind, claude, muse: false, left: [], calendar: cal, model: '', effort: '', chat: true, showCal: true, term: true, duet: true, duetUrl: '', tabOrder: [] });
const tick = () => new Promise((r) => setTimeout(r, 0));

async function main() {
  let now = 1_000_000_000;
  let cache: { result: DataResult<CalEvent[]>; fresh: boolean } | null = null;
  let refreshed = 0;
  let changed = 0;
  let icalFail: Error | null = null;
  const deps: calendar.CalDeps = {
    calendars: () => [{ id: 'c1', name: '個人のGoogle', kind: 'personal' }],
    url: (id) => `https://example.com/${id}.ics`,
    profiles: () => [ws('default', 'work', 'code', true), ws('pme', 'personal', 'web', true)],
    fetchIcal: async () => { if (icalFail) throw icalFail; return [ev('歯医者', '2026-12-06T09:00:00.000Z'), ev('定例', '2026-12-06T10:00:00.000Z')]; },
    cached: () => cache,
    refresh: async () => { refreshed++; },
    changed: () => { changed++; },
    now: () => now,
  };

  // 取り込み先が無いとき
  const none = await calendar.load({ ...deps, calendars: () => [], profiles: () => [ws('default', 'work', 'code', false)] });
  assert.strictEqual(none.ok, false);

  // 初回：iCal はすぐ出る。Claude経由（Claude Code の仕事場だけ）は裏で読み、読み終えたら知らせる
  const r1 = await calendar.load(deps);
  assert.ok(r1.ok);
  const v1 = (r1 as { value: { events: CalEvent[]; sources: { src: string; state: string }[] } }).value;
  assert.deepStrictEqual(v1.events.map((e) => e.title), ['歯医者', '定例']);
  assert.deepStrictEqual(v1.sources.map((s) => [s.src, s.state]), [['ical:c1', 'ok'], ['claude:default', 'pending']], 'claude.ai の画面の仕事場からは読まない');
  assert.strictEqual(refreshed, 1);
  await tick();
  assert.strictEqual(changed, 1, '読み終えたら知らせる');

  // 読み終えたあと：同じ予定は先の取り込み先の分だけ。取り込み先の印が付く
  cache = { result: { ok: true, value: [ev('定例', '2026-12-06T10:00:00.000Z'), ev('全社会', '2026-12-06T08:00:00.000Z', { allDay: true })], at: now }, fresh: true };
  const v2 = ((await calendar.load(deps)) as { value: { events: CalEvent[] } }).value;
  assert.deepStrictEqual(v2.events.map((e) => [e.title, e.src]), [['全社会', 'claude:default'], ['歯医者', 'ical:c1'], ['定例', 'ical:c1']]);
  assert.strictEqual(refreshed, 1, '新しいうちは取り直さない');

  // 古くなったら取り直す（そのあいだは前の予定を出す）。自分からは5分に1回まで
  cache = { ...cache, fresh: false };
  now += 60_000;
  await calendar.load(deps);
  assert.strictEqual(refreshed, 1, '前に取り直してから5分たっていない');
  now += 5 * 60_000;
  const v3 = ((await calendar.load(deps)) as { value: { events: CalEvent[] } }).value;
  assert.strictEqual(refreshed, 2);
  assert.ok(v3.events.some((e) => e.title === '全社会'), '取り直すあいだも前の予定を出す');
  await tick();

  // 「左の欄を更新」（force）は5分を待たない
  await calendar.load(deps, { force: true });
  assert.strictEqual(refreshed, 3);
  await tick();

  // iCal が一時的に読めないときは、前に読んだ予定を出して、そのことを示す。アドレスの誤りなどは理由を出す
  icalFail = Object.assign(new Error('つながりません'), { code: 'network' });
  const v4 = ((await calendar.load(deps)) as { value: { events: CalEvent[]; sources: { src: string; stale?: boolean; state: string }[] } }).value;
  assert.ok(v4.sources[0].stale);
  assert.ok(v4.events.some((e) => e.title === '歯医者'));
  icalFail = Object.assign(new Error('鍵が違います'), { code: 'auth' });
  const v5 = ((await calendar.load(deps)) as { value: { events: CalEvent[]; sources: { state: string; message?: string }[] } }).value;
  assert.strictEqual(v5.sources[0].state, 'error');
  assert.ok(!v5.events.some((e) => e.title === '歯医者'));
  console.log('ok: 予定のまとめ方の試験に通りました');
}

main().catch((e) => { console.error(e); process.exit(1); });
