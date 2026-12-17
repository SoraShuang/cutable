import { el, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, place, blurFx, blurOut } from '../../motion.js';

// 逐词字幕 + 大关键词：两行小字跟着口播出，说到重点时打出大号主色词，右侧图标同时点亮。
// 参考片 0:33.7–0:35.7「WHERE YOU SHOULD / ACTUALLY BE USING / NEON」。
export default {
  id: 'o-caption',
  name: '字幕与关键词',
  en: 'Caption with keyword',
  category: '口播叠加',
  duration: 3.8,
  notes: '小字约 0.25 秒一词（正式用时换成 atTimes 对口播）。图标先以占位出现，等关键词打出的那一刻点亮；0.9 秒后所有东西一起模糊退场。',
  props: { lines: ['WHERE YOU SHOULD', 'ACTUALLY BE'], key: 'STARTING', glyph: 'spark' },
  zh: { lines: ['你真正应该', '开始的地方是'], key: '今天', glyph: 'spark' },

  build(svg, p = this.props) {
    const sc = overlay(svg), X = 108, MAX = 640, STEP = 0.25, TX = 1560, TY = 380;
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
    const T_KEY = start + 0.05, T_OUT = T_KEY + 1.2;
    const key = reveal(titles, p.key, { x: X, y: 270 + p.lines.length * 72 + 110, size: 150, font: 'display', fill: 'var(--accent)', max: MAX });
    const tl = tile(sc, { glyph: p.glyph, size: 170, tone: 'dark', ring: true });
    out.append(tl.g);
    const fx = blurFx(sc);

    return (t) => {
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT, 0.3)));
      for (const { r, start: s } of lines) r.at(t, s, STEP, 0.6);
      key.at(t, T_KEY, 0.03);
      const bump = Math.sin(Math.PI * prog(t, T_KEY, 0.4, ease.linear));
      tl.lit(prog(t, T_KEY, 0.12));
      tl.flash(bump);
      place(tl.g, TX, TY, { s: 1 + 0.08 * bump });
      tl.g.style.opacity = prog(t, T_KEY - 0.55, 0.2);
      show(out, blurOut(fx, out, t, T_OUT));
    };
  },
};
