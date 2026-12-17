import { scene } from '../../engine.js';
import { reveal } from '../../motion.js';

// 打字机标题：小字逐词、大字逐字母打出。
// 参考片 0:13「THE SMARTEST STARTUP / FOUNDERS / & DEVELOPERS」。
export default {
  id: 'm-type',
  name: '打字机标题',
  en: 'Typewriter title',
  category: '动效基础件',
  duration: 3.2,
  notes: '基础件 reveal()。下一个字母先以灰色预显一帧再变实；小字约 0.15 秒一词，大字每个字母约 0.035 秒，整行 0.3 秒内打完。',
  props: { kicker: 'THE NEXT STEP', big: 'SHIP IT', line: '& ITERATE' },
  zh: { kicker: '下一步', big: '先上线', line: '再迭代' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, X = 300, MAX = 1180;
    const kicker = reveal(c, p.kicker, { unit: 'word', x: X, y: 380, size: 44, weight: 600, ls: 2, max: MAX });
    const big = reveal(c, p.big, { x: X, y: 570, size: 200, font: 'display', fill: 'var(--accent)', max: MAX });
    const line = reveal(c, p.line, { x: X, y: 730, size: 130, font: 'display', max: MAX });
    const STEP = 0.035, T_BIG = 1.0, T_LINE = T_BIG + big.n * STEP + 0.15;

    return (t) => {
      sc.enter(t);
      kicker.at(t, 0.4, 0.15);
      big.at(t, T_BIG, STEP);
      line.at(t, T_LINE, STEP);
    };
  },
};
