import { el, text, scene, prog, ease, show, move, lerp, fmtInt } from '../engine.js';

// 倍数对比：一个小方块先出现，大方块从它身上长出来，最后亮出倍数。
// 原片 1:47–1:49「1,000×」。
export default {
  id: 'scale',
  name: '倍数对比',
  en: 'Scale comparison',
  category: '数据对比',
  duration: 5.2,
  notes: '小方块先亮相；大方块边长边计数，倍数等到 2.9 秒才出现。',
  props: {
    big: { label: 'Words', value: 1000, note: 'To read' },
    small: { value: '1', unit: 'picture', note: 'To look at' },
    ratio: '1,000×', caption: 'Words one picture is worth',
  },
  zh: {
    big: { label: '文字', value: 1000, note: '要读完' },
    small: { value: '1', unit: '张图', note: '看一眼就够' },
    ratio: '1,000×', caption: '一张图抵得上的字数',
  },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content;
    const X = 179, B = 848, S0 = 16, S1 = 620, TX = 881;

    const big = el('rect', { x: X, y: B - S0, width: S0, height: S0, rx: 3, 'stroke-width': 4, 'stroke-linejoin': 'round', style: { fill: 'var(--card-a)', stroke: 'var(--ink)' } });
    const inner = el('g', {});
    text(inner, p.big.label, { x: X + 35, y: B - S1 + 66, size: 36, weight: 500, max: S1 - 70 });
    const count = text(inner, '', { x: X + 33, y: B - S1 + 170, size: 104, font: 'display' });
    text(inner, p.big.note, { x: X + 35, y: B - S1 + 218, size: 30, fill: 'var(--ink-2)', max: S1 - 70 });
    const line = el('line', { x1: X + S0, x2: X + S0, y1: B - S0 / 2, y2: B - S0 / 2, 'stroke-width': 4, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } });
    const dot = el('rect', { x: X, y: B - S0, width: S0, height: S0, rx: 1.5, style: { fill: 'var(--ink)' } });
    c.append(big, inner, line, dot);

    const small = text(c, '', { x: TX, y: B - 4 });
    small.append(
      el('tspan', { class: 't-display', 'font-size': 62, style: { fill: 'var(--ink)' }, text: p.small.value }),
      el('tspan', { class: 't-text', 'font-size': 34, dx: 9, style: { fill: 'var(--ink)', fontWeight: 500 }, text: p.small.unit }));
    const smallNote = text(c, p.small.note, { x: TX, y: B + 48, size: 30, fill: 'var(--ink-3)', max: 700 });

    const ratio = el('g', {});
    text(ratio, p.ratio, { x: TX - 8, y: 428, size: 196, font: 'display', max: 800 });
    const caption = text(c, p.caption, { x: TX, y: 520, size: 38, fill: 'var(--ink-2)', max: 780 });
    c.append(ratio);

    return (t) => {
      sc.enter(t);
      show(dot, prog(t, 0.3, 0.2));
      line.setAttribute('x2', lerp(X + S0, TX - 22, prog(t, 0.45, 0.45)));
      const s = prog(t, 0.8, 0.3);
      show(small, s); show(smallNote, s);
      const g = prog(t, 1.3, 1.3, ease.inOutCubic);
      const size = lerp(S0, S1, g);
      big.setAttribute('y', B - size); big.setAttribute('width', size); big.setAttribute('height', size);
      show(big, prog(t, 1.25, 0.1, ease.linear));
      show(inner, prog(t, 2.0, 0.3));
      count.textContent = fmtInt(lerp(1, p.big.value, prog(t, 1.9, 0.7)));
      const r = prog(t, 2.9, 0.35);
      show(ratio, r); move(ratio, 0, (1 - r) * 14);
      show(caption, prog(t, 3.1, 0.3));
    };
  },
};
