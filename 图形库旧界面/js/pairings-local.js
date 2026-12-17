// 用本地字体文件的配对（fonts/ 目录）。可以和 Google Fonts 混搭：local 是本地字重，css 是线上字体。
const H = 'fonts/harmonyos';
const en = (w, name) => ({ family: 'HarmonyOS Sans', weight: w, src: `${H}/HarmonyOS_Sans/HarmonyOS_Sans_${name}.ttf` });
const sc = (w, name) => ({ family: 'HarmonyOS Sans SC', weight: w, src: `${H}/HarmonyOS_Sans_SC/HarmonyOS_Sans_SC_${name}.ttf` });
const cond = (w, name) => ({ family: 'HarmonyOS Sans Condensed', weight: w, src: `${H}/HarmonyOS_Sans_Condensed/HarmonyOS_Sans_Condensed_${name}.ttf` });
// 单独起名的标题字重：只注册一个字重，标题不管要求多粗都用它
const scTitle = (name) => ({ family: 'HarmonyOS Sans SC Title', weight: '1 1000', src: `${H}/HarmonyOS_Sans_SC/HarmonyOS_Sans_SC_${name}.ttf` });
const body = [en(400, 'Regular'), en(500, 'Medium'), sc(400, 'Regular'), sc(500, 'Medium')];
const text = { en: 'HarmonyOS Sans', zh: 'HarmonyOS Sans SC' };

// 开源手写体（SIL OFL 1.1）：小赖字体、悠哉字体，文件在 fonts/xiaolai 和 fonts/yozai
const xiaolai = { family: 'Xiaolai', weight: '1 1000', src: 'fonts/xiaolai/Xiaolai-Regular.ttf' };
const yozai = (w, name) => ({ family: 'Yozai', weight: w, src: `fonts/yozai/Yozai-${name}.ttf` });

const songchi = (w, name) => ({ family: 'Songchi Hand', weight: w, src: `fonts/songchi/SongchiHand-${name}.ttf` });

const sketch = (w, name) => ({ family: 'Songchi Sketch', weight: w, src: `fonts/songchi/SongchiSketch-${name}.ttf` });

export const handPairings = [
  {
    id: 'hand-sketch', name: '松弛手绘', vibe: '自制：原创手绘英文数字，配松弛手写中文', kind: 'hand',
    display: { en: 'Songchi Sketch', zh: 'Songchi Hand', weight: 400 }, text: { en: 'Songchi Sketch', zh: 'Songchi Hand' },
    css: [], local: [sketch(300, 'Light'), sketch(400, 'Regular'), songchi(300, 'Light'), songchi(400, 'Regular')],
  },
  {
    id: 'hand-songchi', name: '松弛手写', vibe: '自制：每个字高低大小略有不同，像随手写的', kind: 'hand',
    display: { en: 'Songchi Hand', zh: 'Songchi Hand', weight: 400 }, text: { en: 'Songchi Hand', zh: 'Songchi Hand' },
    css: [], local: [songchi(300, 'Light'), songchi(400, 'Regular')],
  },
  {
    id: 'hand-yozai', name: '细笔手写', vibe: '细线钢笔字，干净松弛，最接近参考图的粗细', kind: 'hand',
    display: { en: 'Yozai', zh: 'Yozai', weight: 400 }, text: { en: 'Yozai', zh: 'Yozai' },
    css: [], local: [yozai(300, 'Light'), yozai(400, 'Regular'), yozai(500, 'Medium')],
  },
  {
    id: 'hand-yozai-light', name: '极细手写', vibe: '标题也用最细的一档，更轻更淡', kind: 'hand',
    display: { en: 'Yozai', zh: 'Yozai', weight: 300 }, text: { en: 'Yozai', zh: 'Yozai' },
    css: [], local: [yozai(300, 'Light'), yozai(400, 'Regular'), yozai(500, 'Medium')],
  },
  {
    id: 'hand-xiaolai', name: '圆头马克笔', vibe: '粗一些的圆头笔迹，童趣最足', kind: 'hand',
    display: { en: 'Xiaolai', zh: 'Xiaolai', weight: 400 }, text: { en: 'Xiaolai', zh: 'Xiaolai' },
    css: [], local: [xiaolai],
  },
  {
    id: 'hand-indie', name: '歪扭英文', vibe: '英文换成更歪扭的手写体，中文用细笔', kind: 'hand',
    display: { en: 'Indie Flower', zh: 'Yozai', weight: 400 }, text: { en: 'Coming Soon', zh: 'Yozai' },
    css: ['Indie+Flower', 'Coming+Soon'], local: [yozai(300, 'Light'), yozai(400, 'Regular'), yozai(500, 'Medium')],
  },
];

export const localPairings = [
  {
    id: 'harmony', name: '鸿蒙标准', vibe: '标题正文全用鸿蒙，粗体标题，最干净', kind: 'harmony',
    display: { en: 'HarmonyOS Sans', zh: 'HarmonyOS Sans SC', weight: 700 }, text,
    css: [], local: [...body, en(700, 'Bold'), sc(700, 'Bold')],
  },
  {
    id: 'harmony-light', name: '鸿蒙纤细', vibe: '细体大标题，发布会式的留白感', kind: 'harmony',
    display: { en: 'HarmonyOS Sans', zh: 'HarmonyOS Sans SC', weight: 300 }, text,
    css: [], local: [...body, en(300, 'Light'), sc(300, 'Light')],
  },
  {
    id: 'harmony-black', name: '鸿蒙重磅', vibe: '最粗字重做标题，数字冲击力强', kind: 'harmony',
    display: { en: 'HarmonyOS Sans', zh: 'HarmonyOS Sans SC', weight: 900 }, text,
    css: [], local: [...body, en(900, 'Black'), sc(900, 'Black')],
  },
  {
    id: 'harmony-condensed', name: '鸿蒙窄体', vibe: '英文和数字用窄体，更紧凑有力', kind: 'harmony',
    display: { en: 'HarmonyOS Sans Condensed', zh: 'HarmonyOS Sans SC', weight: 700 }, text,
    css: [], local: [...body, cond(700, 'Bold'), sc(700, 'Bold')],
  },
  {
    id: 'harmony-serif-en', name: '衬线混排', vibe: '英文数字用衬线，中文用鸿蒙中黑', kind: 'harmony',
    display: { en: 'Instrument Serif', zh: 'HarmonyOS Sans SC Title', weight: 400 }, text,
    css: ['Instrument+Serif'], local: [...body, scTitle('Medium')],
  },
  {
    id: 'harmony-song', name: '宋体标题', vibe: '标题保留原片衬线，正文换成鸿蒙', kind: 'harmony',
    display: { en: 'Instrument Serif', zh: 'Noto Serif SC', weight: 400 }, text,
    css: ['Instrument+Serif', 'Noto+Serif+SC:wght@600'], local: [...body],
  },
  {
    id: 'harmony-mono', name: '代码点缀', vibe: '英文数字用等宽体，中文用鸿蒙粗体', kind: 'harmony',
    display: { en: 'JetBrains Mono', zh: 'HarmonyOS Sans SC', weight: 700 }, text,
    css: ['JetBrains+Mono:wght@700'], local: [...body, sc(700, 'Bold')],
  },
];
