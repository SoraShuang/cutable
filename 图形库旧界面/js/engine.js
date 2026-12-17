// 图形引擎：每个图形都是 1920×1080 的 SVG，画面只由时间 t（秒）决定。
// 这样既能实时播放，也能拖时间轴、逐帧截图导出视频。
import { current, footage, grain, overlayTokens } from './style.js';

export const W = 1920;
export const H = 1080;
export const FPS = 30;
const NS = 'http://www.w3.org/2000/svg';

let uid = 0;
export const nextId = (p = 'g') => `${p}${++uid}`;

/** 创建 SVG 元素。attrs 里 style 可以是对象；null/false 的属性会被跳过。 */
export function el(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid) node.append(kid);
  return node;
}

// ---------- 时间与缓动 ----------
export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, p) => a + (b - a) * p;
export const ease = {
  linear: (x) => x,
  outCubic: (x) => 1 - Math.pow(1 - x, 3),
  outQuint: (x) => 1 - Math.pow(1 - x, 5),
  inCubic: (x) => x * x * x,
  inOutCubic: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
  outBack: (x) => 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2),
};
/** 从 start 开始、持续 dur 秒的进度（0→1），带缓动。 */
export const prog = (t, start, dur, fn = ease.outCubic) => fn(clamp01((t - start) / dur));

export const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

/** 可复现的伪随机数（同一个 seed 永远得到同一串数）。 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 小工具 ----------
export const show = (node, opacity) => { node.style.opacity = opacity; };
export const move = (node, x = 0, y = 0, s = 1) => {
  node.setAttribute('transform', `translate(${x} ${y}) scale(${s})`);
};

/**
 * 文本。坐标是基线位置。font: 'display'（标题）| 'text'（说明）。
 * fit: 原片里量得的像素宽，只用于校准对比。
 * max: 允许的最大宽度，换成更宽的字体或中文时会自动缩小字号。
 */
export function text(parent, str, o = {}) {
  const node = el('text', {
    x: o.x ?? 0, y: o.y ?? 0,
    class: `t-${o.font ?? 'text'}`,
    'font-size': o.size ?? 28,
    'text-anchor': o.anchor ?? 'start',
    'letter-spacing': o.ls,
    'data-fit': o.fit,
    'data-max': o.max,
    style: { fill: o.fill ?? 'var(--ink)' },
    text: str,
  });
  // 字重要写进 style：属性形式会被样式表里的规则盖掉
  if (o.weight) node.style.fontWeight = o.weight;
  parent.append(node);
  return node;
}

/** 同一行里换字体/字号的片段，自动接在前一段后面。 */
export function tspan(str, o = {}) {
  const node = el('tspan', {
    class: `t-${o.font ?? 'text'}`, 'font-size': o.size, dx: o.dx, dy: o.dy,
    style: { fill: o.fill ?? 'var(--ink)' }, text: str,
  });
  if (o.weight) node.style.fontWeight = o.weight;
  return node;
}

/** 把超出 data-max 的文字缩到刚好放下。图形建好、字体就绪后调用一次。 */
export function fitAll(svg) {
  for (const node of svg.querySelectorAll('text[data-max]')) {
    const max = Number(node.dataset.max), w = node.getComputedTextLength();
    if (w > max) node.setAttribute('font-size', (Number(node.getAttribute('font-size')) * max / w).toFixed(2));
  }
}

/**
 * 场景骨架：背景 + 内容层（带入场甩切）+ 颗粒 + 人脸窗位。
 * 返回 { content, defs, ids, enter(t) }，图形往 content 里画，每帧先调 enter(t)。
 */
