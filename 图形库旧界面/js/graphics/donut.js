import { el, text, scene, headline, box, prog, ease, show, move } from '../engine.js';

// 环形占比：灰色底环先画出来，高亮弧扫过去的同时中间的百分比计数。
export default {
  id: 'donut',
  name: '环形占比',
  en: 'Donut share',
  category: '数据对比',
  duration: 5.2,
  notes: '高亮弧用 1.2 秒扫到位，数字同步计数；右侧两行说明先后出现。',
  props: {
    title: 'Where the hour actually goes', sub: 'Illustrative split', value: 68,
    main: 'Reviewing what the agent did', rest: 'Writing the prompt',
  },
  zh: {
    title: '这一小时到底花在哪', sub: '示意占比', value: 68,
    main: '审阅代理做出来的东西', rest: '写提示词',
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, source: p.sub });

    const CX = 430, CY = 590, R = 215, SW = 70, LEN = 2 * Math.PI * R;
    const ring = (stroke, sw) => el('circle', {
      cx: CX, cy: CY, r: R, fill: 'none', 'stroke-width': sw, transform: `rotate(-90 ${CX} ${CY})`,
      'stroke-dasharray': `0 ${LEN}`, style: { stroke },
    });
    // 底环：墨色粗环上叠一圈稍细的浅色环，看起来就是一条描了边的浅色带子
    const edge = ring('var(--ink)', SW + 8), track = ring('var(--card-a)', SW), arc = ring('var(--ink)', SW + 8);
    c.append(edge, track, arc);
    const num = text(c, '', { x: CX, y: CY + 46, anchor: 'middle' });
    const digits = el('tspan', { class: 't-display', 'font-size': 140, style: { fill: 'var(--ink)' }, text: '0' });
    num.append(digits, el('tspan', { class: 't-display', 'font-size': 70, dx: 4, style: { fill: 'var(--ink)' }, text: '%' }));

    const LX = 820;
    const row = (y, value, label, solid, strong) => {
      const g = el('g', {});
      g.append(box(LX, y - 62, 44, 44, { solid }));
      text(g, `${value}%`, { x: LX + 76, y, size: strong ? 150 : 96, font: 'display' });
      text(g, label, { x: LX + 80, y: y + 58, size: 36, fill: 'var(--ink-2)', max: 700 });
      c.append(g);
      return g;
    };
    const a = row(540, p.value, p.main, true, true);
    const b = row(790, 100 - p.value, p.rest, false, false);

    return (t) => {
      sc.enter(t);
      h.at(t);
      const tk = LEN * prog(t, 0.3, 0.6);
      edge.setAttribute('stroke-dasharray', `${tk} ${LEN}`);
      track.setAttribute('stroke-dasharray', `${tk} ${LEN}`);
      const k = prog(t, 1.3, 1.2, ease.outQuint);
      arc.setAttribute('stroke-dasharray', `${LEN * p.value / 100 * k} ${LEN}`);
      show(arc, k > 0 ? 1 : 0);
      digits.textContent = Math.round(p.value * k);
      show(num, prog(t, 1.2, 0.25));
      const ka = prog(t, 1.5, 0.35), kb = prog(t, 2.9, 0.35);
      show(a, ka); move(a, (1 - ka) * 14, 0);
      show(b, kb); move(b, (1 - kb) * 14, 0);
    };
  },
};
