// 今日の予定：取り込み先ごと（Googleカレンダーの iCal のアドレス／各仕事場の Claude のコネクタ経由）に読んで、1つにまとめる。
// iCal はすぐ読めるので待って出す。Claude経由は1〜2分かかるので、覚えている結果を先に出し、裏で取り直して読み終えたら知らせる。
import type { CalData, CalEvent, CalSourceView, DataResult, IcalSource, LoadOpts, Profile } from '../shared/types';

export interface CalDeps {
  calendars(): IcalSource[];
  url(id: string): string;
  profiles(): Profile[];
  fetchIcal(url: string): Promise<CalEvent[]>;
  cached(profileId: string): { result: DataResult<CalEvent[]>; fresh: boolean } | null;
  refresh(profileId: string, force: boolean): Promise<unknown>;
  changed(): void;
  now?(): number;
}

const AUTO_GAP = 5 * 60000; // Claude経由を自分から取り直すのは、5分に1回まで（読めないときに何度も呼ばないため）
const lastIcal = new Map<string, { events: CalEvent[]; at: number }>();
const refreshing = new Set<string>();
const lastRefresh = new Map<string, number>();

const errCode = (e: unknown) => String((e as { code?: string })?.code || 'error');
const errMsg = (e: unknown) => String((e as Error)?.message || e).slice(0, 300);
const TRANSIENT = new Set(['network', 'rate', 'http']);

export async function load(d: CalDeps, opts: LoadOpts = {}): Promise<DataResult<CalData>> {
  const now = d.now ? d.now() : Date.now();
  const icals = d.calendars();
  const viaClaude = d.profiles().filter((p) => p.claude === 'code' && p.calendar);
  if (!icals.length && !viaClaude.length) {
    return { ok: false, code: 'not_configured', message: '設定の「予定（Googleカレンダー）」で、カレンダーを足すとここに出ます。' };
  }

  const parts = await Promise.all(icals.map(async (c): Promise<{ view: CalSourceView; events: CalEvent[] }> => {
    const src = `ical:${c.id}`;
    const view: CalSourceView = { src, name: c.name, kind: c.kind, via: 'ical', state: 'ok' };
    try {
      const events = await d.fetchIcal(d.url(c.id));
      lastIcal.set(src, { events, at: now });
      return { view: { ...view, at: now }, events };
    } catch (e) {
      const last = lastIcal.get(src);
      if (last && TRANSIENT.has(errCode(e))) return { view: { ...view, at: last.at, stale: true, message: errMsg(e) }, events: last.events };
      return { view: { ...view, state: 'error', message: errMsg(e) }, events: [] };
    }
  }));

  for (const p of viaClaude) {
    const src = `claude:${p.id}`;
    const view: CalSourceView = { src, name: `${p.name}のGoogle`, kind: p.kind, via: 'claude', state: 'ok' };
    const c = d.cached(p.id);
    const due = !c || !c.fresh;
    const allowed = opts.force || now - (lastRefresh.get(p.id) || 0) >= AUTO_GAP;
    if ((opts.force || due) && allowed && !refreshing.has(p.id)) {
      refreshing.add(p.id);
      lastRefresh.set(p.id, now);
      d.refresh(p.id, !!opts.force).catch(() => {}).finally(() => { refreshing.delete(p.id); d.changed(); });
    }
    const busy = refreshing.has(p.id);
    if (!c) {
      parts.push({ view: { ...view, state: busy ? 'pending' : 'error', message: busy ? 'Claude経由で読み込み中です（1〜2分かかることがあります）…' : '読み込めませんでした。少し待って「左の欄を更新」を押してください。' }, events: [] });
    } else if (c.result.ok) {
      parts.push({ view: { ...view, at: c.result.at, message: busy ? '取り直しています…' : undefined }, events: (c.result as { value: CalEvent[] }).value });
    } else {
      parts.push({ view: { ...view, state: 'error', at: c.result.at, message: (c.result as { message?: string }).message || '読み込めませんでした。' }, events: [] });
    }
  }

  // 同じ予定が2つのカレンダーに入っているとき（招待されたものなど）は、先の取り込み先の分だけ出す
  const seen = new Set<string>();
  const events: CalEvent[] = [];
  for (const { view, events: evs } of parts) {
    for (const e of evs) {
      const key = `${e.title}|${e.start}|${e.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ ...e, src: view.src });
    }
  }
  events.sort((a, b) => (Number(b.allDay) - Number(a.allDay)) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return { ok: true, value: { events, sources: parts.map((x) => x.view) }, at: now };
}

// 試験用：覚えている結果を消す
export function _reset(): void { lastIcal.clear(); refreshing.clear(); lastRefresh.clear(); }
