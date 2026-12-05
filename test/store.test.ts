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
  console.log('ok: 設定の試験に通りました');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
