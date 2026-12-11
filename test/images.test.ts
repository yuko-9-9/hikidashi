// 画像のコピー・保存で受け取る形の確かめ（ネットにも Electron にもつながない）
import assert from 'node:assert';
import { fileNameFor, parseImage } from '../src/main/images';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ok = parseImage(png);
assert.ok(ok, 'PNG の data: は受け付ける');
assert.strictEqual(ok?.ext, 'png');
assert.strictEqual(ok?.buf.subarray(1, 4).toString(), 'PNG');
assert.strictEqual(parseImage('data:image/jpeg;base64,/9j/4AAQ')?.ext, 'jpg');
assert.strictEqual(parseImage('data:image/svg+xml;base64,PHN2Zz4='), null, 'SVG は受け付けない');
assert.strictEqual(parseImage('https://example.com/a.png'), null, 'data: 以外は受け付けない');
assert.strictEqual(parseImage('data:image/png;base64,'), null, '空は受け付けない');
assert.strictEqual(parseImage('data:image/png;base64,ab cd'), null, 'base64 以外の文字は受け付けない');
assert.strictEqual(parseImage(123), null);

// 保存の名前：Muse_画像_日付-時刻.拡張子
assert.strictEqual(fileNameFor('png', new Date(2026, 11, 11, 15, 30, 12)), 'Muse_画像_20261211-153012.png');
assert.strictEqual(fileNameFor('../x', new Date(2026, 0, 2, 3, 4, 5)), 'Muse_画像_20260102-030405.png', 'おかしな拡張子は png にする');

console.log('ok: 画像のコピー・保存の試験に通りました');
