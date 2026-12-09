// Muse Code に送る発言の、画面と記録に出す形（displayText）。裏方と画面の両方で同じ形にするため、ここにまとめる。
// 画像は枚数、ファイルは名前だけを出す（ファイルの場所は Muse Code にだけ渡す）
export function museDisplayText(text: string, images: number, files: string[]): string {
  const extra = [images ? `〔画像${images}枚〕` : '', ...files.map((f) => `〔ファイル〕${f}`)].filter(Boolean);
  return [String(text || '').trim(), ...extra].filter(Boolean).join('\n');
}

// Muse Code の質問への答えを、読める形にする（画面の「答えました」と、会話の記録の両方で使う）
//   picked：選んだもの、free：自由に入力した答え（選んだものがあるときは補足）
export interface AnswerLine { question: string; picked: string[]; free: string }
type Q = { id: string; header?: string; question?: string };
type A = { questionId: string; selectedLabel?: string; selectedLabels?: string[]; freeText?: string; note?: string };
export function answerLines(questions: Q[], answers: A[]): AnswerLine[] {
  return (questions || []).map((q) => {
    const a = (answers || []).find((x) => x && x.questionId === q.id) || ({} as A);
    const picked = a.selectedLabels && a.selectedLabels.length ? a.selectedLabels.map(String) : a.selectedLabel ? [String(a.selectedLabel)] : [];
    const free = String(a.freeText || a.note || '').trim();
    return { question: String(q.question || q.header || '').trim(), picked, free };
  }).filter((l) => l.picked.length || l.free);
}
export function answerText(lines: AnswerLine[]): string {
  return ['〔質問への答え〕', ...lines.map((l) => {
    const ans = [l.picked.join('、'), l.free ? `「${l.free}」` : ''].filter(Boolean).join(' ');
    return l.question ? `・${l.question}\n　→ ${ans}` : `・${ans}`;
  })].join('\n');
}
