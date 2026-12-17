// 风格状态：js/style.js 里的 current 仍是唯一的数据源，这里只负责通知 React 重画。
import { useSyncExternalStore } from 'react';

import { graphics } from '../../js/graphics/index.js';
import { pairings as remote } from '../../js/pairings.js';
import { handPairings, localPairings } from '../../js/pairings-local.js';
import { current, ensureFonts, palettes, save, setFootage } from '../../js/style.js';

export { graphics };
export const pairings: any[] = [remote[0], ...handPairings, ...localPairings, ...remote.slice(1)];
export const pairing = () => pairings.find((p) => p.id === current.pairing) ?? pairings[0];
export const propsOf = (g: any) => (current.lang === 'zh' && g.zh ? g.zh : g.props);

let version = 0;
const subs = new Set<() => void>();
const bump = () => { version += 1; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** 当前风格 + 一个版本号：风格变了或字体到位了都会加一，图形据此重建。 */
export function useStyle() {
  const v = useSyncExternalStore(subscribe, () => version);
  return { style: current as any, version: v };
}

/** 所有图形在两种语言下会出现的全部字符，用来预载中文字形切片。 */
function sampleText() {
  const chars = new Set('0123456789.,%×·+-—:：，。、 ');
  const walk = (v: unknown) => {
    if (typeof v === 'string') for (const ch of v) chars.add(ch);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  graphics.forEach((g: any) => { walk(g.props); if (current.lang === 'zh') walk(g.zh); });
  return [...chars].join('');
}

function loadFonts() {
  const want = `${current.pairing}/${current.lang}`;
  ensureFonts(pairing(), sampleText()).then(() => { if (want === `${current.pairing}/${current.lang}`) bump(); });
}

export function setStyle(patch: Record<string, unknown>) {
  const fontsChanged = 'pairing' in patch || 'lang' in patch;
  Object.assign(current, patch);
  save();
  bump();
  if (fontsChanged) loadFonts();
}

/** 外壳界面的环境光跟着当前配色的主色走，玻璃控件才有东西可折射。 */
export function ambient(overlay = false) {
  if (overlay) return current.oAccent;
  const pal = palettes.find((x: any) => x.id === current.palette) ?? palettes[0];
  return (pal.tokens as any)['--accent'] ?? '#8f9bb8';
}

export const isOverlay = (g: any) => g.category === '口播叠加';

/**
 * 放进一帧自己的实拍画面：缩到 1280 宽存下来，顺手看一眼画面，
 * 给出该用亮字还是暗字（按左半边、文字落的位置的亮度），以及画面里最鲜明的几个颜色。
 */
export async function loadFootage(file: Blob) {
  const bmp = await createImageBitmap(file);
  const w = Math.min(1280, bmp.width), h = Math.round(w * bmp.height / bmp.width);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const cx = cv.getContext('2d')!;
  cx.drawImage(bmp, 0, 0, w, h);
  setFootage(cv.toDataURL('image/jpeg', 0.82));

  const sw = 96, sh = Math.max(1, Math.round(sw * h / w));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sx = small.getContext('2d')!;
  sx.drawImage(cv, 0, 0, sw, sh);
  const px = sx.getImageData(0, 0, sw, sh).data;
  let sum = 0, n = 0;
  const bins = new Map<number, { w: number; r: number; g: number; b: number }>();
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = (y * sw + x) * 4, r = px[i], g = px[i + 1], b = px[i + 2];
    if (x < sw / 2) { sum += 0.2126 * r + 0.7152 * g + 0.0722 * b; n += 1; }
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (max < 70 || d / max < 0.35) continue;
    const hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const k = Math.floor(hue * 2) % 12, bin = bins.get(k) ?? { w: 0, r: 0, g: 0, b: 0 }, wt = d / 255;
    bin.w += wt; bin.r += r * wt; bin.g += g * wt; bin.b += b * wt;
    bins.set(k, bin);
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  const picks = [...bins.values()].sort((a, b) => b.w - a.w).slice(0, 4).map((c) => `#${hex(c.r / c.w)}${hex(c.g / c.w)}${hex(c.b / c.w)}`);
  setStyle({ oScene: 'image', oInk: sum / n / 255 > 0.6 ? 'dark' : 'light', oPicks: picks, cam: true });
}

export function clearFootage() {
  setFootage(null);
  setStyle({ oScene: 'dark', oPicks: [] });
}

loadFonts();
