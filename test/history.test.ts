// 会話の記録（history.ts）の試験。一時フォルダに書いて、読み直せるかを確かめる。npm test で実行。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as history from '../src/main/history';
import type { ConvEntry, ConvKind } from '../src/shared/types';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hikidashi-hist-'));
try {
  history.init(tmp);
  assert.deepStrictEqual(history.list('claude'), []);

  // タイトルは最初に送った文から（40文字まで・改行はまとめる）
  assert.strictEqual(history.titleFrom('  今日の予定を\n教えて  '), '今日の予定を 教えて');
  assert.strictEqual(history.titleFrom(''), '無題の会話');
  assert.strictEqual([...history.titleFrom('あ'.repeat(60))].length, 41);

  const a = history.create('claude', { text: '一つ目の会話', profileId: 'default', root: '/tmp/x' });
  history.append(a.id, { role: 'user', text: 'こんにちは' });
  history.append(a.id, { role: 'assistant', text: '', tools: [] });
  history.patchLast(a.id, (e) => { e.text = (e.text || '') + 'はい、'; });
  history.patchLast(a.id, (e) => { e.text = (e.text || '') + 'どうぞ'; e.tools = ['Read']; });
  history.setSession(a.id, 'sess-1');

  const b = history.create('muse', { text: 'Museの会話', sessionId: 'm-1', root: '/tmp/y' });
  history.upsert(b.id, { id: 'i1', role: 'muse', text: '途中', status: 'inProgress' });
  history.upsert(b.id, { id: 'i1', role: 'muse', text: '途中まで書いた返事', status: 'completed', bogus: 'x' } as Partial<ConvEntry>);
  history.upsert(b.id, { id: 't1', role: 'tool', label: 'Read', detail: 'a.js', status: 'completed' });

  assert.deepStrictEqual(history.list('claude').map((m) => m.title), ['一つ目の会話']);
  assert.deepStrictEqual(history.list('muse').map((m) => m.title), ['Museの会話']);

  // 仕事場ごとの一覧：会社の会話は個人の仕事場に出さない（記録の無い古い Claude の会話は会社＝default のもの。Muse Code の古い会話はどこにでも出す）
  const cw = history.create('claude', { text: '会社の会話', profileId: 'default' });
  const cp = history.create('claude', { text: '個人の会話', profileId: 'pme' });
  const cold = history.create('claude', { text: '古い会話' });
  const mold = history.create('muse', { text: 'Museの古い会話' });
  const mp = history.create('muse', { text: 'Museの個人の会話', profileId: 'pme' });
  const ids = (k: 'claude' | 'muse', p: string) => history.listFor(k, p).map((m) => m.id);
  assert.ok(ids('claude', 'pme').includes(cp.id) && !ids('claude', 'pme').includes(cw.id) && !ids('claude', 'pme').includes(cold.id));
  assert.ok(ids('claude', 'default').includes(cw.id) && ids('claude', 'default').includes(cold.id) && !ids('claude', 'default').includes(cp.id));
  assert.ok(ids('muse', 'pme').includes(mold.id) && ids('muse', 'pme').includes(mp.id) && !ids('muse', 'other').includes(mp.id));
  assert.strictEqual(history.belongsTo({ kind: 'claude', profileId: '' }, 'pme'), false);
  for (const m of [cw, cp, cold, mold, mp]) history.remove(m.id);

  // 中身の入れ替え（外で続いた会話を Claude Code の記録に合わせる）：入れ替えて、余計な項目は落とす
  const rp = history.create('claude', { text: '入れ替え' });
  history.append(rp.id, { role: 'user', text: '古い' });
  history.replaceEntries(rp.id, [{ role: 'user', text: '新しい1' }, { role: 'assistant', text: '新しい2', tools: ['Bash'], bogus: 1 } as Partial<ConvEntry>]);
  assert.deepStrictEqual(history.get(rp.id)?.entries, [{ role: 'user', text: '新しい1' }, { role: 'assistant', text: '新しい2', tools: ['Bash'] }]);
  history.remove(rp.id);

  // 分岐の区切りに使うやりとりの id と、割り込みの印も残す
  const tl = history.create('muse', { text: '分岐の区切り' });
  history.upsert(tl.id, { id: 'u2', role: 'user', text: '足します', steered: true, turn: 'turn-1' });
  // 書き出して、読み直す（アプリを開き直したときと同じ）
  history.flush();
  history.init(tmp);
  const gTurn = history.get(tl.id);
  assert.deepStrictEqual([gTurn.entries[0].turn, gTurn.entries[0].steered], ['turn-1', true]);
  history.remove(tl.id);
  const ga = history.get(a.id);
  assert.strictEqual(ga.sessionId, 'sess-1');
  assert.deepStrictEqual(ga.entries.map((e) => [e.role, e.text]), [['user', 'こんにちは'], ['assistant', 'はい、どうぞ']]);
  assert.deepStrictEqual(ga.entries[1].tools, ['Read']);
  const gb = history.get(b.id);
  assert.strictEqual(gb.entries.length, 2, '同じ id は上書きする');
  assert.strictEqual(gb.entries[0].text, '途中まで書いた返事');
  assert.strictEqual((gb.entries[0] as unknown as Record<string, unknown>).bogus, undefined, '決まった項目だけ残す');

  // 名前の変更と削除
  assert.strictEqual(history.rename(a.id, '  予定の相談  ').title, '予定の相談');
  assert.strictEqual(history.rename(a.id, '   ').ok, false);
  assert.strictEqual(history.list('claude')[0].title, '予定の相談');
  assert.strictEqual(history.remove(b.id).ok, true);
  assert.strictEqual(history.get(b.id), null);
  assert.strictEqual(fs.existsSync(path.join(tmp, 'conversations', `${b.id}.json`)), false);
  assert.strictEqual(history.remove('../../etc/passwd').ok, false, 'おかしな id は受け付けない');
  assert.strictEqual(history.get('../../etc/passwd'), null);
  assert.throws(() => history.create('other' as ConvKind, { text: 'x' }));

  // 外の会話（Muse Code の端末など）の名前は、Hikidashi の中だけで持つ。続きを送って記録に写すときに引き継ぐ
  const MS = 'ms:019a0000-0000-7000-8000-000000000001';
  assert.strictEqual(history.externalTitle(MS), '');
  assert.strictEqual(history.rename(MS, '  GitHub と連携したい  ').title, 'GitHub と連携したい');
  assert.strictEqual(history.rename('ms:../../etc', 'x').ok, false, 'おかしな id は受け付けない');
  history.init(tmp);
  assert.strictEqual(history.externalTitle(MS), 'GitHub と連携したい', '開き直しても残る');
  const imp = history.create('muse', { text: 'willow-iapetus', sessionId: '019a0000-0000-7000-8000-000000000001', fromExternal: MS });
  assert.strictEqual(imp.title, 'GitHub と連携したい');
  assert.strictEqual(imp.titleSet, true);
  history.remove(imp.id);

  // 外の会話を「削除」すると、一覧から外すだけ（元の記録は消さない）。開き直しても外したまま。「戻す」で全部戻る
  const CC = 'cc:019a0000-0000-7000-8000-0000000000c1';
  assert.strictEqual(history.isHidden(MS), false);
  assert.strictEqual(history.remove(MS).ok, true);
  assert.strictEqual(history.remove(CC).ok, true);
  assert.strictEqual(history.remove('ms:../../etc').ok, false, 'おかしな id は受け付けない');
  history.init(tmp);
  assert.strictEqual(history.isHidden(MS), true, '開き直しても外したまま');
  assert.strictEqual(history.hiddenCount('muse'), 1);
  assert.strictEqual(history.hiddenCount('claude'), 1);
  assert.deepStrictEqual(history.unhideAll('muse'), { ok: true, count: 1 });
  assert.strictEqual(history.isHidden(MS), false);
  assert.strictEqual(history.isHidden(CC), true, 'Muse Code を戻しても Claude Code の分はそのまま');
  history.unhideAll('claude');

  history.flush();
  history.init(tmp);
  assert.deepStrictEqual(history.list().map((m) => m.title), ['予定の相談']);
  console.log('ok: 会話の記録の試験に通りました');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
