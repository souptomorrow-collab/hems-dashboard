/* ============================================================
   展示模式的重排

   和平常一樣：23:45 截止，照最後一份設定排隔日的計畫；過了午夜，每 15 分鐘再重排一次。
   計算是本機真的重跑（device_plan/scripts/demo_run.py），只是結果另外存、只給這個分頁用：
     ① 展示時鐘走到 23:45：送出隔日的設備條件（POST /demo/run），時鐘停著等隔日的計畫排好（幾秒）
     ② 計畫排好就接著走；之後本機逐格重排，算好一格取回一格（GET /demo/run?since=），
        時鐘最多走到算好的那一格，追上了就等一下
   只有展示時按過「重排」、輪到那份設定管的日子才重排；其他日子照資料庫原本的結果播。
   取回的部分只在這個分頁的記憶體，讀資料時蓋在原本的上面（forecastData.js 的 cached）；結束展示就丟掉。
   本機沒開或中途沒回應：等一段時間就放掉，那天照原本的結果播，展示不會卡死。
   ============================================================ */
import { useSyncExternalStore } from 'react'
import { SLOTS_PER_DAY } from '../lib/constants.js'
import { demoGateChanged, getDemo, setDemoGate } from '../lib/demoClock.js'
import { PLAN_CUTOFF_SLOT } from '../lib/deviceJobs.js'
import { getScenario, monthLengthOf, todayOf } from '../lib/scenario.js'
import { call, canSave, demoPrefsFor, KEY_HEADERS } from './prefs.js'
import { cached, fetchSchedules, setOverlay, DATA_REFRESHED, SCHEDULES_REFRESHED } from './forecastData.js'

const SLOT_S = 900
const CUTOFF_S = PLAN_CUTOFF_SLOT * SLOT_S
const LEAD = 3 // 過午夜前先算好幾格：凌晨設備還沒開，一格約 1 秒，和播放差不多快，留一點餘裕才不會一頓一頓
const POLL_MS = 500 // 拿到一次之後隔多久再拿
const START_MS = 20000 // 送出後這麼久都沒開始（本機沒開）就不等了；本機的監看程式剛被叫起來約要十幾秒
const STALL_MS = 20000 // 算到一半這麼久沒有新的就不等了

const SID = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('') // 這個分頁的代號

/** 日期 → { stamp, state, job, n, schedule, rows, plans, at }
    state：running（算到第 n 格）、done、skipped（沒算成，照原本的） */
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
    () => runs.get(date)?.n ?? 0, () => 0)
}

const refresh = async () => {
  window.dispatchEvent(new CustomEvent(DATA_REFRESHED))
  const s = await cached('schedule', fetchSchedules).catch(() => null)
  if (s) window.dispatchEvent(new CustomEvent(SCHEDULES_REFRESHED, { detail: s }))
}

/** 沒算成：那天照原本的結果播 */
function giveUp(run, why) {
  if (runs.get(run.date) !== run) return
  console.warn(`展示重排 ${run.date} 沒算成，照原本的播：${why}`)
  Object.assign(run, { state: 'skipped', schedule: null, rows: [], plans: [], n: 0 })
  emit(run)
  refresh()
  demoGateChanged()
}

async function poll(run) {
  let fails = 0
  while (runs.get(run.date) === run && run.state === 'running') {
    await new Promise((ok) => setTimeout(ok, POLL_MS))
    if (runs.get(run.date) !== run) return
    let d = null
    try {
      d = await call(`/demo/run?job=${run.job}&since=${run.n}`)
      fails = 0
    } catch (e) {
      if (++fails >= 5 && !run.schedule) { giveUp(run, e.message); return }
    }
    if (runs.get(run.date) !== run) return
    const planned = Boolean(run.schedule)
    if (d?.schedule && !planned) run.schedule = { ...d.schedule, prefs_stamp: run.stamp }
    for (const x of d?.slots ?? []) {
      if (x.k !== run.n) break
      run.rows.push(x.op)
      run.plans.push(x.plan)
      run.n++
      run.at = Date.now()
    }
    if (d?.state === 'failed') { giveUp(run, d.error); return }
    if (run.n >= SLOTS_PER_DAY) run.state = 'done'
    else if (Date.now() - run.at > (run.schedule ? STALL_MS : START_MS)) { giveUp(run, '逾時'); return }
    if (!planned && run.schedule) run.at = Date.now()
    emit(run)
    demoGateChanged()
    if ((!planned && run.schedule) || run.state === 'done') refresh()
  }
}

