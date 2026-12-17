import { el, text, scene, headline, box, FLAT, prog, ease, show, move } from '../engine.js';

// 左右对比：左边的旧做法先逐条列出，停一拍后右边的新做法带着高亮边框进场。
export default {
  id: 'versus',
  name: '左右对比',
  en: 'Versus card',
  category: '观点对比',
  duration: 6.0,
  notes: '左栏先讲完；右栏在 2.5 秒进场，随后左栏变暗，把注意力让给右栏。',
  props: {
    title: 'Two ways to use the same model', sub: 'Same task, same hour', vs: 'vs',
    left: { name: 'Chat', rows: ['One prompt at a time', 'You wait for every answer', 'Context resets each time'] },
    right: { name: 'Agent', rows: ['One goal, many steps', 'It keeps working while you review', 'Context carries across the task'] },
  },
  zh: {
    title: '同一个模型的两种用法', sub: '同一个任务，同一个小时', vs: 'vs',
    left: { name: '聊天', rows: ['一次只给一个提示词', '每个回答都要干等', '每次都得重讲背景'] },
    right: { name: '代理', rows: ['一个目标，多个步骤', '你审阅时它继续干活', '背景贯穿整个任务'] },
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, sub: p.sub });

    const Y = 300, PH = 610, GAP = 64, PW = (FLAT.X1 - FLAT.X - GAP) / 2, LX = FLAT.X, RX = FLAT.X + PW + GAP;
    const panel = (x, data, good) => {
      const g = el('g', {});
      // 旧做法只有一圈细线，新做法是一整块浅色面
      g.append(box(x, Y, PW, PH, good ? {} : { fill: 'none', stroke: 'var(--ink-3)', sw: 3 }));
      text(g, data.name, { x: x + 52, y: Y + 118, size: 84, font: 'display', fill: good ? 'var(--ink)' : 'var(--ink-2)', max: PW - 104 });
      g.append(el('line', { x1: x + 52, x2: x + PW - 52, y1: Y + 168, y2: Y + 168, 'stroke-width': good ? 4 : 3, style: { stroke: good ? 'var(--ink)' : 'var(--ink-3)' } }));
      const rows = data.rows.map((row, i) => {
        const ry = Y + 268 + i * 118;
        const r = el('g', {});
        r.append(good
          ? el('path', { d: `M${x + 54} ${ry - 12} l12 12 l22 -25`, fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: 'var(--ink)' } })
          : el('path', { d: `M${x + 56} ${ry - 24} l24 24 M${x + 80} ${ry - 24} l-24 24`, fill: 'none', 'stroke-width': 4, 'stroke-linecap': 'round', style: { stroke: 'var(--ink-3)' } }));
        text(r, row, { x: x + 116, y: ry, size: 36, fill: good ? 'var(--ink)' : 'var(--ink-2)', max: PW - 168 });
        g.append(r);
        return r;
      });
      c.append(g);
      return { g, rows };
    };
    const L = panel(LX, p.left, false), R = panel(RX, p.right, true);
    const vs = el('g', { transform: `translate(${RX - GAP / 2} ${Y + PH / 2})` },
      el('circle', { r: 40, 'stroke-width': 4, style: { fill: 'var(--bg-b)', stroke: 'var(--ink)' } }));
    text(vs, p.vs, { x: 0, y: 10, size: 30, anchor: 'middle', font: 'display' });
    c.append(vs);

    return (t) => {
      sc.enter(t);
      h.at(t);
      const dim = 1 - 0.5 * prog(t, 3.9, 0.5);
      show(L.g, prog(t, 0.3, 0.3) * dim);
      L.rows.forEach((r, i) => { const k = prog(t, 0.7 + i * 0.3, 0.3); show(r, k); move(r, (1 - k) * -12, 0); });
      show(vs, prog(t, 2.1, 0.25));
      const e = prog(t, 2.5, 0.4, ease.outQuint);
      show(R.g, prog(t, 2.5, 0.25)); move(R.g, (1 - e) * 36, 0);
      R.rows.forEach((r, i) => { const k = prog(t, 2.9 + i * 0.3, 0.3); show(r, k); move(r, (1 - k) * 12, 0); });
    };
  },
};
