import { el, overlay, prog, show } from '../../engine.js';
import { reveal, blurFx, blurOut } from '../../motion.js';

// 冲击标题：两行大字，一白一主色，打完很快就走。
// 参考片 0:16.7–0:17.6「FULLY / SWITCHED」，整个停留不到 1 秒。
export default {
  id: 'o-punch',
  name: '冲击标题',
  en: 'Punch title',
  category: '口播叠加',
  duration: 2.4,
  notes: '给一句口播里的两个重音各一行。每行约 0.2 秒打完，停留约 1 秒后模糊淡出；它够短，所以不压暗实拍。',
  props: { top: 'FULLY', bottom: 'SWITCHED' },
  zh: { top: '彻底', bottom: '换掉了' },

  build(svg, p = this.props) {
    const sc = overlay(svg), X = 108, MAX = 640, T_OUT = 1.7;
    const out = el('g', {}), titles = el('g', { filter: `url(#${sc.ids.halo})` });
    out.append(titles);
    sc.content.append(out);
    const top = reveal(titles, p.top, { x: X, y: 340, size: 150, font: 'display', max: MAX });
    const bottom = reveal(titles, p.bottom, { x: X, y: 490, size: 150, font: 'display', fill: 'var(--accent)', max: MAX });
    const fx = blurFx(sc);
    const T_BOTTOM = 0.15 + top.n * 0.035 + 0.12;

    return (t) => {
      sc.dim(0);
      top.at(t, 0.15, 0.035);
      bottom.at(t, T_BOTTOM, 0.035);
      show(out, blurOut(fx, out, t, T_OUT));
    };
  },
};
