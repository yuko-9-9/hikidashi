// 設定（store.ts）の試験：アカウントの種類と、Notion の設定をアカウントごとに持つこと。npm test で実行。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../src/main/store';
import type { Profile } from '../src/shared/types';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shigoto-store-'));
const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };
const SRC = '3cea2d51-5076-8091-84b0-db42fe84a2ce';
try {
  // 前の版の設定（Notion が全アカウント共通・kind なし）を読むと、いつものアカウントの分に移す
  fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
    notionUserId: 'u-company', notionSources: [{ id: SRC, name: 'ISO' }],
    profiles: [{ id: 'default', name: 'いつものアカウント', configDir: '' }, { id: 'pabc', name: '個人用', configDir: '~/.claude-shigoto-pabc' }],
    activeProfile: 'default',
  }));
  store.init(tmp, fakeSafe);
  const s1 = store.publicSettings();
  assert.deepStrictEqual(s1.profiles.map((p) => p.kind), ['work', 'personal'], 'いつものアカウントは会社、ほかは個人');
  assert.strictEqual(s1.notionUserId, 'u-company');
  assert.strictEqual(s1.notionSources.length, 1);
  assert.strictEqual(s1.notionProps.assignee, '担当者');
  assert.strictEqual((s1 as unknown as Record<string, unknown>).byProfile, undefined, '画面には中の形を出さない');

  // 個人に切り替えると、Notion の設定は空。そこで保存しても会社の分は変わらない
  store.save({ activeProfile: 'pabc' });
  assert.strictEqual(store.get().notionUserId, '');
  assert.deepStrictEqual(store.get().notionSources, []);
  store.save({ notionUserId: 'u-me', notionSources: [{ id: SRC, name: '個人のタスク' }], notionProps: { assignee: '担当', status: '', done: '', due: '' } });
  assert.strictEqual(store.get().notionUserId, 'u-me');
  assert.strictEqual(store.get().notionProps.assignee, '担当');
  assert.strictEqual(store.get().notionProps.status, 'ステータス', '空の列名は初期値に戻す');
  store.save({ activeProfile: 'default' });
  assert.strictEqual(store.get().notionUserId, 'u-company');
  assert.strictEqual(store.get().notionSources[0].name, 'ISO');

  // 種類を変える・おかしな値は入れない・外したアカウントの設定は消す
  store.save({ profiles: store.get().profiles.map((p) => (p.id === 'pabc' ? { ...p, kind: 'work' } : { ...p, kind: 'bogus' as Profile['kind'] })) });
  assert.deepStrictEqual(store.get().profiles.map((p) => p.kind), ['work', 'work']);
  store.save({ profiles: store.get().profiles.filter((p) => p.id !== 'pabc') });
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'settings.json'), 'utf8')).byProfile), ['default']);

  // 画面の色：#RRGGBB だけ残す（CSS にそのまま入れるので、ほかの文字は受け付けない）
  assert.deepStrictEqual(store.publicSettings().colors, {}, '初めは初期の色');
  store.save({ colors: { work: '#B45309', personal: 'red; background:url(x)', accent: '#12345', bogus: '#000000' } as unknown as Record<string, string> });
  assert.deepStrictEqual(store.publicSettings().colors, { work: '#b45309' });

  // 開き直しても同じ
  store.init(tmp, fakeSafe);
  assert.strictEqual(store.get().notionUserId, 'u-company');
  assert.deepStrictEqual(store.publicSettings().colors, { work: '#b45309' });
  store.save({ colors: {} });
  assert.deepStrictEqual(store.publicSettings().colors, {}, '元に戻す');

  // ---------- 仕事場 ----------
  // 前の版の設定（仕事場の中身なし・鍵は全アカウント共通）を読むと、種類に合わせた中身にし、鍵はいつもの仕事場と予定の取り込み先に移す
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shigoto-store2-'));
  try {
    const enc = (v: string) => Buffer.from(v).toString('base64');
    fs.writeFileSync(path.join(tmp2, 'settings.json'), JSON.stringify({
      profiles: [{ id: 'default', name: 'いつものアカウント', configDir: '', kind: 'work' }, { id: 'pme', name: '個人', configDir: '~/.claude-shigoto-pme', kind: 'personal' }],
      activeProfile: 'default',
      secrets: { icalUrl: enc('https://calendar.google.com/x/basic.ics'), chatworkToken: enc('cw-token'), notionToken: enc('nt-token') },
    }));
    store.init(tmp2, fakeSafe);
    const [w, me] = store.get().profiles;
    assert.strictEqual(w.name, '会社', '初めの名前「いつものアカウント」は「会社」にする');
    assert.strictEqual(me.name, '個人', '自分で付けた名前はそのまま');
    assert.deepStrictEqual([w.claude, w.muse, w.left, w.calendar], ['code', false, ['chatwork', 'notion', 'slack'], true], '会社：Claude Code・Muse Code なし・コネクタで読む');
    assert.deepStrictEqual([me.claude, me.muse, me.left, me.calendar], ['web', true, ['notion'], false], '個人：claude.ai の画面・Muse Code あり');
    assert.strictEqual(store.getSecret('chatworkToken'), 'cw-token', '前の鍵はいつもの仕事場のものになる');
    assert.strictEqual(store.getSecret('notionToken', 'default'), 'nt-token');
    assert.strictEqual(store.getSecret('notionToken', 'pme'), '', 'ほかの仕事場には移さない');
    const cals = store.get().calendars;
    assert.strictEqual(cals.length, 1, '前の予定のURLは、予定の取り込み先になる');
    assert.strictEqual(store.calendarUrl(cals[0].id), 'https://calendar.google.com/x/basic.ics');
    const saved = JSON.parse(fs.readFileSync(path.join(tmp2, 'settings.json'), 'utf8'));
    assert.deepStrictEqual(Object.keys(saved.secrets).sort(), [`cal/${cals[0].id}`, 'default/chatworkToken', 'default/notionToken'].sort(), '前の名前の鍵は残さない');
    assert.ok(!JSON.stringify(saved).includes('calendar.google.com'), 'URL はそのまま保存しない（暗号化）');

    // 鍵は仕事場ごと。画面には「入っているか」だけ
    store.save({ activeProfile: 'pme' });
    assert.deepStrictEqual(store.publicSettings().secretsSet, { chatworkToken: false, notionToken: false });
    store.setSecret('notionToken', 'my-notion');
    assert.deepStrictEqual(store.publicSettings().secretsSet, { chatworkToken: false, notionToken: true });
    assert.strictEqual(store.getSecret('notionToken', 'default'), 'nt-token', '会社の鍵は変わらない');
    assert.throws(() => store.setSecret('icalUrl' as never, 'x'), /保存できません/);

    // 予定の取り込み先：https だけ。名前・種類は変えられる。外すとアドレスも消す
    assert.throws(() => store.addCalendar({ name: 'x', kind: 'personal', url: 'http://example.com/a.ics' }), /https/);
    assert.throws(() => store.addCalendar({ name: 'x', kind: 'personal', url: 'javascript:alert(1)' }), /https/);
    store.addCalendar({ name: '夫と共有', kind: 'personal', url: 'https://calendar.google.com/y/basic.ics' });
    const added = store.get().calendars[1];
    assert.strictEqual(added.name, '夫と共有');
    store.save({ calendars: store.get().calendars.map((c) => (c.id === added.id ? { ...c, kind: 'work' as const } : c)).concat([{ id: 'zzz', name: '勝手に足す', kind: 'work' as const }]) });
    assert.deepStrictEqual(store.get().calendars.map((c) => c.kind), ['personal', 'work'], '足すのは addCalendar からだけ');
    store.save({ calendars: store.get().calendars.filter((c) => c.id !== added.id) });
    assert.strictEqual(store.calendarUrl(added.id), '', '外したらアドレスも消す');

    // たたんだ欄は決まった名前だけ覚える。「今日の予定」は初めは出す
    store.save({ railFolded: ['cw', 'bogus', 'slack'] as unknown as ('cal' | 'cw' | 'slack' | 'notion')[] });
    assert.deepStrictEqual(store.get().railFolded, ['cw', 'slack']);
    assert.strictEqual(store.profile('default')?.showCal, true);

    // Muse Code の自動起動は初めはオン
    assert.strictEqual(store.get().museAuto, true);
    store.save({ museAuto: false });
    assert.strictEqual(store.get().museAuto, false);

    // 左の欄の幅は220〜600、開け閉めは覚える
    store.save({ railWidth: 9999, railOpen: false });
    assert.deepStrictEqual([store.get().railWidth, store.get().railOpen], [600, false]);
    store.save({ railWidth: 'abc' as unknown as number, railOpen: true });
    assert.deepStrictEqual([store.get().railWidth, store.get().railOpen], [340, true]);
    assert.strictEqual(store.profile('default')?.chat, true, '「Claude Code」のタブは初めは出す');

    // Claude の考える深さ：決まった名前だけ
    store.save({ profiles: store.get().profiles.map((p) => ({ ...p, effort: p.id === 'default' ? 'xhigh' : 'ultra' })) });
    assert.deepStrictEqual(store.get().profiles.map((p) => p.effort), ['xhigh', ''], 'Claude に ultra は無い');

    // Muse Code のモデルと考える深さ：形の合うものだけ
    store.save({ museModel: 'muse-spark-1.3', museEffort: 'xhigh' });
    assert.deepStrictEqual([store.get().museModel, store.get().museEffort], ['muse-spark-1.3', 'xhigh']);
    store.save({ museModel: 'x; rm -rf ~', museEffort: 'insane' });
    assert.deepStrictEqual([store.get().museModel, store.get().museEffort], ['', '']);

    // 仕事場の中身：おかしな値は入れない。外した仕事場の鍵は消す
    store.save({ profiles: store.get().profiles.map((p) => (p.id === 'pme' ? { ...p, claude: 'bogus', left: ['notion', 'evil', 'slack'], model: 'claude-opus-5-5"; rm -rf' } as unknown as Profile : p)) });
    const me2 = store.profile('pme');
    assert.deepStrictEqual([me2?.claude, me2?.left, me2?.model], ['web', ['notion', 'slack'], 'claude-opus-5-5rm-rf']);
    store.save({ profiles: store.get().profiles.filter((p) => p.id !== 'pme') });
    assert.strictEqual(store.activeProfile().id, 'default');
    assert.ok(!Object.keys(JSON.parse(fs.readFileSync(path.join(tmp2, 'settings.json'), 'utf8')).secrets).some((k) => k.startsWith('pme/')), '外した仕事場の鍵は消す');
    // ターミナル：前の版の仕事場はタブを出す・外のアプリは決まったものだけ・フォルダが空なら ~
    assert.strictEqual(store.activeProfile().term, true);
    assert.strictEqual(store.save({ termApp: 'ghostty' }).termApp, 'ghostty');
    assert.strictEqual(store.save({ termApp: 'rm -rf' as never }).termApp, 'auto');
    assert.strictEqual(store.save({ termDir: '  ' }).termDir, '~');
    assert.strictEqual(store.save({ termDir: '~/dev' }).termDir, '~/dev');
    store.save({ profiles: store.get().profiles.map((p) => ({ ...p, term: false })) });
    assert.strictEqual(store.activeProfile().term, false);
    // Claude Duet のタブ：前の版の仕事場は出す。最初のページは claude.ai の中だけ
    assert.strictEqual(store.activeProfile().duet, true);
    store.save({ profiles: store.get().profiles.map((p) => ({ ...p, duetUrl: 'https://evil.example.com/claude.ai' })) });
    assert.strictEqual(store.activeProfile().duetUrl, '');
    store.save({ profiles: store.get().profiles.map((p) => ({ ...p, duetUrl: 'https://claude.ai/duet?x=1' })) });
    assert.strictEqual(store.activeProfile().duetUrl, 'https://claude.ai/duet?x=1');
    assert.strictEqual(store.claudeAiUrl('https://user:pw@claude.ai/'), '', 'ユーザー名つきは使わない');
    assert.strictEqual(store.claudeAiUrl('http://claude.ai/'), '');
    // タブの並び：知らない名前と重なりは外す
    assert.deepStrictEqual(store.tabOrderOf(['shell', 'muse', 'evil', 'shell', 3, 'web']), ['shell', 'muse', 'web']);
    assert.deepStrictEqual(store.tabOrderOf('claude'), []);
    store.save({ profiles: store.get().profiles.map((p) => ({ ...p, tabOrder: ['muse', 'claude'] })) });
    assert.deepStrictEqual(store.activeProfile().tabOrder, ['muse', 'claude']);
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }
  console.log('ok: 設定の試験に通りました');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
