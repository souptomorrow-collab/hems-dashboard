/* ============================================================
   展示模式的重排：模擬真實情況，只是時間快轉

   和平常一樣：隔日的計畫 23:45 截止時才排，照最後一份設定；過了午夜，每走到新的 15 分鐘才重排一次，不提早算。
   計算是本機真的重跑（device_plan/scripts/demo_run.py），只是結果另外存、只給這個分頁用：
     ① 展示時鐘走到 23:45：送出隔日的設備條件（POST /demo/run），本機排隔日的計畫（約 3 秒）
     ② 過了午夜，時鐘每走到新的一格就告訴本機（POST /demo/at），本機重排那一格（凌晨設備還沒開，一次約 1 秒），
        算好就取回（GET /demo/run?since=）
   時鐘不停下來等。快轉時 15 分鐘只有 1 秒，所以新的會晚幾格才出現；還沒算好就先照上一份走，和實際運轉相同。
   只有展示時按過「重排」、輪到那份設定管的日子才重排；其他日子照資料庫原本的結果播。
   取回的部分只在這個分頁的記憶體，讀資料時蓋在原本的上面（forecastData.js 的 cached）；結束展示就丟掉。
   本機沒開或中途沒回應：等一段時間就放掉，那天照原本的結果播。
   ============================================================ */
import { useSyncExternalStore } from 'react'
import { SLOTS_PER_DAY } from '../lib/constants.js'
import { getDemo, subscribe } from '../lib/demoClock.js'
import { PLAN_CUTOFF_SLOT } from '../lib/deviceJobs.js'
import { getScenario, monthLengthOf, todayOf } from '../lib/scenario.js'
import { call, canSave, demoPrefsFor, KEY_HEADERS } from './prefs.js'
import { cached, fetchSchedules, setOverlay, DATA_REFRESHED, SCHEDULES_REFRESHED } from './forecastData.js'

const POLL_MS = 300 // 有還沒拿到的格子時，隔多久問一次
const BEAT_MS = 5000 // 時鐘停著時，隔多久告訴本機一次還開著（本機 60 秒沒消息就不算了）
const START_MS = 30000 // 送出後這麼久都沒開始（本機沒開）就不等了；本機的監看程式剛被叫起來約要十幾秒
const STALL_MS = 20000 // 算到一半這麼久沒有新的就不等了

const SID = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('') // 這個分頁的代號

/** 日期 → { date, stamp, state, job, n, schedule, rows, plans, at, seen }
    state：running（算到第 n 格）、done、skipped（沒算成，照原本的）；seen＝各頁上次讀到的是哪一種，變了才通知重讀 */
const runs = new Map()
const listeners = new Set()
let shown = null // 展示列要顯示的那一份 { date, state, n, planned }

function emit(run) {
  shown = run ? { date: run.date, state: run.state, n: run.n, planned: Boolean(run.schedule) } : null
  listeners.forEach((fn) => fn())
}

/** 正在重排（或剛結束）的那一天；沒有是 null */
export function useDemoRun() {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => shown, () => shown)
}

/** 某一天算好幾格了（沒有重排是 0）。畫面直接拿原始紀錄的元件（實時控制（每秒））靠它知道要重讀 */
export function useDemoRunSlots(date) {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    () => { const r = runs.get(date); return r && see(r) === 'all' ? r.n : 0 }, () => 0)
}

const refresh = async () => {
  window.dispatchEvent(new CustomEvent(DATA_REFRESHED))
  const s = await cached('schedule', fetchSchedules).catch(() => null)
  if (s) window.dispatchEvent(new CustomEvent(SCHEDULES_REFRESHED, { detail: s }))
}

const dateOf = (day) => {
  const { season } = getScenario()
  return day >= 0 && day < monthLengthOf(season) ? todayOf(season, { enabled: true, day }) : null
}

/** 這份重排的結果現在看得到多少：
    'all'＝那一天到了，整天都換上（還沒算到的格子照最近一次重排的計畫）、'plan'＝只有隔日的計畫（23:45 截止後）、
    ''＝還看不到 */
function see(run) {
  const { enabled, day, slot } = getDemo()
  const today = dateOf(day)
  if (!enabled || !run.schedule || !today) return ''
  if (run.date > today) return run.date === dateOf(day + 1) && slot >= PLAN_CUTOFF_SLOT ? 'plan' : ''
  return run.n ? 'all' : ''
}

/** 時鐘前進、又算好一格：看有沒有該開始排的、看得到的有沒有變 */
function syncDemoRuns() {
  pump()
  let changed = false
  for (const run of runs.values()) {
    let seen = see(run)
    if (seen === 'all') seen += run.state === 'done' ? ' done' : run.n > getDemo().slot ? ' ahead' : '' // 這一格重排好了也要重讀
    if (seen === run.seen) continue
    run.seen = seen
    changed = true
  }
  if (changed) queueMicrotask(refresh) // 時鐘更新完再通知各頁重讀
}

