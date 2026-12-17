import { scene, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, flip } from '../../motion.js';

// 翻牌：问号图标绕竖轴翻过去，露出答案，标签重新打一遍。
// 参考片 1:00 的「？→ 答案」和 0:50 的「头像 → logo」。
export default {
  id: 'm-flip',
  name: '翻牌',
  en: 'Card flip',
  category: '动效基础件',
  duration: 4.2,
  notes: '基础件 flip()。先抛出问题停约 1.5 秒，再用 0.3 秒翻面揭晓；旧标签快速淡出，新标签在翻到正面时开始打字。SVG 没有真 3D，这里用横向压缩模拟。',
  props: { ask: 'Mystery tool', answer: 'Your notebook', glyph: 'folder' },
  zh: { ask: '神秘工具', answer: '你的笔记本', glyph: 'folder' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, CX = 891, CY = 470, T_FLIP = 2.0;
    const front = tile(sc, { glyph: 'question', size: 280 });
    const back = tile(sc, { glyph: p.glyph, size: 280, tone: 'light' });
    front.lit(1); back.lit(1);
    c.append(front.g, back.g);
    const label = { x: CX, y: CY + 260, size: 56, weight: 500, anchor: 'middle', max: 1000 };
    const ask = reveal(c, p.ask, label);
    const answer = reveal(c, p.answer, label);

    return (t) => {
      sc.enter(t);
      const k = pop(t, 0.4);
      const f = flip(prog(t, T_FLIP, 0.3, ease.inOutCubic));
      place(front.g, CX, CY, { s: k.s, rot: k.rot, sx: f.sx, sy: f.sy });
      place(back.g, CX, CY, { sx: f.sx, sy: f.sy });
      show(front.g, f.back ? 0 : k.o);
      show(back.g, f.back ? 1 : 0);
      front.flash(k.flash);
      back.flash(Math.sin(Math.PI * prog(t, T_FLIP + 0.15, 0.6, ease.linear)));
      ask.at(t, 0.6, 0.035);
      show(ask.node, 1 - prog(t, T_FLIP - 0.05, 0.12));
      answer.at(t, T_FLIP + 0.2, 0.035);
    };
  },
};
