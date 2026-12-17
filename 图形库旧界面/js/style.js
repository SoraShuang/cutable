// 风格系统：配色、背景、卡片样式、字体配对、示例语言。
// 图形只引用 CSS 变量和 current 里的开关，所以换风格不用改任何图形代码。

const KEY = 'graphics-library-style-v1';

// ---------- 配色 ----------
const dark = ({ bg, card, ink, line, accent, accentInk, surf }) => ({
  '--bg-a': bg[0], '--bg-b': bg[1], '--bg-c': bg[2], '--bg-d': bg[3],
  '--card-a': card[0], '--card-b': card[1], '--card-line': 'rgba(255,255,255,0.07)',
  '--ink': ink[0], '--ink-2': ink[1], '--ink-3': ink[2], '--ink-4': ink[3],
  '--line': line, '--hi': '#ffffff',
  '--accent': accent, '--accent-ink': accentInk,
  '--dot': ink[1], '--dot-hi': accent,
  '--track-a': card[0], '--track-b': accent,
  '--fun-1': surf[0], '--fun-2': surf[1], '--fun-3': surf[2],
  '--node': accent, '--node-ink': accentInk,
  '--shadow': '0.45', '--glow': accent,
  '--wipe-a': accent, '--wipe-b': ink[0],
});

export const palettes = [
  { id: 'graphite', name: '石墨', note: '原片的灰阶', swatch: ['#191919', '#2d2d2d', '#f1f1f1'], tokens: {} },
  { id: 'amber', name: '琥珀', note: '暖黑配琥珀黄', swatch: ['#1b1610', '#2e261b', '#f2a93b'],
    tokens: dark({ bg: ['#241d14', '#1b1610', '#120f0b', '#0c0a07'], card: ['#2e261b', '#1a150f'], ink: ['#f6efe4', '#d3c7b4', '#978b78', '#5e5546'], line: '#3a3125', accent: '#f2a93b', accentInk: '#1a1206', surf: ['#75654c', '#574a37', '#3d3427'] }) },
  { id: 'vermilion', name: '朱砂', note: '墨黑配中国红', swatch: ['#171413', '#2a2523', '#e5432f'],
    tokens: dark({ bg: ['#1f1b19', '#171413', '#100e0d', '#0a0908'], card: ['#2a2523', '#171413'], ink: ['#f5efe8', '#d2c8bd', '#958a7f', '#5a5149'], line: '#38302c', accent: '#e5432f', accentInk: '#fff4ee', surf: ['#6d605a', '#514742', '#39322f'] }) },
  { id: 'coral', name: '珊瑚', note: '暖棕配珊瑚粉', swatch: ['#1c1312', '#322221', '#ff7a66'],
    tokens: dark({ bg: ['#261a19', '#1c1312', '#130d0c', '#0c0807'], card: ['#322221', '#1b1211'], ink: ['#fbefec', '#dcc6c1', '#a08a85', '#62504c'], line: '#3d2a28', accent: '#ff7a66', accentInk: '#2a0b06', surf: ['#7a5852', '#5b413c', '#402d2a'] }) },
  { id: 'signal', name: '信号', note: '炭黑配荧光黄绿', swatch: ['#141611', '#24271e', '#c8f031'],
    tokens: dark({ bg: ['#1b1d17', '#141611', '#0e0f0b', '#080906'], card: ['#24271e', '#141611'], ink: ['#f3f6ea', '#cbd1bc', '#8e9580', '#555a49'], line: '#30342a', accent: '#c8f031', accentInk: '#141a00', surf: ['#636b4f', '#4a503b', '#34392a'] }) },
  { id: 'mint', name: '薄荷', note: '墨绿配薄荷', swatch: ['#0e1916', '#1b2c27', '#5fe3b0'],
    tokens: dark({ bg: ['#13211d', '#0e1916', '#0a120f', '#060b09'], card: ['#1b2c27', '#0f1916'], ink: ['#ecf7f2', '#c0d4cb', '#82978e', '#47584f'], line: '#24382f', accent: '#5fe3b0', accentInk: '#04231a', surf: ['#4b6f62', '#38544a', '#283c35'] }) },
  { id: 'ocean', name: '深海', note: '藏青配青蓝', swatch: ['#0b1924', '#16303f', '#39c6e8'],
    tokens: dark({ bg: ['#0f2230', '#0b1924', '#07111a', '#040a10'], card: ['#16303f', '#0b1a24'], ink: ['#e9f6fb', '#bcd3dd', '#7f99a5', '#445b66'], line: '#1d3a4a', accent: '#39c6e8', accentInk: '#03222c', surf: ['#3f6a7c', '#2f5060', '#213946'] }) },
  { id: 'electric', name: '电光', note: '午夜蓝配电光蓝', swatch: ['#0f1420', '#1d2538', '#4d8dff'],
    tokens: dark({ bg: ['#141a2a', '#0f1420', '#0a0e17', '#06080f'], card: ['#1d2538', '#10151f'], ink: ['#eef2fb', '#c3cbdc', '#8690a6', '#4b5468'], line: '#27304a', accent: '#4d8dff', accentInk: '#04102b', surf: ['#4d5b80', '#3a4563', '#293148'] }) },
  { id: 'paper', name: '纸张', note: '米白纸面配橙红', swatch: ['#f1ebdf', '#fffdf8', '#e2582a'],
    tokens: {
      '--bg-a': '#f8f3ea', '--bg-b': '#f1ebdf', '--bg-c': '#e9e2d3', '--bg-d': '#e0d8c7',
      '--card-a': '#fffdf8', '--card-b': '#f6f1e6', '--card-line': 'rgba(40,30,10,0.10)',
      '--ink': '#1d1a15', '--ink-2': '#4a443a', '--ink-3': '#8a8172', '--ink-4': '#b8ae9c',
      '--line': '#d9d0bf', '--hi': '#000000',
      '--accent': '#e2582a', '--accent-ink': '#fff8f0',
      '--dot': '#4a443a', '--dot-hi': '#e2582a',
      '--track-a': '#ddd4c2', '--track-b': '#e2582a',
      '--fun-1': '#cfc5b1', '--fun-2': '#bdb29c', '--fun-3': '#a99e88',
      '--node': '#e2582a', '--node-ink': '#fff8f0',
      '--shadow': '0.16', '--glow': '#e2582a',
      '--wipe-a': '#e2582a', '--wipe-b': '#1d1a15',
    } },
];

