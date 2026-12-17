import { el, text, scene, card, heading, prog, ease, show, move, lerp } from '../engine.js';

// 评分矩阵：逐行出现的两列圆点（满/半/空），最后用白框圈出重点列、另一列压暗。
// 原片 2:10–2:16「Every benchmark, reviewed」。
export default {
  id: 'matrix',
  name: '评分矩阵',
  en: 'Scoring matrix',
  category: '数据对比',
  duration: 6.0,
  ref: { src: 'ref/matrix.jpg', t: 5.6 },
  notes: '逐行错开约 0.3 秒；高亮框在 4.6 秒才出现，对应口播里的转折。',
  props: {
    title: 'Every benchmark, reviewed', sub: 'Illustration · no real names',
    cols: ['How models scored', 'Worth paying attention to'],
    rows: [['Benchmark A', 1, 1], ['Benchmark B', 1, 0.5], ['Benchmark C', 1, 0], ['Benchmark D', 1, 1], ['Benchmark E', 1, 0]],
    legend: ['Yes', 'In part', 'No'],
  },
  zh: {
    title: '所有基准测试，逐个复盘', sub: '示意 · 非真实名称',
    cols: ['模型得分', '值得关注'],
    rows: [['基准测试 A', 1, 1], ['基准测试 B', 1, 0.5], ['基准测试 C', 1, 0], ['基准测试 D', 1, 1], ['基准测试 E', 1, 0]],
    legend: ['是', '部分', '否'],
  },

  build(svg, p = this.props) {
    const sc = scene(svg);
    card(sc, 296, 174, 1190, 733);
    const c = sc.content;
    const LX = 370, C1 = 892.5, C2 = 1256, Y0 = 482, DY = 72.5, R = 18;

    heading(c, { title: p.title, x: LX - 2.1, y: 256.5, size: 56.3, fit: 531, max: 1040, sub: p.sub, subY: 295.9, subSize: 24.9, subFit: 291 });

    const h1 = text(c, p.cols[0], { x: C1, y: 389.4, size: 26.8, anchor: 'middle', weight: 500, fill: 'var(--ink-2)', fit: 241, max: 330 });
    const h2 = text(c, p.cols[1], { x: C2 - 0.6, y: 389.7, size: 26.8, anchor: 'middle', weight: 500, fill: 'var(--ink-2)', fit: 319, max: 322 });

    /** v: 1 实心 / 0.5 半满 / 0 空心 */
    const dot = (cx, cy, v, r = R, color = 'var(--dot)') => {
      const g = el('g', {});
      if (v === 1) g.append(el('circle', { r, style: { fill: color } }));
      else {
        g.append(el('circle', { r: r - 1.25, fill: 'none', 'stroke-width': 2.5, style: { stroke: v ? color : 'var(--ink-3)' } }));
        if (v) g.append(el('path', { d: `M0 ${-r} A${r} ${r} 0 0 0 0 ${r} Z`, style: { fill: color } }));
      }
      move(g, cx, cy);
      return g;
    };

    c.append(el('line', { x1: LX, x2: 1427, y1: 446, y2: 446, 'stroke-width': 1.5, style: { stroke: 'var(--line)' } }));
    const rows = p.rows.map(([name, a, b], i) => {
      const cy = Y0 + i * DY;
      const g = el('g', {});
      const label = text(g, name, { x: LX - 3.2, y: cy + 10.1, size: 25.85, fill: 'var(--ink-2)', fit: i === 0 ? 161 : null, max: 420 });
      const rule = i < p.rows.length - 1
        ? el('line', { x1: LX, x2: 1427, y1: cy + 36.5, y2: cy + 36.5, 'stroke-width': 1.5, style: { stroke: 'var(--line)' } })
        : null;
      const d1 = dot(C1, cy, a), d2 = dot(C2, cy, b, R, 'var(--dot-hi)');
      g.append(rule, d1, d2);
      c.append(g);
      return { cy, label, rule, d1, d2 };
    });

    // 图例：圆点 + 文字依次排开，间距跟着文字实际宽度走
    const legend = el('g', {});
    c.append(legend);
    let lx = 380.5;
    [1, 0.5, 0].forEach((v, i) => {
      legend.append(dot(lx, 854, v, 12.5));
      const label = text(legend, p.legend[i], { x: lx + 22.3, y: 863, size: 23.2, fill: 'var(--ink-3)' });
      lx += 22.3 + label.getComputedTextLength() + [59.6, 85.7, 0][i];
    });
    const box = el('rect', { x: 1083.5, y: 334, width: 344.5, height: 480, rx: 9, fill: 'none', 'stroke-width': 2.5, style: { stroke: 'var(--accent)' } });
    c.append(box);

    return (t) => {
      sc.enter(t);
      const hi = prog(t, 4.6, 0.3);
      rows.forEach((r, i) => {
        const s = 0.08 + i * 0.3;
        show(r.label, prog(t, s, 0.22));
        if (r.rule) show(r.rule, prog(t, s, 0.22));
        move(r.d1, C1, r.cy, prog(t, s + 0.05, 0.22, ease.outBack));
        move(r.d2, C2, r.cy, prog(t, s + 0.14, 0.22, ease.outBack));
        show(r.d1, prog(t, s + 0.05, 0.1, ease.linear) * lerp(1, 0.36, hi));
        show(r.d2, prog(t, s + 0.14, 0.1, ease.linear));
      });
      show(legend, prog(t, 1.7, 0.3));
      show(box, hi);
      show(h1, lerp(1, 0.6, hi));
      h2.style.fill = hi > 0.5 ? 'var(--hi)' : 'var(--ink-2)';
      h2.style.fontWeight = hi > 0.5 ? 600 : 500;
    };
  },
};
