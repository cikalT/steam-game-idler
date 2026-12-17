import { createInterface } from 'node:readline'

export class PromptCancelled extends Error {
  constructor() {
    super('Dibatalkan.')
    this.name = 'PromptCancelled'
  }
}

// Asks one question on the terminal. `hidden` keeps the answer off the screen (for passwords);
// it only matters on a real terminal, since piped input is never echoed anyway. Rejects with
// PromptCancelled on Ctrl+C or when input ends before an answer.
export function ask(
  question,
  { hidden = false, input = process.stdin, output = process.stdout } = {},
) {
  const terminal = Boolean(input.isTTY && output.isTTY)
  const rl = createInterface({ input, output, terminal })
  const mute = hidden && terminal
  if (mute) {
    output.write(question)
    // readline echoes what is typed through this internal hook. Silencing it is the usual way to
    // read a password without pulling in a dependency.
    rl._writeToOutput = () => {}
  }

  return new Promise((resolve, reject) => {
    let answered = false
    rl.on('SIGINT', () => rl.close())
    rl.on('close', () => {
      // A muted prompt swallowed the Enter key, and a cancelled one never got one.
      if (mute || (terminal && !answered)) output.write('\n')
      if (!answered) reject(new PromptCancelled())
    })
    rl.question(mute ? '' : question, answer => {
      answered = true
      resolve(answer)
      rl.close()
    })
  })
}
