// Runs the real sgi-cli.mjs against fake-agent.mjs, typing answers into its prompts the way a
// person would.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ACCOUNT_NAME, CLI, FAKE_AGENT, GOOD_CODE, PASSWORD, TOKEN_B64 } from './fixtures.mjs'

async function setup(config = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sgi-cli-e2e-'))
  const configPath = join(dir, 'config.json')
  await writeFile(
    configPath,
    // JSON.stringify drops keys set to undefined, which is how a test leaves one out.
    JSON.stringify({ username: 'typed_name', password: PASSWORD, appIds: [570, 440], ...config }),
  )
  await chmod(configPath, 0o600)
  return {
    dir,
    configPath,
    sessionPath: join(dir, 'session.json'),
    requestLog: join(dir, 'requests.log'),
  }
}

function runCli(paths, args = [], env = {}) {
  const child = spawn(process.execPath, [CLI, '--config', paths.configPath, ...args], {
    env: {
      ...process.env,
      SGI_CLI_CONFIG: '',
      SGI_STEAMUTILITY_PATH: FAKE_AGENT,
      FAKE_AGENT_LOG: paths.requestLog,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let output = ''
  const listeners = new Set()
  const onData = chunk => {
    output += chunk
    for (const check of listeners) check()
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)

  const exited = new Promise(resolve => child.on('exit', code => resolve(code)))

  // Resolves once `pattern` has appeared `count` times in the combined output.
  const waitFor = (pattern, { count = 1, timeoutMs = 5000 } = {}) =>
    new Promise((resolve, reject) => {
      const check = () => {
        if ((output.match(new RegExp(pattern, 'g')) ?? []).length >= count) {
          listeners.delete(check)
          clearTimeout(timer)
          resolve()
        }
      }
      const timer = setTimeout(() => {
        listeners.delete(check)
        reject(new Error(`Timed out waiting for ${pattern}. Output so far:\n${output}`))
      }, timeoutMs)
      listeners.add(check)
      check()
    })

  return { child, exited, waitFor, output: () => output }
}

async function requests(paths) {
  const text = await readFile(paths.requestLog, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

test('first run asks for Steam Guard, idles, saves the token and stops cleanly on Ctrl+C', async () => {
  const paths = await setup()
  const cli = runCli(paths)

  await cli.waitFor('Kode Steam Guard dari app Steam Mobile: ')
  cli.child.stdin.write('wrong\n')
  await cli.waitFor('Kode Steam Guard salah')
  await cli.waitFor('Kode Steam Guard dari app Steam Mobile: ', { count: 2 })
  cli.child.stdin.write(`${GOOD_CODE.toLowerCase()}\n`)

  await cli.waitFor('Sedang idle 2 game: 570, 440')
  await cli.waitFor('570: Dota 2')
  await cli.waitFor('440: Team Fortress 2')

  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())

  const session = JSON.parse(await readFile(paths.sessionPath, 'utf8'))
  assert.equal(session.username, 'typed_name')
  assert.equal(session.accountName, ACCOUNT_NAME)
  assert.equal(session.tokenB64, TOKEN_B64)
  assert.equal((await stat(paths.sessionPath)).mode & 0o777, 0o600)

  const sent = await requests(paths)
  assert.deepEqual(
    sent.map(r => r.cmd),
    [
      'login',
      'submit_guard_code',
      'submit_guard_code',
      'idle_set',
      'get_owned_apps',
      'idle_set',
      'logout',
    ],
  )
  assert.equal(sent[0].user, 'typed_name')
  assert.equal(Buffer.from(sent[0].passB64, 'base64').toString('utf8'), PASSWORD)
  assert.equal(sent[2].code, GOOD_CODE)
  assert.deepEqual(sent[3].appIds, [570, 440])
  assert.deepEqual(sent[5].appIds, [])
  assert.ok(!cli.output().includes(PASSWORD), 'the password must never be printed')
})

test('a saved token signs in without asking for anything', async () => {
  const paths = await setup({ password: undefined })
  await writeFile(
    paths.sessionPath,
    JSON.stringify({ username: 'typed_name', accountName: ACCOUNT_NAME, tokenB64: TOKEN_B64 }),
  )
  const cli = runCli(paths, ['--apps', '730'])

  await cli.waitFor('token tersimpan')
  await cli.waitFor('Sedang idle 1 game: 730')
  await cli.waitFor('730: tidak ditemukan di library')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())

  const sent = await requests(paths)
  assert.equal(sent[0].cmd, 'login_with_token')
  assert.equal(sent[0].user, ACCOUNT_NAME)
  assert.ok(!sent.some(r => r.cmd === 'login'))
})

test('a stale token falls back to the password and replaces the saved token', async () => {
  const paths = await setup()
  await writeFile(
    paths.sessionPath,
    JSON.stringify({ username: 'typed_name', accountName: ACCOUNT_NAME, tokenB64: 'c3RhbGU=' }),
  )
  const cli = runCli(paths, [], { FAKE_GUARD: 'none' })

  await cli.waitFor('tidak menerima token')
  await cli.waitFor('Sedang idle 2 game')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())

  const session = JSON.parse(await readFile(paths.sessionPath, 'utf8'))
  assert.equal(session.tokenB64, TOKEN_B64)
  assert.deepEqual(
    (await requests(paths)).slice(0, 2).map(r => r.cmd),
    ['login_with_token', 'login'],
  )
})

test('a wrong password exits with a clear message and saves nothing', async () => {
  const paths = await setup({ password: 'not-it' })
  const cli = runCli(paths)

  assert.equal(await cli.exited, 1, cli.output())
  assert.match(cli.output(), /Username atau password salah\./)
  await assert.rejects(stat(paths.sessionPath), { code: 'ENOENT' })
})

test('being signed in somewhere else stops the idler with exit code 1', async () => {
  const paths = await setup()
  const cli = runCli(paths, [], { FAKE_GUARD: 'none', FAKE_AFTER_IDLE: 'elsewhere' })

  assert.equal(await cli.exited, 1, cli.output())
  assert.match(cli.output(), /login di tempat lain/)
})

test('--games lists the library by playtime and exits', async () => {
  const paths = await setup()
  const cli = runCli(paths, ['--games'], { FAKE_GUARD: 'none' })

  assert.equal(await cli.exited, 0, cli.output())
  const dota = cli.output().indexOf('Dota 2')
  const tf2 = cli.output().indexOf('Team Fortress 2')
  assert.ok(dota !== -1 && tf2 !== -1 && dota < tf2, cli.output())
  assert.ok(!(await requests(paths)).some(r => r.cmd === 'idle_set'))
})

test('config problems are reported before anything is started', async () => {
  const paths = await setup({ appIds: [] })
  const cli = runCli(paths)

  assert.equal(await cli.exited, 1, cli.output())
  assert.match(cli.output(), /Belum ada game untuk di-idle/)
  assert.deepEqual(await requests(paths), [])
})

test('--forget-session removes the saved token', async () => {
  const paths = await setup()
  await writeFile(paths.sessionPath, '{}')
  const cli = runCli(paths, ['--forget-session'])

  assert.equal(await cli.exited, 0, cli.output())
  await assert.rejects(stat(paths.sessionPath), { code: 'ENOENT' })
})

test('--qr signs in without a username or password and saves the token for that account', async () => {
  const paths = await setup({ username: undefined, password: undefined })
  const cli = runCli(paths, ['--qr'])

  await cli.waitFor('Scan kode QR ini dengan app Steam Mobile')
  await cli.waitFor('Link kode QR: https://s.team/q/1/1000001')
  await cli.waitFor('Link kode QR: https://s.team/q/1/1000002')
  await cli.waitFor('Kode sudah di-scan')
  await cli.waitFor(`Berhasil masuk sebagai ${ACCOUNT_NAME}`)
  await cli.waitFor('Sedang idle 2 game')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())

  assert.match(cli.output(), /\u2588|\u2580|\u2584/, 'the QR code itself is drawn')
  const session = JSON.parse(await readFile(paths.sessionPath, 'utf8'))
  assert.equal(session.username, ACCOUNT_NAME)
  assert.equal(session.tokenB64, TOKEN_B64)
  assert.equal((await requests(paths))[0].cmd, 'begin_qr_login')
})

test('an expired QR code waits for Enter before asking Steam for a new one', async () => {
  const paths = await setup({ loginMethod: 'qr' })
  const cli = runCli(paths, [], { FAKE_QR: 'expire-once' })

  await cli.waitFor('Kode QR kedaluwarsa')
  await cli.waitFor('Tekan Enter untuk kode QR baru')
  assert.equal((await requests(paths)).filter(r => r.cmd === 'begin_qr_login').length, 1)
  cli.child.stdin.write('\n')

  await cli.waitFor('Link kode QR: https://s.team/q/1/2000001')
  await cli.waitFor('Sedang idle 2 game')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())
})

