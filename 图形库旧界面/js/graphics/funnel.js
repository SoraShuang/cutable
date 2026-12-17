import { el, text, tspan, scene, card, heading, prog, ease, show, lerp, fmtInt, rng } from '../engine.js';

// 漏斗：三段梯形逐段长出，左侧数字滚动到位，颗粒在漏斗里下落，右侧标出留存比例。
// 原片 3:17–3:22「20 years of Hacker News, filtered」。
export default {
  id: 'funnel',
  name: '筛选漏斗',
  en: 'Filter funnel',
  category: '数据对比',
  duration: 5.0,
  ref: { src: 'ref/funnel.jpg', t: 4.6 },
  notes: '三段分别在 0、1.1、2.6 秒出现；数字用约 0.6 秒的减速滚动。',
  props: {
    title: '20 years of Hacker News, filtered', sub: 'Claude did the filtering',
    stages: [
      { label: 'Comments over 20 years', value: 43, from: 40, suffix: 'M' },
      { label: 'Comments recommending a video', value: 40000, from: 9000 },
      { label: 'Videos that keep being recommended', value: 6454, from: 1500 },
    ],
    rate: '0.09%', rateLabel: 'kept',
  },
  zh: {
    title: 'Hacker News 二十年，筛一遍', sub: '筛选由 Claude 完成',
    stages: [
      { label: '20 年间的全部评论', value: 43, from: 40, suffix: 'M' },
      { label: '推荐了视频的评论', value: 40000, from: 9000 },
      { label: '被反复推荐的视频', value: 6454, from: 1500 },
    ],
    rate: '0.09%', rateLabel: '留存',
  },

  build(svg, p = this.props) {
    const sc = scene(svg);
    card(sc, 221, 148, 1341, 784);
    const c = sc.content;
    heading(c, { title: p.title, x: 274.9, y: 233.7, size: 56.4, fit: 618, max: 1230, sub: p.sub, subY: 275.2, subSize: 24.55, subFit: 257 });

    // 三段梯形：[上左, 上右, 下左, 下右, 上 y, 下 y]
    const shapes = [
      [556.6, 1146.4, 744.4, 959.6, 340, 512],
      [743.3, 960.7, 793, 911, 524, 697],
      [792.7, 911.3, 805.4, 897.5, 709, 882],
    ];
    const starts = [0, 1.1, 2.6];
    const labelY = [403.6, 588.8, 774];

    const parts = shapes.map(([a, b, cL, cR, y0, y1], i) => {
      const clipId = `${sc.ids.bg}-fc${i}`;
      const clip = el('rect', { x: 0, y: y0, width: 1920, height: 0 });
      sc.defs.append(el('clipPath', { id: clipId }, clip));
      const poly = el('polygon', {
        points: `${a},${y0} ${b},${y0} ${cR},${y1} ${cL},${y1}`,
        'clip-path': `url(#${clipId})`, style: { fill: `var(--fun-${i + 1})` },
      });
      const lab = el('g', {});
      const s = p.stages[i];
      text(lab, s.label, { x: 273.8, y: labelY[i], size: 25.6, weight: 500, fill: 'var(--ink-2)', fit: [294, 405, 448][i], max: [300, 440, 470][i] });
      const num = text(lab, '', { x: 274.6, y: labelY[i] + 61.2, size: 56.5, font: 'display', fit: [80, 138, 101][i] });
      c.append(poly, lab);
      return { clip, y0, y1, lab, num, s };
    });

    // 颗粒：位置完全由 t 决定，拖时间轴时不会乱跳
    const rand = rng(7);
    const dots = el('g', {});
    const particles = [];
    shapes.forEach(([a, b, cL, cR, y0, y1], i) => {
      const n = [34, 9, 6][i];
      for (let k = 0; k < n; k++) {
        const node = el('circle', { r: 2.2 + rand() * 1.4, style: { fill: 'var(--accent)' } });
        dots.append(node);
        particles.push({ node, i, u: 0.06 + rand() * 0.88, phase: rand(), speed: 0.05 + rand() * 0.08, tw: rand() * 6.28, a, b, cL, cR, y0, y1 });
      }
    });
    // 从接缝处漏出去的几颗
    const leaks = [[700, 484, -1], [1010, 486, 1], [752, 680, -1], [945, 676, 1], [1030, 506, 1], [660, 500, -1]].map(([x, y, dir], k) => {
      const node = el('circle', { r: 2.4, style: { fill: 'var(--ink-3)' } });
      dots.append(node);
      return { node, x, y, dir, stage: k === 2 || k === 3 ? 1 : 0, phase: rand() };
    });
    c.append(dots);

    const dash = el('line', { x1: 976, x2: 1191, y1: 518, y2: 518, 'stroke-width': 3.6, 'stroke-dasharray': '0.01 9.56', 'stroke-linecap': 'round', style: { stroke: 'var(--ink-3)' } });
    // 比例数字 + 小标签写在同一行里，换字体时标签自动跟在数字后面
    const rate = text(c, '', { x: 1216.1, y: 535 });
    rate.append(
      tspan(p.rate, { font: 'display', size: 53.9, fill: 'var(--accent)' }),
      tspan(p.rateLabel, { size: 23.1, dx: 9, dy: 1.3, fill: 'var(--ink-3)' }));
    c.append(dash);

    return (t) => {
      sc.enter(t);
      parts.forEach((part, i) => {
        const s0 = starts[i];
        part.clip.setAttribute('height', (part.y1 - part.y0) * prog(t, s0 + (i ? 0 : -1), 0.35));
        show(part.lab, i ? prog(t, s0, 0.2) : 1);
        const v = lerp(part.s.from, part.s.value, prog(t, s0 + 0.02, i ? 0.62 : 0.3, ease.outQuint));
        part.num.textContent = fmtInt(v) + (part.s.suffix ?? '');
      });
      for (const q of particles) {
        const on = prog(t, starts[q.i] + 0.15 + q.phase * 0.35, 0.3, ease.linear);
        const f = (q.phase + t * q.speed) % 1;
        const y = lerp(q.y0 + 10, q.y1 - 8, f);
        const left = lerp(q.a, q.cL, f) + 14, right = lerp(q.b, q.cR, f) - 14;
        q.node.setAttribute('cx', lerp(left, right, q.u) + Math.sin(q.tw + t * 1.3) * 3);
        q.node.setAttribute('cy', y);
        q.node.style.opacity = on * Math.min(1, f * 8, (1 - f) * 8) * (0.55 + 0.45 * Math.sin(q.tw + t * 2) ** 2);
      }
      for (const q of leaks) {
        const on = prog(t, starts[q.stage] + 0.5, 0.3, ease.linear);
        const f = (q.phase + t * 0.22) % 1;
        q.node.setAttribute('cx', q.x + q.dir * f * 46);
        q.node.setAttribute('cy', q.y + f * f * 30);
        q.node.style.opacity = on * (1 - f) * 0.8;
      }
      const r = prog(t, 1.6, 0.35);
      dash.setAttribute('x2', lerp(976, 1191.2, r));
      show(dash, r > 0 ? 1 : 0);
      show(rate, prog(t, 1.75, 0.3));
    };
  },
};
