// Hikidashi の窓を、前に使っていたディスプレイで開く（開き直したときに、Mac のメインのディスプレイに戻ってしまわないように）。
// 閉じるとき・開き直すときに、窓のあったディスプレイと大きさを window.json に残し、次に開くときにそのディスプレイに置く。
// そのディスプレイが外されていたら、残した位置に重なるディスプレイ、それも無ければメインのディスプレイに置く。
import fs from 'node:fs';
import path from 'node:path';

export interface Rect { x: number; y: number; width: number; height: number }
export interface DisplayInfo { id: number; bounds: Rect; workArea: Rect }
export interface Saved { displayId: number; bounds: Rect }

const area = (r: Rect) => Math.max(0, r.width) * Math.max(0, r.height);
function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
const isRect = (r: unknown): r is Rect => !!r && typeof r === 'object'
  && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((r as Record<string, unknown>)[k]));

// 次に開く場所：どのディスプレイの、どの位置・大きさか
export function place(saved: Saved | null, displays: DisplayInfo[], primaryId: number, size = { width: 1320, height: 860 }): { displayId: number; bounds: Rect } {
  const primary = displays.find((d) => d.id === primaryId) || displays[0];
  let d = primary;
  if (saved && isRect(saved.bounds)) {
    d = displays.find((x) => x.id === saved.displayId)
      || displays.slice().sort((a, b) => overlap(b.bounds, saved.bounds) - overlap(a.bounds, saved.bounds)).find((x) => overlap(x.bounds, saved.bounds) > 0)
      || primary;
  }
  const wa = d.workArea;
  // 残した位置が、そのディスプレイの中に半分以上あればそのまま（大きさは画面に収める）。違えば、そのディスプレイの真ん中
  if (saved && isRect(saved.bounds) && overlap(saved.bounds, wa) >= area(saved.bounds) / 2) {
    const width = Math.min(saved.bounds.width, wa.width);
    const height = Math.min(saved.bounds.height, wa.height);
    const x = Math.min(Math.max(saved.bounds.x, wa.x), wa.x + wa.width - width);
    const y = Math.min(Math.max(saved.bounds.y, wa.y), wa.y + wa.height - height);
    return { displayId: d.id, bounds: { x, y, width, height } };
  }
  const width = Math.min(size.width, wa.width);
  const height = Math.min(size.height, wa.height);
  return { displayId: d.id, bounds: { x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2), width, height } };
}

let file = '';
export function init(dataDir: string): void { file = path.join(dataDir, 'window.json'); }
export function load(): Saved | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && Number.isFinite(j.displayId) && isRect(j.bounds) ? { displayId: j.displayId, bounds: j.bounds } : null;
  } catch { return null; }
}
export function save(s: Saved): void {
  if (!file) return;
  try { fs.writeFileSync(file, JSON.stringify(s)); } catch { /* 残せなくても閉じる */ }
}