export const backgrounds = [
  { id: 'vignette', name: '暗角', note: '原片：中心亮、四角暗' },
  { id: 'flat', name: '纯色', note: '没有任何渐变' },
  { id: 'glow', name: '顶光', note: '顶部一团带主色的光' },
  { id: 'floor', name: '地面光', note: '光从画面底部漫上来' },
];

export const cards = [
  { id: 'lifted', name: '悬浮', note: '原片：渐变面加投影' },
  { id: 'flat', name: '平面', note: '纯色面，无投影' },
  { id: 'outline', name: '描边', note: '只有一圈细线' },
  { id: 'accent', name: '强调线', note: '左侧一条主色竖线' },
  { id: 'lit', name: '亮边', note: '顶边被光打亮' },
  { id: 'none', name: '无卡片', note: '内容直接落在背景上' },
];

// ---------- 当前选择 ----------
export const defaults = { palette: 'graphite', bg: 'vignette', card: 'lifted', grain: false, pairing: 'instrument', lang: 'en', cam: true,
  // 口播叠加不跟配色和背景走：字色和强调色看实拍画面定
  oInk: 'light', oAccent: '#f2a93b', oScene: 'dark', oPicks: [] };
export const current = { ...defaults };
try { Object.assign(current, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* 忽略损坏的存档 */ }
export const save = () => { try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* 无痕模式 */ } };

// ---------- 口播叠加：实拍画面、字色、强调色 ----------
const FOOTAGE_KEY = 'graphics-library-footage-v1';
/** 自己放进来的一帧实拍画面（data URL），只用来预览，不会进导出的图形。 */
export const footage = { url: null };
try { footage.url = localStorage.getItem(FOOTAGE_KEY); } catch { /* 无痕模式 */ }
export function setFootage(url) {
  footage.url = url;
  try { url ? localStorage.setItem(FOOTAGE_KEY, url) : localStorage.removeItem(FOOTAGE_KEY); } catch { /* 存不下就只留在本次会话 */ }
}

const luma = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255)) / 255;
};

/** 叠加图形用的颜色：只有亮字/暗字和一个强调色，跟配色方案无关。 */
export function overlayTokens() {
  const light = current.oInk !== 'dark', a = current.oAccent;
  const ink = light ? ['#f6f6f6', '#d0d0d0', 'rgba(255,255,255,0.5)', 'rgba(255,255,255,0.32)'] : ['#141414', '#3a3a3a', 'rgba(0,0,0,0.5)', 'rgba(0,0,0,0.3)'];
  return {
    '--ink': ink[0], '--ink-2': ink[1], '--ink-3': ink[2], '--ink-4': ink[3],
    '--bg-c': light ? '#111111' : '#fafafa',
    '--card-a': light ? '#262626' : '#ffffff', '--card-b': light ? '#151515' : '#ececec',
    '--line': light ? '#3a3a3a' : '#cfcfcf',
    '--accent': a, '--accent-ink': luma(a) > 0.55 ? '#141414' : '#ffffff', '--glow': a,
  };
}

