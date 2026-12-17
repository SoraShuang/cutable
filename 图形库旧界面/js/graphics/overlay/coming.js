import { overlay, prog, show } from '../../engine.js';
import { reveal } from '../../motion.js';

// 预告角标：冷开场剪嘉宾金句时，左下角常驻的「稍后揭晓」。
// 参考片 0:00–0:12，全程不动，只在片段之间硬切。
export default {
  id: 'o-coming',
  name: '预告角标',
  en: 'Coming-up tag',
  category: '口播叠加',
  duration: 4.0,
  notes: '冷开场全程常驻，告诉观众这些是后面内容的预告。原片里它完全静止；这里让省略号循环跳动，不想要可以把 dots 设为空。',
  props: { text: 'COMING UP', dots: '...' },
  zh: { text: '稍后揭晓', dots: '...' },

  build(svg, p = this.props) {
    const sc = overlay(svg);
    const tag = reveal(sc.content, p.text + p.dots, { x: 70, y: 1000, size: 96, weight: 600, max: 1100 });
    tag.node.setAttribute('filter', `url(#${sc.ids.halo})`);
    const nText = tag.n - [...p.dots].length, nDots = tag.n - nText;

    return (t) => {
      sc.dim(0);
      show(tag.node, prog(t, 0, 0.2));
      // 文字一直在，省略号按 0→1→2→3 个循环
      const cycle = nDots ? Math.floor(Math.max(0, t - 0.4) * 3) % (nDots + 1) : 0;
      tag.set(nText + cycle - 0.5, 0.5);
    };
  },
};
