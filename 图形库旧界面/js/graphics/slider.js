import { el, text, scene, heading, prog, ease, show, move } from '../engine.js';

const props = { title: 'Opus 5.5 in Claude Code', sub: 'Effort setting', low: 'Low', high: 'Max', value: 0.34, label: 'Medium', caption: 'His default' };

// 档位滑杆：一条从暗到亮的轨道，停顿后旋钮落在选中的档位上。
// 原片 0:26–0:30「Opus 5.5 in Claude Code」。
export default {
  id: 'slider',
  name: '档位滑杆',
  en: 'Level slider',
  category: '控件隐喻',
  duration: 4.8,
  ref: { src: 'ref/slider.jpg', t: 4.4 },
  notes: '轨道先出现并停 2.5 秒，等口播说到选中的档位时旋钮才弹出。',
  props,
  zh: { ...props, title: 'Claude Code 里的 Opus 5.5', sub: '推理强度', low: '低', high: '最高', label: '中等', caption: '他的默认档位' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content;
    const X0 = 376.5, X1 = 1399, CY = 649.5;
    const kx = X0 + (X1 - X0) * p.value;

    heading(c, { title: p.title, x: 138.3, y: 297.2, size: 67.7, fit: 550, max: 1480, sub: p.sub, subY: 346, subSize: 28.9, subFit: 176 });
    text(c, p.low, { x: 338.5, y: 669.4, size: 59.2, font: 'display', anchor: 'end', fit: 84 });
    text(c, p.high, { x: 1436.2, y: 669.4, size: 58.7, font: 'display', fit: 84 });

    const gid = `${sc.ids.bg}-track`, cid = `${sc.ids.bg}-clip`;
    const clipRect = el('rect', { x: X0, y: CY - 20, width: 0, height: 40 });
    sc.defs.append(
      el('linearGradient', { id: gid, gradientUnits: 'userSpaceOnUse', x1: X0, y1: 0, x2: X1, y2: 0 },
        el('stop', { offset: 0, style: { stopColor: 'var(--track-a)' } }),
        el('stop', { offset: 1, style: { stopColor: 'var(--track-b)' } })),
      el('clipPath', { id: cid }, clipRect),
    );
    c.append(el('rect', { x: X0, y: CY - 16.5, width: X1 - X0, height: 33, rx: 16.5, fill: `url(#${gid})`, 'clip-path': `url(#${cid})` }));

    const knob = el('g', {},
      el('circle', { r: 28.75, 'stroke-width': 4.5, style: { fill: 'var(--bg-b)', stroke: 'var(--accent)' } }),
      el('circle', { r: 8.75, style: { fill: 'var(--accent)' } }));
    const label = el('g', {});
    text(label, p.label, { x: kx - 1, y: 753.4, size: 67.7, font: 'display', anchor: 'middle', fit: 193 });
    text(label, p.caption, { x: kx - 1, y: 808.7, size: 31.6, anchor: 'middle', fill: 'var(--ink-2)', fit: 154 });
    c.append(knob, label);

    return (t) => {
      sc.enter(t);
      clipRect.setAttribute('width', (X1 - X0) * prog(t, 0.05, 0.45, ease.outCubic));
      const k = prog(t, 2.5, 0.28, ease.outBack);
      show(knob, prog(t, 2.5, 0.1, ease.linear));
      move(knob, kx, CY, k);
      const l = prog(t, 2.62, 0.3);
      show(label, l);
      move(label, 0, (1 - l) * 10);
    };
  },
};
