import { scene } from '../../engine.js';
import { reveal, tile, pop, place } from '../../motion.js';

// 图标弹入：一排图标依次弹出，各自的标签随后打字出现。
// 参考片 0:13 的人头图标排（间隔 0.08 秒）和 0:36 的三个应用图标（间隔约 1 秒）。
export default {
  id: 'm-pop',
  name: '图标弹入',
  en: 'Icon pop-in',
  category: '动效基础件',
  duration: 3.6,
  notes: '基础件 pop() + tile()。从很小、歪着约 15° 放大，过冲到 1.15 倍再回落，全程 0.24 秒，带一次光晕爆闪。间隔可调：凑数用 0.08 秒，跟口播逐个点名用 1 秒。',
  props: { items: [['chart', 'Data'], ['mail', 'Email'], ['play', 'Video'], ['music', 'Audio'], ['search', 'Search']] },
  zh: { items: [['chart', '数据'], ['mail', '邮件'], ['play', '视频'], ['music', '音频'], ['search', '搜索']] },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, n = p.items.length, CY = 500, GAP = 0.3;
    const items = p.items.map(([glyph, label], i) => {
      const cx = 221 + 1341 * (i + 0.5) / n;
      const tl = tile(sc, { glyph, size: 150, tone: i % 2 ? 'light' : 'accent' });
      tl.lit(1);
      c.append(tl.g);
      const lab = reveal(c, label, { x: cx, y: CY + 150, size: 36, weight: 500, anchor: 'middle', max: 240 });
      return { tl, lab, cx, at: 0.5 + i * GAP };
    });

    return (t) => {
      sc.enter(t);
      for (const it of items) {
        const k = pop(t, it.at);
        place(it.tl.g, it.cx, CY, k);
        it.tl.g.style.opacity = k.o;
        it.tl.flash(k.flash);
        it.lab.at(t, it.at + 0.18, 0.035);
      }
    };
  },
};
