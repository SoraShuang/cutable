import { el, scene, show } from '../../engine.js';
import { reveal, tile, pop, place, blurFx, blurOut, drop } from '../../motion.js';

// 退场：成排图标错开着掉出画面，标题整体模糊淡出。
// 参考片 0:16.5（图标排掉落）和 0:35.6（字幕模糊退场）。
export default {
  id: 'm-exit',
  name: '退场',
  en: 'Exits',
  category: '动效基础件',
  duration: 3.4,
  notes: '基础件 drop() + blurOut()。退场要比入场快：图标每隔 0.05 秒一个向左下掉落，标题 0.15 秒内变糊消失。口播强调类图形停留很少超过 5 秒。',
  props: { kicker: 'ONE LAST THING', big: 'GOODBYE' },
  zh: { kicker: '最后一件事', big: '再见' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, X = 300, CY = 760, T_OUT = 2.0;
    const titles = el('g', {});
    c.append(titles);
    const kicker = reveal(titles, p.kicker, { unit: 'word', x: X, y: 380, size: 44, weight: 600, ls: 2, max: 1180 });
    const big = reveal(titles, p.big, { x: X, y: 570, size: 200, font: 'display', fill: 'var(--accent)', max: 1180 });
    const fx = blurFx(sc);
    const tiles = [0, 1, 2, 3, 4].map((i) => {
      const tl = tile(sc, { glyph: 'person', size: 116 });
      tl.lit(1);
      c.append(tl.g);
      return { tl, x: X + 58 + i * 150 };
    });

    return (t) => {
      sc.enter(t);
      kicker.at(t, 0.35, 0.13);
      big.at(t, 0.7, 0.035);
      tiles.forEach(({ tl, x }, i) => {
        const k = pop(t, 0.6 + i * 0.08);
        const d = drop(t, T_OUT, i);
        place(tl.g, x + d.dx, CY + d.dy, { s: k.s, rot: k.rot + d.rot });
        tl.flash(k.flash * d.o);
        show(tl.g, k.o * d.o);
      });
      show(titles, blurOut(fx, titles, t, T_OUT + 0.45));
    };
  },
};
