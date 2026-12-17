// The sign-in half of the daemon protocol (libs/SteamUtility/Daemon/Bot/AuthFlow.cs).
//
// A `login` request gets exactly one reply: `success`, `need_guard_code` or
// `need_guard_confirmation`. Everything after that arrives as events: `guard_code_incorrect`
// asks for another code, `login_failed` ends the attempt, and `refresh_token` means Steam accepted
// the sign-in and carries the token for next time.
//
// `begin_qr_login` works the same way: its one reply carries the first QR challenge URL, then
// `qr_challenge_url` (Steam rotated the code), `qr_scan_state`, `qr_approved` and finally
// `refresh_token` or `login_failed` arrive as events.

const GUARD_REPLY_TIMEOUT_MS = 2 * 60_000
const CONFIRMATION_TIMEOUT_MS = 5 * 60_000
// Steam ends an unscanned QR attempt itself (a `login_failed` ending in "with result Expired.");
// this only guards against a daemon that went quiet.
const QR_EVENT_TIMEOUT_MS = 10 * 60_000

// Matched against the daemon's error text, first match wins. The FileNotFound/Expired endings are
// the AuthenticationException messages the desktop app keys on too (errorMessageKey.ts,
// useAgentQrSignIn.ts).
const KNOWN_ERRORS = [
  ['InvalidPassword', 'Username atau password salah.'],
  ['AccountLogonDenied', 'Username atau password salah.'],
  ['with result FileNotFound.', 'Permintaan login ditolak di app Steam Mobile.'],
  ['RateLimitExceeded', 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.'],
  [
    'AccountLoginDeniedThrottle',
    'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.',
  ],
  ['TwoFactorCodeMismatch', 'Kode Steam Guard salah.'],
  ['Expired', 'Waktu login habis sebelum selesai. Coba lagi.'],
  ['AccountDisabled', 'Akun Steam ini dinonaktifkan.'],
  ['empty_password', 'Password kosong.'],
]

export class LoginError extends Error {
  constructor(code) {
    super(describeLoginError(code))
    this.name = 'LoginError'
    this.code = code
  }

  // An attempt that simply ran out of time (an unscanned QR code), as opposed to a refusal.
  get expired() {
    const text = this.code ? String(this.code) : ''
    return /with result Expired\.$/.test(text) || text.includes('AsyncJobFailedException')
  }
}

export function describeLoginError(code) {
  const text = code ? String(code) : ''
  const known = KNOWN_ERRORS.find(([needle]) => text.includes(needle))
  return known ? known[1] : `Login gagal: ${text || 'alasan tidak diketahui'}`
}

// True when Steam took the saved refresh token. False covers both a revoked/expired token and a
// failed connection; the daemon doesn't tell them apart.
export async function loginWithToken(agent, { accountName, tokenB64 }) {
  const reply = await agent.request('login_with_token', {
    user: accountName,
    refreshTokenB64: tokenB64,
  })
  return reply.ok === true
}

// Resolves with `{ accountName, tokenB64 }` once Steam accepts the sign-in; rejects with a
// LoginError otherwise. `askGuardCode({ guardType, detail, incorrect })` is called for every code
// Steam asks for; `onConfirmationNeeded()` when Steam wants the sign-in approved in the mobile app.
// `preferGuardCode` asks the daemon for a code even when Steam offers an in-app approval; a
// SteamUtility built before that option existed ignores it and still asks for the approval.
export async function loginWithCredentials(
  agent,
  { username, password, preferGuardCode = false, askGuardCode, onConfirmationNeeded },
) {
  const events = agent.eventQueue(['refresh_token', 'login_failed', 'guard_code_incorrect'])
  try {
    const request = { user: username, passB64: Buffer.from(password, 'utf8').toString('base64') }
    if (preferGuardCode) request.preferGuardCode = true
    const reply = await agent.request('login', request, { timeoutMs: GUARD_REPLY_TIMEOUT_MS })
    if (!reply.ok) throw new LoginError(reply.error)

    let step = reply.result ?? {}
    let incorrect = false
    for (;;) {
      if (step.status === 'need_guard_code') {
        const code = await askGuardCode({
          guardType: step.guardType ?? 'device',
          detail: step.detail ?? null,
          incorrect,
        })
        const submitted = await agent.request('submit_guard_code', { code })
        if (!submitted.ok) throw new LoginError(submitted.error)
      } else if (step.status === 'need_guard_confirmation') {
        onConfirmationNeeded()
      } else if (step.status !== 'success') {
        throw new LoginError(`unexpected_status:${step.status}`)
      }

      const { name, payload } = await events.next(
        step.status === 'need_guard_confirmation'
          ? CONFIRMATION_TIMEOUT_MS
          : GUARD_REPLY_TIMEOUT_MS,
      )
      if (name === 'refresh_token') {
        return { accountName: payload.username || username, tokenB64: payload.tokenB64 }
      }
      if (name === 'login_failed') throw new LoginError(payload.error)

      // guard_code_incorrect: Steam wants another code.
      step = { status: 'need_guard_code', guardType: payload.guardType, detail: payload.detail }
      incorrect = true
    }
  } finally {
    events.dispose()
  }
}

// Resolves with `{ accountName, tokenB64 }` once the QR code is scanned and approved in the Steam
// Mobile app; rejects with a LoginError otherwise (check `error.expired` for an unscanned code).
// `onChallenge(url, { rotated })` must show the code again every time Steam rotates it.
export async function loginWithQr(agent, { onChallenge, onScanState, onApproved }) {
  const events = agent.eventQueue([
    'qr_challenge_url',
    'qr_scan_state',
    'qr_approved',
    'refresh_token',
    'login_failed',
  ])
  try {
    const reply = await agent.request('begin_qr_login', {}, { timeoutMs: GUARD_REPLY_TIMEOUT_MS })
    if (!reply.ok) throw new LoginError(reply.error)
    if (reply.result?.status !== 'qr_challenge' || !reply.result.challengeUrl) {
      throw new LoginError(`unexpected_status:${reply.result?.status}`)
    }
    onChallenge(reply.result.challengeUrl, { rotated: false })

    for (;;) {
      const { name, payload } = await events.next(QR_EVENT_TIMEOUT_MS)
      if (name === 'qr_challenge_url') onChallenge(payload.challengeUrl, { rotated: true })
      else if (name === 'qr_scan_state') onScanState(payload.scanned === true)
      else if (name === 'qr_approved') onApproved()
      else if (name === 'refresh_token') {
        return { accountName: payload.username, tokenB64: payload.tokenB64 }
      } else throw new LoginError(payload.error)
    }
  } finally {
    events.dispose()
  }
}
