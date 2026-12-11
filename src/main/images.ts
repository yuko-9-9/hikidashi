// 画像のコピー・保存（Muse Code に添付した画像を、大きく見る画面から）。
// 画面から届くのは data: の形の画像だけ（PNG・JPEG・GIF・WebP）。ほかのもの・大きすぎるものは断る。
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const MAX_BYTES = 30 * 1024 * 1024;

export function parseImage(v: unknown): { mime: string; ext: string; buf: Buffer } | null {
  const s = typeof v === 'string' ? v : '';
  if (!s || s.length > Math.ceil(MAX_BYTES * 1.4)) return null;
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(s);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_BYTES) return null;
  return { mime: m[1], ext: MIME_EXT[m[1]], buf };
}

// 保存するときの名前（例：Muse_画像_20261211-153012.png）
export function fileNameFor(ext: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `Muse_画像_${stamp}.${/^[a-z]{2,4}$/.test(ext) ? ext : 'png'}`;
}
