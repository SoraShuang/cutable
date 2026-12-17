// 动效基础件：口播强调类图形共用的 9 种小动作。
// 和引擎一样，全部只由时间 t 决定，所以能拖时间轴、逐帧导出。
// 数值来自参考视频 VwKJVavqmqA 开头的逐帧测量（见各函数注释）。
import { el, text, clamp01, lerp, ease, prog, nextId } from './engine.js';

const stop = (offset, color, opacity) => el('stop', { offset, style: { stopColor: color, stopOpacity: opacity } });
const Seg = typeof Intl !== 'undefined' ? Intl.Segmenter : null;

// ---------- 1 / 2 逐字、逐词出现 ----------

/** 把一句话切成出现单位。unit: 'char'（逐字）| 'word'（逐词；中文交给分词器）。 */
export function splitUnits(str, unit = 'char') {
  if (unit === 'char') return Seg ? [...new Seg(undefined, { granularity: 'grapheme' }).segment(str)].map((s) => s.segment) : [...str];
  if (/\s/.test(str.trim()) || !Seg) return str.match(/\s*\S+\s*/g) ?? [];
  // 没有空格的文字：标点并到前一个词上，不单独占一拍
  const out = [];
  for (const s of new Seg('zh', { granularity: 'word' }).segment(str)) {
    if (s.isWordLike || !out.length) out.push(s.segment);
    else out[out.length - 1] += s.segment;
  }
  return out;
}

/**
 * 逐个出现的文字。参数同 engine 的 text()，另加 unit（'char' | 'word'）和 ghost（预显颜色）。
 * 每个单位先以灰色预显，再变成实色——参考片里打字机标题和逐词字幕都是这个做法。
 * 返回 { node, n, set(count), at(t, start, step), atTimes(t, times) }。
 */
export function reveal(parent, str, o = {}) {
  const node = text(parent, '', o);
  node.style.whiteSpace = 'pre';
  const fill = o.fill ?? 'var(--ink)', ghost = o.ghost ?? 'var(--ink-3)';
  let n = 0;
  const units = splitUnits(str, o.unit).map((s) => {
    const span = el('tspan', { text: s });
    node.append(span);
    return { span, i: s.trim() ? n++ : -1, state: -1 };
  });
  const paint = (u, state) => {
    if (u.state === state) return;
    u.state = state;
    u.span.style.fill = state === 1 ? ghost : fill;
    u.span.style.fillOpacity = state === 2 ? 1 : state === 1 ? 0.55 : 0;
  };
  /** count：进行到第几个单位（可以是小数）。单位 i 在 count>i 时预显，count≥i+lead 时变实。 */
  function set(count, lead = 0.5) {
    for (const u of units) paint(u, u.i < 0 || count >= u.i + lead ? 2 : count > u.i ? 1 : 0);
  }
  return {
    node, n, set,
    /** 匀速：从 start 起每 step 秒一个单位。打字机约 0.035，逐词字幕约 0.25。 */
    at: (t, start, step, lead) => set((t - start) / step, lead),
    /** 对口播：times[i] 是第 i 个单位变实的时刻，提前 lead 秒预显。 */
    atTimes(t, times, lead = 0.08) {
      for (const u of units) paint(u, u.i < 0 || t >= times[u.i] ? 2 : t > times[u.i] - lead ? 1 : 0);
    },
  };
}

// ---------- 3 弹入 ----------

/**
 * 图标弹入：从很小、歪着约 15° 放大，过冲到 1.15 倍再回落，全程约 0.24 秒。
 * 返回 { s, rot, o, flash }，交给 place() 和图标块的 flash()。
 */
export function pop(t, start, dur = 0.24) {
  const k = (t - start) / dur;
  if (k <= 0) return { s: 0.25, rot: -15, o: 0, flash: 0 };
  const peak = 0.55;
  const s = k < peak
    ? lerp(0.25, 1.15, ease.outCubic(k / peak))
    : lerp(1.15, 1, ease.inOutCubic(clamp01((k - peak) / (1 - peak))));
  return {
    s,
    rot: -15 * (1 - ease.outCubic(clamp01(k / 0.7))),
    o: clamp01(k / 0.2),
    flash: k < peak ? k / peak : clamp01(1 - (k - peak) / 1.4),
  };
}