/** 沒算成：那天照原本的結果播 */
function giveUp(run, why) {
  if (runs.get(run.date) !== run) return
  console.warn(`展示重排 ${run.date} 沒算成，照原本的播：${why}`)
  Object.assign(run, { state: 'skipped', schedule: null, rows: [], plans: [], n: 0 })
  emit(run)
  syncDemoRuns()
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
const live = (run) => runs.get(run.date) === run && run.state === 'running'

/** 展示時鐘在那一天走到第幾格（0＝還沒過午夜，96＝那天已經過完） */
function reached(run) {
  const { day, slot } = getDemo()
  const today = dateOf(day)
  if (run.date === today) return slot + 1
  return run.date < today ? SLOTS_PER_DAY : 0
}

/** 時鐘每進一格就告訴本機，它才重排那一格 */
async function tell(run, first) {
  let sent = first
  let last = Date.now()
  while (live(run)) {
    const at = Math.max(sent, reached(run))
    if (at > sent || Date.now() - last > BEAT_MS) {
      last = Date.now()
      try {
        await call('/demo/at', { method: 'POST', headers: KEY_HEADERS, body: JSON.stringify({ job: run.job, at }) })
        sent = at
      } catch {
        await sleep(500) // 送失敗就下一輪再送
      }
    }
    await sleep(100)
  }
}

/** 取回算好的部分。都拿到了就不問，等時鐘走到下一格 */
async function poll(run) {
  let fails = 0
  const pending = () => !run.schedule || run.n < reached(run)
  while (live(run)) {
    for (let t = 0; live(run) && (t < POLL_MS || !pending()); t += 100) {
      if (!pending()) run.at = Date.now()
      await sleep(100)
    }
    if (!live(run)) return
    let d = null
    try {
      d = await call(`/demo/run?job=${run.job}&since=${run.n}`)
      fails = 0
    } catch (e) {
      if (++fails >= 5 && !run.schedule) { giveUp(run, e.message); return }
    }
    if (!live(run)) return
    const before = `${Boolean(run.schedule)} ${run.n}`
    if (d?.schedule && !run.schedule) run.schedule = { ...d.schedule, prefs_stamp: run.stamp }
    for (const x of d?.slots ?? []) {
      if (x.k !== run.n) break
      run.rows.push(x.op)
      run.plans.push(x.plan)
      run.n++
    }
    if (d?.state === 'failed') { giveUp(run, d.error); return }
    if (run.n >= SLOTS_PER_DAY) run.state = 'done'
    if (before !== `${Boolean(run.schedule)} ${run.n}`) {
      run.at = Date.now()
      emit(run)
      syncDemoRuns()
    } else if (Date.now() - run.at > (run.schedule ? STALL_MS : START_MS)) { giveUp(run, '逾時'); return }
  }
}

/** 有沒有該開始排的：今天、或過了 23:45 的隔日，展示時按過「重排」、那份設定管這一天，而且還沒照這一份排過。
    一次只排一天：前一天算完才排下一天，電量才接得起來（同一個分頁送新的，本機會把沒算完的舊的停掉） */
function pump() {
  const { enabled, day, slot } = getDemo()
  if (!enabled || !canSave) return
  for (const d of slot >= PLAN_CUTOFF_SLOT ? [day, day + 1] : [day]) {
    const date = dateOf(d)
    const pref = date && demoPrefsFor(date)
    if (!pref || runs.get(date)?.stamp === pref.stamp) continue
    const busy = [...runs.values()].find((r) => r.state === 'running' && r.date !== date)
    if (busy && busy.date <= dateOf(day + 1) && demoPrefsFor(busy.date)?.stamp === busy.stamp) return
    if (busy) runs.delete(busy.date) // 跳回前面去了、或那份設定已經換掉：不用算完
    start(date, pref, runs.get(dateOf(d - 1)))
    return
  }
}

function start(date, pref, before) {
  const run = {
    date, stamp: pref.stamp, state: 'running', job: null, n: 0, schedule: null, rows: [], plans: [], at: Date.now(), seen: '',
  }
  const old = runs.get(date)
  runs.set(date, run)
  // 等這次的時鐘更新完再通知：start 可能是在時鐘前進的途中被叫到的
  queueMicrotask(() => {
    if (runs.get(date) !== run) return
    emit(run)
    if (old?.seen) refresh()
  })
  const at = reached(run)
  call('/demo/run', {
    method: 'POST',
    headers: KEY_HEADERS,
    body: JSON.stringify({ date, devices: pref.devices, sid: SID, at, ...(before?.state === 'done' ? { prev: before.job } : {}) }),
  }).then((r) => { run.job = r.job; tell(run, at); return poll(run) }).catch((e) => giveUp(run, e.message))
}

/** 重排到第 n 格的那天 → 和 /operation 一天同格式。還沒算到的格子照最後一次重排的計畫補滿（畫面只看得到現在以前的，
    之後的本來就用計畫），設備也照計畫：還沒開機的不會被當成已經開了 */
function operationOf(run) {
  const last = run.plans.at(-1)
  const n = run.n
  const out = { date: run.date, prefs_stamp: n < SLOTS_PER_DAY ? `${run.stamp}:${n}` : run.stamp }
  const of = (row, k) => {
    if (row) return row[k]
    return null
  }
  for (const k of ['load_kw', 'pv_kw', 'batt_kw', 'grid_kw', 'curtail_kw', 'soc_pct', 'err_kwh']) out[k] = run.rows.map((r) => of(r, k))
  for (let j = 1; n - 1 + j < SLOTS_PER_DAY; j++) {
    out.load_kw.push(last.load_kw[j]); out.pv_kw.push(last.pv_kw[j]); out.batt_kw.push(last.batt_kw[j])
    out.grid_kw.push(last.grid_buy_kw[j]); out.curtail_kw.push(0); out.soc_pct.push(last.soc_pct[j]); out.err_kwh.push(0)
  }
  out.devices = {}
  out.planned = {}
  for (const id of Object.keys(run.rows[0].devices)) {
    out.devices[id] = run.rows.map((r) => r.devices[id])
    out.planned[id] = run.rows.map((r) => r.planned[id])
    for (let i = n; i < SLOTS_PER_DAY; i++) {
      out.devices[id].push((last.devices[id] ?? []).some(([a, b]) => i - (n - 1) >= a && i - (n - 1) < b) ? 1 : 0)
      out.planned[id].push(null)
    }
  }
  return out
}

/** 重排到第 n 格的那天 → 96 份計畫（和 /plans 同格式）。還沒重排的格子用最近一次的計畫往後移；
    移出去的尾巴（隔天的那幾格）用原本那一份的補 */
function plansOf(run, orig) {
  const last = run.plans.at(-1)
  const n = run.plans.length
  return Array.from({ length: SLOTS_PER_DAY }, (_, s) => {
    if (s < n) return run.plans[s]
    const o = orig?.[s]
    if (!o) return null
    const j = s - (n - 1)
    const out = { ...o }
    for (const k of Object.keys(o)) {
      if (Array.isArray(o[k]) && Array.isArray(last[k])) out[k] = last[k].slice(j).concat(o[k].slice(SLOTS_PER_DAY - j))
    }
    out.devices = {}
    for (const id of new Set([...Object.keys(last.devices ?? {}), ...Object.keys(o.devices ?? {})])) {
      out.devices[id] = (last.devices?.[id] ?? []).filter(([, b]) => b > j).map(([a, b]) => [Math.max(0, a - j), b - j])
        .concat((o.devices?.[id] ?? []).filter(([a]) => a >= SLOTS_PER_DAY - j))
    }
    return out
  })
}

/** 讀資料時蓋上重排的結果（key 是 forecastData.js 的快取鍵；base 是原本那份的 Promise，要用才取） */
function overlay(key, base) {
  if (!getDemo().enabled || !runs.size) return base()
  const day = /^plans[:_](\d{4}-\d{2}-\d{2})$/.exec(key)?.[1]
  if (day) {
    const r = runs.get(day)
    if (!r || see(r) !== 'all') return base()
    const mine = (orig) => ({ via: 'api', prefsStamp: r.n < SLOTS_PER_DAY ? `${r.stamp}:${r.n}` : r.stamp, bySlot: plansOf(r, orig) })
    return r.n < SLOTS_PER_DAY ? base().then((d) => mine(d.bySlot), () => mine(null)) : Promise.resolve(mine(null))
  }
  const pick = key === 'schedule' ? (r) => (see(r) ? r.schedule : null)
    : key === 'operation' ? (r) => (see(r) === 'all' ? operationOf(r) : null) : null
  if (!pick) return base()
  return base().then((d) => {
    const mine = [...runs.values()].map((r) => [r.date, pick(r)]).filter(([, v]) => v)
    return mine.length ? { ...d, byDate: { ...d.byDate, ...Object.fromEntries(mine) } } : d
  })
}

/** 結束展示：重排的結果全部丟掉，畫面回到原本的 */
export function clearDemoRuns() {
  if (!runs.size) return
  runs.clear()
  emit(null)
  refresh()
}

subscribe(syncDemoRuns)
setOverlay(overlay)
