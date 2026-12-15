/* ============================================================
   顯示語言：中文（預設）／英文

   程式裡的文字一律寫中文，英文版在「顯示出來的那一刻」才翻（字典在 dict.js）：
     - 畫面文字：jsx-runtime.js（vite.config.js 把 JSX 的編譯目標指到那裡）
     - 圖表：chartOption.js（EChart.jsx 在 setOption 之前呼叫）
     - 分頁標題、匯出的 CSV：直接呼叫這裡的 t()
   所以狀態、圖表系列名稱、寫回資料庫的內容都和語言無關，中文模式完全不經過翻譯。

   新增或改文字時：中文照寫，再到 dict.js 補英文；漏補的 npm run check 會列出來。
   ============================================================ */
import { useSyncExternalStore } from 'react'
import { toEnglish } from './translate.js'

const KEY = 'hems-lang'

function stored() {
  try {
    return localStorage.getItem(KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh' // 無痕視窗或封鎖網站資料時讀取會丟例外，用預設的中文
  }
}

// 放在 globalThis：開發伺服器會把 jsx-dev-runtime 另外打包一份，兩份要看到同一個語言
const store = (globalThis.__hemsLang ??= { lang: stored(), listeners: new Set() })

function apply() {
  // 螢幕報讀器的發音、瀏覽器的翻譯提示、index.css 的 :root[lang='en'] 都看這個屬性
  globalThis.document?.documentElement.setAttribute('lang', store.lang === 'en' ? 'en' : 'zh-Hant')
}
apply()

export const getLang = () => store.lang

export function toggleLang() {
  store.lang = store.lang === 'en' ? 'zh' : 'en'
  apply()
  try {
    localStorage.setItem(KEY, store.lang)
  } catch {
    // 存不進去就只在這次瀏覽有效
  }
  store.listeners.forEach((fn) => fn())
}

function subscribe(fn) {
  store.listeners.add(fn)
  return () => store.listeners.delete(fn)
}

/** 元件端取用目前語言。App 最上層訂閱一次，切換時整個畫面重畫（元件狀態不會被重置） */
export function useLang() {
  return useSyncExternalStore(subscribe, getLang, getLang)
}

/** 依目前語言顯示：中文模式原樣回傳，英文模式查字典（查不到就維持中文） */
export const t = (s) => (store.lang === 'en' ? toEnglish(s) : s)

/** 數字和單位分開顯示的地方用：「61.8」「元」在英文版要寫成「NT$61.8」。回傳 [數字, 單位] */
export function withUnit(value, unit) {
  if (store.lang !== 'en' || unit?.trim() !== '元') return [value, unit]
  return [value === '—' ? value : `NT$${value}`, '']
}
