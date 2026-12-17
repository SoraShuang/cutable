import { el, text, scene, prog, ease, show, move, lerp, fmtInt } from '../engine.js';

// 面积走势 + 大数字：不要卡片，一条走势线铺满画面，线下是一块浅色面；
// 起点标一个小数字，终点打一个很大的数字。适合「从多少涨到多少」这种一句话结论。
// 版式参考：平铺底色、衬线大数字、月份轴、底部来源一行小字。
export default {
  id: 'area',
  name: '面积走势与大数字',
  en: 'Area chart with headline number',
  category: '数据对比',
  duration: 6,
  poster: 5,
  notes: '线用 2.6 秒画完，越到后面越快；大数字跟着线头的数值往上跳，线画完时停在终值，对准口播里「涨到了多少」。配「纸张」配色 + 纯色背景最接近参考图。',
  props: {
    title: 'Weekly active users', sub: 'since the public launch',
    points: [2500, 3100, 3000, 3000, 3600, 3900, 4400, 4600, 4900, 5800, 6300, 6900, 7300, 4600, 5200, 5800, 9700, 10000, 14500, 15800, 30000],
    axis: ['May', 'Jun', 'Jul', 'Aug', 'Sep'], from: '~2,500', to: '30,000+',
    source: 'Source: illustrative numbers',
  },
  zh: {
    title: '每周活跃用户', sub: '公开上线以来',
    points: [2500, 3100, 3000, 3000, 3600, 3900, 4400, 4600, 4900, 5800, 6300, 6900, 7300, 4600, 5200, 5800, 9700, 10000, 14500, 15800, 30000],
    axis: ['5月', '6月', '7月', '8月', '9月'], from: '约 2,500', to: '30,000+',
    source: '来源：示意数据',
  },

  build(svg, p = this.props) {
    const sc = scene(svg), c = sc.content;
    // 右边 1721 起是人脸窗位，图画到 1640 为止
    const X0 = 120, X1 = 1640, TOP = 150, BASE = 860, n = p.points.length;
    const max = Math.max(...p.points);
    const pts = p.points.map((v, i) => [lerp(X0, X1, i / (n - 1)), lerp(BASE, TOP, v / max)]);
    // Catmull-Rom 转贝塞尔；控制点不许低于基线，免得陡坡前后鼓出一个包
    const cy = (y) => Math.min(y, BASE - 6);
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 0; i < n - 1; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[i], e = pts[i + 1], f = pts[Math.min(n - 1, i + 2)];
      d += ` C${b[0] + (e[0] - a[0]) / 6} ${cy(b[1] + (e[1] - a[1]) / 6)} ${e[0] - (f[0] - b[0]) / 6} ${cy(e[1] - (f[1] - b[1]) / 6)} ${e[0]} ${e[1]}`;
    }

    const head = el('g', {});
    text(head, p.title, { x: X0, y: 178, size: 66, font: 'display', max: 760 });
    text(head, p.sub, { x: X0, y: 246, size: 44, fill: 'var(--ink-2)', max: 760 });
    c.append(head);

    // 面：用裁剪矩形跟着线头从左往右露出来
    const cid = `${sc.ids.bg}-area`;
    const clip = el('rect', { x: X0, y: 0, width: 0, height: BASE });
    sc.defs.append(el('clipPath', { id: cid }, clip));
    c.append(el('path', { d: `${d} L${X1} ${BASE} L${X0} ${BASE} Z`, 'clip-path': `url(#${cid})`, style: { fill: 'var(--card-a)' } }));
    const line = el('path', { d, fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { stroke: 'var(--ink)' } });
    c.append(line);
    const LEN = line.getTotalLength();
    line.setAttribute('stroke-dasharray', `0 ${LEN + 10}`);
    const dot = el('circle', { r: 16, style: { fill: 'var(--ink)' } });
    c.append(dot);

    const axis = el('g', {});
    axis.append(el('line', { x1: X0 - 24, x2: X1 + 30, y1: BASE, y2: BASE, 'stroke-width': 4, 'stroke-linecap': 'round', style: { stroke: 'var(--ink)' } }));
    p.axis.forEach((s, i) => text(axis, s, { x: lerp(X0, X1 - 110, i / (p.axis.length - 1)), y: BASE + 62, size: 42, max: 200 }));
    text(axis, p.source, { x: X0, y: 1012, size: 23, fill: 'var(--ink-2)', max: 1400 });
    c.append(axis);

    const from = text(c, p.from, { x: X0, y: pts[0][1] - 54, size: 88, font: 'display', max: 420 });
    // 大数字：拆成「前缀 + 数字 + 后缀」，画线时数字跟着线头的数值跳
    const [, pre, num] = p.to.match(/^(\D*)([\d,]+)(.*)$/) ?? [null, '', '', p.to];
    const end = Number(num.replace(/,/g, '')) || 0;
    const to = text(c, p.to, { x: X1 - 120, y: 300, size: 200, font: 'display', anchor: 'end', max: 800 });
    to.style.fontVariantNumeric = 'tabular-nums';
    /** 进度 k（按横向位置）处的数值，在相邻两点之间线性取值。 */
    const valueAt = (k) => {
      const f = k * (n - 1), i = Math.min(n - 2, Math.floor(f));
      return lerp(p.points[i], p.points[i + 1], f - i) / max * end;
    };

    const T0 = 1.1, DUR = 2.6, T1 = T0 + DUR;
    let shown = '';
    return (t) => {
      sc.enter(t);
      show(head, prog(t, 0.25, 0.35)); move(head, 0, (1 - prog(t, 0.25, 0.45)) * 14);
      show(axis, prog(t, 0.45, 0.4));
      show(from, prog(t, 0.8, 0.3)); move(from, 0, (1 - prog(t, 0.8, 0.4, ease.outBack)) * 12);

      // 画线：先慢后快，最后那段陡坡是冲上去的
      const k = prog(t, T0, DUR, ease.inOutCubic);
      const at = line.getPointAtLength(LEN * k);
      line.setAttribute('stroke-dasharray', `${LEN * k} ${LEN + 10}`);
      show(line, k > 0 ? 1 : 0);
      clip.setAttribute('width', Math.max(0, at.x - X0));
      const land = prog(t, T1 - 0.05, 0.45, ease.outBack);
      dot.setAttribute('cx', at.x); dot.setAttribute('cy', at.y);
      dot.setAttribute('r', lerp(9, 16, land));
      show(dot, prog(t, T0, 0.1, ease.linear));

      const s = t >= T1 || !end ? p.to : `${pre}${fmtInt(valueAt((at.x - X0) / (X1 - X0)))}`;
      if (s !== shown) { shown = s; to.textContent = s; }
      show(to, prog(t, T0 + 0.5, 0.4));
      // 落定时以右下角为支点轻轻顶一下
      const bump = 1 + 0.05 * Math.sin(Math.PI * prog(t, T1, 0.4, ease.linear));
      to.setAttribute('transform', `translate(${X1 - 120} 300) scale(${bump}) translate(${120 - X1} -300)`);
    };
  },
};
