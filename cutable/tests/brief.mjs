// 由 cargo test 的 chapter_matches_page 调用。执行页面里的拼接函数，不另写一份期望文案。
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../../chat.js', import.meta.url), 'utf8')
function section(source, begin, end = '\n') {
  const start = source.indexOf(begin), stop = source.indexOf(end, start + begin.length)
  if (start < 0 || stop < 0) throw Error('找不到页面函数 ' + begin)
  return source.slice(start, stop)
}
const prompt = runInNewContext(`
  ${section(html, 'const V = v =>')}
  ${section(html, 'const rawTime =', 'async function handoff(')}
  ${section(chat, 'const TONGUE =')}
  ${section(chat, 'const REPLY =')}
  ${section(chat, 'const PRESET =')}
  ${section(chat, 'const stock =')}
  const Words = {lang: 'zh'}
  ${section(chat, 'function tongueOf(', 'let link =')}
  ${section(chat, 'const LONG =')}
  const agentOf = () => null
  async function compare({ctx, room, agent, words, lang}) {
    const read = {d: ctx, c: {}}
    const was = room, server = room?.msgs?.filter(m => !m.hide) || []
    const ended = ['failed', 'stopped'].includes(was?.state) ? was.state : ''
    const known = !!room?.sessions?.[agent], key = 'new-request', logFile = '/private/tmp/假对话.txt'
    ${section(chat, 'const plain = ', 'async function knows(')}
    const text = known ? await stillHandoff(read, words) : await wholeHandoff(read, words, past(key))
    const o = {}, sel = {agent}, show = {text: words, lang: lang || undefined}
    ${section(chat, 'o.prompt = [known')}
    return o.prompt
  }
  compare
`, {readRaw: async d => d})
const cases = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(await Promise.all(cases.map(prompt))))
