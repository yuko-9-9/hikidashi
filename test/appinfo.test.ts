// Hikidashi そのものの情報（appinfo.ts）の試験。一時フォルダに .git と package.json を作って確かめる。npm test で実行。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as a from '../src/main/appinfo';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hikidashi-app-'));
(async () => {
  try {
    fs.mkdirSync(path.join(tmp, '.git', 'refs', 'heads'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.mkdirSync(path.join(tmp, 'renderer'));
    fs.writeFileSync(path.join(tmp, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(tmp, '.git', 'refs', 'heads', 'main'), '0b6c2b3aaaabbbbccccddddeeeeffff00001111\n');
    assert.strictEqual(a.gitHead(tmp), '0b6c2b3');
    // packed-refs だけにあるとき
    fs.unlinkSync(path.join(tmp, '.git', 'refs', 'heads', 'main'));
    fs.writeFileSync(path.join(tmp, '.git', 'packed-refs'), '# pack-refs\n556ea14ffffeeeeddddccccbbbbaaaa99998888 refs/heads/main\n');
    assert.strictEqual(a.gitHead(tmp), '556ea14');
    assert.strictEqual(a.gitHead(path.join(tmp, 'nothing')), '');

    // 足りない部品（スコープ付きの名前も）
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: '0.1.0', dependencies: { 'have-it': '1', '@scope/missing': '1' } }));
    fs.mkdirSync(path.join(tmp, 'node_modules', 'have-it'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'node_modules', 'have-it', 'package.json'), '{}');
    assert.deepStrictEqual(a.missingDeps(tmp), ['@scope/missing']);
    const i = a.info(tmp);
    assert.strictEqual(i.version, '0.1.0');
    assert.strictEqual(i.commit, '556ea14');

    // コードが変わったら知らせる（続けて変わってもまとめて1回）
    let calls = 0; let last = null;
    const stop = a.watchCode((c) => { calls += 1; last = c; }, tmp, 200);
    await new Promise((r) => setTimeout(r, 100));
    fs.writeFileSync(path.join(tmp, 'src', 'main.js'), '// 1');
    fs.writeFileSync(path.join(tmp, 'renderer', 'app.js'), '// 2');
    await new Promise((r) => setTimeout(r, 900));
    stop();
    assert.ok(calls >= 1 && calls <= 2, `知らせは1回（多くても2回）のはず：${calls}`);
    assert.deepStrictEqual(last.missing, ['@scope/missing']);

    // フォルダの見張りが届かなくても、コミットが変わったら知らせる（定期的に見比べる）
    let polled = null;
    const stop2 = a.watchCode((c) => { polled = c; }, tmp, 50, 100);
    await new Promise((r) => setTimeout(r, 150));
    fs.writeFileSync(path.join(tmp, '.git', 'HEAD'), 'abcdef1234567890\n');
    await new Promise((r) => setTimeout(r, 400));
    stop2();
    assert.ok(polled, 'コミットが変わったら知らせる');
    assert.strictEqual(polled.commit, 'abcdef1');
    console.log('ok: Hikidashi の情報の試験に通りました');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
