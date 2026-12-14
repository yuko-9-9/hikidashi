// Hikidashi の外で話した Claude Code の会話を読む係（src/main/claude-sessions.ts）と、吹き出しの形にする処理の試験。
// 一時フォルダに Claude Code の記録をまねたファイルを作って読む（ネットにも Claude にもつながない）。npm test で実行。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _test as t } from '../src/main/claude';

// 組み立て前の .ts を、tsx を通して Node で動かす（Hikidashi では組み立て後の out/main/claude-sessions.js を動かす）
const worker = path.join(__dirname, '..', 'src', 'main', 'claude-sessions.ts');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hikidashi-cc-'));
const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', worker, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: tmp }, encoding: 'utf8' }));
const SID = '11111111-2222-4333-8444-555555555555';
try {
  assert.deepStrictEqual(run('list'), { ok: true, value: [] }, '記録が無ければ空');
  const dir = path.join(tmp, 'projects', '-tmp-proj');
  fs.mkdirSync(dir, { recursive: true });
  const line = (o) => JSON.stringify({ sessionId: SID, cwd: '/tmp/proj', ...o });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [
    line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: 'READMEを直して' } }),
    line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-01T10:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '見てみます。' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'README.md' } }] } }),
    line({ type: 'user', uuid: 'u2', parentUuid: 'a1', timestamp: '2026-12-01T10:00:06.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '…' }] } }),
    line({ type: 'assistant', uuid: 'a2', parentUuid: 'u2', timestamp: '2026-12-01T10:00:09.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '直しました。' }] } }),
  ].join('\n') + '\n');

  const list = run('list');
  assert.strictEqual(list.ok, true);
  assert.strictEqual(list.value[0].sessionId, SID);
  assert.strictEqual(list.value[0].cwd, '/tmp/proj');

  const msgs = run('messages', SID, '/tmp/proj');
  assert.strictEqual(msgs.ok, true);
  // ツールの結果だけの発言は飛ばし、続けて話した Claude の発言は1つの吹き出しにまとめる
  assert.deepStrictEqual(t.toEntries(msgs.value), [
    { role: 'user', text: 'READMEを直して' },
    { role: 'assistant', text: '見てみます。\n\n直しました。', tools: ['Read'] },
  ]);
  assert.strictEqual(run('messages', '../../etc/passwd').ok, false, 'おかしな id は受け付けない');
  assert.deepStrictEqual(t.toEntries([{ type: 'user', message: { content: '<command-name>/model</command-name>' } }]), [], 'コマンドの記録は出さない');
  console.log('ok: Claude Code の会話を読む試験に通りました');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
