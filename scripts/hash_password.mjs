/* ============================================================
   產生登入帳號的雜湊：npm run hash-password -- <帳號> <密碼>

   網站沒有後端，帳密只能寫在前端程式裡。這裡把「隨機鹽＋密碼」做 SHA-256，
   登入時拿來比對；password 是密碼本身，給登入頁選角色時自動帶入用。
   注意：密碼會公開在網站的程式裡，不要拿真的在用的密碼來設定。

   印出來的那一行貼到 src/lib/auth.js 的 ACCOUNTS 裡，取代同帳號的舊設定即可。
   ============================================================ */
import { createHash, randomBytes } from 'node:crypto'

const [username, password] = process.argv.slice(2)
if (!username || !password) {
  console.error('用法：npm run hash-password -- <帳號> <密碼>')
  process.exit(1)
}
const salt = randomBytes(12).toString('hex')
const hash = createHash('sha256').update(salt + password, 'utf8').digest('hex')
console.log(`帳號 ${username} 的設定（貼到 src/lib/auth.js，role 與 label 視需要調整）：`)
console.log(`  { username: '${username}', role: 'resident', label: '住戶', password: '${password}', salt: '${salt}', hash: '${hash}' },`)
