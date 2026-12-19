// 素材库的音乐页。曲子和说明都在 Music_rep/library.json，这里只管听和挑。
const COLORS = ['p0', 'p1', 'p3', 'p2', 'p5', 'p4']
const clock = s => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`
const bpm = t => t.bpm || (t.audio?.bpm_est ? '约 ' + Math.round(t.audio.bpm_est) : null)
const facts = t => [clock(t.audio?.duration || 0), bpm(t) && `${bpm(t)} BPM`, t.energy && `能量${t.energy}`, t.vocals].filter(Boolean)

let want = null
export function music({ dir, tracks }) {
  const tags = [...new Set(tracks.flatMap(t => [...(t.scenes || []), ...(t.mood || [])]))]
  if (!tags.includes(want)) want = null
  const songs = tracks.map(song(dir))
  const pick = x => { want = want === x ? null : x; songs.forEach((s, i) => s.hidden = want && ![...(tracks[i].scenes || []), ...(tracks[i].mood || [])].includes(want)); chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === want))) }
  const chips = h('div.chips', null, tags.map(x => h('button.chip', { type: 'button', 'aria-pressed': String(x === want), onclick: () => pick(x) }, x)))
  return [
    tracks.length > 3 && h('div.tools-row', null, chips), // 曲子多了才需要筛
    h('div.songs', null, songs),
    h('div.blank', { style: 'margin-top:18px;padding:26px' }, h('p', null, '想加新歌：把音频发给任意一个对话，说「存进曲库」，量完时长、节拍和响度就会出现在这里。'),
      h('button.btn', { onclick: reveal('Music_rep/library.json') }, ic('folder-open'), '打开曲库文件夹')),
  ]
}
const song = dir => (t, i) => {
  const a = h('audio', { src: src(t.path), preload: 'none' }), total = t.audio?.duration || 1
  const btn = h('button.disc.' + COLORS[i % 6], { type: 'button', disabled: !t.exists, onclick: attempt(() => a.paused ? a.play() : a.pause()) })
  const bar = h('input', { type: 'range', min: 0, max: total, step: .1, value: 0, 'aria-label': `《${t.title}》的进度`, oninput: () => { a.currentTime = +bar.value; show() } })
  const now = h('span.num', null, '0:00'), wave = h('div.wave', null, bars(t.wave), bar)
  const show = () => { wave.style.setProperty('--p', a.currentTime / total * 100 + '%'); now.textContent = clock(a.currentTime); if (document.activeElement !== bar || !a.paused) bar.value = a.currentTime }
  const face = () => { el.classList.toggle('on', !a.paused); btn.replaceChildren(ic(a.paused ? 'play' : 'pause')); btn.setAttribute('aria-label', `${a.paused ? '播放' : '暂停'}《${t.title}》`) }
  const tick = () => { if (a.paused || !el.isConnected) return; show(); requestAnimationFrame(tick) }
  a.onplay = () => { document.querySelectorAll('audio').forEach(x => x !== a && x.pause()); face(); tick() }
  a.onpause = () => { face(); show() }
  a.onerror = () => toast(`《${t.title}》放不出来，看看文件还在不在`)
  const cp = h('button.btn.hot', { type: 'button', onclick: attempt(() => copy(text(dir, t), cp)) }, copyIcon(), '复制给 Agent')
  const el = h('section.panel.song.rise', { style: '--i:' + i }, btn,
    h('div', { style: 'min-width:0' }, h('h2', null, t.title), h('p.mute.num', { style: 'margin-top:2px' }, [t.genre, ...facts(t)].filter(Boolean).join(' · '))),
    h('div', { style: 'grid-column:1/-1;min-width:0' }, wave, h('div.row.small.mute.num', { style: 'justify-content:space-between;margin-top:4px' }, now, h('span', null, clock(total)))),
    h('div', { style: 'grid-column:1/-1;display:grid;gap:12px' },
      h('div.labels', null, [...(t.scenes || []), ...(t.mood || [])].map(x => h('span', null, x))),
      t.notes && h('p', { style: 'max-width:56em' }, t.notes),
      !t.exists && h('p.tip.bad', null, '音频文件不见了：' + t.file),
      t.license && h('p.small' + (/待确认/.test(t.license) ? '.warn' : '.mute'), null, '授权：' + t.license.replace(/^待确认[:：]/, '还没确认。')),
      h('div.row', null, cp, h('button.btn', { onclick: reveal(t.path) }, ic('folder'), '在 Finder 里显示'))), a)
  face()
  return el
}
function bars(db) { // 能量曲线：压成 180 根柱子，深色那层按进度露出来
  const n = Math.min(180, db.length) || 1, v = Array.from({ length: n }, (_, i) => {
    const part = db.slice(Math.floor(i * db.length / n), Math.max(Math.floor((i + 1) * db.length / n), Math.floor(i * db.length / n) + 1))
    return Math.max(...part, -60)
  })
  const top = Math.max(...v), d = v.map((x, i) => { const y = Math.max(3, 100 * Math.min(1, Math.max(0, (x - top + 30) / 30)) ** 1.4); return `M${i * 10 + 2} ${(50 - y / 2).toFixed(1)}h6v${y.toFixed(1)}h-6z` }).join('')
  const box = h('div', { style: 'height:100%', 'aria-hidden': 'true' })
  box.innerHTML = `<svg viewBox="0 0 ${n * 10} 100" preserveAspectRatio="none"><path class="base" d="${d}"/><path class="past" d="${d}"/></svg>`
  return box
}
const text = (dir, t) => [
  `配乐用曲库里的「${t.title}」（编号 ${t.id}）`,
  `文件：${dir}/${t.file}`,
  [...facts(t), t.audio?.lufs != null && `${t.audio.lufs} LUFS`].filter(Boolean).join(' · '),
  t.notes && `特点：${t.notes}`,
  t.license && `授权：${t.license}`,
].filter(Boolean).join('\n')
