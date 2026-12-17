import { el, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, line, flip, blurFx, blurOut } from '../../motion.js';

// 环绕轨道：一圈轨道套在人物身上，小图标沿着转，转到后半圈时被人挡住；右上的卡片翻面揭晓。
// 参考片 0:47.5–0:51.5。后半圈画在 sc.behind 里——实拍合成时这一层要放到抠出的人像后面。
export default {
  id: 'o-orbit',
  name: '环绕轨道',
  en: 'Orbit ring',
  category: '口播叠加',
  duration: 5.6,
  notes: '轨道 0.5 秒从两端同时画出，小图标依次弹上轨道并一直转。右上卡片 2.6 秒翻面（0.3 秒），标签重打。注意：要做出「被人挡住」需要人像抠图，导出时前后两层要分开；不抠图就把 behind 层整个关掉。',
  props: { ask: 'One person', answer: 'A whole team', glyph: 'bot', around: ['code', 'chart', 'mail'] },
  zh: { ask: '一个人', answer: '一整个团队', glyph: 'bot', around: ['code', 'chart', 'mail'] },

  build(svg, p = this.props) {
    const sc = overlay(svg), CX = 960, CY = 690, RX = 640, RY = 170, T_OUT = 4.7;
    const KX = 1560, KY = 300, T_FLIP = 2.6;
    const back = el('g', {}), front = el('g', {});
    sc.behind.append(back);
    sc.content.append(front);
    const ringBack = line(back, `M${CX - RX} ${CY}A${RX} ${RY} 0 0 1 ${CX + RX} ${CY}`, { width: 5 });
    const ringFront = line(front, `M${CX + RX} ${CY}A${RX} ${RY} 0 0 1 ${CX - RX} ${CY}`, { width: 5 });
    const riders = p.around.map((glyph, i) => {
      const mk = (layer) => {
        const tl = tile(sc, { glyph, size: 110, tone: 'dark', ring: true });
        tl.lit(1);
        layer.append(tl.g);
        return tl;
      };
      return { b: mk(back), f: mk(front), phase: 0.5 + i * 2 * Math.PI / p.around.length };
    });

    const card = el('g', {}), labels = el('g', { filter: `url(#${sc.ids.halo})` });
    const q = tile(sc, { glyph: 'person', size: 210, tone: 'light' });
    const a = tile(sc, { glyph: p.glyph, size: 210 });
    q.lit(1); a.lit(1);
    card.append(q.g, a.g, labels);
    front.append(card);
    const lab = { x: KX, y: KY + 180, size: 46, weight: 600, anchor: 'middle', max: 520 };
    const ask = reveal(labels, p.ask, lab);
    const answer = reveal(labels, p.answer, lab);
    const fxB = blurFx(sc), fxF = blurFx(sc);

    return (t) => {
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT, 0.3)));
      const ring = prog(t, 0.3, 0.5, ease.inOutCubic);
      ringBack.set(0, ring, false);
      ringFront.set(0, ring, false);
      riders.forEach((r, i) => {
        const ang = r.phase + (t - 0.8) * 1.1, behind = Math.sin(ang) < 0;
        const k = pop(t, 0.75 + i * 0.14);
        // 近大远小：转到后面时缩到 0.8
        const depth = 0.9 + 0.1 * Math.sin(ang);
        for (const tl of [r.b, r.f]) {
          place(tl.g, CX + RX * Math.cos(ang), CY + RY * Math.sin(ang), { s: k.s * depth, rot: k.rot });
          tl.flash(k.flash);
        }
        show(r.b.g, behind ? k.o : 0);
        show(r.f.g, behind ? 0 : k.o);
      });

      const kq = pop(t, 1.3), f = flip(prog(t, T_FLIP, 0.3, ease.inOutCubic));
      place(q.g, KX, KY, { s: kq.s, rot: kq.rot, sx: f.sx, sy: f.sy });
      place(a.g, KX, KY, { sx: f.sx, sy: f.sy });
      show(q.g, f.back ? 0 : kq.o);
      show(a.g, f.back ? 1 : 0);
      q.flash(kq.flash);
      a.flash(Math.sin(Math.PI * prog(t, T_FLIP + 0.15, 0.6, ease.linear)));
      ask.at(t, 1.45, 0.035);
      show(ask.node, 1 - prog(t, T_FLIP - 0.05, 0.12));
      answer.at(t, T_FLIP + 0.2, 0.035);

      show(back, blurOut(fxB, back, t, T_OUT));
      show(front, blurOut(fxF, front, t, T_OUT));
    };
  },
};