export function scene(svg) {
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const ids = { bg: nextId('bg'), card: nextId('card'), shadow: nextId('sh'), whip: nextId('whip'), glow: nextId('glow'), lit: nextId('lit'), floor: nextId('floor') };
  const stop = (offset, color, opacity) => el('stop', { offset, style: { stopColor: color, stopOpacity: opacity } });

  const blur = el('feGaussianBlur', { stdDeviation: '0 0' });
  const defs = el('defs', {},
    el('radialGradient', { id: ids.bg, gradientUnits: 'userSpaceOnUse', cx: 960, cy: 150, r: 1300 },
      stop(0, 'var(--bg-a)'), stop(0.3, 'var(--bg-b)'), stop(0.75, 'var(--bg-c)'), stop(1, 'var(--bg-d)')),
    el('linearGradient', { id: ids.floor, x1: 0, y1: 0, x2: 0, y2: 1 },
      stop(0, 'var(--bg-d)'), stop(0.62, 'var(--bg-c)'), stop(1, 'var(--bg-a)')),
    el('radialGradient', { id: ids.glow },
      stop(0, 'var(--glow)', 0.3), stop(0.5, 'var(--glow)', 0.09), stop(1, 'var(--glow)', 0)),
    el('linearGradient', { id: ids.card, x1: 0, y1: 0, x2: 1, y2: 1 },
      stop(0, 'var(--card-a)'), stop(1, 'var(--card-b)')),
    el('linearGradient', { id: ids.lit, x1: 0, y1: 0, x2: 0, y2: 1 },
      stop(0, 'var(--hi)', 0.55), stop(0.12, 'var(--hi)', 0.1), stop(1, 'var(--hi)', 0.03)),
    el('filter', { id: ids.shadow, x: '-10%', y: '-10%', width: '120%', height: '130%' },
      el('feDropShadow', { dx: 0, dy: 18, stdDeviation: 22, 'flood-color': '#000', style: { floodOpacity: 'var(--shadow)' } })),
    el('filter', { id: ids.whip, x: '-30%', y: '-5%', width: '160%', height: '110%' }, blur),
  );

  const back = el('g', {});
  const kind = current.bg;
  if (kind === 'flat') back.append(el('rect', { width: W, height: H, style: { fill: 'var(--bg-b)' } }));
  else if (kind === 'floor') {
    back.append(
      el('rect', { width: W, height: H, fill: `url(#${ids.floor})` }),
      el('ellipse', { cx: 960, cy: 1130, rx: 1250, ry: 430, fill: `url(#${ids.glow})` }));
  } else {
    back.append(el('rect', { width: W, height: H, fill: `url(#${ids.bg})` }));
    if (kind === 'glow') back.append(el('ellipse', { cx: 960, cy: -60, rx: 1150, ry: 560, fill: `url(#${ids.glow})` }));
  }

  const content = el('g', {});
  const overlay = el('g', {});
  if (current.grain) {
    overlay.append(el('image', { href: grain(), width: W, height: H, preserveAspectRatio: 'none', opacity: 0.075, style: { mixBlendMode: 'overlay' } }),
      el('image', { href: grain(), width: W, height: H, preserveAspectRatio: 'none', opacity: 0.035 }));
  }
  const cam = el('g', { class: 'facecam' },
    el('rect', { x: 1721, y: 387, width: 183, height: 304, rx: 14, class: 'facecam-box' }),
    el('circle', { cx: 1812.5, cy: 505, r: 34, class: 'facecam-ink' }),
    el('path', { d: 'M1748 691 v-40 a64 64 0 0 1 129 0 v40 z', class: 'facecam-ink' }),
  );
  svg.append(defs, back, content, overlay, cam);

  /** 入场甩切：从右侧带横向运动模糊滑入，约 0.25 秒。 */
  function enter(t, dur = 0.25) {
    const p = prog(t, 0, dur, ease.outQuint);
    if (p >= 1) {
      content.removeAttribute('filter');
      content.removeAttribute('transform');
      content.style.opacity = 1;
      return;
    }
    blur.setAttribute('stdDeviation', `${(1 - p) * 70} 0`);
    content.setAttribute('filter', `url(#${ids.whip})`);
    content.setAttribute('transform', `translate(${(1 - p) * 520} 0)`);
    content.style.opacity = clamp01(p * 2.5);
  }

  return { content, defs, ids, enter };
}

/**
 * 叠加场景：图形叠在口播实拍画面上，背景透明，没有卡片也没有入场甩切。
 * 预览时画一个居中的人物占位，跟「人脸窗位」开关一起隐藏；关掉后就是导出用的透明底。
 * 返回 { behind, content, defs, ids, dim(k) }：
 * behind 在人物后面（轨道环的后半圈），content 在人物前面；dim 把实拍压暗，k 一般到 0.3。
 */
export function overlay(svg) {
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const ids = { bg: nextId('bg'), halo: nextId('halo') };
  const light = current.oInk !== 'dark', veil = light ? '#000' : '#fff';
  const stop = (offset, color) => el('stop', { offset, 'stop-color': color });
  // 占位用的中性场景：深色或亮色，跟配色方案无关
  const tones = current.oScene === 'light' ? ['#f1eee9', '#dcd8d1', '#bdb8b0', '#a9a49c'] : ['#3b3d42', '#26282c', '#131416', '#5b5e66'];
  const defs = el('defs', {},
    el('radialGradient', { id: ids.bg, gradientUnits: 'userSpaceOnUse', cx: 960, cy: 300, r: 1300 },
      stop(0, tones[0]), stop(0.4, tones[1]), stop(1, tones[2])),
    // 文字压在实拍上要有一圈反色的晕才读得清
    el('filter', { id: ids.halo, x: '-20%', y: '-40%', width: '140%', height: '180%' },
      el('feDropShadow', { dx: 0, dy: 4, stdDeviation: 14, 'flood-color': veil, 'flood-opacity': 0.5 })),
  );
  const person = () => [
    el('ellipse', { cx: 960, cy: 430, rx: 150, ry: 185 }),
    el('rect', { x: 892, y: 560, width: 136, height: 200 }),
    el('path', { d: 'M560 1080C560 880 700 760 860 730H1060C1220 760 1360 880 1360 1080Z' }),
  ];
  // 有自己的实拍画面就铺它（人已经在画面里了，不再画人物占位）
  const real = current.oScene === 'image' && footage.url;
  const footageG = el('g', { class: 'facecam' }, real
    ? el('image', { href: footage.url, width: W, height: H, preserveAspectRatio: 'xMidYMid slice' })
    : el('rect', { width: W, height: H, fill: `url(#${ids.bg})` }));
  const shade = el('rect', { width: W, height: H, fill: veil, opacity: 0 });
  const behind = el('g', {});
  const bodyShade = el('g', { fill: veil, opacity: 0 }, ...person());
  const body = el('g', { class: 'facecam' });
  if (!real) body.append(el('g', { fill: tones[3] }, ...person()), bodyShade);
  const content = el('g', {});
  // 颜色只在这一层里生效：亮字/暗字 + 一个强调色
  const root = el('g', {}, defs, footageG, shade, behind, body, content);
  for (const [k, v] of Object.entries(overlayTokens())) root.style.setProperty(k, v);
  svg.append(root);
  return {
    behind, content, defs, ids,
    dim(k) { shade.setAttribute('opacity', k); bodyShade.setAttribute('opacity', k); },
  };
}

