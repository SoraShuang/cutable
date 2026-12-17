import { scene } from '../../engine.js';
import { reveal } from '../../motion.js';

// 逐词字幕：跟着口播一个词一个词出现，说完后打出大号关键词。
// 参考片 0:33「WHERE YOU SHOULD / ACTUALLY BE USING / NEON」。
export default {
  id: 'm-words',
  name: '逐词字幕',
  en: 'Word-by-word caption',
  category: '动效基础件',
  duration: 4.2,
  notes: '基础件 reveal({ unit: "word" })。下一个词先灰后白，约 0.25 秒一词；正式使用时把 at() 换成 atTimes()，填口播里每个词的时刻。',
  props: { lines: ['WHERE YOU SHOULD', 'ACTUALLY START'], key: 'TODAY' },
  zh: { lines: ['你真正应该', '开始的地方'], key: '今天' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, X = 300, MAX = 1180, STEP = 0.25;
    let start = 0.5;
    const lines = p.lines.map((str, i) => {
      const r = reveal(c, str, { unit: 'word', x: X, y: 390 + i * 96, size: 72, weight: 600, max: MAX });
      const row = { r, start };
      start += r.n * STEP;
      return row;
    });
    const key = reveal(c, p.key, { x: X, y: 390 + p.lines.length * 96 + 150, size: 210, font: 'display', fill: 'var(--accent)', max: MAX });
    const T_KEY = start + 0.1;

    return (t) => {
      sc.enter(t);
      for (const { r, start: s } of lines) r.at(t, s, STEP, 0.6);
      key.at(t, T_KEY, 0.03);
    };
  },
};