const generic = { serif: 'serif', sans: 'sans-serif', display: 'sans-serif', mono: 'monospace', hand: 'cursive', harmony: 'sans-serif' };
const loaded = new Map();

/**
 * 每个配对的字体都注册成自己专属的字体名（"配对id/字体名"）。
 * 这样同一款中文字体在不同配对里可以用不同的粗细，互不干扰。
 */
export const fam = (p, name) => `${p.id}/${name}`;
export const stack = (p, role) => {
  const f = p[role];
  return `"${fam(p, f.en)}", "${f.en}", "${fam(p, f.zh)}", ${role === 'display' ? generic[p.kind] ?? 'serif' : 'sans-serif'}`;
};

/** 取回某个配对的字体样式表（Google Fonts 和/或本地文件），改成专属字体名后注入（只做一次）。 */
export function loadPairingCss(p) {
  if (loaded.has(p.id)) return loaded.get(p.id);
  const local = (p.local ?? []).map((f) =>
    `@font-face { font-family: '${fam(p, f.family)}'; font-weight: ${f.weight}; font-display: swap; src: url('${f.src}') format('truetype'); }`).join('\n');
  const url = `https://fonts.googleapis.com/css2?${p.css.map((f) => `family=${f}`).join('&')}&display=swap`;
  const remote = p.css.length
    ? fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((css) => css.replace(/font-family:\s*'([^']+)'/g, (_, name) => `font-family: '${fam(p, name)}'`))
    : Promise.resolve('');
  const job = remote
    .catch((err) => { console.warn(`字体配对 ${p.id} 的线上字体加载失败`, err); return ''; })
    .then((css) => {
      const style = document.createElement('style');
      style.dataset.pairing = p.id;
      style.textContent = `${local}\n${css}`;
      document.head.append(style);
    })
    .catch((err) => { console.warn(`字体配对 ${p.id} 加载失败`, err); });
  loaded.set(p.id, job);
  return job;
}

/** 确保这段文字要用到的字形都已下载（中文字体是按字切片的）。 */
export async function ensureFonts(p, sample) {
  await loadPairingCss(p);
  const w = p.display.weight ?? 400;
  const jobs = [
    [w, p.display.en], [w, p.display.zh],
    [400, p.text.en], [500, p.text.en], [600, p.text.en], [400, p.text.zh], [500, p.text.zh], [600, p.text.zh],
  ].map(([weight, family]) => document.fonts.load(`${weight} 40px "${fam(p, family)}"`, sample));
  await Promise.race([Promise.allSettled(jobs), new Promise((r) => setTimeout(r, 8000))]);
}

/** 把当前风格写到舞台元素上。 */
export function applyStyle(stage, pairings) {
  const pal = palettes.find((x) => x.id === current.palette) ?? palettes[0];
  const all = new Set(palettes.flatMap((x) => Object.keys(x.tokens)));
  for (const k of all) stage.style.removeProperty(k);
  for (const [k, v] of Object.entries(pal.tokens)) stage.style.setProperty(k, v);

  const p = pairings.find((x) => x.id === current.pairing) ?? pairings[0];
  stage.style.setProperty('--f-display', stack(p, 'display'));
  stage.style.setProperty('--f-text', stack(p, 'text'));
  stage.style.setProperty('--w-display', p.display.weight ?? 400);
  stage.classList.toggle('no-cam', !current.cam);
  return { pal, p };
}

/** 一句话描述当前风格，方便口头确认。 */
export function describe(pairings, overlay = false) {
  const name = (list, id) => list.find((x) => x.id === id)?.name ?? id;
  if (overlay) return [current.oInk === 'dark' ? '暗字' : '亮字', `强调色 ${current.oAccent}`, name(pairings, current.pairing)].join(' · ');
  return [
    name(palettes, current.palette), name(backgrounds, current.bg) + (current.grain ? ' + 颗粒' : ''),
    name(cards, current.card), name(pairings, current.pairing),
  ].join(' · ');
}

// ---------- 颗粒贴图（只生成一次） ----------
let grainUrl = null;
export function grain() {
  if (grainUrl) return grainUrl;
  const cv = document.createElement('canvas');
  cv.width = 960; cv.height = 540;
  const cx = cv.getContext('2d');
  const img = cx.createImageData(cv.width, cv.height);
  let s = 20261210;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    const v = (s >>> 24);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  grainUrl = cv.toDataURL('image/png');
  return grainUrl;
}
