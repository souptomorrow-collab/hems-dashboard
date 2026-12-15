/* 中文 → 英文：照 dict.js 翻一句。這支和 React、瀏覽器無關，scripts/check_i18n.mjs 也用它。 */
import { DICT } from './dict.js'

/** 漢字、中文標點、全形字、間隔號「・」 */
export const CJK = /[\u3000-\u303F\u30FB\u3400-\u9FFF\uFF00-\uFFEF]/

const WEEKDAY = { 日: 'Sun', 一: 'Mon', 二: 'Tue', 三: 'Wed', 四: 'Thu', 五: 'Fri', 六: 'Sat' }
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/* 字典的 key 可以放空格：{0} 任何文字（會再翻一次）、{0n} 數字、{0w} 星期幾的那個字、{0m} 幾月。
   有空格的編成「整句都要符合」的規則；固定的中文比較多的先比，才不會被籠統的規則搶走 */
const SLOT = /\{(\d)([nwm]?)\}/g
const PART = { '': '([\\s\\S]+?)', n: '([+\\-−]?[\\d.,]+|—|\\?)', w: '([日一二三四五六])', m: '(\\d{1,2})' }
const NOT_CJK = new RegExp(CJK.source.replace('[', '[^'), 'g')
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const EXACT = new Map()
const RULES = []
for (const [zh, en] of Object.entries(DICT)) {
  const slots = [...zh.matchAll(SLOT)]
  if (!slots.length) {
    EXACT.set(zh, en)
    continue
  }
  const fixed = zh.split(/\{\d[nwm]?\}/)
  let re = esc(fixed[0])
  slots.forEach((m, i) => { re += PART[m[2]] + esc(fixed[i + 1]) })
  RULES.push({
    re: new RegExp(`^${re}$`),
    hint: fixed.reduce((a, b) => (b.length > a.length ? b : a)), // 先用這段文字篩掉不可能的規則
    zh: fixed.join('').replace(NOT_CJK, '').length,
    size: fixed.join('').length,
    slots: slots.map((m) => ({ id: m[1], kind: m[2] })),
    en,
  })
}
RULES.sort((a, b) => b.zh - a.zh || b.size - a.size)

function core(s) {
  if (!CJK.test(s)) return s
  if (EXACT.has(s)) return EXACT.get(s)
  // 前面是圖示（💡 ⚠️ ⏹ …）：圖示照留，翻後面的字
  const icon = /^([^\p{L}\p{N}\p{P}]+[\uFE0F\s]*)([\s\S]+)$/u.exec(s)
  if (icon) return icon[1] + toEnglish(icon[2])
  for (const r of RULES) {
    if (!s.includes(r.hint)) continue
    const m = r.re.exec(s)
    if (!m) continue
    const val = {}
    r.slots.forEach(({ id, kind }, i) => {
      const v = m[i + 1]
      val[id] = kind === 'w' ? WEEKDAY[v] : kind === 'm' ? (MONTH[v - 1] ?? v) : toEnglish(v)
    })
    return r.en.replace(/\{(\d)\}/g, (_, id) => val[id] ?? '')
  }
  // 「甲、乙、丙」：逐項翻
  return s.includes('、') ? s.split('、').map(toEnglish).join(', ') : s
}

const cache = new Map()
/** 一句中文翻成英文；前後的空白照留，字典裡沒有的原樣回傳 */
export function toEnglish(s) {
  if (typeof s !== 'string' || !CJK.test(s)) return s
  const hit = cache.get(s)
  if (hit !== undefined) return hit
  let out
  if (EXACT.has(s)) out = EXACT.get(s) // 連空白一起比（例如數字後面的「 元」）
  else {
    const [, head, body, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(s)
    const en = core(body)
    // 「預估電費 <b>61.8</b>」：NT$ 要緊貼後面的數字；標點開頭的緊貼前面的字
    out = (/^[,;:)]/.test(en) ? '' : head) + en + (en.endsWith('NT$') ? '' : tail)
  }
  if (cache.size > 5000) cache.clear() // 展示模式的數字一直變，不要無限長大
  cache.set(s, out)
  return out
}

/** 圖表提示框是 HTML 字串：標籤不動，只翻標籤之間的文字 */
export const htmlToEnglish = (html) =>
  (CJK.test(html) ? html.split(/(<[^>]*>)/).map((p) => (p.startsWith('<') ? p : toEnglish(p))).join('') : html)
