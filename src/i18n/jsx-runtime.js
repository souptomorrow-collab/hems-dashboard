/* JSX 的編譯目標（vite.config.js 的 jsxImportSource）：英文模式時，把「真的會顯示在畫面上」的文字翻成英文。

   只動 HTML 標籤（<span>、<button>…）的文字與提示（title、aria-label…），自訂元件的 props 不動，
   所以元件收到的還是中文，拿文字做判斷的地方不受影響。中文模式直接交給 React，什麼都不做。 */
import { jsx as reactJsx, jsxs as reactJsxs, Fragment } from 'react/jsx-runtime'
import { getLang } from './lang.js'
import { CJK, toEnglish } from './translate.js'

const ATTRS = ['title', 'aria-label', 'placeholder', 'alt']
const isText = (c) => typeof c === 'string' || typeof c === 'number'
const isBlank = (c) => c == null || typeof c === 'boolean'

/* 「第 {n} / {total} 格」會被 JSX 拆成好幾段，要併回一整句才翻得對。
   翻完放在第一段的位置、其他段留空：子元素的位置不變，切換語言時輸入框等元件才不會被重建 */
function localizeChildren(c) {
  if (typeof c === 'string') return toEnglish(c)
  if (!Array.isArray(c)) return c
  let out = c
  const put = (i, v) => {
    if (out === c) out = [...c]
    out[i] = v
  }
  let i = 0
  while (i < c.length) {
    if (Array.isArray(c[i])) {
      const inner = localizeChildren(c[i])
      if (inner !== c[i]) put(i, inner)
      i += 1
      continue
    }
    if (!isText(c[i])) {
      i += 1
      continue
    }
    let j = i
    let s = ''
    while (j < c.length && (isText(c[j]) || isBlank(c[j]))) {
      if (isText(c[j])) s += c[j]
      j += 1
    }
    if (CJK.test(s)) {
      put(i, toEnglish(s))
      for (let k = i + 1; k < j; k += 1) put(k, null)
    }
    i = j
  }
  return out
}

export function localize(type, props) {
  if (getLang() !== 'en' || (typeof type !== 'string' && type !== Fragment)) return props
  let out = props
  const set = (k, v) => {
    if (v === out[k]) return
    if (out === props) out = { ...props }
    out[k] = v
  }
  if (props.children != null) set('children', localizeChildren(props.children))
  for (const k of ATTRS) if (typeof props[k] === 'string') set(k, toEnglish(props[k]))
  return out
}

export { Fragment }
export const jsx = (type, props, key) => reactJsx(type, localize(type, props), key)
export const jsxs = (type, props, key) => reactJsxs(type, localize(type, props), key)
