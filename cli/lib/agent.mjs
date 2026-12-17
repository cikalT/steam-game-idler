// Talks to `SteamUtility agent`, the same SteamKit2 daemon the desktop app uses for agent mode
// (libs/SteamUtility/Daemon). One JSON object per line each way: requests carry an `id` and get
// exactly one `{id, ok, result | error}` reply, and anything with an `event` field is an
// unsolicited notification (status changes, refresh tokens, idle state...).
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const DEFAULT_TIMEOUT_MS = 60_000

export class AgentClient extends EventEmitter {
  #child = null
  #exited = false
  #nextId = 1
  #pending = new Map()

  constructor(exePath, { env = {}, onStderrLine } = {}) {
    super()
    this.exePath = exePath
    this.env = env
    this.onStderrLine = onStderrLine
  }

  get running() {
    return this.#child !== null && !this.#exited
  }

  start() {
    const child = spawn(this.exePath, ['agent'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.env },
      // Its own process group, so Ctrl+C in the terminal reaches only this script. The script
      // then stops idling and logs out before closing the daemon, instead of the daemon dying
      // mid-session.
      detached: process.platform !== 'win32',
    })
    this.#child = child

    // Writing to a daemon that already died raises EPIPE on stdin; the exit handler below is what
    // reports that, so the stream error itself is not interesting.
    child.stdin.on('error', () => {})
    createInterface({ input: child.stdout }).on('line', line => this.#handleLine(line))
    createInterface({ input: child.stderr }).on('line', line => this.onStderrLine?.(line))

    child.on('exit', (code, signal) => {
      this.#exited = true
      const error = new Error(`SteamUtility berhenti (kode ${code ?? signal})`)
      for (const entry of this.#pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(error)
      }
      this.#pending.clear()
      this.emit('exit', code, signal)
    })

    return new Promise((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', error => {
        this.#exited = true
        reject(error)
      })
    })
  }

  // Resolves with the raw reply (`ok` may be false); only a timeout or a dead daemon rejects.
  request(cmd, fields = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (!this.running) {
      return Promise.reject(new Error('SteamUtility tidak berjalan'))
    }
    const id = String(this.#nextId++)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`Tidak ada balasan untuk "${cmd}" setelah ${timeoutMs / 1000} detik`))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, timer })
      this.#child.stdin.write(`${JSON.stringify({ id, cmd, ...fields })}\n`)
    })
  }

  // Buffers the named events from now on, so one that arrives in the same read as a reply is not
  // lost before the caller gets around to waiting for it. Call dispose() when done.
  eventQueue(names) {
    const wanted = new Set(names)
    const queued = []
    const waiters = []
    let stopped = false

    const onEvent = (name, payload) => {
      if (!wanted.has(name)) return
      const waiter = waiters.shift()
      if (waiter) waiter.resolve({ name, payload })
      else queued.push({ name, payload })
    }
    const onExit = () => {
      stopped = true
      for (const waiter of waiters.splice(0)) waiter.reject(new Error('SteamUtility berhenti'))
    }
    this.on('agent_event', onEvent)
    this.on('exit', onExit)

    return {
      next: timeoutMs => {
        if (queued.length > 0) return Promise.resolve(queued.shift())
        if (stopped) return Promise.reject(new Error('SteamUtility berhenti'))
        return new Promise((resolve, reject) => {
          const waiter = {
            resolve: value => {
              clearTimeout(timer)
              resolve(value)
            },
            reject: error => {
              clearTimeout(timer)
              reject(error)
            },
          }
          const timer = setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1)
            reject(new Error(`Steam tidak menjawab setelah ${timeoutMs / 1000} detik`))
          }, timeoutMs)
          waiters.push(waiter)
        })
      },
      dispose: () => {
        this.off('agent_event', onEvent)
        this.off('exit', onExit)
      },
    }
  }

  // Closing stdin makes the daemon's read loop end and the process exit; it is killed if it has
  // not gone within the grace period.
  async stop({ graceMs = 3000 } = {}) {
    if (!this.running) return
    const exited = once(this, 'exit')
    this.#child.stdin.end()
    const ac = new AbortController()
    const finished = await Promise.race([
      exited.then(() => true),
      delay(graceMs, false, { signal: ac.signal }).catch(() => false),
    ])
    ac.abort()
    if (!finished) this.kill()
  }

  kill() {
    if (this.running) this.#child.kill('SIGKILL')
  }

  #handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message === null || typeof message !== 'object') return

    if (typeof message.event === 'string') {
      const { event, ...payload } = message
      this.emit('agent_event', event, payload)
      return
    }

    const id = message.id === undefined || message.id === null ? null : String(message.id)
    const entry = id === null ? undefined : this.#pending.get(id)
    if (!entry) return
    this.#pending.delete(id)
    clearTimeout(entry.timer)
    entry.resolve(message)
  }
}
