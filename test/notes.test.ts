// Mac の「メモ」（notes.ts）の試験。osascript は動かさず、文の作り方と確かめ方だけ。npm test で実行。
import assert from 'node:assert';
import * as notes from '../src/main/notes';

const t = notes._test;
// 書いた文は HTML の書き方に直して、1行ずつ <div> にする（空の行は <br>）
assert.strictEqual(t.toBody('買い物\n牛乳 <2本> & "パン"\n\n終わり'), '<div>買い物</div><div>牛乳 &lt;2本&gt; &amp; &quot;パン&quot;</div><div><br></div><div>終わり</div>');
assert.strictEqual(t.toBody('a\r\nb'), '<div>a</div><div>b</div>');
// メモの ID は x-coredata:// の形だけ受け付ける（台本には埋め込まず引数で渡すが、念のため）
assert.ok(t.ID_RE.test('x-coredata://1A2B3C4D-0000-1111-2222-333344445555/ICNote/p1234'));
assert.ok(!t.ID_RE.test('x-coredata://x/ICNote/p1"); doShellScript("rm'));
assert.ok(!t.ID_RE.test('https://example.com'));
// 許可が無いときは、どこで許可するかを出す
assert.match(t.problemOf('execution error: Not authorized to send Apple events to Notes. (-1743)', null), /オートメーション/);
(async () => {
  // Mac 以外・おかしな ID は osascript を動かさずに断る
  const r = await notes.read('bad id');
  assert.strictEqual(r.ok, false);
  const c = await notes.create('   ');
  assert.strictEqual(c.ok, false);
  console.log('ok: メモの試験に通りました');
})().catch((e) => { console.error(e); process.exit(1); });
