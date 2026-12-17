import assert from 'node:assert/strict'
import { chmod, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  ConfigError,
  defaultConfigPath,
  loadConfig,
  parseAppIds,
  readSession,
  resolveSteamUtility,
  validateConfig,
  writeSession,
} from '../lib/config.mjs'
import { FAKE_AGENT } from './fixtures.mjs'

const tempDir = () => mkdtemp(join(tmpdir(), 'sgi-cli-config-'))

test('parseAppIds takes arrays and comma lists, dropping duplicates', () => {
  assert.deepEqual(parseAppIds([570, '440', 570]), [570, 440])
  assert.deepEqual(parseAppIds(' 570, 440 ,'), [570, 440])
  assert.deepEqual(parseAppIds([]), [])
})

test('parseAppIds rejects anything that is not a positive 32-bit id', () => {
  for (const bad of [[0], [-1], [1.5], ['abc'], [4294967296], [''], 570]) {
    assert.throws(() => parseAppIds(bad), ConfigError, JSON.stringify(bad))
  }
})

test('validateConfig fills in defaults and treats empty strings as missing', () => {
  assert.throws(() => validateConfig([]), ConfigError)
  assert.deepEqual(validateConfig({ username: ' me ', password: '', appIds: [570] }), {
    username: 'me',
    password: undefined,
    appIds: [570],
    steamUtilityPath: undefined,
    loginMethod: 'password',
    steamGuard: 'app',
  })
  // A QR sign-in needs neither a username nor a password.
  const qr = validateConfig({ loginMethod: 'qr', steamGuard: 'code' })
  assert.equal(qr.username, undefined)
  assert.equal(qr.loginMethod, 'qr')
  assert.equal(qr.steamGuard, 'code')
})

test('validateConfig rejects unknown login and Steam Guard modes', () => {
  assert.throws(() => validateConfig({ loginMethod: 'magic' }), /loginMethod/)
  assert.throws(() => validateConfig({ steamGuard: 'sms' }), /steamGuard/)
  assert.throws(() => validateConfig({ username: 42 }), /username/)
})

test('loadConfig explains a missing file and flags one other users can read', async () => {
  const dir = await tempDir()
  const path = join(dir, 'config.json')
  await assert.rejects(loadConfig(path), /config\.example\.json/)

  await writeFile(path, '{ not json')
  await assert.rejects(loadConfig(path), /bukan JSON/)

  await writeFile(path, JSON.stringify({ username: 'me', password: 'pw', appIds: [570] }))
  await chmod(path, 0o644)
  assert.equal((await loadConfig(path)).readableByOthers, true)
  await chmod(path, 0o600)
  assert.equal((await loadConfig(path)).readableByOthers, false)
})

test('defaultConfigPath honours SGI_CLI_CONFIG and XDG_CONFIG_HOME', () => {
  assert.equal(defaultConfigPath({ SGI_CLI_CONFIG: '/tmp/x.json' }), '/tmp/x.json')
  assert.equal(defaultConfigPath({ XDG_CONFIG_HOME: '/cfg' }), '/cfg/sgi-cli/config.json')
})

test('writeSession keeps the token private and readSession matches the username', async () => {
  const dir = await tempDir()
  const path = join(dir, 'nested', 'session.json')
  await writeSession(path, { username: 'Me', accountName: 'me_real', tokenB64: 'dG9r' })

  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.deepEqual(await readSession(path, 'me'), {
    username: 'Me',
    accountName: 'me_real',
    tokenB64: 'dG9r',
  })
  assert.equal(await readSession(path, 'someone_else'), null)
  assert.equal((await readSession(path, undefined)).accountName, 'me_real')
  assert.equal(await readSession(join(dir, 'missing.json'), 'me'), null)

  // An existing file keeps its old mode through writeFile, so writeSession has to fix it.
  await chmod(path, 0o644)
  await writeSession(path, { username: 'Me', accountName: 'me_real', tokenB64: 'dG9r' })
  assert.equal((await stat(path)).mode & 0o777, 0o600)
})

test('resolveSteamUtility prefers the env var, then config, then the repo build', async () => {
  const dir = await tempDir()
  const env = {}

  assert.equal(
    await resolveSteamUtility({ configured: FAKE_AGENT, configDir: dir, repoRoot: dir, env }),
    FAKE_AGENT,
  )
  assert.equal(
    await resolveSteamUtility({
      configured: '/nope',
      configDir: dir,
      repoRoot: dir,
      env: { SGI_STEAMUTILITY_PATH: FAKE_AGENT },
    }),
    FAKE_AGENT,
  )
  await assert.rejects(
    resolveSteamUtility({ configured: './missing', configDir: dir, repoRoot: dir, env }),
    /tidak ditemukan/,
  )
  await assert.rejects(
    resolveSteamUtility({ configDir: dir, repoRoot: dir, env }),
    /pnpm build:libs/,
  )
})
