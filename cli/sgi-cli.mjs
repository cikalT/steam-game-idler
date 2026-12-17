#!/usr/bin/env node
// Terminal-only idler: signs one Steam account in through SteamUtility's agent daemon and idles
// the games listed in a local config file until Ctrl+C. No desktop app or Steam client needed.
// See cli/README.md for setup.
/* eslint-disable no-console */
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { AgentClient } from './lib/agent.mjs'
import { LoginError, loginWithCredentials, loginWithQr, loginWithToken } from './lib/auth.mjs'
import {
  clearSession,
  ConfigError,
  defaultConfigPath,
  loadConfig,
  MAX_IDLE_GAMES,
  parseAppIds,
  readSession,
  resolveSteamUtility,
  sessionPathFor,
  writeSession,
} from './lib/config.mjs'
import { ask, PromptCancelled } from './lib/prompt.mjs'
import { renderQrLines } from './lib/qr.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const HELP = `Steam Game Idler versi terminal

Pemakaian:
  node cli/sgi-cli.mjs [opsi]

Opsi:
  -c, --config <path>   File config (default: ~/.config/sgi-cli/config.json,
                        atau env SGI_CLI_CONFIG)
  -a, --apps <ids>      App ID yang di-idle, dipisah koma. Menggantikan "appIds" di config.
  -g, --games           Tampilkan daftar game di akun ini lalu keluar
      --qr              Login dengan scan kode QR di app Steam Mobile (tanpa password)
      --code            Selalu minta kode Steam Guard, bukan persetujuan di app
      --forget-session  Hapus token login tersimpan (login berikutnya minta Steam Guard lagi)
  -v, --verbose         Tampilkan log SteamUtility
  -h, --help            Tampilkan bantuan ini

