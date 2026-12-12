// 窓を開く場所の決め方の試験（Electron にはつながない）
import assert from 'node:assert';
import { place } from '../src/main/winplace';

const main = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 38, width: 1512, height: 944 } };
const ext = { id: 2, bounds: { x: 1512, y: -300, width: 2560, height: 1440 }, workArea: { x: 1512, y: -275, width: 2560, height: 1415 } };

// 何も残っていなければ、メインのディスプレイの真ん中
assert.deepStrictEqual(place(null, [main, ext], 1), { displayId: 1, bounds: { x: 96, y: 80, width: 1320, height: 860 } });
// 外のディスプレイで閉じたら、外のディスプレイの同じ位置
const onExt = { displayId: 2, bounds: { x: 2000, y: -100, width: 1400, height: 900 } };
assert.deepStrictEqual(place(onExt, [main, ext], 1), { displayId: 2, bounds: onExt.bounds });
// フルスクリーンで閉じた（ディスプレイいっぱい）なら、そのディスプレイに収める
const full = { displayId: 2, bounds: { ...ext.bounds } };
const r = place(full, [main, ext], 1);
assert.strictEqual(r.displayId, 2);
assert.ok(r.bounds.width <= ext.workArea.width && r.bounds.height <= ext.workArea.height);
assert.ok(r.bounds.x >= ext.workArea.x && r.bounds.y >= ext.workArea.y);
// 外のディスプレイの id が変わっていても、位置が重なるディスプレイに
assert.strictEqual(place({ displayId: 99, bounds: onExt.bounds }, [main, { ...ext, id: 7 }], 1).displayId, 7);
// 外のディスプレイを外したら、メインのディスプレイの真ん中
assert.deepStrictEqual(place(onExt, [main], 1), { displayId: 1, bounds: { x: 96, y: 80, width: 1320, height: 860 } });
// 壊れた記録は無かったことにする
assert.strictEqual(place({ displayId: 2, bounds: { x: NaN, y: 0, width: 1, height: 1 } } as never, [main, ext], 1).displayId, 1);

console.log('ok: 窓を開く場所の試験に通りました');
