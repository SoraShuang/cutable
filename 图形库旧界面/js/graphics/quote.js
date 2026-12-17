import { el, text, scene, FLAT, prog, ease, show, move } from '../engine.js';

// 划线引用：一句话分行浮现，停一拍后荧光笔扫过关键词。
export default {
  id: 'quote',
  name: '划线引用',
  en: 'Highlighted quote',
  category: '文字强调',
  duration: 5.4,
  notes: '每行间隔 0.35 秒浮现；荧光笔在 2.4 秒扫过关键词，对准口播的重音。',
  // lines：每行由若干片段组成，片段写成 [文字, 是否高亮]
  props: {
    lines: [[['Most of the work is']], [['deciding '], ['what not to do', true], ['.']]],
    by: 'Placeholder quote',
  },
  zh: {
    lines: [[['大部分的功夫，']], [['都花在决定'], ['不做什么', true], ['。']]],
    by: '占位引语',
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const X = FLAT.X, MAXW = FLAT.X1 - FLAT.X;
    let size = 136;

    // 先量每行的宽度，太宽就整体缩小字号
    const probe = text(c, '', { x: 0, y: 0, size, font: 'display' });
    probe.style.whiteSpace = 'pre';
    const width = (str, s = size) => { probe.setAttribute('font-size', s); probe.textContent = str; return probe.getComputedTextLength(); };
    const widest = Math.max(...p.lines.map((line) => width(line.map((seg) => seg[0]).join(''))));
    if (widest > MAXW) size *= MAXW / widest;
    const LH = size * 1.3, Y0 = 590 - (p.lines.length - 1) * LH / 2 + size * 0.3;
    text(c, '“', { x: X - 14, y: Y0 - size * 0.62, size: size * 2.2, font: 'display', fill: 'var(--ink-4)' });

    const sweeps = [];
    const rows = p.lines.map((line, i) => {
      const g = el('g', {});
      const y = Y0 + i * LH;
      let x = X;
      for (const [str, hi] of line) {
        const w = width(str);
        const base = text(g, str, { x, y, size, font: 'display' });
        base.style.whiteSpace = 'pre';
        if (hi) {
          const id = `${sc.ids.bg}-hl${sweeps.length}`;
          const geo = { x: x - size * 0.08, y: y - size * 0.9, height: size * 1.16 };
          const clip = el('rect', { ...geo, width: 0 });
          const bar = el('rect', { ...geo, width: 0, rx: 4, style: { fill: 'var(--ink)' } });
          sc.defs.append(el('clipPath', { id }, clip));
          const over = text(g, str, { x, y, size, font: 'display', fill: 'var(--card-a)' });
          over.style.whiteSpace = 'pre';
          over.setAttribute('clip-path', `url(#${id})`);
          g.insertBefore(bar, over);
          sweeps.push({ clip, bar, w: w + size * 0.16 });
        }
        x += w;
      }
      c.append(g);
      return g;
    });
    probe.remove();
    const by = text(c, `— ${p.by}`, { x: X, y: Y0 + (p.lines.length - 1) * LH + size * 0.95, size: 36, fill: 'var(--ink-2)', max: MAXW });

    return (t) => {
      sc.enter(t);
      rows.forEach((g, i) => { const k = prog(t, 0.35 + i * 0.35, 0.4); show(g, k); move(g, 0, (1 - k) * 16); });
      show(by, prog(t, 0.6 + rows.length * 0.35, 0.4));
      sweeps.forEach((s, i) => {
        const w = s.w * prog(t, 2.4 + i * 0.25, 0.5, ease.inOutCubic);
        s.clip.setAttribute('width', w); s.bar.setAttribute('width', w);
      });
    };
  },
};
