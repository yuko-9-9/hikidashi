// いま動いている Claude Code の会話の読み方の試験（本物の ~/.claude には触らない）
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLive, whereOf } from '../src/main/livesessions';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
const A = '11111111-2222-4333-8444-555555555555';
const B = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const C = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const put = (pid: number, o: object) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, ...o }));
put(101, { sessionId: A, status: 'busy', entrypoint: 'claude-desktop' });
put(102, { sessionId: B, status: 'waiting', entrypoint: 'cli' });
put(103, { sessionId: C, status: 'busy', entrypoint: 'sdk-ts' });        // しごと机など SDK から：数えない
put(104, { sessionId: A, status: 'idle', entrypoint: 'cli' });           // 同じ会話は、いちばん動いている方
put(105, { sessionId: 'abc', status: 'busy', entrypoint: 'cli' });       // 会話の番号が変：数えない
put(106, { sessionId: C, status: 'busy', entrypoint: 'cli' });           // プロセスが終わっている：数えない
fs.writeFileSync(path.join(dir, '107.json'), '{壊れた');
fs.writeFileSync(path.join(dir, 'memo.txt'), 'x');
const alive = (pid: number) => pid !== 106;

const r = readLive(dir, alive);
assert.strictEqual(r.known, true);
const by = Object.fromEntries(r.items.map((x) => [x.sessionId, x]));
assert.deepStrictEqual(Object.keys(by).sort(), [A, B].sort());
assert.deepStrictEqual(by[A], { sessionId: A, state: 'busy', where: 'Claude のアプリ' });
assert.deepStrictEqual(by[B], { sessionId: B, state: 'waiting', where: 'ターミナル' });
// フォルダが無ければ「分からない」
assert.deepStrictEqual(readLive(path.join(dir, 'none'), alive), { known: false, items: [] });
// 呼び名
assert.strictEqual(whereOf('claude-desktop-3p'), 'Claude のアプリ');
assert.strictEqual(whereOf('claude-vscode'), 'VS Code');
assert.strictEqual(whereOf(undefined), 'しごと机の外');
fs.rmSync(dir, { recursive: true, force: true });

console.log('ok: 動いている会話の読み方の試験に通りました');
