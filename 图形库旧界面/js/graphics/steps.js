import { el, text, scene, headline, FLAT, prog, show, lerp } from '../engine.js';

// 步骤轨道：几步竖着排开，口播讲到哪一步哪一步就亮，讲完的打勾变暗。
export default {
  id: 'steps',
  name: '步骤轨道',
  en: 'Step rail',
  category: '流程时间',
  duration: 6.4,
  notes: '每一步间隔 1 秒点亮；要配合口播时把间隔改成每一步实际说了多久。',
  props: {
    title: 'How a task moves through an agent', sub: 'Four steps, in order',
    steps: [['Plan', 'Break the goal into steps'], ['Act', 'Call tools and write files'], ['Check', 'Run tests and read the results'], ['Report', 'Summarise what changed']],
  },
  zh: {
    title: '一个任务在代理里怎么走', sub: '四步，按顺序',
    steps: [['规划', '把目标拆成一个个步骤'], ['执行', '调用工具、写文件'], ['检查', '跑测试、看结果'], ['汇报', '总结改了什么']],
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, sub: p.sub });

    const n = p.steps.length, R = 40, CX = FLAT.X + R + 4, Y0 = 370, Y1 = 860, GAP = 1.0, T0 = 0.8;
    const ys = p.steps.map((_, i) => lerp(Y0, Y1, n === 1 ? 0 : i / (n - 1)));
    c.append(el('line', { x1: CX, x2: CX, y1: Y0, y2: Y1, 'stroke-width': 4, style: { stroke: 'var(--ink-4)' } }));
    const rail = el('line', { x1: CX, x2: CX, y1: Y0, y2: Y0, 'stroke-width': 5, style: { stroke: 'var(--ink)' } });
    c.append(rail);

    const rows = p.steps.map(([name, desc], i) => {
      const y = ys[i];
      const g = el('g', {});
      const words = el('g', {});
      text(words, name, { x: CX + 86, y: y + 24, size: 72, font: 'display', max: 330 });
      text(words, desc, { x: CX + 460, y: y + 14, size: 38, fill: 'var(--ink-2)', max: FLAT.X1 - CX - 460 });
      // 没到：细线圆；进行中：实心墨色；做完：描边圆里打勾
      const idle = el('g', {}, el('circle', { cx: CX, cy: y, r: R - 2, 'stroke-width': 3, style: { fill: 'var(--bg-b)', stroke: 'var(--ink-3)' } }));
      text(idle, String(i + 1), { x: CX, y: y + 12, size: 34, anchor: 'middle', weight: 500, fill: 'var(--ink-3)' });
      const active = el('g', {}, el('circle', { cx: CX, cy: y, r: R + 5, style: { fill: 'var(--ink)' } }));
      text(active, String(i + 1), { x: CX, y: y + 13, size: 38, anchor: 'middle', weight: 600, fill: 'var(--card-a)' });
      const done = el('g', {},
        el('circle', { cx: CX, cy: y, r: R - 2, 'stroke-width': 4, style: { fill: 'var(--card-a)', stroke: 'var(--ink)' } }),
        el('path', { d: `M${CX - 15} ${y + 1} l10 10 l20 -23`, fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: 'var(--ink)' } }));
      g.append(words, idle, active, done);
      c.append(g);
      return { g, words, active, done, at: T0 + i * GAP, i };
    });

    return (t) => {
      sc.enter(t);
      h.at(t);
      const cur = Math.min(n - 1, Math.max(0, (t - T0) / GAP));
      const seg = Math.floor(cur), part = prog(cur - seg, 0.7, 0.3);
      rail.setAttribute('y2', lerp(ys[seg], ys[Math.min(n - 1, seg + 1)], part));
      for (const r of rows) {
        const a = prog(t, r.at, 0.25), d = r.i < n - 1 ? prog(t, r.at + GAP, 0.25) : 0;
        show(r.g, prog(t, 0.3 + r.i * 0.1, 0.3));
        show(r.active, a * (1 - d)); show(r.done, d);
        show(r.words, 0.38 + 0.62 * a - 0.38 * d);
      }
    };
  },
};
