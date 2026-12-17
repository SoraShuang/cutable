import { el, overlay, prog, show } from '../../engine.js';
import { reveal, tile, pop, place, blurFx, blurOut, drop } from '../../motion.js';

// 叠层标题：左上三层标题逐层打出，胸前弹出一排人头图标，其中几个再冒出对话气泡。
// 参考片 0:13–0:16.5。
const bubble = () => el('g', {},
  el('rect', { x: -36, y: -24, width: 72, height: 46, rx: 22, style: { fill: 'var(--ink)' } }),
  el('path', { d: 'M-16 18L-22 34L-2 20Z', style: { fill: 'var(--ink)' } }),
  ...[-15, 0, 15].map((cx) => el('circle', { cx, cy: -1, r: 4.5, style: { fill: 'var(--bg-c)' } })));

export default {
  id: 'o-title',
  name: '叠层标题',
  en: 'Stacked title',
  category: '口播叠加',
  duration: 4.4,
  notes: '小字逐词、主色大字和白色大字逐字母打出；图标每 0.08 秒弹出一个，气泡对准口播里「在讨论」那一拍。3.5 秒退场：标题模糊淡出，图标错开掉落。',
  props: { kicker: 'THE SMARTEST TEAMS', big: 'DESIGNERS', line: '& ENGINEERS', count: 5, chat: [0, 3, 4] },
  zh: { kicker: '最聪明的团队', big: '设计师', line: '和工程师', count: 5, chat: [0, 3, 4] },

  build(svg, p = this.props) {
    const sc = overlay(svg), c = sc.content, X = 108, MAX = 640, T_OUT = 3.5, CY = 880, GAP = 234;
    const out = el('g', {}), titles = el('g', { filter: `url(#${sc.ids.halo})` });
    out.append(titles);
    c.append(out);
    const kicker = reveal(titles, p.kicker, { unit: 'word', x: X, y: 250, size: 40, weight: 600, ls: 1.5, max: MAX });
    const big = reveal(titles, p.big, { x: X, y: 395, size: 150, font: 'display', fill: 'var(--accent)', max: MAX });
    const line = reveal(titles, p.line, { x: X, y: 510, size: 100, font: 'display', max: MAX });
    const fx = blurFx(sc);
    const x0 = 960 - GAP * (p.count - 1) / 2;
    const icons = Array.from({ length: p.count }, (_, i) => {
      const tl = tile(sc, { glyph: 'person', size: 150, tone: 'dark', ring: true });
      tl.lit(1);
      c.append(tl.g);
      return { tl, x: x0 + i * GAP };
    });
    const bubbles = p.chat.filter((i) => i < p.count).map((i, j) => {
      const g = bubble();
      c.append(g);
      return { g, i, x: icons[i].x + 24, at: 2.3 + j * 0.14 };
    });
    const T_LINE = 0.9 + big.n * 0.035 + 0.12;

    return (t) => {
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT + 0.3, 0.3)));
      kicker.at(t, 0.15, 0.17);
      big.at(t, 0.9, 0.035);
      line.at(t, T_LINE, 0.035);
      show(out, blurOut(fx, out, t, T_OUT));
      icons.forEach(({ tl, x }, i) => {
        const k = pop(t, 0.5 + i * 0.08), d = drop(t, T_OUT + 0.05, i);
        place(tl.g, x + d.dx, CY + d.dy, { s: k.s, rot: k.rot + d.rot });
        tl.flash(k.flash * d.o);
        show(tl.g, k.o * d.o);
      });
      for (const b of bubbles) {
        const k = pop(t, b.at), d = drop(t, T_OUT, b.i);
        place(b.g, b.x + d.dx, CY - 132 + d.dy, { s: k.s, rot: k.rot });
        show(b.g, k.o * d.o);
      }
    };
  },
};
