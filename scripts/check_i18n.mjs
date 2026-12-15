/* ============================================================
   英文介面的漏翻檢查：npm run check 會一起跑

   把 src 裡會顯示的中文全部抓出來（字串、樣板字串、JSX 文字；JSX 會把「第 {n} 格」拆開，這裡照
   src/i18n/jsx-runtime.js 的做法併回一整句），空格填進範例值後翻成英文，翻完還有中文就列出來。
   漏的補到 src/i18n/dict.js。註解、console 訊息、拿來比對的字串不檢查。
   ============================================================ */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'src')
const require = createRequire(import.meta.url)
const { parse } = require('@babel/parser') // @vitejs/plugin-react 本來就會裝的套件
const traverse = require('@babel/traverse').default
const { htmlToEnglish: toEnglish, CJK } = await import(pathToFileURL(path.join(SRC, 'i18n', 'translate.js')).href)

// 空格裡可能是數字、時刻、星期幾、彙整單位、設備名稱、單位，或什麼都沒有：只要有一種填法翻得乾淨就算過
const SAMPLES = ['7', '07:00', '一', '日', '洗衣機', '元', '']
const HOLE = '\u0001'
const MAX = 64
// 不翻的：語言切換鈕（寫的是要換過去的那個語言）、沒有電價時不會顯示的標籤
const KEEP = new Set(['切換為英文', '中', `${HOLE}  元`])

/** 每個空格各自填一種範例值，逐一試到翻得乾淨為止 */
function translates(v) {
  const parts = v.split(HOLE)
  const n = parts.length - 1
  for (let k = 0; k < SAMPLES.length ** n; k++) {
    let s = parts[0]
    for (let i = 0, x = k; i < n; i++, x = Math.floor(x / SAMPLES.length)) s += SAMPLES[x % SAMPLES.length] + parts[i + 1]
    if (!CJK.test(toEnglish(s))) return true
  }
  return false
}

/** 一個運算式可能變成哪些文字（HOLE＝執行時才知道的值）；不是文字（元件、清單）回傳 null */
function variants(n) {
  switch (n.type) {
    case 'StringLiteral': return [n.value]
    case 'NumericLiteral': return [String(n.value)]
    case 'NullLiteral': case 'BooleanLiteral': return ['']
    case 'JSXElement': case 'JSXFragment': return null
    case 'TemplateLiteral':
      return n.quasis.reduce((acc, q, i) => {
        const tail = n.expressions[i] ? (variants(n.expressions[i]) ?? [HOLE]) : ['']
        return acc.flatMap((a) => tail.map((t) => a + q.value.cooked + t)).slice(0, MAX)
      }, [''])
    case 'ConditionalExpression': {
      const [a, b] = [variants(n.consequent), variants(n.alternate)]
      return a || b ? [...(a ?? []), ...(b ?? [])] : null
    }
    case 'LogicalExpression': {
      const b = variants(n.right)
      if (n.operator === '&&') return b && ['', ...b]
      return b && [HOLE, ...b]
    }
    case 'BinaryExpression':
      if (n.operator !== '+') return [HOLE]
      return (variants(n.left) ?? [HOLE]).flatMap((a) => (variants(n.right) ?? [HOLE]).map((b) => a + b)).slice(0, MAX)
    case 'CallExpression': {
      // xs.map(() => <li/>) 是清單，不是文字
      const f = n.callee.property?.name === 'map' ? n.arguments[0]?.body : null
      return f && (f.type === 'JSXElement' || f.type === 'BlockStatement') ? null : [HOLE]
    }
    default: return [HOLE]
  }
}

/** JSX 文字的換行規則：每行去頭尾空白，用一個空格接起來 */
const jsxText = (s) => s.split('\n').map((l, i, a) => {
  let x = l
  if (i > 0) x = x.trimStart()
  if (i < a.length - 1) x = x.trimEnd()
  return x
}).filter(Boolean).join(' ')

const files = fs.readdirSync(SRC, { recursive: true })
  .filter((f) => /\.jsx?$/.test(f) && !f.startsWith('i18n'))
  .map((f) => path.join(SRC, f))

let total = 0
const missing = []
function checkText(list, file, line) {
  for (const v of list) {
    if (!CJK.test(v) || KEEP.has(v) || /^[日一二三四五六]+$/.test(v)) continue
    total += 1
    if (!translates(v)) {
      missing.push(`${path.relative(ROOT, file)}:${line}  ${v.replaceAll(HOLE, '{}')}  →  ${toEnglish(v.replaceAll(HOLE, '7'))}`)
    }
  }
}

const JOINS = new Set(['TemplateLiteral', 'ConditionalExpression', 'LogicalExpression', 'BinaryExpression'])
const COMPARE = new Set(['includes', 'endsWith', 'startsWith', 'replace', 'replaceAll', 'join', 'split'])

for (const file of files) {
  const ast = parse(fs.readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] })
  const onString = (p) => {
    if (p.node.type === 'BinaryExpression' && p.node.operator !== '+') return
    // 只看最外層：接在更大的字串裡、或是 JSX 子元素的，由外層那一句檢查
    let up = p
    let joined = false
    while (JOINS.has(up.parent.type) && up.key !== 'test') {
      if (up.parent.type === 'BinaryExpression' && up.parent.operator !== '+') return // 拿來比對
      joined ||= ['TemplateLiteral', 'BinaryExpression'].includes(up.parent.type)
      up = up.parentPath
    }
    if (joined) return
    const inJsxChild = up.parent.type === 'JSXExpressionContainer' && up.parentPath.parent.type !== 'JSXAttribute'
    if (inJsxChild) return
    if ((up.parent.type === 'ObjectProperty' && up.key === 'key' && !up.parent.computed)) return
    if (up.parent.type === 'CallExpression' && COMPARE.has(up.parent.callee.property?.name)) return
    if (p.findParent((q) => q.isCallExpression() && q.node.callee.object?.name === 'console')) return
    checkText(variants(p.node), file, p.node.loc.start.line)
  }
  const onChildren = (p) => {
    let acc = ['']
    let line = null
    const flush = () => {
      if (line != null) checkText([...new Set(acc)], file, line)
      acc = ['']
      line = null
    }
    for (const c of p.node.children) {
      let v = null
      if (c.type === 'JSXText') v = [jsxText(c.value)]
      else if (c.type === 'JSXExpressionContainer') {
        if (c.expression.type === 'JSXEmptyExpression') continue
        v = variants(c.expression)
      }
      if (v == null) { flush(); continue }
      line ??= c.loc.start.line
      acc = acc.flatMap((a) => v.map((b) => a + b)).slice(0, MAX)
    }
    flush()
  }
  traverse(ast, { StringLiteral: onString, TemplateLiteral: onString, BinaryExpression: onString, JSXElement: onChildren, JSXFragment: onChildren })
}

if (missing.length) {
  console.log(`英文介面有 ${missing.length} 句沒翻到，請補進 src/i18n/dict.js：`)
  for (const m of missing) console.log(`  ✗ ${m}`)
  process.exit(1)
}
console.log(`  ✓ 英文介面：${total} 句文字都有翻譯`)
