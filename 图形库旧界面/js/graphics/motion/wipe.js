import { el, text, scene, clamp01 } from '../../engine.js';
import { reveal, blobWipe } from '../../motion.js';

// 液态色块转场：两团柔边色块从对角扫入盖满画面，再扫出露出下一个画面。
// 参考片 0:20、0:32、0:41、0:47、0:55 都用它在实拍和全屏图形之间切换。
export default {
  id: 'm-wipe',
  name: '液态转场',
  en: 'Liquid blob wipe',
  category: '动效基础件',
  duration: 3.4,
  notes: '基础件 blobWipe()。全程 0.55 秒，正中间那一帧画面被完全盖住，在这一刻切换内容。颜色取 --wipe-a / --wipe-b；章节切换处可以传另一组颜色做区分。',
  props: { a: ['BEFORE', 'The old way'], b: ['AFTER', 'The new way'] },
  zh: { a: ['之前', '旧办法'], b: ['之后', '新办法'] },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, CX = 891, T_WIPE = 1.3, DUR = 0.55;
    const page = ([big, sub], fill) => {
      const g = el('g', {});
      text(g, big, { x: CX, y: 590, size: 230, font: 'display', anchor: 'middle', fill, max: 1180 });
      text(g, sub, { x: CX, y: 690, size: 46, anchor: 'middle', fill: 'var(--ink-3)', max: 1180 });
      c.append(g);
      return g;
    };
    const a = page(p.a, 'var(--ink)');
    const b = el('g', {});
    const bBig = reveal(b, p.b[0], { x: CX, y: 590, size: 230, font: 'display', anchor: 'middle', fill: 'var(--accent)', max: 1180 });
    text(b, p.b[1], { x: CX, y: 690, size: 46, anchor: 'middle', fill: 'var(--ink-3)', max: 1180 });
    c.append(b);
    const wipe = blobWipe(sc);
    c.append(wipe.g);

    return (t) => {
      sc.enter(t);
      const k = clamp01((t - T_WIPE) / DUR);
      wipe.set(k);
      a.style.display = k < 0.5 ? '' : 'none';
      b.style.display = k < 0.5 ? 'none' : '';
      bBig.at(t, T_WIPE + DUR * 0.75, 0.035);
    };
  },
};