/** 卡片。样式跟随当前风格：悬浮 / 平面 / 描边 / 强调线 / 亮边 / 无卡片。 */
export function card(sc, x, y, w, h, rx = 12) {
  const g = el('g', {});
  const kind = current.card;
  const edge = (stroke, sw = 1) => el('rect', { x: x + sw / 2, y: y + sw / 2, width: w - sw, height: h - sw, rx, fill: 'none', 'stroke-width': sw, style: { stroke } });
  if (kind === 'none') { /* 不画 */ }
  else if (kind === 'outline') g.append(edge('var(--ink-4)', 2));
  else if (kind === 'flat') g.append(el('rect', { x, y, width: w, height: h, rx, style: { fill: 'var(--card-a)' } }));
  else {
    g.append(el('rect', { x, y, width: w, height: h, rx, fill: `url(#${sc.ids.card})`, filter: `url(#${sc.ids.shadow})` }));
    if (kind === 'lit') g.append(edge(`url(#${sc.ids.lit})`, 2));
    else g.append(edge('var(--card-line)'));
    if (kind === 'accent') g.append(el('rect', { x: x + 26, y: y + 44, width: 6, height: 96, rx: 3, style: { fill: 'var(--accent)' } }));
  }
  sc.content.append(g);
  return g;
}

/** 卡片/场景左上角的标题 + 副标题。max 是标题允许的最大宽度。 */
export function heading(parent, o) {
  const title = text(parent, o.title, { x: o.x, y: o.y, size: o.size, font: 'display', fit: o.fit, max: o.max });
  const sub = o.sub
    ? text(parent, o.sub, { x: o.subX ?? o.x, y: o.subY, size: o.subSize, fill: 'var(--ink-3)', fit: o.subFit, max: o.max })
    : null;
  return { title, sub };
}

// ---------- 平铺版式（无卡片）：标题顶左上，内容铺满画面，右边留人脸窗位 ----------
/** 内容区：x 从 X 到 X1（1721 起是人脸窗位），y 从 TOP 到 BOTTOM。 */
export const FLAT = { X: 120, X1: 1620, TOP: 300, BOTTOM: 900 };

/**
 * 平铺版式的标题：左上衬线大标题，可选副标题，可选底部来源小字。
 * 返回 { title, sub, source, at(t) }，每帧调 at(t) 做入场。
 */
export function headline(parent, p) {
  const top = el('g', {});
  const title = text(top, p.title, { x: FLAT.X, y: 178, size: 66, font: 'display', max: 1500 });
  const sub = p.sub != null ? text(top, p.sub, { x: FLAT.X, y: 240, size: 38, fill: 'var(--ink-2)', max: 1500 }) : null;
  const source = p.source ? text(parent, p.source, { x: FLAT.X, y: 1012, size: 23, fill: 'var(--ink-2)', max: 1400 }) : null;
  parent.append(top);
  return {
    title, sub, source,
    at(t) {
      show(top, prog(t, 0.25, 0.35)); move(top, 0, (1 - prog(t, 0.25, 0.45)) * 14);
      if (source) show(source, prog(t, 0.5, 0.4));
    },
  };
}

/** 描边方块：浅色面加墨色描边，平铺版式里所有「块」都用它。o.solid 为实心墨色（重点）。 */
export function box(x, y, w, h, o = {}) {
  return el('rect', {
    x, y, width: w, height: h, rx: o.rx ?? 3, 'stroke-width': o.sw ?? 4, 'stroke-linejoin': 'round',
    style: { fill: o.fill ?? (o.solid ? 'var(--ink)' : 'var(--card-a)'), stroke: o.stroke ?? 'var(--ink)' },
  });
}
