import { el, text, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, blurFx, blurOut, drop } from '../../motion.js';

// 图标排：胸前一排占位图标，说到哪个点亮哪个，最后一个挂上「新」的小药丸。
// 参考片 0:36–0:41（一排功能图标，末尾的带 NEW 标签）。
export default {
  id: 'o-row',
  name: '图标排',
  en: 'Icon row',
  category: '口播叠加',
  duration: 5.4,
  notes: '占位先整排弹出（每 0.08 秒一个），之后每 0.55 秒点亮一个并打出标签——正式用时把点亮时刻对到口播。药丸在最后一个点亮后 0.25 秒弹出。退场时图标错开掉落，标签模糊淡出。',
  props: {
    items: [{ glyph: 'chat', label: 'Chat' }, { glyph: 'code', label: 'Code' }, { glyph: 'search', label: 'Research' }, { glyph: 'bot', label: 'Tasks' }],
    badge: 'NEW',
  },
  zh: {
    items: [{ glyph: 'chat', label: '对话' }, { glyph: 'code', label: '编程' }, { glyph: 'search', label: '研究' }, { glyph: 'bot', label: '任务' }],
    badge: '新',
  },

  build(svg, p = this.props) {
    const sc = overlay(svg), c = sc.content, CY = 840, SIZE = 150, GAP = 270, STEP = 0.55;
    const n = p.items.length, x0 = 960 - GAP * (n - 1) / 2;
    const T_LIT = 1.0, T_BADGE = T_LIT + (n - 1) * STEP + 0.25, T_OUT = T_BADGE + 1.6;
    const labels = el('g', {}), halo = el('g', { filter: `url(#${sc.ids.halo})` });
    labels.append(halo);
    const items = p.items.map((it, i) => {
      const x = x0 + i * GAP;
      const tl = tile(sc, { glyph: it.glyph, size: SIZE, tone: i === n - 1 ? 'accent' : 'dark', ring: true });
      c.append(tl.g);
      const lab = reveal(halo, it.label, { x, y: CY + 138, size: 38, weight: 600, anchor: 'middle', max: GAP - 30 });
      return { tl, lab, x };
    });
    c.append(labels);

    // 药丸：宽度跟着文字走，第一次画的时候再量
    const pill = el('g', {}), pillBox = el('rect', { y: -25, height: 50, rx: 25, style: { fill: 'var(--ink)' } });
    pill.append(pillBox);
    const pillText = text(pill, p.badge, { y: 10, size: 28, weight: 700, anchor: 'middle', ls: 1, fill: 'var(--bg-c)', max: 200 });
    c.append(pill);
    const fx = blurFx(sc);
    let measured = false;

    return (t) => {
      if (!measured) {
        const w = pillText.getComputedTextLength() + 44;
        pillBox.setAttribute('x', -w / 2);
        pillBox.setAttribute('width', w);
        measured = true;
      }
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT + 0.3, 0.3)));
      items.forEach(({ tl, lab, x }, i) => {
        const k = pop(t, 0.2 + i * 0.08), at = T_LIT + i * STEP, d = drop(t, T_OUT, i);
        const bump = Math.sin(Math.PI * prog(t, at, 0.4, ease.linear));
        tl.lit(prog(t, at, 0.15));
        tl.flash(Math.max(k.flash * 0.5, bump) * d.o);
        place(tl.g, x + d.dx, CY + d.dy, { s: k.s * (1 + 0.08 * bump), rot: k.rot + d.rot });
        show(tl.g, k.o * d.o);
        lab.at(t, at + 0.05, 0.035);
      });
      show(labels, blurOut(fx, labels, t, T_OUT));
      const last = items[n - 1], kb = pop(t, T_BADGE), db = drop(t, T_OUT, n - 1);
      place(pill, last.x + SIZE / 2 - 6 + db.dx, CY - SIZE / 2 - 4 + db.dy, { s: kb.s, rot: kb.rot + 8 });
      show(pill, kb.o * db.o);
    };
  },
};