/** 把一个以原点为中心画的节点放到 (x, y)，可带缩放、旋转和单轴压缩（翻牌用）。 */
export function place(node, x, y, { s = 1, rot = 0, sx = 1, sy = 1 } = {}) {
  node.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${rot.toFixed(2)}) scale(${(s * sx).toFixed(4)} ${(s * sy).toFixed(4)})`);
}

// ---------- 4 图标块：占位 → 点亮 ----------

const dot = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
/** 通用图标，画在 ±38 的方框里。每段是 [路径, 'f' 填充 | 's' 描边]。 */
export const glyphs = {
  spark: [['M0 -38C4 -12 12 -4 38 0C12 4 4 12 0 38C-4 12 -12 4 -38 0C-12 -4 -4 -12 0 -38Z', 'f']],
  code: [['M-14 -22L-36 0L-14 22M14 -22L36 0L14 22M7 -30L-7 30', 's']],
  question: [['M-17 -14C-17 -40 17 -40 17 -16C17 0 0 -2 0 14', 's'], [dot(0, 31, 5.5), 'f']],
  person: [[dot(0, -18, 15), 'f'], ['M-30 36C-30 8 30 8 30 36Z', 'f']],
  chat: [['M-30 -28H30a8 8 0 0 1 8 8V8a8 8 0 0 1 -8 8H-2L-20 34V16H-30a8 8 0 0 1 -8 -8V-20a8 8 0 0 1 8 -8Z', 'f']],
  chart: [['M-27 30V6M-9 30V-12M9 30V-2M27 30V-30', 's']],
  play: [['M-16 -28L28 0L-16 28Z', 'f']],
  mail: [['M-34 -22H34V22H-34ZM-34 -20L0 6L34 -20', 's']],
  music: [['M-14 24V-22L22 -30V16', 's'], [dot(-23, 24, 9), 'f'], [dot(13, 16, 9), 'f']],
  search: [['M-26 -6a20 20 0 1 0 40 0a20 20 0 1 0 -40 0ZM9 9L30 30', 's']],
  folder: [['M-34 -24H-8L2 -12H34V26H-34Z', 's']],
  bot: [['M-26 -12H26V26H-26ZM0 -12V-28', 's'], [dot(-11, 7, 5), 'f'], [dot(11, 7, 5), 'f'], [dot(0, -32, 5), 'f']],
  check: [['M-28 2L-8 22L30 -20', 's']],
};

function glyph(name, size, color) {
  const g = el('g', { transform: `scale(${(size / 100) * 0.8})` });
  for (const [d, mode] of glyphs[name] ?? glyphs.spark) {
    g.append(mode === 'f'
      ? el('path', { d, style: { fill: color } })
      : el('path', { d, fill: 'none', 'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: color } }));
  }
  return g;
}

const tones = {
  accent: ['var(--accent)', 'var(--accent-ink)'], // 主色底
  light: ['var(--ink)', 'var(--bg-c)'],           // 亮底
  dark: ['var(--card-a)', 'var(--accent)'],       // 暗底、主色图标
};

/**
 * 圆角方形图标块，以原点为中心画，用 place() 摆放。
 * o: { glyph, size, tone, ring }。默认是暗色描边的「占位」状态，lit(1) 点亮。
 * 返回 { g, size, lit(k), flash(v) }。
 */
export function tile(sc, o = {}) {
  const size = o.size ?? 120, h = size / 2, rx = size * 0.24;
  if (!sc.ids.tileGlow) {
    sc.ids.tileGlow = nextId('tglow');
    sc.defs.append(el('radialGradient', { id: sc.ids.tileGlow },
      stop(0, 'var(--glow)', 0.8), stop(0.35, 'var(--glow)', 0.28), stop(1, 'var(--glow)', 0)));
  }
  const [face, ink] = tones[o.tone ?? 'accent'];
  const box = (attrs) => el('rect', { x: -h, y: -h, width: size, height: size, rx, ...attrs });
  const glow = el('circle', { r: size * 1.3, fill: `url(#${sc.ids.tileGlow})`, opacity: 0 });
  const off = el('g', {},
    box({ x: -h + 1.5, y: -h + 1.5, width: size - 3, height: size - 3, 'stroke-width': 3, style: { fill: 'var(--card-b)', stroke: 'var(--ink-4)' } }),
    glyph(o.glyph, size, 'var(--ink-4)'));
  const on = el('g', { opacity: 0 }, box({ style: { fill: face } }), glyph(o.glyph, size, ink));
  // ring：点亮后再描一圈主色边（暗底图标、头像卡用）
  if (o.ring) on.append(box({ x: -h + 2, y: -h + 2, width: size - 4, height: size - 4, fill: 'none', 'stroke-width': 4, style: { stroke: 'var(--accent)' } }));
  const g = el('g', {}, glow, off, on);
  return {
    g, size,
    /** 0 = 占位，1 = 点亮。参考片里占位先出现约 0.5 秒，再用 0.1–0.25 秒亮起。 */
    lit(k) { off.style.opacity = 1 - k; on.style.opacity = k; },
    /** 光晕爆闪的强度 0–1，接 pop().flash 或自己给的脉冲。 */
    flash(v) { glow.setAttribute('opacity', clamp01(v).toFixed(3)); },
  };
}

