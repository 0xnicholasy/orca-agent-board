// The plugin's type config ships no Node typings; declare the Node APIs the worker uses.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number; windowsHide?: boolean; cwd?: string; env?: Record<string, string | undefined> },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): {
    stdin: { on(event: 'error', listener: () => void): void; end(text?: string): void } | null
    stdout: { on(event: 'data', listener: (chunk: string) => void): void } | null
    kill(signal: 'SIGKILL'): boolean
  }
}

declare module 'node:fs/promises' {
  export const constants: { X_OK: number }
  export function access(path: string, mode?: number): Promise<void>
  export function lstat(path: string): Promise<{ isDirectory(): boolean; uid: number; mode: number }>
  export function mkdtemp(prefix: string): Promise<string>
  export function writeFile(path: string, text: string, options: { mode: number }): Promise<void>
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:module' {
  export function createRequire(file: string): (id: string) => unknown
}

/** `resourcesPath` is Electron's, so it is missing in a plain Node process. */
declare const process: { env: Record<string, string | undefined>; platform: string; execPath: string; resourcesPath?: string; getuid?: () => number }
