// Local files for the terminal idler: config.json (written by the user) and session.json (the
// refresh token Steam hands back after a sign-in, written by the script). Both sit in the same
// folder, outside the repo by default, so they can't end up in a commit.
import { constants } from 'node:fs'
import { access, chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Steam only reports up to 32 games "in game" per connection (see IdlingManager.cs).
export const MAX_IDLE_GAMES = 32

// password: username + password, then Steam Guard. qr: scan a QR code with the Steam Mobile app,
// no password needed.
export const LOGIN_METHODS = ['password', 'qr']
// app: let Steam pick (an approval in the Steam Mobile app when it offers one). code: always ask
// for the Steam Guard code instead.
export const STEAM_GUARD_MODES = ['app', 'code']

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

export function defaultConfigPath(env = process.env) {
  if (env.SGI_CLI_CONFIG) return resolve(expandHome(env.SGI_CLI_CONFIG))
  const base = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, 'sgi-cli', 'config.json')
}

export function sessionPathFor(configPath) {
  return join(dirname(configPath), 'session.json')
}

// Accepts a JSON array ([570, "440"]) or a comma-separated string ("570,440"). Duplicates are
// dropped, order is kept.
export function parseAppIds(value) {
  let items
  if (Array.isArray(value)) items = value
  // A stray comma in "570,440," is harmless on the command line, so blanks are skipped there.
  else if (typeof value === 'string') items = value.split(',').filter(part => part.trim() !== '')
  else throw new ConfigError('"appIds" harus berupa daftar angka, misalnya [570, 440].')

  const ids = []
  for (const item of items) {
    const text = String(item).trim()
    const id = Number(text)
    if (!/^\d+$/.test(text) || id <= 0 || id > 0xffffffff) {
      throw new ConfigError(`App ID tidak valid: ${JSON.stringify(item)}`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

export function validateConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('Isi config harus berupa objek JSON.')
  }
  if (raw.username !== undefined && typeof raw.username !== 'string') {
    throw new ConfigError('"username" harus berupa teks.')
  }
  if (raw.password !== undefined && typeof raw.password !== 'string') {
    throw new ConfigError('"password" harus berupa teks.')
  }
  if (raw.steamUtilityPath !== undefined && typeof raw.steamUtilityPath !== 'string') {
    throw new ConfigError('"steamUtilityPath" harus berupa teks.')
  }
  const loginMethod = raw.loginMethod ?? 'password'
  if (!LOGIN_METHODS.includes(loginMethod)) {
    throw new ConfigError(`"loginMethod" harus salah satu dari: ${LOGIN_METHODS.join(', ')}.`)
  }
  const steamGuard = raw.steamGuard ?? 'app'
  if (!STEAM_GUARD_MODES.includes(steamGuard)) {
    throw new ConfigError(`"steamGuard" harus salah satu dari: ${STEAM_GUARD_MODES.join(', ')}.`)
  }
  return {
    username: raw.username?.trim() || undefined,
    password: raw.password ? raw.password : undefined,
    appIds: parseAppIds(raw.appIds ?? []),
    steamUtilityPath: raw.steamUtilityPath || undefined,
    loginMethod,
    steamGuard,
  }
}

export async function loadConfig(path) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ConfigError(
        `Config tidak ditemukan: ${path}\nSalin cli/config.example.json ke sana lalu isi datanya.`,
      )
    }
    throw error
  }

  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new ConfigError(`${path} bukan JSON yang valid: ${error.message}`)
  }

  const config = validateConfig(raw)
  const info = await stat(path)
  return {
    ...config,
    // True when other users on this machine can read the file (and so the password in it).
    readableByOthers: process.platform !== 'win32' && (info.mode & 0o077) !== 0,
  }
}

// Without a username (a QR sign-in config), whichever account's token is saved here is used.
export async function readSession(path, username) {
  let session
  try {
    session = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
  if (
    session === null ||
    typeof session !== 'object' ||
    typeof session.username !== 'string' ||
    (username !== undefined && session.username.toLowerCase() !== username.toLowerCase()) ||
    typeof session.tokenB64 !== 'string' ||
    session.tokenB64 === ''
  ) {
    return null
  }
  return {
    username: session.username,
    accountName: typeof session.accountName === 'string' ? session.accountName : session.username,
    tokenB64: session.tokenB64,
  }
}

export async function writeSession(path, session) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 })
  // writeFile's mode only applies when it creates the file; an older session.json keeps its own.
  await chmod(path, 0o600)
}

export async function clearSession(path) {
  await rm(path, { force: true })
}

// SGI_STEAMUTILITY_PATH wins over the config's steamUtilityPath; without either, the build output
// of `pnpm build:libs` in this repo is used.
export async function resolveSteamUtility({
  configured,
  configDir,
  repoRoot,
  env = process.env,
  platform = process.platform,
}) {
  const explicit = env.SGI_STEAMUTILITY_PATH || configured
  if (explicit) {
    const path = resolve(configDir, expandHome(explicit))
    if (await isExecutable(path)) return path
    throw new ConfigError(`SteamUtility tidak ditemukan atau tidak bisa dijalankan: ${path}`)
  }

  const built = join(
    repoRoot,
    'src-tauri',
    'libs',
    platform === 'win32' ? 'SteamUtility.exe' : 'SteamUtility',
  )
  if (await isExecutable(built)) return built
  throw new ConfigError(
    `SteamUtility belum di-build (${built} tidak ada).\n` +
      'Install .NET 8 SDK lalu jalankan "pnpm build:libs", atau isi "steamUtilityPath" di config.',
  )
}

function expandHome(path) {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path
}

async function isExecutable(path) {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
