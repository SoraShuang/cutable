import { el, scene, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, line, arcPath } from '../../motion.js';

// 画线：下划线、A→B 弧线、环绕轨道，三种线都是「画出来」的。
// 参考片 0:52 的下划线、0:18 的切换弧线、0:48 的轨道环。
export default {
  id: 'm-line',
  name: '画线',
  en: 'Line draw',
  category: '动效基础件',
  duration: 7.0,
  notes: '基础件 line()。下划线 0.3 秒从左画到右；弧线 0.7 秒画到对面、对面图标亮起后从尾部收走；轨道环 0.5 秒从两端同时画出，小点沿轨道转，转到后半圈时被图标挡住。',
  props: { title: 'CODING', from: 'Before', to: 'After' },
  zh: { title: '写代码', from: '之前', to: '之后' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, X = 300, AX = 470, BX = 1240, CY = 690, SIZE = 150;

    const title = reveal(c, p.title, { x: X, y: 370, size: 150, font: 'display', max: 1000 });
    const underBox = el('g', {});
    c.append(underBox);

    const arc = line(c, arcPath(AX + 90, CY - 50, BX - 90, CY - 50, 105));
    const RX = 215, RY = 62;
    const ringBack = line(c, `M${BX - RX} ${CY}A${RX} ${RY} 0 0 1 ${BX + RX} ${CY}`);
    const dotsBack = el('g', {});
    c.append(dotsBack);

    const a = tile(sc, { glyph: 'chat', size: SIZE, tone: 'light' });
    const b = tile(sc, { glyph: 'spark', size: SIZE });
    a.lit(1);
    c.append(a.g, b.g);
    const labA = reveal(c, p.from, { x: AX, y: CY + 140, size: 34, weight: 500, anchor: 'middle', max: 260 });
    const labB = reveal(c, p.to, { x: BX, y: CY + 140, size: 34, weight: 500, anchor: 'middle', max: 260 });

    const ringFront = line(c, `M${BX + RX} ${CY}A${RX} ${RY} 0 0 1 ${BX - RX} ${CY}`);
    const dotsFront = el('g', {});
    c.append(dotsFront);
    const dot = () => el('circle', { r: 13, 'stroke-width': 3, style: { fill: 'var(--accent)', stroke: 'var(--bg-c)' } });
    const dots = [0, 1, 2].map((i) => {
      const back = dot(), front = dot();
      dotsBack.append(back); dotsFront.append(front);
      return { back, front, phase: i * 2 * Math.PI / 3 };
    });

    const T_UNDER = 0.4 + title.n * 0.04 + 0.05;
    let under = null;

    return (t) => {
      sc.enter(t);
      // 下划线的长度要等标题排好版才知道，第一次画的时候再量
      if (!under) under = line(underBox, `M${X} 404H${X + title.node.getComputedTextLength()}`, { width: 9 });
      title.at(t, 0.4, 0.04);
      under.set(0, prog(t, T_UNDER, 0.3), false);

      const ka = pop(t, 1.3);
      place(a.g, AX, CY, ka);
      a.flash(ka.flash);
      show(a.g, ka.o * (1 - 0.6 * prog(t, 2.45, 0.3)));
      labA.at(t, 1.45, 0.035);

      show(b.g, prog(t, 1.3, 0.3));
      const lit = prog(t, 2.35, 0.2);
      const bump = Math.sin(Math.PI * prog(t, 2.35, 0.4, ease.linear));
      b.lit(lit);
      b.flash(bump);
      place(b.g, BX, CY, { s: 1 + 0.08 * bump });
      labB.at(t, 2.45, 0.035);

      // 弧线：画到对面，再从尾部收走
      arc.set(prog(t, 2.55, 0.35, ease.inCubic), prog(t, 1.7, 0.7, ease.inOutCubic));

      // 轨道环：前后两半同时画，小点在后半圈时放到图标后面那层
      const ring = prog(t, 3.3, 0.5, ease.inOutCubic);
      ringBack.set(0, ring, false);
      ringFront.set(0, ring, false);
      dots.forEach((d, i) => {
        const ang = d.phase + (t - 3.6) * 1.7;
        const behind = Math.sin(ang) < 0;
        const s = pop(t, 3.7 + i * 0.12);
        for (const node of [d.back, d.front]) {
          node.setAttribute('cx', BX + RX * Math.cos(ang));
          node.setAttribute('cy', CY + RY * Math.sin(ang));
          node.setAttribute('r', 13 * s.s);
        }
        show(d.back, behind ? s.o : 0);
        show(d.front, behind ? 0 : s.o);
      });
    };
  },
};
