#!/usr/bin/env node
// Stands in for `SteamUtility agent` in the tests: same one-JSON-object-per-line protocol and the
// same reply/event order as libs/SteamUtility/Daemon (DaemonHost.cs, AuthFlow.cs), without Steam.
//
//   FAKE_GUARD        device (default) | email | none
//                     confirm: in-app approval, or a device code when preferGuardCode is sent
//                     confirm-legacy: in-app approval always (a SteamUtility without that option)
//   FAKE_QR           ok (default) | deny | expire-once
//   FAKE_AFTER_IDLE   elsewhere: report the session as replaced right after the first idle_set
//   FAKE_AGENT_LOG    file every request is appended to, one JSON line each
/* eslint-disable no-console */
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { ACCOUNT_NAME, GOOD_CODE, PASSWORD, TOKEN_B64 } from './fixtures.mjs'

const guard = process.env.FAKE_GUARD ?? 'device'
const qrMode = process.env.FAKE_QR ?? 'ok'
const afterIdle = process.env.FAKE_AFTER_IDLE
const requestLog = process.env.FAKE_AGENT_LOG

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, ok, result = null, error = undefined) {
  send(ok ? { id, ok, result } : { id, ok, error })
}

function loggedOn() {
  send({ event: 'status_changed', loggedOn: true, result: 'OK', steamId: '76561190000000000' })
}

function credentialsAccepted() {
  loggedOn()
  send({ event: 'refresh_token', username: ACCOUNT_NAME, tokenB64: TOKEN_B64 })
}

if (process.argv[2] !== 'agent') {
  console.log('fake SteamUtility: only "agent" is supported')
  process.exit(2)
}

process.stderr.write('Dec 17 12:00:00.000 [Info] [Daemon] Starting daemon (agent) mode\n')

let awaitingCode = false
let idleSets = 0
let qrAttempts = 0

const rl = createInterface({ input: process.stdin })
rl.on('close', () => process.exit(0))
rl.on('line', line => {
  const request = JSON.parse(line)
  if (requestLog) appendFileSync(requestLog, `${line}\n`)

  switch (request.cmd) {
    case 'login': {
      const password = Buffer.from(request.passB64 ?? '', 'base64').toString('utf8')
      if (password !== PASSWORD) {
        respond(request.id, false, null, 'logon_failed:InvalidPassword')
      } else if (guard === 'none') {
        loggedOn()
        respond(request.id, true, { status: 'success' })
        send({ event: 'refresh_token', username: ACCOUNT_NAME, tokenB64: TOKEN_B64 })
      } else if (
        guard === 'confirm-legacy' ||
        (guard === 'confirm' && request.preferGuardCode !== true)
      ) {
        respond(request.id, true, { status: 'need_guard_confirmation' })
        setTimeout(credentialsAccepted, 50)
      } else {
        awaitingCode = true
        respond(request.id, true, {
          status: 'need_guard_code',
          guardType: guard === 'email' ? 'email' : 'device',
          detail: guard === 'email' ? 'example.com' : null,
        })
      }
      return
    }

    case 'begin_qr_login': {
      qrAttempts += 1
      const attempt = qrAttempts
      respond(request.id, true, {
        status: 'qr_challenge',
        challengeUrl: `https://s.team/q/1/${attempt}000001`,
      })
      if (qrMode === 'expire-once' && attempt === 1) {
        setTimeout(() => {
          send({ event: 'login_failed', error: 'Authentication failed with result Expired.' })
        }, 50)
        return
      }
      setTimeout(() => {
        send({ event: 'qr_challenge_url', challengeUrl: `https://s.team/q/1/${attempt}000002` })
      }, 30)
      setTimeout(() => send({ event: 'qr_scan_state', scanned: true }), 60)
      setTimeout(() => {
        if (qrMode === 'deny') {
          send({ event: 'login_failed', error: 'Authentication failed with result FileNotFound.' })
        } else {
          send({ event: 'qr_approved' })
          credentialsAccepted()
        }
      }, 90)
      return
    }

    case 'submit_guard_code':
      if (!awaitingCode) {
        respond(request.id, false, null, 'no_pending_guard_code')
        return
      }
      respond(request.id, true)
      if (request.code === GOOD_CODE) {
        awaitingCode = false
        credentialsAccepted()
      } else {
        send({
          event: 'guard_code_incorrect',
          guardType: guard === 'email' ? 'email' : 'device',
          detail: null,
        })
      }
      return

    case 'login_with_token':
      if (request.user === ACCOUNT_NAME && request.refreshTokenB64 === TOKEN_B64) {
        loggedOn()
        respond(request.id, true)
      } else {
        respond(request.id, false, null, 'refresh_token_invalid')
        send({ event: 'auth_required' })
      }
      return

    case 'idle_set':
      idleSets += 1
      respond(request.id, true)
      send({ event: 'idle_state', appIds: request.appIds ?? [], familyLockedAppIds: [] })
      if (afterIdle === 'elsewhere' && idleSets === 1) {
        setTimeout(() => {
          send({ event: 'status_changed', loggedOn: false, result: 'LoggedInElsewhere' })
        }, 50)
      }
      return

    case 'get_owned_apps':
      respond(request.id, true, {
        games: [
          { appId: 440, name: 'Team Fortress 2', playtimeForeverMinutes: 30 },
          { appId: 570, name: 'Dota 2', playtimeForeverMinutes: 600 },
        ],
      })
      return

    case 'logout':
      respond(request.id, true)
      send({ event: 'status_changed', loggedOn: false, result: 'Disconnected', steamId: null })
      return

    default:
      respond(request.id, false, null, 'unknown_command')
  }
})
