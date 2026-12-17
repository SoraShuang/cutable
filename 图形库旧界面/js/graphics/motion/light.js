import { scene, text, prog, ease, show } from '../../engine.js';
import { tile, place } from '../../motion.js';

// 占位变点亮：先摆出暗色描边的空图标，再按口播一个个亮起来。
// 参考片 0:19 右侧图标和 0:35 的图标都是先占位、后点亮。
export default {
  id: 'm-light',
  name: '占位点亮',
  en: 'Placeholder to lit',
  category: '动效基础件',
  duration: 4.4,
  notes: '基础件 tile().lit()。占位先出现约 0.5 秒给观众一个预期，再用 0.2 秒亮起，同时轻微放大并闪一下光晕；标签跟着从灰变白。',
  props: { items: [['spark', 'Idea'], ['code', 'Build'], ['check', 'Ship']] },
  zh: { items: [['spark', '想法'], ['code', '开发'], ['check', '上线']] },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, n = p.items.length, CY = 500;
    const items = p.items.map(([glyph, label], i) => {
      const cx = 221 + 1341 * (i + 0.5) / n;
      const tl = tile(sc, { glyph, size: 190 });
      c.append(tl.g);
      const lab = text(c, label, { x: cx, y: CY + 185, size: 44, weight: 500, anchor: 'middle', max: 340 });
      return { tl, lab, cx, at: 1.2 + i * 0.9 };
    });

    return (t) => {
      sc.enter(t);
      items.forEach((it, i) => {
        const vis = prog(t, 0.35 + i * 0.1, 0.3);
        const k = prog(t, it.at, 0.2, ease.outCubic);
        const bump = Math.sin(Math.PI * prog(t, it.at, 0.4, ease.linear));
        it.tl.lit(k);
        it.tl.flash(bump * 0.9);
        place(it.tl.g, it.cx, CY, { s: 1 + 0.08 * bump });
        show(it.tl.g, vis);
        show(it.lab, vis);
        it.lab.style.fill = k > 0.5 ? 'var(--ink)' : 'var(--ink-3)';
      });
    };
  },
};
