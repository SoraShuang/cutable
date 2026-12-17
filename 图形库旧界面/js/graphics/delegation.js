import { el, text, scene, card, heading, prog, ease, show, move, lerp } from '../engine.js';

// 委派树：白色主节点先出现，连线从中心向两侧画开，最后一排子节点同时亮起。
// 原片 3:53–3:59「Delegation structure」。
export default {
  id: 'delegation',
  name: '委派树',
  en: 'Delegation tree',
  category: '结构关系',
  duration: 6.2,
  ref: { src: 'ref/delegation.jpg', t: 5.8 },
  notes: '横线用了近 1.8 秒慢慢展开，子节点等到 4.9 秒才一起出现。',
  props: {
    title: 'Delegation structure', sub: 'One orchestrator, many sub-agents',
    root: ['Opus 5.5', 'Medium effort'],
    children: [['Sonnet', 'Sub-agent'], ['Sonnet', 'Sub-agent'], ['Sonnet', 'Sub-agent'], ['Sonnet', 'Sub-agent'], ['Sonnet', 'Sub-agent']],
  },
  zh: {
    title: '委派结构', sub: '一个主控，多个子代理',
    root: ['Opus 5.5', '中等推理强度'],
    children: [['Sonnet', '子代理'], ['Sonnet', '子代理'], ['Sonnet', '子代理'], ['Sonnet', '子代理'], ['Sonnet', '子代理']],
  },

  build(svg, p = this.props) {
    const sc = scene(svg);
    card(sc, 151, 172, 1473, 736);
    const c = sc.content;
    heading(c, { title: p.title, x: 225, y: 267, size: 66.6, fit: 455, max: 1320, sub: p.sub, subX: 223.6, subY: 315.4, subSize: 29.1, subFit: 471 });

    const BW = 241, BH = 108, CX = 888.5, JY = 612.5, CY0 = 675;
    const n = p.children.length;
    const xs = p.children.map((_, i) => lerp(362.5, 1414.8, n === 1 ? 0.5 : i / (n - 1)));
    const stroke = { stroke: 'var(--ink-3)' };
    const lineAttrs = { 'stroke-width': 3, 'stroke-linecap': 'square', style: stroke };

    const stem = el('line', { x1: CX, x2: CX, y1: 550, y2: 550, ...lineAttrs });
    const bar = el('line', { x1: CX, x2: CX, y1: JY, y2: JY, ...lineAttrs });
    const drops = xs.map((x) => el('line', { x1: x, x2: x, y1: JY, y2: JY, ...lineAttrs }));
    c.append(stem, bar, ...drops);

    const root = el('g', {},
      el('rect', { x: -BW / 2, y: -BH / 2, width: BW, height: BH, rx: 8, style: { fill: 'var(--node)' } }));
    text(root, p.root[0], { x: 0, y: -8, size: 28.3, anchor: 'middle', weight: 500, fill: 'var(--node-ink)', fit: 112, max: 212 });
    text(root, p.root[1], { x: 0, y: 29, size: 24.3, anchor: 'middle', fill: 'var(--node-ink)', fit: 161, max: 212 });
    c.append(root);

    const kids = el('g', {});
    p.children.forEach(([a, b], i) => {
      const g = el('g', { transform: `translate(${xs[i]} ${CY0 + BH / 2})` },
        el('rect', { x: -BW / 2 + 1, y: -BH / 2 + 1, width: BW - 2, height: BH - 2, rx: 10, 'stroke-width': 2, style: { fill: 'var(--card-a)', stroke: 'var(--ink-4)' } }));
      text(g, a, { x: 0, y: -8, size: 28.3, anchor: 'middle', weight: 500, fit: i === 0 ? 94 : null, max: 212 });
      text(g, b, { x: 0, y: 29, size: 24.9, anchor: 'middle', fill: 'var(--ink-3)', fit: i === 0 ? 122 : null, max: 212 });
      kids.append(g);
    });
    c.append(kids);

    return (t) => {
      sc.enter(t);
      const r = prog(t, 0.4, 0.3);
      show(root, r);
      move(root, CX, 496 + (1 - r) * 6, lerp(0.96, 1, r));
      stem.setAttribute('y2', lerp(550, JY, prog(t, 1.1, 0.5, ease.inOutCubic)));
      show(stem, t > 1.1 ? 1 : 0);
      const half = (xs[n - 1] - xs[0]) / 2 * prog(t, 1.7, 1.8, ease.inOutCubic);
      bar.setAttribute('x1', CX - half);
      bar.setAttribute('x2', CX + half);
      show(bar, t > 1.7 ? 1 : 0);
      drops.forEach((d, i) => {
        // 横线扫到哪里，哪里的竖线就开始往下长
        const reach = Math.abs(xs[i] - CX) / ((xs[n - 1] - xs[0]) / 2 || 1);
        const s = 1.7 + 1.8 * (0.5 + 0.5 * reach) * 0.92;
        d.setAttribute('y2', lerp(JY, CY0, prog(t, Math.max(s, 3.1), 0.4)));
        show(d, t > Math.max(s, 3.1) ? 1 : 0);
      });
      const k = prog(t, 4.9, 0.3);
      show(kids, k);
    };
  },
};