test('a QR sign-in denied in the app exits with a clear message', async () => {
  const paths = await setup({ loginMethod: 'qr' })
  const cli = runCli(paths, [], { FAKE_QR: 'deny' })

  assert.equal(await cli.exited, 1, cli.output())
  assert.match(cli.output(), /ditolak di app Steam Mobile/)
})

test('--code asks for the Steam Guard code even where Steam offers an in-app approval', async () => {
  const paths = await setup()
  const cli = runCli(paths, ['--code'], { FAKE_GUARD: 'confirm' })

  await cli.waitFor('Kode Steam Guard dari app Steam Mobile: ')
  cli.child.stdin.write(`${GOOD_CODE}\n`)
  await cli.waitFor('Sedang idle 2 game')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())
  assert.equal((await requests(paths))[0].preferGuardCode, true)
})

test('steamGuard "code" on an older SteamUtility explains why it still asks for an approval', async () => {
  const paths = await setup({ steamGuard: 'code' })
  const cli = runCli(paths, [], { FAKE_GUARD: 'confirm-legacy' })

  await cli.waitFor('belum mendukung mode kode')
  await cli.waitFor('Sedang idle 2 game')
  cli.child.kill('SIGINT')
  assert.equal(await cli.exited, 0, cli.output())
})

test('a password sign-in without a username in the config points at --qr', async () => {
  const paths = await setup({ username: undefined })
  const cli = runCli(paths)

  assert.equal(await cli.exited, 1, cli.output())
  assert.match(cli.output(), /"username" wajib diisi.*--qr/)
})
