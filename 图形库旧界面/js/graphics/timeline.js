import { el, text, scene, headline, prog, ease, show, move, lerp } from '../engine.js';

// 时间线：横线从左往右画，经过哪个节点哪个节点就亮；终点用高亮色弹出。
export default {
  id: 'timeline',
  name: '时间线',
  en: 'Timeline',
  category: '流程时间',
  duration: 5.8,
  notes: '线匀速画 2.4 秒，节点随线到达；最后一个节点晚 0.2 秒弹出，带一圈扩散。',
  props: {
    title: 'From autocomplete to agents', sub: 'Illustrative timeline',
    points: [['2021', 'Autocomplete'], ['2022', 'Chat'], ['2023', 'Tool use'], ['2024', 'Agents'], ['2025', 'Agent teams']],
  },
  zh: {
    title: '从自动补全到代理', sub: '示意时间线',
    points: [['2021', '自动补全'], ['2022', '对话'], ['2023', '工具调用'], ['2024', '代理'], ['2025', '代理团队']],
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, source: p.sub });

    const Y = 610, X0 = 250, X1 = 1490, T0 = 0.5, DUR = 2.4, n = p.points.length;
    const gap = (X1 - X0) / Math.max(1, n - 1);
    c.append(el('line', { x1: X0 - 130, x2: X1 + 130, y1: Y, y2: Y, 'stroke-width': 4, 'stroke-linecap': 'round', style: { stroke: 'var(--ink-4)' } }));
    const line = el('line', { x1: X0 - 130, x2: X0 - 130, y1: Y, y2: Y, 'stroke-width': 5, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } });
    c.append(line);

    const pts = p.points.map(([when, label], i) => {
      const x = X0 + gap * i, last = i === n - 1;
      const ring = el('circle', { cx: x, cy: Y, r: 20, fill: 'none', 'stroke-width': 3, style: { stroke: 'var(--ink)' } });
      // 途中的点是描边圆，终点是实心大圆
      const dot = el('g', {}, el('circle', { r: last ? 24 : 15, 'stroke-width': 4, style: { fill: last ? 'var(--ink)' : 'var(--card-a)', stroke: 'var(--ink)' } }));
      const words = el('g', {});
      text(words, when, { x, y: Y - 64, size: last ? 116 : 68, font: 'display', anchor: 'middle', fill: last ? 'var(--ink)' : 'var(--ink-2)', max: gap - 24 });
      text(words, label, { x, y: Y + 84, size: 34, anchor: 'middle', weight: last ? 500 : 400, fill: last ? 'var(--ink)' : 'var(--ink-2)', max: gap - 24 });
      if (last) c.append(ring);
      c.append(dot, words);
      return { x, ring, dot, words, last, at: T0 + DUR * (x - (X0 - 130)) / (X1 - X0 + 130) + (last ? 0.2 : 0) };
    });

    return (t) => {
      sc.enter(t);
      h.at(t);
      line.setAttribute('x2', lerp(X0 - 130, X1, prog(t, T0, DUR, ease.linear)));
      for (const q of pts) {
        const k = prog(t, q.at, 0.3, ease.outBack);
        show(q.dot, prog(t, q.at, 0.1, ease.linear)); move(q.dot, q.x, Y, k);
        const w = prog(t, q.at + 0.05, 0.3);
        show(q.words, w); move(q.words, 0, (1 - w) * 8);
        if (q.last) {
          const r = prog(t, q.at + 0.1, 0.9);
          q.ring.setAttribute('r', lerp(24, 72, r)); show(q.ring, t < q.at + 0.1 ? 0 : (1 - r) * 0.9);
        }
      }
    };
  },
};
