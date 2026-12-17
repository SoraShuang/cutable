import { el, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, line, arcPath, blurFx, blurOut } from '../../motion.js';

// 切换弧线：人物左边是旧的、右边是新的，一条弧线从头顶上方画过去，新的亮起、旧的变暗。
// 参考片 0:17.7–0:20.3。
export default {
  id: 'o-switch',
  name: '切换弧线',
  en: 'A-to-B switch',
  category: '口播叠加',
  duration: 4.2,
  notes: '旧图标先弹出，新图标以占位出现；弧线 0.7 秒画到对面，到达那一刻新图标点亮、旧图标压暗，弧线再从尾部收走。3.5 秒整体模糊退场。',
  props: { from: 'Old tool', to: 'New tool', fromGlyph: 'chat', toGlyph: 'spark' },
  zh: { from: '旧工具', to: '新工具', fromGlyph: 'chat', toGlyph: 'spark' },

  build(svg, p = this.props) {
    const sc = overlay(svg), AX = 330, BX = 1590, CY = 560, SIZE = 190, T_OUT = 3.5;
    const out = el('g', {}), labels = el('g', { filter: `url(#${sc.ids.halo})` });
    sc.content.append(out);
    const arc = line(out, arcPath(AX + 50, CY - 125, BX - 50, CY - 125, 335), { width: 6 });
    const a = tile(sc, { glyph: p.fromGlyph, size: SIZE, tone: 'light' });
    const b = tile(sc, { glyph: p.toGlyph, size: SIZE });
    a.lit(1);
    out.append(a.g, b.g, labels);
    const lab = (x) => ({ x, y: CY + 165, size: 44, weight: 600, anchor: 'middle', max: 420 });
    const labA = reveal(labels, p.from, lab(AX));
    const labB = reveal(labels, p.to, lab(BX));
    const fx = blurFx(sc);

    return (t) => {
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT, 0.3)));
      const ka = pop(t, 0.2);
      place(a.g, AX, CY, ka);
      a.flash(ka.flash);
      show(a.g, ka.o * (1 - 0.6 * prog(t, 1.6, 0.3)));
      labA.at(t, 0.35, 0.035);
      show(labA.node, 1 - 0.5 * prog(t, 1.6, 0.3));

      show(b.g, prog(t, 0.3, 0.3));
      const bump = Math.sin(Math.PI * prog(t, 1.5, 0.4, ease.linear));
      b.lit(prog(t, 1.5, 0.2));
      b.flash(bump);
      place(b.g, BX, CY, { s: 1 + 0.08 * bump });
      labB.at(t, 1.6, 0.035);

      arc.set(prog(t, 1.75, 0.35, ease.inCubic), prog(t, 0.9, 0.7, ease.inOutCubic));
      show(out, blurOut(fx, out, t, T_OUT));
    };
  },
};
