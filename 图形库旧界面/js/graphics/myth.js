import { el, text, scene, FLAT, prog, ease, show, move } from '../engine.js';

// 误区划掉：先摆出大家以为的说法，说到「其实」时一笔划掉，再亮出正确的说法。
export default {
  id: 'myth',
  name: '误区划掉',
  en: 'Myth strike-through',
  category: '观点对比',
  duration: 5.6,
  notes: '划线落在 2.2 秒（口播的「但其实」）；正确说法在 2.9 秒升起，底下再补一道高亮线。',
  props: { label: 'Most people think', myth: 'Better prompts are the secret', turn: 'Actually', truth: 'Better context is the secret' },
  zh: { label: '大多数人以为', myth: '秘诀是把提示词写得更好', turn: '其实', truth: '秘诀是把背景给得更全' },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const X = FLAT.X, MAXW = FLAT.X1 - FLAT.X, MY = 440;

    const top = el('g', {});
    text(top, p.label, { x: X, y: 300, size: 40, fill: 'var(--ink-2)', max: MAXW });
    const myth = text(top, p.myth, { x: X, y: MY, size: 112, font: 'display', fill: 'var(--ink-2)', max: MAXW });
    const strike = el('line', { x1: X - 16, x2: X - 16, y1: 0, y2: 0, 'stroke-width': 8, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } });
    c.append(top, strike);

    const turn = el('g', {});
    turn.append(el('circle', { cx: X + 11, cy: 627, r: 11, style: { fill: 'var(--ink)' } }));
    text(turn, p.turn, { x: X + 40, y: 640, size: 40, weight: 500, max: MAXW - 40 });
    const bottom = el('g', {});
    const truth = text(bottom, p.truth, { x: X, y: 800, size: 140, font: 'display', max: MAXW });
    const under = el('rect', { x: X, y: 842, width: 0, height: 10, rx: 5, style: { fill: 'var(--ink)' } });
    c.append(turn, bottom, under);

    let geo = null; // 字号可能被自动缩小过，第一次渲染时再量
    return (t) => {
      sc.enter(t);
      geo ??= { mw: myth.getComputedTextLength(), my: MY - Number(myth.getAttribute('font-size')) * 0.27, tw: truth.getComputedTextLength() };
      show(top, prog(t, 0.3, 0.35) * (1 - 0.55 * prog(t, 2.5, 0.4)));
      const s = prog(t, 2.2, 0.35, ease.inOutCubic);
      strike.setAttribute('y1', geo.my); strike.setAttribute('y2', geo.my);
      strike.setAttribute('x2', X - 16 + (geo.mw + 32) * s);
      show(strike, s > 0 ? 1 - 0.45 * prog(t, 2.5, 0.4) : 0);
      show(turn, prog(t, 2.7, 0.25));
      const k = prog(t, 2.9, 0.4, ease.outQuint);
      show(bottom, prog(t, 2.9, 0.25)); move(bottom, 0, (1 - k) * 22);
      under.setAttribute('width', geo.tw * prog(t, 3.35, 0.45, ease.inOutCubic));
    };
  },
};
