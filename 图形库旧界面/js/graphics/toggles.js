import { el, text, scene, headline, FLAT, prog, ease, show, lerp } from '../engine.js';

// 开关组：一排开关全部以「关」入场，再按口播节奏一个个拨到「开」。
// 原片 0:32–0:40「His long-standing rule」（原片是 3D 拨杆，这里做成平面开关）。
export default {
  id: 'toggles',
  name: '开关组',
  en: 'Toggle row',
  category: '控件隐喻',
  duration: 5.6,
  notes: '每 0.7 秒拨开一个；副标题里的计数跟着变。保持关闭的那个是重点。',
  props: {
    title: 'His long-standing rule', sub: '{n} of {total} on', states: ['Off', 'On'],
    items: [['Touch any code', false], ['Read the code', true], ['Write the code', true], ['Run terminal commands', true]],
  },
  zh: {
    title: '他长期坚持的规矩', sub: '{total} 项里开了 {n} 项', states: ['关', '开'],
    items: [['改动任何代码', false], ['读代码', true], ['写代码', true], ['跑终端命令', true]],
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    const h = headline(c, { title: p.title, sub: ' ' });
    const n = p.items.length, PW = 236, PH = 124, CY = 560, R = 44;
    const subText = (k) => p.sub.replace('{n}', k).replace('{total}', n);

    let order = 0;
    const items = p.items.map(([label, on], i) => {
      const cx = FLAT.X + (FLAT.X1 - FLAT.X) * (i + 0.5) / n;
      const g = el('g', { transform: `translate(${cx} 0)` });
      const pill = (fill) => el('rect', { x: -PW / 2, y: CY - PH / 2, width: PW, height: PH, rx: PH / 2, 'stroke-width': 4, style: { fill, stroke: 'var(--ink)' } });
      // 关：浅色底、描边旋钮；开：整颗填成墨色、旋钮变浅
      const fill = pill('var(--ink)');
      const knobOff = el('circle', { cy: CY, r: R - 2, 'stroke-width': 4, style: { fill: 'var(--card-a)', stroke: 'var(--ink)' } });
      const knobOn = el('circle', { cy: CY, r: R, style: { fill: 'var(--card-a)' } });
      g.append(pill('var(--card-a)'), fill, knobOff, knobOn);
      text(g, label, { x: 0, y: CY + 150, size: 36, anchor: 'middle', font: 'display', max: (FLAT.X1 - FLAT.X) / n - 30 });
      const state = text(g, p.states[0], { x: 0, y: CY + 202, size: 30, anchor: 'middle', fill: 'var(--ink-3)' });
      c.append(g);
      return { g, fill, knobOff, knobOn, state, on, at: on ? 1.6 + 0.7 * order++ : null, i };
    });

    return (t) => {
      sc.enter(t);
      h.at(t);
      let count = 0;
      for (const it of items) {
        show(it.g, prog(t, 0.3 + it.i * 0.12, 0.3));
        const k = it.on ? prog(t, it.at, 0.32, ease.outBack) : 0;
        const f = it.on ? prog(t, it.at, 0.2, ease.linear) : 0;
        const x = lerp(-PW / 2 + PH / 2, PW / 2 - PH / 2, k);
        it.knobOff.setAttribute('cx', x); it.knobOn.setAttribute('cx', x);
        show(it.fill, f); show(it.knobOn, f);
        const isOn = f > 0.5;
        it.state.textContent = p.states[isOn ? 1 : 0];
        it.state.style.fill = isOn ? 'var(--ink)' : 'var(--ink-3)';
        if (isOn) count++;
      }
      h.sub.textContent = subText(count);
    };
  },
};
