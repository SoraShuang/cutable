import { el, text, scene, headline, box, FLAT, prog, ease, show, move, lerp } from '../engine.js';

// 流程管线：方框和箭头从左到右依次接上，关键的那一环点亮，最后一个光点沿管线走一遍。
export default {
  id: 'pipeline',
  name: '流程管线',
  en: 'Flow pipeline',
  category: '结构关系',
  duration: 6.0,
  notes: '每 0.6 秒接上一环；关键环节在 3.0 秒点亮，光点 3.6 秒出发走完全程。',
  props: {
    title: 'What happens to one request', sub: 'Left to right', hi: 2,
    nodes: [['Prompt', 'What you typed'], ['Context', 'Files, history, tools'], ['Model', 'Picks the next step'], ['Result', 'Text, code or an action']],
  },
  zh: {
    title: '一次请求会经历什么', sub: '从左到右', hi: 2,
    nodes: [['提示词', '你输入的内容'], ['上下文', '文件、历史、工具'], ['模型', '决定下一步做什么'], ['结果', '文字、代码或动作']],
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, sub: p.sub });

    const n = p.nodes.length, CY = 600, BH = 240, X0 = FLAT.X, X1 = FLAT.X1;
    const GAPW = 96, BW = (X1 - X0 - GAPW * (n - 1)) / n;
    const xs = p.nodes.map((_, i) => X0 + BW / 2 + i * (BW + GAPW));
    const pulse = el('circle', { cy: CY, r: 13, style: { fill: 'var(--ink)' } });
    c.append(pulse);

    const arrows = xs.slice(0, -1).map((x) => {
      const a = x + BW / 2 + 16, b = x + BW / 2 + GAPW - 16;
      const line = el('line', { x1: a, x2: a, y1: CY, y2: CY, 'stroke-width': 4, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } });
      const head = el('path', { d: `M${b - 16} ${CY - 14} L${b} ${CY} L${b - 16} ${CY + 14}`, fill: 'none', 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: 'var(--ink)' } });
      c.append(line, head);
      return { line, head, a, b };
    });

    const boxes = p.nodes.map(([name, desc], i) => {
      const g = el('g', {});
      const face = (solid, ink, ink2) => {
        const f = el('g', {}, box(-BW / 2, -BH / 2, BW, BH, { solid }));
        text(f, name, { x: 0, y: -6, size: 58, anchor: 'middle', font: 'display', fill: ink, max: BW - 44 });
        text(f, desc, { x: 0, y: 54, size: 30, anchor: 'middle', fill: ink2, max: BW - 36 });
        return f;
      };
      g.append(face(false, 'var(--ink)', 'var(--ink-2)'));
      // 重点节点：整块翻成墨色
      const lit = i === p.hi ? face(true, 'var(--card-a)', 'var(--card-a)') : null;
      if (lit) g.append(lit);
      c.append(g);
      return { g, lit, x: xs[i], at: 0.4 + i * 0.6 };
    });

    return (t) => {
      sc.enter(t);
      h.at(t);
      boxes.forEach((b) => {
        const k = prog(t, b.at, 0.35, ease.outQuint);
        show(b.g, prog(t, b.at, 0.2)); move(b.g, b.x - (1 - k) * 24, CY);
        if (b.lit) show(b.lit, prog(t, 3.0, 0.3));
      });
      arrows.forEach((a, i) => {
        const k = prog(t, 0.75 + i * 0.6, 0.3);
        a.line.setAttribute('x2', lerp(a.a, a.b, k)); show(a.head, prog(t, 0.95 + i * 0.6, 0.15));
      });
      const q = prog(t, 3.6, 1.3, ease.inOutCubic);
      pulse.setAttribute('cx', lerp(xs[0], xs[n - 1], q));
      show(pulse, q > 0 && q < 1 ? 1 : 0);
    };
  },
};
