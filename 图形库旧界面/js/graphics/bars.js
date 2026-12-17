import { el, text, scene, prog, ease, show, move, lerp, fmtInt } from '../engine.js';

// 横条对比 + 大数字：不要卡片，几根描边的横条从一条竖轴上长出来，数字写在条的末端；
// 最重要的那根留到最后，数字大一倍。适合「之前多少、之后多少」这种一句话结论。
// 版式参考：平铺底色、衬线大数字、左侧行名、底部来源一行小字（和「面积走势与大数字」是一套）。
export default {
  id: 'bars',
  name: '横条对比与大数字',
  en: 'Bar comparison with headline number',
  category: '数据对比',
  duration: 5.4,
  poster: 4.6,
  notes: '普通横条每 0.5 秒出一根，边长边计数；重点那根等到 2.2 秒的重音才长出来，落定时数字顶一下。配「纸张」配色 + 纯色背景最接近参考图。',
  props: {
    title: 'First drafts approved without edits', unit: '%', hi: 1,
    rows: [['Before', 65], ['After', 78]],
    source: 'Source: illustrative numbers',
  },
  zh: {
    title: '初稿一次通过的比例', unit: '%', hi: 1,
    rows: [['之前', 65], ['之后', 78]],
    source: '来源：示意数据',
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    // 右边 1721 起是人脸窗位，最长的条画到 1620 为止
    const X = 120, AX = 372, X1 = 1620, TOP = 258, BOTTOM = 862, n = p.rows.length;
    const GAP = n > 3 ? 28 : 58, RH = (BOTTOM - TOP - GAP * (n - 1)) / n;
    const max = Math.max(...p.rows.map((r) => r[1]));
    const unit = p.unit ?? '';

    const title = text(c, p.title, { x: X, y: 178, size: 66, font: 'display', max: 1500 });
    const source = text(c, p.source, { x: X, y: 1012, size: 23, fill: 'var(--ink-2)', max: 1400 });

    // 数字跟着条的末端走，条还很短时不能冲到竖轴左边去
    const cid = `${sc.ids.bg}-bars`;
    sc.defs.append(el('clipPath', { id: cid }, el('rect', { x: AX, y: 0, width: 1920 - AX, height: 1080 })));
    const nums = el('g', { 'clip-path': `url(#${cid})` });

    let order = 0;
    const rows = p.rows.map(([label, value], i) => {
      const y = TOP + i * (RH + GAP), hi = i === p.hi, w = (X1 - AX) * value / max;
      const cap = text(c, label, { x: X, y: y + RH / 2 + 22, size: Math.min(66, RH * 0.42), font: 'display', max: AX - X - 28 });
      const rect = el('rect', { x: AX, y, width: 0, height: RH, rx: 3, 'stroke-width': 4, 'stroke-linejoin': 'round', style: { fill: 'var(--card-a)', stroke: 'var(--ink)' } });
      c.append(rect);
      const size = RH * (hi ? 0.86 : 0.46), pad = hi ? 46 : 50;
      const holder = el('g', {});
      const num = text(holder, `${fmtInt(value)}${unit}`, { y: y + RH / 2 + size * 0.34, size, font: 'display', anchor: 'end', max: Math.max(120, w - pad * 2) });
      nums.append(holder);
      return { cap, rect, holder, num, value, w, pad, hi, cy: y + RH / 2, at: hi ? null : 0.9 + 0.5 * order++, shown: '' };
    });
    for (const r of rows) if (r.hi) r.at = Math.max(2.2, 0.9 + 0.5 * order + 0.5);
    c.append(nums);
    // 竖轴压在条的左边线上面
    const axis = el('line', { x1: AX, x2: AX, y1: TOP - 22, y2: TOP - 22, 'stroke-width': 5, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } });
    c.append(axis);

    return (t) => {
      sc.enter(t);
      show(title, prog(t, 0.25, 0.35)); move(title, 0, (1 - prog(t, 0.25, 0.45)) * 14);
      show(source, prog(t, 0.5, 0.4));
      axis.setAttribute('y2', lerp(TOP - 22, BOTTOM + 22, prog(t, 0.4, 0.5, ease.inOutCubic)));
      for (const r of rows) {
        const dur = r.hi ? 1.0 : 0.8, g = prog(t, r.at, dur, ease.outQuint);
        const w = r.w * g;
        show(r.cap, prog(t, r.at - 0.25, 0.3)); move(r.cap, (1 - prog(t, r.at - 0.25, 0.4)) * -12, 0);
        r.rect.setAttribute('width', w);
        show(r.rect, w > 2 ? 1 : 0);
        const s = `${fmtInt(r.value * g)}${unit}`;
        if (s !== r.shown) { r.shown = s; r.num.textContent = s; }
        // 重点数字落定时以右端为支点顶一下
        const bump = r.hi ? 1 + 0.06 * Math.sin(Math.PI * prog(t, r.at + dur * 0.55, 0.4, ease.linear)) : 1;
        const x = AX + w - r.pad;
        r.holder.setAttribute('transform', `translate(${x} ${r.cy}) scale(${bump}) translate(0 ${-r.cy})`);
        show(r.holder, prog(t, r.at + 0.05, 0.2));
      }
    };
  },
};
