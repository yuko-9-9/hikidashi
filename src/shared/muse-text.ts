// Muse Code に送る発言の、画面と記録に出す形（displayText）。裏方と画面の両方で同じ形にするため、ここにまとめる。
// 画像は枚数、ファイルは名前だけを出す（ファイルの場所は Muse Code にだけ渡す）
export function museDisplayText(text: string, images: number, files: string[]): string {
  const extra = [images ? `〔画像${images}枚〕` : '', ...files.map((f) => `〔ファイル〕${f}`)].filter(Boolean);
  return [String(text || '').trim(), ...extra].filter(Boolean).join('\n');
}