const dateOf = (day) => {
  const { season } = getScenario()
  return day >= 0 && day < monthLengthOf(season) ? todayOf(season, { enabled: true, day }) : null
}

/** 這一天要不要重排：展示時按過「重排」、那份設定管這一天，而且還沒照這一份算過 */
function ensure(day) {
  const date = dateOf(day)
  const pref = date && canSave ? demoPrefsFor(date) : null
  if (!pref || runs.get(date)?.stamp === pref.stamp) return
  const before = runs.get(dateOf(day - 1))
  const run = { date, stamp: pref.stamp, state: 'running', job: null, n: 0, schedule: null, rows: [], plans: [], at: Date.now() }
  runs.set(date, run)
  // 展示列要等這次的時鐘更新完再通知：ensure 是在時鐘前進的途中被叫到的
  queueMicrotask(() => runs.get(date) === run && emit(run))
  call('/demo/run', {
    method: 'POST',
    headers: KEY_HEADERS,
    body: JSON.stringify({ date, devices: pref.devices, sid: SID, ...(before?.state === 'done' ? { prev: before.job } : {}) }),
  }).then((r) => { run.job = r.job; return poll(run) }).catch((e) => giveUp(run, e.message))
}

const running = (day) => {
  const r = runs.get(dateOf(day))
  return r?.state === 'running' ? r : null
}

/** 展示時鐘要從 from 走（或跳）到 to，{ day, sec }：可以就回 null，要等就回停在哪裡 */
function gate(from, to) {
  if (!canSave) return null
  const here = running(from.day)
  if (to.day !== from.day) {
    if (to.day > from.day && here) return from // 今天還沒算完就要往後跳：等算完，歷史紀錄才有完整的今天
    ensure(to.day)
    const r = running(to.day)
    const need = Math.max(LEAD, Math.floor(to.sec / SLOT_S) + 1)
    if (!r || r.n >= need) return null
    return to.day === from.day + 1 ? { day: from.day, sec: Math.max(from.sec, CUTOFF_S) } : from
  }
  if (here && to.sec >= here.n * SLOT_S) return { day: from.day, sec: Math.max(from.sec, here.n * SLOT_S - 1) }
  if (to.sec >= CUTOFF_S) {
    ensure(to.day + 1)
    const r = running(to.day + 1)
    if (r && !r.schedule) return { day: from.day, sec: Math.max(CUTOFF_S, Math.min(from.sec, to.sec)) }
  }
  return null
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

/** 讀資料時蓋上重排的結果（key 是 forecastData.js 的快取鍵；base 是原本那份的 Promise，要用才取） */
function overlay(key, base) {
  if (!getDemo().enabled || !runs.size) return base()
  const day = /^plans[:_](\d{4}-\d{2}-\d{2})$/.exec(key)?.[1]
  if (day) {
    const r = runs.get(day)
    if (!r?.n) return base()
    const bySlot = new Array(SLOTS_PER_DAY).fill(null)
    r.plans.forEach((p, k) => { bySlot[k] = p })
    return Promise.resolve({ via: 'api', prefsStamp: r.n < SLOTS_PER_DAY ? `${r.stamp}:${r.n}` : r.stamp, bySlot })
  }
  const pick = key === 'schedule' ? (r) => r.schedule : key === 'operation' ? (r) => (r.n ? operationOf(r) : null) : null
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

setDemoGate(gate)
setOverlay(overlay)
