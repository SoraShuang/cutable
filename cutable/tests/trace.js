// 仅在受控测试页启动。使用 CSS 动画事件，不调用 WebKit 的全页动画排序接口。
(action => {
  const key = '__cutableFrames'
  if (action !== 'start') {
    const state = window[key]
    if (!state) throw Error('没有正在记录的轨迹，页面可能已重新加载')
    if (action === 'stop') { state.stop(); delete window[key] }
    return state.data
  }
  window[key]?.stop()
  const origin = performance.now(), root = document.documentElement, active = new Map()
  const data = {origin, timeOrigin:performance.timeOrigin, frames:[], animations:[], changes:[]}
  const now = () => Math.round(performance.now() - origin)
  const listeners = new AbortController()
  const on = (type, fn) => window.addEventListener(type, fn, {capture:true, signal:listeners.signal})
  for (const type of ['hashchange','visibilitychange','pagehide','pageshow','error','unhandledrejection']) {
    on(type,e => data.changes.push({ms:now(), type, hash:location.hash, message:String(e.message || e.reason || '')}))
  }
  for (const type of ['animationstart','animationend','animationcancel']) on(type, e => {
    const pseudo = e.pseudoElement
    if (!pseudo?.startsWith('::view-transition')) return
    const name = e.animationName, id = pseudo + '/' + name
    let duration = e.elapsedTime * 1000
    if (type === 'animationstart') {
      const s = getComputedStyle(root, pseudo)
      const index = s.animationName.split(', ').indexOf(name)
      const durations = s.animationDuration.split(', ')
      const value = durations[index % durations.length] || durations[0]
      duration = (parseFloat(value) || 0) * (value.endsWith('ms') ? 1 : 1000)
      active.set(id, duration)
    } else active.delete(id)
    data.animations.push({ms:now(), type, pseudo, name, duration:Math.round(duration)})
  })
  function visible(el) {
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.width>0 && r.height>0 && r.bottom>0 && r.top<innerHeight && r.left<innerWidth && r.right>0 &&
      el.checkVisibility({opacityProperty:true, visibilityProperty:true})
  }
  function alpha(part) {
    const s = getComputedStyle(root, '::view-transition-' + part)
    return s.visibility === 'hidden' || s.display === 'none' ? 0 : Math.round(+s.opacity*1000)/1000
  }
  // 页面给顶栏、正文起了过渡名就看那一层，没起就跟着整页一起淡入淡出。
  function layer(el) {
    const name = el && getComputedStyle(el).viewTransitionName
    return name && name !== 'none' ? name : 'root'
  }
  let request
  function frame() {
    const main = document.querySelector('main'), bar = document.querySelector('.bar')
    const page = main?.querySelector('.libgrid') ? 'lib' : main?.querySelector('a.clip') ? 'chapters'
      : main?.querySelector('.raw-player') ? 'raw' : main?.querySelector('.v2-list') ? 'cut' : 'other'
    const vt = root.matches(':active-view-transition')
    if (!vt) active.clear()
    const top = layer(bar), body = layer(main)
    data.frames.push({
      ms:now(), hash:location.hash, page, title:main?.querySelector('.ws-title .name span')?.textContent || '',
      visible:document.visibilityState, focus:document.hasFocus(), bar:visible(bar), main:visible(main),
      content:visible(main?.querySelector('.libgrid, .player, .blank, .screen')),
      vt, count:active.size, duration:Math.round(Math.max(0,...active.values())),
      layers:vt ? {bar:Math.max(alpha(`old(${top})`),alpha(`new(${top})`)), old:alpha(`old(${body})`), next:alpha(`new(${body})`)} : null
    })
    if (data.frames.length < 2400 && now() < 30000) request=requestAnimationFrame(frame)
    else window[key].stop()
  }
  window[key] = {data, stop(){ cancelAnimationFrame(request); listeners.abort() }}
  request=requestAnimationFrame(frame)
  return {origin, timeOrigin:data.timeOrigin}
})