Tekan Ctrl+C untuk berhenti idle.`

function log(message) {
  const time = new Date().toLocaleTimeString('en-GB', { hour12: false })
  console.log(`[${time}] ${message}`)
}

function formatHours(minutes) {
  return `${((minutes ?? 0) / 60).toFixed(1)} j`.padStart(9)
}

async function askGuardCode({ guardType, detail, incorrect }) {
  if (incorrect) log('Kode Steam Guard salah atau sudah kedaluwarsa. Coba lagi.')
  const question =
    guardType === 'email'
      ? `Kode Steam Guard dari email${detail ? ` (${detail})` : ''}: `
      : 'Kode Steam Guard dari app Steam Mobile: '
  for (;;) {
    const code = (await ask(question)).trim().toUpperCase()
    if (code) return code
  }
}

// Shows Steam's sign-in QR code. Steam rotates the code while it waits, and on a terminal each new
// code replaces the old one in place instead of piling up below it.
class QrDisplay {
  lines = 0

  show(url, rotated) {
    if (rotated && this.lines > 0 && process.stdout.isTTY) {
      process.stdout.write(`\x1b[${this.lines}A\x1b[0J`)
    }
    const block = [
      'Scan kode QR ini dengan app Steam Mobile (menu Steam Guard, ikon scan QR):',
      ...renderQrLines(url),
      `Link kode QR: ${url}`,
    ]
    process.stdout.write(`${block.join('\n')}\n`)
    this.lines = block.length
  }

  note(message) {
    log(message)
    this.lines += 1
  }
}

class Runtime {
  agent = null
  idling = false
  stopping = false

  constructor({ exePath, cacheDir, sessionPath, verbose }) {
    this.exePath = exePath
    this.cacheDir = cacheDir
    this.sessionPath = sessionPath
    this.verbose = verbose
  }

  async startAgent() {
    const agent = new AgentClient(this.exePath, {
      // Where the daemon keeps app details it downloaded, so it doesn't fetch them every run.
      env: { STEAMUTILITY_CACHE_DIR: this.cacheDir },
      onStderrLine: this.verbose ? line => console.error(`  [SteamUtility] ${line}`) : undefined,
    })
    agent.on('exit', (code, signal) => {
      if (this.stopping || agent !== this.agent) return
      void this.fail(
        `SteamUtility berhenti tiba-tiba (kode ${code ?? signal}). ` +
          'Jalankan ulang dengan --verbose untuk melihat log-nya.',
      )
    })
    this.agent = agent
    await agent.start()
  }

  async signIn(config, { loginMethod, steamGuard }) {
    await this.startAgent()

    const saved = await readSession(this.sessionPath, config.username)
    if (saved) {
      log(`Masuk sebagai ${saved.accountName} dengan token tersimpan...`)
      if (await loginWithToken(this.agent, saved)) {
        log('Berhasil masuk.')
        return
      }
      log('Steam tidak menerima token tersimpan. Login ulang.')
      // Same as the desktop app: a fresh sign-in always starts on a fresh daemon.
      const old = this.agent
      this.agent = null
      await old.stop()
      await this.startAgent()
    }

    const session =
      loginMethod === 'qr'
        ? await this.signInWithQr(config)
        : await this.signInWithPassword(config, steamGuard)
    await writeSession(this.sessionPath, {
      username: config.username ?? session.accountName,
      accountName: session.accountName,
      tokenB64: session.tokenB64,
      savedAt: new Date().toISOString(),
    })
    log(
      `Berhasil masuk sebagai ${session.accountName}. Token login disimpan di ${this.sessionPath}`,
    )
    log('Run berikutnya langsung masuk tanpa Steam Guard selama token masih berlaku.')
  }

  async signInWithPassword(config, steamGuard) {
    const password =
      config.password ?? (await ask(`Password Steam untuk ${config.username}: `, { hidden: true }))
    if (!password) throw new LoginError('empty_password')

    log(`Masuk sebagai ${config.username}...`)
    return loginWithCredentials(this.agent, {
      username: config.username,
      password,
      preferGuardCode: steamGuard === 'code',
      askGuardCode,
      onConfirmationNeeded: () => {
        if (steamGuard === 'code') {
          // Only a SteamUtility built before the code option existed ends up here.
          log(
            'SteamUtility ini belum mendukung mode kode. Build ulang: node scripts/build-libs.mjs',
          )
        }
        log('Buka app Steam Mobile dan setujui permintaan login ini. Menunggu...')
      },
    })
  }

  // An unscanned code expires after a while. A new one is only requested when asked for, so a
  // forgotten terminal doesn't keep opening Steam sign-in attempts.
  async signInWithQr(config) {
    for (;;) {
      const display = new QrDisplay()
      try {
        const session = await loginWithQr(this.agent, {
          onChallenge: (url, { rotated }) => display.show(url, rotated),
          onScanState: scanned =>
            display.note(
              scanned
                ? 'Kode sudah di-scan. Setujui login di app Steam Mobile...'
                : 'Scan dibatalkan. Menunggu scan berikutnya...',
            ),
          onApproved: () => display.note('Disetujui. Menyelesaikan login...'),
        })
        if (
          config.username &&
          session.accountName.toLowerCase() !== config.username.toLowerCase()
        ) {
          log(
            `Catatan: yang login adalah ${session.accountName}, bukan ${config.username} dari config.`,
          )
        }
        return session
      } catch (error) {
        if (!(error instanceof LoginError && error.expired)) throw error
        log('Kode QR kedaluwarsa sebelum di-scan.')
        await ask('Tekan Enter untuk kode QR baru, atau Ctrl+C untuk batal. ')
      }
    }
  }

  async listGames() {
    log('Mengambil daftar game...')
    const reply = await this.agent.request(
      'get_owned_apps',
      { gamesOnly: true, language: 'english' },
      { timeoutMs: 3 * 60_000 },
    )
    if (!reply.ok) throw new Error(`Gagal mengambil daftar game: ${reply.error}`)

    const games = [...(reply.result?.games ?? [])].sort(
      (a, b) =>
        (b.playtimeForeverMinutes ?? 0) - (a.playtimeForeverMinutes ?? 0) ||
        (a.name ?? '').localeCompare(b.name ?? ''),
    )
    console.log(`${'App ID'.padStart(8)}  ${'Jam main'.padStart(9)}  Nama`)
    for (const game of games) {
      console.log(
        `${String(game.appId).padStart(8)}  ${formatHours(game.playtimeForeverMinutes)}  ${game.name ?? '(tanpa nama)'}`,
      )
    }
    log(`${games.length} game.`)
  }

  async idle(appIds) {
    this.watchEvents()
    log('Mulai idle. Tekan Ctrl+C untuk berhenti.')
    const reply = await this.agent.request('idle_set', { appIds })
    if (!reply.ok) throw new Error(`Gagal mulai idle: ${reply.error}`)
    this.idling = true
    void this.printGameNames(appIds)
    // Runs until Ctrl+C or a fatal event; both end the process through shutdown().
    await new Promise(() => {})
  }

  // Looks the idled App IDs up in the account's library, so a typo or an unowned game shows up
  // instead of silently idling nothing (Steam ignores games the account doesn't own).
  async printGameNames(appIds) {
    try {
      const reply = await this.agent.request(
        'get_owned_apps',
        { gamesOnly: false, language: 'english' },
        { timeoutMs: 3 * 60_000 },
      )
      if (!reply.ok || this.stopping) return
      const names = new Map((reply.result?.games ?? []).map(game => [game.appId, game.name]))
      for (const id of appIds) {
        const name = names.has(id)
          ? (names.get(id) ?? '(tanpa nama)')
          : 'tidak ditemukan di library akun ini, Steam akan mengabaikannya'
        log(`  ${id}: ${name}`)
      }
    } catch {
      // Only a nicety; idling works without it.
    }
  }

  watchEvents() {
    let lastIdleState = ''
    let reconnecting = false
    let blocked = false

    this.agent.on('agent_event', (name, payload) => {
      if (this.stopping) return
      switch (name) {
        case 'idle_state': {
          const key = JSON.stringify(payload)
          if (key === lastIdleState) return
          lastIdleState = key
          const locked = payload.familyLockedAppIds ?? []
          const active = (payload.appIds ?? []).filter(id => !locked.includes(id))
          log(
            active.length > 0
              ? `Sedang idle ${active.length} game: ${active.join(', ')}`
              : 'Tidak ada game yang sedang di-idle.',
          )
          if (locked.length > 0) {
            log(`Ditahan Steam Families (sedang dimainkan anggota lain): ${locked.join(', ')}`)
          }
          return
        }
        case 'status_changed':
          if (payload.loggedOn) {
            if (reconnecting) log('Tersambung kembali ke Steam.')
            reconnecting = false
          } else if (payload.result === 'Reconnecting') {
            if (!reconnecting) log('Koneksi ke Steam terputus, menyambung ulang...')
            reconnecting = true
          } else if (payload.result === 'LoggedInElsewhere') {
            void this.fail(
              'Akun ini login di tempat lain dan sesi ini digantikan. Idle dihentikan.',
            )
          } else if (payload.result === 'Disconnected') {
            void this.fail('Terputus dari Steam dan tidak bisa menyambung ulang.')
          }
          return
        case 'session_rejected':
          void this.fail(
            `Steam menolak sesi ini (${payload.result}). Token login dihapus, ` +
              'jalankan ulang untuk login lagi.',
            { clearToken: true },
          )
          return
        case 'playing_session':
          if (payload.blocked === blocked) return
          blocked = payload.blocked
          log(
            blocked
              ? `Idle dijeda: akun ini sedang memainkan game${payload.appId ? ` ${payload.appId}` : ''} di perangkat lain.`
              : 'Idle dilanjutkan.',
          )
          return
      }
    })
  }

  async fail(message, { clearToken = false } = {}) {
    if (this.stopping) return
    console.error(`[x] ${message}`)
    if (clearToken) await clearSession(this.sessionPath).catch(() => {})
    await this.shutdown(1)
  }

  // Stops idling and logs out before closing the daemon, so Steam drops the "in game" status right
  // away. A second Ctrl+C skips all that.
  async shutdown(code) {
    if (this.stopping) {
      this.agent?.kill()
      process.exit(code)
    }
    this.stopping = true
    const agent = this.agent
    if (agent?.running) {
      if (this.idling) {
        log('Menghentikan idle...')
        await agent.request('idle_set', { appIds: [] }, { timeoutMs: 5000 }).catch(() => {})
      }
      await agent.request('logout', {}, { timeoutMs: 5000 }).catch(() => {})
      await agent.stop()
    }
    process.exit(code)
  }
}

let runtime = null

async function main() {
  let values
  try {
    ;({ values } = parseArgs({
      options: {
        'config': { type: 'string', short: 'c' },
        'apps': { type: 'string', short: 'a' },
        'games': { type: 'boolean', short: 'g' },
        'qr': { type: 'boolean' },
        'code': { type: 'boolean' },
        'forget-session': { type: 'boolean' },
        'verbose': { type: 'boolean', short: 'v' },
        'help': { type: 'boolean', short: 'h' },
      },
    }))
  } catch (error) {
    console.error(`[x] ${error.message}\nLihat --help.`)
    return 2
  }

  if (values.help) {
    console.log(HELP)
    return 0
  }

  const configPath = values.config ? resolve(values.config) : defaultConfigPath()
  const configDir = dirname(configPath)
  const sessionPath = sessionPathFor(configPath)

  if (values['forget-session']) {
    await clearSession(sessionPath)
    log(`Token login dihapus: ${sessionPath}`)
    return 0
  }

  const config = await loadConfig(configPath)
  if (config.password && config.readableByOthers) {
    log(`Peringatan: ${configPath} bisa dibaca user lain. Jalankan: chmod 600 "${configPath}"`)
  }

  const loginMethod = values.qr ? 'qr' : config.loginMethod
  const steamGuard = values.code ? 'code' : config.steamGuard
  if (loginMethod === 'password' && !config.username) {
    throw new ConfigError('"username" wajib diisi di config, atau login dengan QR (--qr).')
  }

  const appIds = values.apps === undefined ? config.appIds : parseAppIds(values.apps)
  if (!values.games) {
    if (appIds.length === 0) {
      throw new ConfigError(
        'Belum ada game untuk di-idle. Isi "appIds" di config atau pakai --apps.',
      )
    }
    if (appIds.length > MAX_IDLE_GAMES) {
      throw new ConfigError(
        `Steam hanya bisa idle ${MAX_IDLE_GAMES} game sekaligus, config berisi ${appIds.length}.`,
      )
    }
  }

  const exePath = await resolveSteamUtility({
    configured: config.steamUtilityPath,
    configDir,
    repoRoot: REPO_ROOT,
  })
  const cacheDir = join(configDir, 'cache')
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })

  runtime = new Runtime({ exePath, cacheDir, sessionPath, verbose: Boolean(values.verbose) })
  // Ctrl+C while idling is the normal way to stop, so it exits cleanly; before that it's a cancel.
  process.on('SIGINT', () => void runtime.shutdown(runtime.idling ? 0 : 130))
  process.on('SIGTERM', () => void runtime.shutdown(runtime.idling ? 0 : 143))
  process.on('exit', () => runtime?.agent?.kill())

  await runtime.signIn(config, { loginMethod, steamGuard })
  if (values.games) {
    await runtime.listGames()
    await runtime.shutdown(0)
  }
  await runtime.idle(appIds)
}

main().then(
  code => process.exit(code ?? 0),
  async error => {
    if (error instanceof PromptCancelled) {
      console.error(error.message)
    } else if (error instanceof ConfigError || error instanceof LoginError) {
      console.error(`[x] ${error.message}`)
    } else {
      console.error(`[x] ${error?.stack ?? error}`)
    }
    const code = error instanceof PromptCancelled ? 130 : 1
    if (runtime) await runtime.shutdown(code)
    process.exit(code)
  },
)
