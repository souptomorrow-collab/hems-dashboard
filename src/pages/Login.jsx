import { useEffect, useState } from 'react'
import { login, ACCOUNTS, fromSlides } from '../lib/auth.js'
import { useTheme, toggleTheme } from '../lib/theme.js'
import { useLang, toggleLang, t } from '../i18n/lang.js'

const FIRST = (fromSlides && ACCOUNTS.find((a) => a.role === 'admin')) || ACCOUNTS[0]

/**
 * 登入頁。
 * 分「住戶」「管理員」兩種角色，登入後看到的畫面不同（見 lib/auth.js）。
 * 展示時不用記帳密：選角色就帶入那個帳號的帳號密碼，按登入（或 Enter）即可。
 * 一打開先選住戶；從簡報的連結打開時先選管理員（展示模式只有管理員看得到）。
 * 這是前端檢查，只用來區分畫面，不是資安保護。
 */
export default function Login() {
  const theme = useTheme()
  const lang = useLang()
  const [username, setUsername] = useState(FIRST.username)
  const [password, setPassword] = useState(FIRST.password)
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.title = t('登入｜家庭能源管理系統')
  }, [lang])

  const pick = (acc) => {
    setUsername(acc.username)
    setPassword(acc.password)
    setError('')
  }

  const submit = async (e) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('請輸入帳號和密碼')
      return
    }
    setBusy(true)
    setError('')
    const res = await login(username.trim(), password, remember)
    setBusy(false)
    if (!res.ok) {
      setError(res.message)
      setPassword('')
    }
  }

  return (
    <div className="login-page">
      <button
        className="theme-toggle login-theme"
        onClick={toggleTheme}
        title={theme === 'dark' ? '切換為日間模式' : '切換為夜間模式'}
        aria-label={theme === 'dark' ? '切換為日間模式' : '切換為夜間模式'}
      >
        {theme === 'dark' ? '☀️' : '🌙'}
      </button>

      <button
        className="theme-toggle lang-toggle login-lang"
        onClick={toggleLang}
        title={lang === 'en' ? 'Switch to Chinese' : '切換為英文'}
        aria-label={lang === 'en' ? 'Switch to Chinese' : '切換為英文'}
      >
        {lang === 'en' ? <span lang="zh-Hant" translate="no">中</span> : 'EN'}
      </button>

      <form className="login-card" onSubmit={submit} noValidate>
        <div className="login-brand">
          <div className="logo" aria-hidden="true">⚡</div>
          <div>
            <strong>HEMS</strong>
            <span>家庭能源管理系統</span>
          </div>
        </div>

        <div>
          <h1>登入</h1>
          <p className="login-sub">基於發電量與負載預測之家庭能源管理系統</p>
        </div>

        {/* 用原生 radio：方向鍵可切換，選完直接按 Enter 就會送出表單 */}
        <div className="login-roles" role="radiogroup" aria-label="角色">
          {ACCOUNTS.map((a) => (
            <label key={a.username} className={username === a.username ? 'active' : ''}>
              <input
                type="radio"
                name="role"
                className="sr-only"
                checked={username === a.username}
                onChange={() => pick(a)}
              />
              {a.label}
            </label>
          ))}
        </div>

        <label className="login-field" htmlFor="login-username">
          <span>帳號</span>
          <input
            id="login-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>

        <label className="login-field" htmlFor="login-password">
          <span>密碼</span>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        <label className="login-remember" htmlFor="login-remember">
          <input
            id="login-remember"
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          在這台裝置保持登入 30 天
        </label>

        {error && <p className="login-error" role="alert">{error}</p>}

        <button className="btn primary login-submit" type="submit" disabled={busy} autoFocus>
          {busy ? '登入中…' : '登入'}
        </button>
      </form>
    </div>
  )
}
