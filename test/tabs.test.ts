// タブの並び（仕事場ごと）。並びを変えても、出すタブ・選んでいるタブは変わらない
import assert from 'node:assert';
import { moveTab, orderOf, tabsOf, newWorkspace } from '../src/renderer/src/lib/workspace';

const work = { ...newWorkspace('work', '会社'), id: 'default' };
const home = { ...newWorkspace('personal', '個人'), id: 'p1' };
// 決まった並び：Muse Code はターミナルの右
assert.deepStrictEqual(tabsOf(work), ['claude', 'web', 'duet', 'shell']);
assert.deepStrictEqual(tabsOf(home), ['web', 'duet', 'shell', 'muse']);
// 並べ替え：見えていないタブ（会社の muse）の場所は残る
const o1 = moveTab(orderOf(work), 'shell', 'claude', false);
assert.deepStrictEqual(tabsOf({ ...work, tabOrder: o1 }), ['shell', 'claude', 'web', 'duet']);
assert.deepStrictEqual(moveTab(['claude', 'web'], 'web', 'web', true), ['claude', 'web'], '自分の上に落としても変わらない');
assert.deepStrictEqual(moveTab(['claude', 'web', 'duet'], 'claude', 'duet', true), ['web', 'duet', 'claude']);
// 前の版の並び（新しいタブが入っていない）：足りないタブは決まった並びのところに入る
assert.deepStrictEqual(orderOf({ ...home, tabOrder: ['muse', 'web'] }), ['claude', 'muse', 'web', 'duet', 'shell']);
// 出さない設定のタブは出さない
assert.deepStrictEqual(tabsOf({ ...home, duet: false, term: false }), ['web', 'muse']);
// 会社の並びを変えても、個人の並びは変わらない（仕事場ごと）
assert.deepStrictEqual(tabsOf(home), ['web', 'duet', 'shell', 'muse']);
console.log('ok: タブの並びの試験に通りました');
