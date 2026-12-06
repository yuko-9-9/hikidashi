// 画面の色を自分で変える（設定の「画面の色」）。
// 選んだ1色から、明るい表示・暗い表示それぞれの「薄い色・文字の色・塗りのボタンの色」を作る。
// 文字やボタンに使う色は、読みやすさ（コントラスト比）が足りるまで濃く／明るくする。
import type { ColorKey, ColorPrefs } from '../../../shared/types';

export const DEFAULT_COLORS: Record<ColorKey, string> = { work: '#c2410c', personal: '#867ba9', accent: '#4a6584', rail: '#6a87a8' };
export const COLOR_LABEL: Record<ColorKey, string> = { work: '会社のアカウントの色', personal: '個人のアカウントの色', accent: '基調の色（ボタン・線・自分の吹き出し）', rail: '左の欄の色味' };

type RGB = [number, number, number];
const hex2rgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const rgb2hex = (c: RGB) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as RGB;
function lum(c: RGB): number {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: RGB, b: RGB) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// c を target に少しずつ寄せて、against とのコントラスト比が min 以上になったところで止める
function toward(c: RGB, target: RGB, against: RGB, min: number): RGB {
  for (let t = 0; t <= 1.0001; t += 0.04) { const x = mix(c, target, t); if (contrast(x, against) >= min) return x; }
  return target;
}

const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
// style.css の明るい表示・暗い表示の色（背景・面・塗りのボタンの文字）。明るい表示で変える変数は、暗い表示でも必ず変える（:root:root が両方に効くため）
const LIGHT = { bg: hex2rgb('#e6eaee'), surface: hex2rgb('#f5f7f9'), ink: hex2rgb('#1c232b'), onStrong: WHITE };
const MUTED = { light: hex2rgb('#5a6673'), dark: hex2rgb('#96a1ad') };
const DARK = { bg: hex2rgb('#12161b'), surface: hex2rgb('#1a2027'), ink: hex2rgb('#e2e7ec'), onStrong: hex2rgb('#10141a'), accentInk: hex2rgb('#0e141a'), meInk: hex2rgb('#f1f5f9') };

function acctVars(name: 'work' | 'personal', hex: string): { light: string; dark: string } {
  const c = hex2rgb(hex);
  const lSoft = mix(c, LIGHT.surface, 0.86);
  const dBase = toward(c, WHITE, DARK.bg, 3);
  const dSoft = mix(c, DARK.surface, 0.8);
  return {
    light: [
      `--${name}: ${rgb2hex(toward(c, BLACK, LIGHT.bg, 3))}`,
      `--${name}-soft: ${rgb2hex(lSoft)}`,
      `--${name}-ink: ${rgb2hex(toward(c, BLACK, lSoft, 4.5))}`,
      `--${name}-strong: ${rgb2hex(toward(c, BLACK, LIGHT.onStrong, 4.5))}`,
    ].join('; '),
    dark: [
      `--${name}: ${rgb2hex(dBase)}`,
      `--${name}-soft: ${rgb2hex(dSoft)}`,
      `--${name}-ink: ${rgb2hex(toward(c, WHITE, dSoft, 4.5))}`,
      `--${name}-strong: ${rgb2hex(toward(c, WHITE, DARK.onStrong, 4.5))}`,
    ].join('; '),
  };
}

function accentVars(hex: string): { light: string; dark: string } {
  const c = hex2rgb(hex);
  return {
    light: [
      `--accent: ${rgb2hex(toward(c, BLACK, WHITE, 4.5))}`,
      `--accent-soft: ${rgb2hex(mix(c, LIGHT.surface, 0.82))}`,
      `--me-bubble: ${rgb2hex(toward(mix(c, LIGHT.surface, 0.6), WHITE, LIGHT.ink, 7))}`,
      `--line-bg: ${rgb2hex(mix(c, LIGHT.bg, 0.88))}`,
    ].join('; '),
    dark: [
      `--accent: ${rgb2hex(toward(c, WHITE, DARK.accentInk, 4.5))}`,
      `--accent-soft: ${rgb2hex(mix(c, DARK.surface, 0.75))}`,
      `--me-bubble: ${rgb2hex(toward(mix(c, DARK.surface, 0.35), DARK.bg, DARK.meInk, 7))}`,
      `--line-bg: ${rgb2hex(mix(c, hex2rgb('#0f1317'), 0.92))}`,
    ].join('; '),
  };
}

// 左の欄の背景：選んだ色を背景に混ぜて薄く色を付ける。薄い文字（--muted）は、読みやすさが足りるまで濃く／明るくする
function railVars(hex: string): { light: string; dark: string } {
  const c = hex2rgb(hex);
  const l = mix(c, LIGHT.bg, 0.8);
  const d = mix(c, DARK.bg, 0.82);
  return {
    light: `--rail-bg: ${rgb2hex(l)}; --rail-muted: ${rgb2hex(toward(MUTED.light, BLACK, l, 4.6))}; --rail-ink: ${rgb2hex(toward(LIGHT.ink, BLACK, l, 7))}`,
    dark: `--rail-bg: ${rgb2hex(d)}; --rail-muted: ${rgb2hex(toward(MUTED.dark, WHITE, d, 4.6))}; --rail-ink: ${rgb2hex(toward(DARK.ink, WHITE, d, 7))}`,
  };
}

// 選んだ色から CSS を作る。選んでいない項目は style.css の初期の色のまま（左の欄の色味は、初期の色からも作る）
export function colorCss(colors: ColorPrefs): string {
  const light: string[] = [];
  const dark: string[] = [];
  for (const k of ['work', 'personal'] as const) {
    const v = colors[k];
    if (v && /^#[0-9a-f]{6}$/i.test(v)) { const x = acctVars(k, v.toLowerCase()); light.push(x.light); dark.push(x.dark); }
  }
  if (colors.accent && /^#[0-9a-f]{6}$/i.test(colors.accent)) { const x = accentVars(colors.accent.toLowerCase()); light.push(x.light); dark.push(x.dark); }
  const rail = railVars((colors.rail && /^#[0-9a-f]{6}$/i.test(colors.rail) ? colors.rail : DEFAULT_COLORS.rail).toLowerCase());
  light.push(rail.light);
  dark.push(rail.dark);
  return `:root:root { ${light.join('; ')} }\n@media (prefers-color-scheme: dark) { :root:root { ${dark.join('; ')} } }`;
}

// 画面に当てる（<style id="user-colors"> を入れ替える）
export function applyColors(colors: ColorPrefs): void {
  let el = document.getElementById('user-colors') as HTMLStyleElement | null;
  if (!el) { el = document.createElement('style'); el.id = 'user-colors'; document.head.append(el); }
  el.textContent = colorCss(colors);
}
