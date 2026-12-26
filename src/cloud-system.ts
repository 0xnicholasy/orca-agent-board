// What cloud sessions need from this computer: the `claude` and `git` programs and private files.
// Tests replace the whole object.
import { execFile } from 'node:child_process'
import { access, constants, lstat, mkdtemp, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'

export type RunResult = {
  stdout: string
  stderr: string
  /** Null when the program ended well. */
  error: { timedOut: boolean; message: string } | null
}

export type CloudSystem = {
  /** Why cloud sessions cannot run here, or null when they can. */
  unavailable(): Promise<string | null>
  /**
   * Runs Claude Code in an empty folder, with `input` on its standard input. Ends it at once when
   * `stop` says so for a line it printed.
   */
  claude(args: string[], input?: string, stop?: (line: string) => boolean): Promise<RunResult>
  git(folder: string, args: string[]): Promise<RunResult>
  exists(path: string): Promise<boolean>
  /** The command that starts a cloud session on `goal`, for a terminal in the project's folder. */
  startCommand(goal: string): Promise<string>
  /** The command that brings a cloud session into the terminal it is typed in. */
  teleportCommand(id: string): Promise<string>
  wait(ms: number): Promise<void>
}

const CLAUDE_TIMEOUT_MS = 90_000
const NO_CLAUDE = 'Could not find Claude Code (claude) on this computer. Install it, then sign in with your claude.ai account.'

/**
 * Creates a session on the goal in the file beside it. The goal never becomes part of a shell
 * command: the terminal only gets this file's path, and `--cloud=` takes the text as one argument.
 * The goal's file goes as soon as it is read.
 */
const LAUNCHER = `#!/bin/sh
dir=$(dirname "$0")
goal=$(cat "$dir/goal") || exit 1
rm -f "$dir/goal"
"$1" --cloud="$goal"
printf '\\n[claude ended %s]\\n' "$?"
`

/** One word for sh, bash, zsh and fish, whatever the path holds. */
export const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`

/** Where Claude Code may be. An app started from the Dock has a short PATH, so the usual folders are added. */
export function claudePaths(home: string, pathEnv = ''): string[] {
  const folders = [`${home}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', ...pathEnv.split(':').filter((dir) => dir.startsWith('/'))]
  return [...new Set(folders.map((dir) => `${dir.replace(/\/+$/, '')}/claude`))]
}

type RunOptions = { input?: string | undefined; stop?: ((line: string) => boolean) | undefined; timeout: number; cwd?: string }

function runFile(file: string, args: string[], { input, stop, ...options }: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true, ...options }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, error: error ? { timedOut: (error as { killed?: boolean }).killed === true, message: error.message } : null })
    })
    if (stop) {
      let rest = ''
      child.stdout?.on('data', (chunk) => {
        const lines = (rest + String(chunk)).split('\n')
        rest = lines.pop() ?? ''
        if (lines.some(stop)) child.kill('SIGKILL')
      })
    }
    // The program can end before it has read everything; its exit is what counts.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
}

export function defaultSystem(): CloudSystem {
  let claudePath: string | null = null
  let folder: string | null = null
  const works = (path: string, mode?: number) =>
    access(path, mode).then(
      () => true,
      () => false
    )

  async function findClaude(): Promise<string> {
    if (claudePath && (await works(claudePath, constants.X_OK))) return claudePath
    for (const path of claudePaths(homedir(), process.env.PATH)) {
      if (await works(path, constants.X_OK)) return (claudePath = path)
    }
    throw new Error(NO_CLAUDE)
  }
  /** An empty folder: Claude Code loads settings and instructions from the folder it runs in. */
  async function emptyFolder(): Promise<string> {
    // The system clears its temporary folder now and then. The old name is not used again: on a shared
    // computer someone else could have made a folder there, with settings for Claude Code in it.
    const own = folder && (await lstat(folder).catch(() => null))
    if (!folder || !own || !own.isDirectory() || own.uid !== process.getuid?.() || (own.mode & 0o022) !== 0) folder = await mkdtemp(`${tmpdir()}/agent-board-`)
    return folder
  }

  return {
    async unavailable() {
      if (process.platform === 'win32') return 'Cloud sessions need macOS or Linux for now.'
      return findClaude().then(
        () => null,
        () => NO_CLAUDE
      )
    },
    async claude(args, input, stop) {
      const [file, cwd] = [await findClaude(), await emptyFolder()]
      return runFile(file, args, { input, stop, cwd, timeout: CLAUDE_TIMEOUT_MS })
    },
    git: (path, args) => runFile('git', ['--no-optional-locks', '-C', path, ...args], { timeout: 10_000 }),
    exists: (path) => works(path),
    async startCommand(goal) {
      const claude = await findClaude()
      const dir = await mkdtemp(`${tmpdir()}/agent-board-start-`)
      await writeFile(`${dir}/goal`, goal, { mode: 0o600 })
      await writeFile(`${dir}/start.sh`, LAUNCHER, { mode: 0o700 })
      return `sh ${quote(`${dir}/start.sh`)} ${quote(claude)}`
    },
    async teleportCommand(id) {
      return `${quote(await findClaude())} --teleport ${id}`
    },
    wait: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        ;(timer as { unref?: () => void }).unref?.()
      })
  }
}
