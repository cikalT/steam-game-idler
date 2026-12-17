import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentClient } from '../lib/agent.mjs'
import { LoginError, loginWithCredentials, loginWithQr, loginWithToken } from '../lib/auth.mjs'
import { ACCOUNT_NAME, FAKE_AGENT, GOOD_CODE, PASSWORD, TOKEN_B64 } from './fixtures.mjs'

async function withAgent(env, run) {
  const agent = new AgentClient(FAKE_AGENT, { env })
  await agent.start()
  try {
    return await run(agent)
  } finally {
    await agent.stop()
  }
}

test('a wrong Steam Guard code asks again, a right one returns the refresh token', async () => {
  const asked = []
  const session = await withAgent({ FAKE_GUARD: 'device' }, agent =>
    loginWithCredentials(agent, {
      username: 'typed_name',
      password: PASSWORD,
      askGuardCode: async prompt => {
        asked.push(prompt)
        return asked.length === 1 ? 'WRONG' : GOOD_CODE
      },
      onConfirmationNeeded: () => assert.fail('no confirmation expected'),
    }),
  )

  assert.deepEqual(session, { accountName: ACCOUNT_NAME, tokenB64: TOKEN_B64 })
  assert.deepEqual(asked, [
    { guardType: 'device', detail: null, incorrect: false },
    { guardType: 'device', detail: null, incorrect: true },
  ])
})

test('email Steam Guard passes the email hint through', async () => {
  let prompt
  await withAgent({ FAKE_GUARD: 'email' }, agent =>
    loginWithCredentials(agent, {
      username: 'me',
      password: PASSWORD,
      askGuardCode: async p => {
        prompt = p
        return GOOD_CODE
      },
      onConfirmationNeeded: () => assert.fail('no confirmation expected'),
    }),
  )
  assert.deepEqual(prompt, { guardType: 'email', detail: 'example.com', incorrect: false })
})

test('mobile app confirmation waits for the token without asking for a code', async () => {
  let confirmations = 0
  const session = await withAgent({ FAKE_GUARD: 'confirm' }, agent =>
    loginWithCredentials(agent, {
      username: 'me',
      password: PASSWORD,
      askGuardCode: () => assert.fail('no code expected'),
      onConfirmationNeeded: () => confirmations++,
    }),
  )
  assert.equal(confirmations, 1)
  assert.equal(session.tokenB64, TOKEN_B64)
})

test('preferGuardCode turns an in-app approval into a code prompt', async () => {
  let prompt
  const session = await withAgent({ FAKE_GUARD: 'confirm' }, agent =>
    loginWithCredentials(agent, {
      username: 'me',
      password: PASSWORD,
      preferGuardCode: true,
      askGuardCode: async p => {
        prompt = p
        return GOOD_CODE
      },
      onConfirmationNeeded: () => assert.fail('no confirmation expected'),
    }),
  )
  assert.deepEqual(prompt, { guardType: 'device', detail: null, incorrect: false })
  assert.equal(session.tokenB64, TOKEN_B64)
})

test('no Steam Guard at all still picks up the token sent right after the reply', async () => {
  const session = await withAgent({ FAKE_GUARD: 'none' }, agent =>
    loginWithCredentials(agent, {
      username: 'me',
      password: PASSWORD,
      askGuardCode: () => assert.fail('no code expected'),
      onConfirmationNeeded: () => assert.fail('no confirmation expected'),
    }),
  )
  assert.equal(session.tokenB64, TOKEN_B64)
})

test('a wrong password becomes a readable LoginError', async () => {
  await withAgent({}, agent =>
    assert.rejects(
      loginWithCredentials(agent, {
        username: 'me',
        password: 'not-it',
        askGuardCode: () => assert.fail('no code expected'),
        onConfirmationNeeded: () => assert.fail('no confirmation expected'),
      }),
      error => error instanceof LoginError && error.message === 'Username atau password salah.',
    ),
  )
})

test('loginWithToken reports whether Steam took the saved token', async () => {
  await withAgent({}, async agent => {
    assert.equal(await loginWithToken(agent, { accountName: ACCOUNT_NAME, tokenB64: 'bad' }), false)
    assert.equal(
      await loginWithToken(agent, { accountName: ACCOUNT_NAME, tokenB64: TOKEN_B64 }),
      true,
    )
  })
})

test('requests fail fast once the daemon is gone', async () => {
  const agent = new AgentClient(FAKE_AGENT)
  await agent.start()
  await agent.stop()
  await assert.rejects(agent.request('idle_set', { appIds: [] }), /tidak berjalan/)
})

test('QR sign-in shows every rotated code and returns the token once approved', async () => {
  const seen = []
  const session = await withAgent({}, agent =>
    loginWithQr(agent, {
      onChallenge: (url, { rotated }) => seen.push(`${rotated ? 'rotated' : 'first'} ${url}`),
      onScanState: scanned => seen.push(`scanned ${scanned}`),
      onApproved: () => seen.push('approved'),
    }),
  )
  assert.deepEqual(session, { accountName: ACCOUNT_NAME, tokenB64: TOKEN_B64 })
  assert.deepEqual(seen, [
    'first https://s.team/q/1/1000001',
    'rotated https://s.team/q/1/1000002',
    'scanned true',
    'approved',
  ])
})

test('a QR sign-in denied in the app is not treated as an expired code', async () => {
  const noop = () => {}
  await withAgent({ FAKE_QR: 'deny' }, agent =>
    assert.rejects(
      loginWithQr(agent, { onChallenge: noop, onScanState: noop, onApproved: noop }),
      error =>
        error instanceof LoginError &&
        !error.expired &&
        error.message === 'Permintaan login ditolak di app Steam Mobile.',
    ),
  )
})

test('an unscanned QR code that expires can be retried on the same daemon', async () => {
  const noop = () => {}
  const callbacks = { onChallenge: noop, onScanState: noop, onApproved: noop }
  await withAgent({ FAKE_QR: 'expire-once' }, async agent => {
    await assert.rejects(loginWithQr(agent, callbacks), error => error.expired === true)
    const session = await loginWithQr(agent, callbacks)
    assert.equal(session.tokenB64, TOKEN_B64)
  })
})
