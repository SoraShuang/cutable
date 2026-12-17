import { el, overlay, prog, ease, show } from '../../engine.js';
import { reveal, tile, pop, place, line, blurFx, blurOut } from '../../motion.js';

// 关键词 + 辐射网络：左边大关键词打出并画下划线，右边一个中心图标向四周连出几条线，线到哪节点亮到哪。
// 参考片 0:52–0:55.4（「CODING」大字 + 橙色下划线 + 代码图标，随后展开成网络）。
export default {
  id: 'o-network',
  name: '关键词与网络',
  en: 'Keyword with network',
  category: '口播叠加',
  duration: 5.0,
  notes: '关键词逐字母打出，下划线 0.3 秒从左画到右。中心图标弹出后，连线每 0.12 秒发出一条（各 0.35 秒画完），线头到达时节点弹出。4.1 秒整体模糊退场。',
  props: { kicker: 'IT STARTS WITH', key: 'CODING', hub: 'code', nodes: ['chat', 'chart', 'mail', 'search', 'folder'] },
  zh: { kicker: '一切从这里开始', key: '写代码', hub: 'code', nodes: ['chat', 'chart', 'mail', 'search', 'folder'] },

  build(svg, p = this.props) {
    const sc = overlay(svg), X = 108, MAX = 640, HX = 1530, HY = 520, R = 300, T_OUT = 4.1;
    const out = el('g', {}), titles = el('g', { filter: `url(#${sc.ids.halo})` });
    const underBox = el('g', {}), wires = el('g', {});
    out.append(titles, underBox, wires);
    sc.content.append(out);
    const kicker = reveal(titles, p.kicker, { unit: 'word', x: X, y: 300, size: 44, weight: 600, ls: 1.5, max: MAX });
    const key = reveal(titles, p.key, { x: X, y: 460, size: 170, font: 'display', fill: 'var(--accent)', max: MAX });
    const T_KEY = 0.2 + kicker.n * 0.17, T_UNDER = T_KEY + key.n * 0.035 + 0.05, T_HUB = T_UNDER + 0.2;

    // 节点均匀摆在中心周围，起始角偏一点，避免正上正下太呆
    const nodes = p.nodes.map((glyph, i) => {
      const ang = -Math.PI / 2 + 0.35 + i * 2 * Math.PI / p.nodes.length;
      const x = HX + R * Math.cos(ang), y = HY + R * 0.92 * Math.sin(ang);
      const wire = line(wires, `M${HX} ${HY}L${x.toFixed(1)} ${y.toFixed(1)}`, { width: 4 });
      const tl = tile(sc, { glyph, size: 110, tone: 'dark', ring: true });
      tl.lit(1);
      return { wire, tl, x, y, at: T_HUB + 0.3 + i * 0.12 };
    });
    for (const nd of nodes) out.append(nd.tl.g);
    const hub = tile(sc, { glyph: p.hub, size: 170 });
    hub.lit(1);
    out.append(hub.g);
    const fx = blurFx(sc);
    let under = null;

    return (t) => {
      // 下划线的长度要等标题排好版才知道，第一次画的时候再量
      if (!under) under = line(underBox, `M${X} 500H${X + key.node.getComputedTextLength()}`, { width: 10 });
      sc.dim(0.3 * prog(t, 0, 0.3) * (1 - prog(t, T_OUT, 0.3)));
      kicker.at(t, 0.2, 0.17);
      key.at(t, T_KEY, 0.035);
      under.set(0, prog(t, T_UNDER, 0.3), false);

      const kh = pop(t, T_HUB);
      place(hub.g, HX, HY, kh);
      hub.flash(kh.flash);
      show(hub.g, kh.o);
      for (const nd of nodes) {
        nd.wire.set(0, prog(t, nd.at, 0.35, ease.inOutCubic));
        const k = pop(t, nd.at + 0.3);
        place(nd.tl.g, nd.x, nd.y, k);
        nd.tl.flash(k.flash);
        show(nd.tl.g, k.o);
      }
      show(out, blurOut(fx, out, t, T_OUT));
    };
  },
};
