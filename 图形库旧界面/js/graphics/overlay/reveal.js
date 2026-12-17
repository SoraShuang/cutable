import { el, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, flip, blurFx, blurOut } from '../../motion.js';

// 问号揭晓：左边逐词抛出问题，右边一个问号图标；揭晓时图标翻面，答案以大号主色字打出。
// 参考片 0:57–1:01。
export default {
  id: 'o-reveal',
  name: '问号揭晓',
  en: 'Question reveal',
  category: '口播叠加',
  duration: 5.0,
  notes: '问题约 0.25 秒一词，问号在第一行说完时弹出。问题说完后留 0.5 秒悬念再翻面（0.3 秒），答案在翻到正面时开始打字。揭晓后停 1.5 秒退场。',
  props: { lines: ['SO WHICH TOOL', 'SHOULD YOU PICK?'], answer: 'NOTEBOOK', glyph: 'folder' },
  zh: { lines: ['那到底', '该选哪个工具？'], answer: '笔记本', glyph: 'folder' },

  build(svg, p = this.props) {
    const sc = overlay(svg), X = 108, MAX = 640, STEP = 0.25, KX = 1540, KY = 430;
    const out = el('g', {}), titles = el('g', { filter: `url(#${sc.ids.halo})` });
    out.append(titles);
    sc.content.append(out);
    let start = 0.2;
    const lines = p.lines.map((str, i) => {
      const r = reveal(titles, str, { unit: 'word', x: X, y: 270 + i * 72, size: 54, weight: 600, max: MAX });
      const row = { r, start };
      start += r.n * STEP;
      return row;
    });
    const T_Q = lines[1]?.start ?? 0.4, T_FLIP = start + 0.5, T_OUT = T_FLIP + 1.9;
    const answer = reveal(titles, p.answer, { x: X, y: 270 + p.lines.length * 72 + 110, size: 150, font: 'display', fill: 'var(--accent)', max: MAX });
    const q = tile(sc, { glyph: 'question', size: 260, tone: 'dark', ring: true });
    const a = tile(sc, { glyph: p.glyph, size: 260 });
    q.lit(1); a.lit(1);
    out.append(q.g, a.g);
    const fx = blurFx(sc);

    return (t) => {
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT, 0.3)));
      for (const { r, start: s } of lines) r.at(t, s, STEP, 0.6);
      const k = pop(t, T_Q), f = flip(prog(t, T_FLIP, 0.3, ease.inOutCubic));
      place(q.g, KX, KY, { s: k.s, rot: k.rot, sx: f.sx, sy: f.sy });
      place(a.g, KX, KY, { sx: f.sx, sy: f.sy });
      show(q.g, f.back ? 0 : k.o);
      show(a.g, f.back ? 1 : 0);
      q.flash(k.flash);
      a.flash(Math.sin(Math.PI * prog(t, T_FLIP + 0.15, 0.6, ease.linear)));
      answer.at(t, T_FLIP + 0.15, 0.03);
      show(out, blurOut(fx, out, t, T_OUT));
    };
  },
};