// ---------- 5 画线 ----------

/** 两点之间向上拱起的弧线路径。 */
export const arcPath = (x1, y1, x2, y2, lift) => `M${x1} ${y1}Q${(x1 + x2) / 2} ${(y1 + y2) / 2 - lift * 2} ${x2} ${y2}`;

/**
 * 可以「画出来」的线。set(a, b) 只显示路径上 a→b 这一段（0–1），b 端带一个亮点。
 * 画出：set(0, k)；从尾部收走：set(k, 1)。返回 { path, head, set, ends, at }。
 */
export function line(parent, d, o = {}) {
  const w = o.width ?? 4;
  const path = el('path', { d, fill: 'none', pathLength: 1, 'stroke-width': w, 'stroke-linecap': 'round', style: { stroke: o.stroke ?? 'var(--accent)' } });
  const head = el('circle', { r: w * 1.5, opacity: 0, style: { fill: 'var(--ink)' } });
  parent.append(path, head);
  let total = 0;
  const at = (k) => { total ||= path.getTotalLength(); return path.getPointAtLength(clamp01(k) * total); };
  const dash = (pattern, offset, visible) => {
    path.style.opacity = visible ? 1 : 0;
    path.setAttribute('stroke-dasharray', pattern);
    path.setAttribute('stroke-dashoffset', offset);
  };
  return {
    path, head, at,
    set(a, b, showHead = b > a && b < 1) {
      const len = Math.max(0, b - a);
      dash(`${len.toFixed(4)} 2`, (-a).toFixed(4), len > 0.0005);
      head.setAttribute('opacity', showHead ? 1 : 0);
      if (showHead) { const p = at(b); head.setAttribute('cx', p.x); head.setAttribute('cy', p.y); }
    },
    /** 从两端同时向中间画（k: 0→1）。 */
    ends(k) {
      const half = clamp01(k) / 2;
      dash(`${half.toFixed(4)} ${(1 - 2 * half).toFixed(4)} ${half.toFixed(4)} 2`, 0, half > 0.0005);
      head.setAttribute('opacity', 0);
    },
  };
}

// ---------- 6 共享元素变形 ----------

/**
 * 让一个以原点为基准画的节点从槽位 a 飞到槽位 b（各是 { x, y, s }），k: 0→1。
 * 上一个图形里的元素留下来变成下一个图形的一部分。lift 是途中向上拱起的高度。
 */
