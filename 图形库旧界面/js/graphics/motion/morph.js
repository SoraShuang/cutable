import { el, text, scene, prog, ease, show, lerp } from '../../engine.js';
import { reveal, fly, blurFx } from '../../motion.js';

// 共享元素变形：气泡里被高亮的词飘出来，变成下一个标题里的主色词。
// 参考片 0:29，iMessage 气泡里的关键词飞出去变成标题卡的一部分。
export default {
  id: 'm-morph',
  name: '共享元素变形',
  en: 'Shared-element morph',
  category: '动效基础件',
  duration: 5.2,
  notes: '基础件 fly()。前一个图形退场时留下一个元素不走，它边移动边放大，落进后一个图形里；两个图形要放在同一个合成里做。飞行 0.55 秒，途中略微上拱。',
  props: { word: 'Focus', rest: ' has completely changed how we work.', lead: 'Deep ', sub: 'Habit of the year' },
  zh: { word: '专注', rest: '彻底改变了我们的工作方式。', lead: '深度', sub: '年度习惯' },

  build(svg, p = this.props) {
    const sc = scene(svg);
    const c = sc.content, CX = 891, BX = 320, BY = 300, S1 = 48, S2 = 180, PAD = 36, TY = 610, MAX = 1180;

    const bubble = el('g', {});
    const box = el('rect', { x: BX, y: BY, rx: 36, 'stroke-width': 1.5, style: { fill: 'var(--card-a)', stroke: 'var(--ink-4)' } });
    const chip = el('rect', { rx: 10, style: { fill: 'var(--accent)' } });
    bubble.append(box, chip);
    const rest = text(bubble, p.rest, { size: S1, weight: 500 });
    rest.style.whiteSpace = 'pre';
    c.append(bubble);

    const lead = text(c, p.lead, { y: TY, size: S2, weight: 600 });
    lead.style.whiteSpace = 'pre';
    // 飞行的词按 100 号字画在原点，靠缩放决定大小
    const word = text(c, p.word, { x: 0, y: 0, size: 100, weight: 600 });
    const sub = reveal(c, p.sub, { unit: 'word', x: CX, y: TY + 110, size: 46, anchor: 'middle', fill: 'var(--ink-2)', max: MAX });
    const fx = blurFx(sc);
    let m = null;

    // 所有位置都依赖文字宽度，等字体就绪、第一次画的时候再量
    function measure() {
      const w100 = word.getComputedTextLength();
      const wordW = w100 * S1 / 100;
      const bw = PAD * 2 + wordW + rest.getComputedTextLength(), bh = S1 * 2;
      const base = BY + bh / 2 + S1 * 0.34;
      box.setAttribute('width', bw); box.setAttribute('height', bh);
      rest.setAttribute('x', BX + PAD + wordW); rest.setAttribute('y', base);
      for (const [k, v] of Object.entries({ x: BX + PAD - 10, y: base - S1 * 0.95, width: wordW + 20, height: S1 * 1.3 })) chip.setAttribute(k, v);

      const f = Math.min(1, MAX / (lead.getComputedTextLength() + w100 * S2 / 100));
      const s2 = S2 * f;
      lead.setAttribute('font-size', s2);
      const leadW = lead.getComputedTextLength();
      const tx = CX - (leadW + w100 * s2 / 100) / 2;
      lead.setAttribute('x', tx);
      return {
        from: { x: BX + PAD, y: base, s: S1 / 100 },
        to: { x: tx + leadW, y: TY, s: s2 / 100 },
        pivot: [BX + bw / 2, BY + bh / 2],
      };
    }

    return (t) => {
      sc.enter(t);
      m ??= measure();
      const [px, py] = m.pivot;
      const inK = prog(t, 0.4, 0.28, ease.outBack);
      const outK = prog(t, 2.25, 0.35, ease.inCubic);
      const s = lerp(0.88, 1, inK);
      bubble.setAttribute('transform', `translate(${px} ${py + outK * 280}) scale(${s}) translate(${-px} ${-py})`);
      fx(bubble, outK * 12);
      const vis = prog(t, 0.4, 0.18);
      show(bubble, vis * (1 - outK));

      // 高亮：底色块淡入，词换成主色
      const hi = prog(t, 1.2, 0.2);
      show(chip, 0.24 * hi * (1 - prog(t, 2.2, 0.15)));
      word.style.fill = hi > 0.5 ? 'var(--accent)' : 'var(--ink)';

      show(word, vis);
      fly(word, m.from, m.to, prog(t, 2.2, 0.55, ease.inOutCubic), 50);

      const leadK = prog(t, 2.6, 0.3);
      show(lead, leadK);
      lead.setAttribute('transform', `translate(${(1 - leadK) * -24} 0)`);
      sub.at(t, 3.05, 0.22);
    };
  },
};
