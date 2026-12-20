// v2 0.12.5 的 upload.go 在 stdout 报批次，store.Progress 在 stderr 独占一行报百分比。
// 只保留跨 read 所需的短尾巴。阶段计数与失败时展示的 4000 字日志无关。
export function uploadProgress({tail = '', n = 0, batch = 0, step} = {}, chunk) {
  const text = tail + chunk
  const marker = /making a 1080p copy|uploading[ \t]+\d+[ \t]+file(?:\(s\)|s)?,[ \t]*(\d+(?:\.\d+)?)[ \t]+MB|[\r\n][ \t]*(100|[1-9]?\d)%[ \t]*(?=[\r\n])/g
  let end = 0
  for (const m of text.matchAll(marker)) {
    end = m.index + m[0].length
    if (m[2] !== undefined) {
      if (step?.phase === 'send' && +m[2] > (step.pct ?? -1)) step = {...step, pct: Math.min(+m[2], 99)}
    } else if (m[1] !== undefined) {
      if (Number.isFinite(+m[1])) step = {phase:'send', mb:+m[1], batch:++batch}
    } else step = {phase:'prep', n:++n}
  }
  return {tail:text.slice(Math.max(end, text.length - 128)), n, batch, step}
}

export function uploadJob({state, version, text, at, progress}) {
  if (state === 'running') return {state, text:'', at, ...(progress?.step && {step:progress.step})}
  return state === 'ok' ? {state, text:'', version} : {state, text}
}