export function fly(node, a, b, k, lift = 0) {
  const x = lerp(a.x, b.x, k), y = lerp(a.y, b.y, k) - Math.sin(Math.PI * k) * lift;
  node.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${lerp(a.s, b.s, k).toFixed(4)})`);
}

// ---------- 7 翻牌 ----------

/**
 * 绕竖轴翻面（SVG 没有真 3D，用横向压缩模拟）。k: 0→1，参考片里全程约 0.25 秒。
 * 返回 { back, sx, sy }：back 为 true 时该显示背面，sx/sy 交给 place()。
 */
export function flip(k) {
  const a = Math.PI * clamp01(k);
  return { back: k >= 0.5, sx: Math.max(0.03, Math.abs(Math.cos(a))), sy: 1 + 0.06 * Math.sin(a) };
}

// ---------- 8 退场 ----------

/** 建一个可调的模糊滤镜，返回 fx(node, 模糊量)。模糊量为 0 时自动摘掉滤镜。 */
export function blurFx(sc) {
  const id = nextId('blur');
  const node = el('feGaussianBlur', { stdDeviation: 0 });
  sc.defs.append(el('filter', { id, x: '-50%', y: '-50%', width: '200%', height: '200%' }, node));
  return (target, std) => {
    if (std < 0.05) { target.removeAttribute('filter'); return; }
    node.setAttribute('stdDeviation', std.toFixed(2));
    target.setAttribute('filter', `url(#${id})`);
  };
}

/** 模糊淡出：约 0.15 秒内变糊并消失。返回剩余可见度（0–1），由调用方乘进透明度。 */
export function blurOut(fx, target, t, start, dur = 0.15, amount = 14) {
  const k = prog(t, start, dur, ease.inCubic);
  fx(target, k * amount);
  return 1 - k;
}

/** 成排图标错开着向左下掉出画面。i 是第几个，返回 { dx, dy, rot, o }。 */
export function drop(t, start, i = 0, gap = 0.05, dur = 0.35) {
  const k = prog(t, start + i * gap, dur, ease.inCubic);
  return { dx: -50 * k, dy: 300 * k, rot: -20 * k, o: 1 - clamp01((k - 0.55) / 0.45) };
}

// ---------- 9 液态色块转场 ----------

/**
 * 两团柔边色块从对角扫入、盖满画面、再从另一对角扫出。全程约 0.55 秒。
 * set(k)：k 0→1，k=0.5 时完全盖住——在这一刻切换下面的内容。
 * 颜色默认取 --wipe-a / --wipe-b；章节切换可以传另一组 colors。
 */
export function blobWipe(sc, o = {}) {
  const colors = o.colors ?? ['var(--wipe-a)', 'var(--wipe-b)'];
  // 每团色块：[颜色序号, 半径, 起点, 盖满时的位置, 终点]。
  // 盖满时左半是第一种颜色、右半是第二种，第三团小的在交界处鼓出一块，边界才不死板。
  const plan = [
    [0, 1300, [-1300, -900], [300, 540], [-900, 2200]],
    [1, 1300, [3300, 2000], [1880, 460], [3000, -1100]],
    [0, 700, [-900, 2000], [1000, 900], [2100, 2200]],
  ];
  const g = el('g', { style: { pointerEvents: 'none', display: 'none' } });
  const blobs = plan.map(([ci, r, ...route]) => {
    const id = nextId('blob');
    const color = colors[ci % colors.length];
    sc.defs.append(el('radialGradient', { id }, stop(0, color, 1), stop(0.86, color, 1), stop(1, color, 0)));
    const node = el('circle', { r, fill: `url(#${id})` });
    g.append(node);
    return { node, route };
  });
  return {
    g,
    set(k) {
      const on = k > 0 && k < 1;
      g.style.display = on ? '' : 'none';
      if (!on) return;
      for (const { node, route: [from, mid, to] } of blobs) {
        // 两段都用 S 形缓动：从角上慢慢探进来、冲过去、在盖满处顿一下，再冲出去
        const [a, b, p] = k < 0.5 ? [from, mid, ease.inOutCubic(k * 2)] : [mid, to, ease.inOutCubic(k * 2 - 1)];
        node.setAttribute('cx', lerp(a[0], b[0], p).toFixed(1));
        node.setAttribute('cy', lerp(a[1], b[1], p).toFixed(1));
      }
    },
  };
}
