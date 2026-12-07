// 外のターミナル（Warp など）の選び方と、Warp を開く形
import assert from 'node:assert';
import * as o from '../src/main/outside';

const has = (names: string[]) => (p: string) => names.some((n) => p.endsWith(`/${n}`));
// 入っているものの一覧
const apps = o.list(has(['Ghostty.app', 'Terminal.app']));
assert.deepStrictEqual(apps.map((a) => [a.id, a.installed]), [['warp', false], ['ghostty', true], ['iterm', false], ['terminal', true]]);
// auto は上から入っているもの。選んだものが入っていなければ auto と同じ
assert.strictEqual(o.choose('auto', apps)?.id, 'ghostty');
assert.strictEqual(o.choose('terminal', apps)?.id, 'terminal');
assert.strictEqual(o.choose('warp', apps)?.id, 'ghostty');
assert.strictEqual(o.choose('auto', o.list(() => false)), null);
// Warp の公式の形。日本語やスペースの入ったフォルダも崩れないように
assert.strictEqual(o.warpUrl('/Users/me/dev/しごと 机'), 'warp://action/new_window?path=%2FUsers%2Fme%2Fdev%2F%E3%81%97%E3%81%94%E3%81%A8%20%E6%9C%BA');
assert.strictEqual(o.appPath('iterm', has(['iTerm.app'])), '/Applications/iTerm.app');
console.log('ok: 外のターミナルの試験に通りました');
