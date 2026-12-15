/* 圖表（ECharts）的英文版：畫在 canvas 上的字不經過 JSX，在 setOption 之前把 option 裡要顯示的字換掉。
   系列的 name 維持中文：提示框與線尾標籤的程式靠它判斷單位、正負號（charts.js），只換顯示出來的字。 */
import { getLang } from './lang.js'
import { CJK, toEnglish, htmlToEnglish } from './translate.js'

const each = (x, fn) => (Array.isArray(x) ? x.map(fn) : x && fn(x))
const isObj = (x) => x !== null && typeof x === 'object'

/** 背景電價的字：英文比中文長，手機上一段放不下一行，金額換到下一行 */
const NARROW = 760
const band = (s) => (window.innerWidth <= NARROW ? s.replace(/^((?:Off-p|P)eak) NT\$/, '$1\nNT$$') : s)

/** 往下找每個 formatter（線尾標籤、「現在」那條線、背景電價的字）；一長串數字的 data 不進去 */
function formatters(x) {
  if (Array.isArray(x)) return isObj(x.find((v) => v != null)) ? x.map(formatters) : x
  if (!isObj(x)) return x
  const out = {}
  for (const [k, v] of Object.entries(x)) {
    if (k !== 'formatter') out[k] = formatters(v)
    else out[k] = typeof v === 'function' ? (...a) => toEnglish(v(...a)) : typeof v === 'string' ? band(toEnglish(v)) : v
  }
  return out
}

function axis(ax) {
  const out = { ...ax, name: toEnglish(ax.name) }
  const fmt = ax.axisLabel?.formatter
  if (typeof fmt === 'function') out.axisLabel = { ...ax.axisLabel, formatter: (...a) => toEnglish(fmt(...a)) }
  else if (!fmt && ax.data?.some((v) => CJK.test(v))) out.axisLabel = { ...ax.axisLabel, formatter: (v) => toEnglish(v) }
  return out
}

export function localizeOption(o) {
  if (getLang() !== 'en' || !o?.series) return o
  const tip = o.tooltip?.formatter
  const label = o.legend?.formatter
  return {
    ...o,
    ...(o.xAxis && { xAxis: each(o.xAxis, axis) }),
    ...(o.yAxis && { yAxis: each(o.yAxis, axis) }),
    ...(o.legend && { legend: { ...o.legend, formatter: (n) => toEnglish(label ? label(n) : n) } }),
    ...(typeof tip === 'function' && {
      tooltip: { ...o.tooltip, formatter: (...a) => htmlToEnglish(String(tip(...a) ?? '')) },
    }),
    series: o.series.map((s) => {
      const out = formatters(s)
      // 沒有自訂提示框的圖（實時控制）由 ECharts 直接列出系列名稱，這種才翻 name
      return typeof tip === 'function' || !s.name ? out : { ...out, name: toEnglish(s.name) }
    }),
  }
}
