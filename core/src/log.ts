import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { ConfigError } from './config'
import { errorCategory } from './diagnostics'

/** Core's only way to log. Every record is one line of JSON: `info` goes to stdout, the rest to stderr.
 *
 * A record names what failed, why and where, and never carries private data. Callers pass identifiers that Core made and
 * fixed words, never an address, a name, a token or a request body. Errors go through `describeError`, which holds back what others wrote. */

export type Level = 'info' | 'warn' | 'error'
type Fields = Readonly<Record<string, unknown>>

export interface ErrorDescription {
  readonly name: string
  readonly code?: string | number
  readonly codeName?: string
  readonly status?: number
  /** Only a message that Core itself wrote. */
  readonly message?: string
  /** Innermost first: Core's own source positions, and the library files between them. */
  readonly at?: readonly string[]
  readonly cause?: ErrorDescription
}

const root = resolve(__dirname, '..') + sep
const compiled = __dirname + sep
const library = sep + 'node_modules' + sep
const maxFrames = 8
const maxCauses = 5

const maps = new Map<string, SourceMap | null>()

/** The TypeScript position of a compiled one, or the compiled one without a usable map. */
function sourcePosition(file: string, line: number, column: number) {
  let map = maps.get(file)
  if (map === undefined) {
    try { map = new SourceMap(JSON.parse(readFileSync(file + '.map', 'utf8'))) } catch { map = null }
    maps.set(file, map)
  }
  const entry = map?.findEntry(line - 1, column - 1)
  const [path, at] = entry && 'originalSource' in entry
    ? [join(dirname(file), entry.originalSource), entry.originalLine + 1] : [file, line]
  return path.slice(root.length) + ':' + at
}

/** Only file positions leave a stack. Its first lines repeat the message, which can hold anything. */
function frames(stack: string) {
  const at: string[] = []
  let own: boolean | undefined
  for (const line of stack.split('\n')) {
    if (!/^ {4}at /.test(line)) continue
    const [, file = '', row, column] = /(?:^ {4}at (?:async )?|\()((?:\/|[A-Za-z]:\\)[^()]*):(\d+):(\d+)\)?$/.exec(line) ?? []
    const fromCore = file.startsWith(compiled)
    // The innermost frame is where the error was made.
    own ??= fromCore
    if (at.length === maxFrames) break
    if (fromCore) at.push(sourcePosition(file, Number(row), Number(column)))
    else if (file.includes(library)) at.push(file.slice(file.lastIndexOf(library) + library.length) + ':' + row)
  }
  return { at, own: own === true }
}

/** Core writes its messages itself, from fixed words and item names. Hold back anything that still looks like an address. */
const plainMessage = (message: unknown): message is string =>
  typeof message === 'string' && message.length > 0 && message.length <= 200 && !/[@\r\n]|:\/\//.test(message)

export function describeError(error: unknown, depth = 1): ErrorDescription {
  if (typeof error !== 'object' || error === null) return { name: typeof error }
  const { name, code, codeName, message, stack, cause, $metadata } = error as Record<string, unknown>
  const { at, own } = frames(typeof stack === 'string' ? stack : '')
  const status = ($metadata as { httpStatusCode?: unknown } | undefined)?.httpStatusCode
  // Classes of Core that do not set a name are still told apart by their class.
  const title = name === 'Error' ? error.constructor?.name : name
  return {
    name: typeof title === 'string' && /^[A-Za-z]\w{0,63}$/.test(title) ? title : 'Error',
    ...((typeof code === 'number' || typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) && { code }),
    ...(typeof codeName === 'string' && /^[A-Za-z]{1,64}$/.test(codeName) && { codeName }),
    ...(typeof status === 'number' && { status }),
    ...(own && plainMessage(message) && { message }),
    ...(at.length && { at }),
    ...(cause !== undefined && cause !== null && depth < maxCauses && { cause: describeError(cause, depth + 1) }),
  }
}

/** Pass the error that caused a record whenever there is one. Without it nobody can tell why something failed. */
export function log(level: Level, event: string, fields: Fields = {}, ...[error]: [error?: unknown]) {
  const record = { time: new Date().toISOString(), level, event, ...fields,
    ...(error !== undefined && { category: fields.category ?? errorCategory(error), error: describeError(error) }) }
  ;(level === 'info' ? process.stdout : process.stderr).write(JSON.stringify(record) + '\n')
}

/** For what others can repeat at will, or what lasts: log each key once in a while and count the rest in `repeated`. */
export function occasionalLog(intervalMs = 60_000) {
  const seen = new Map<string, { at: number; repeated: number }>()
  return (key: string, ...record: Parameters<typeof log>) => {
    const now = performance.now(), last = seen.get(key)
    if (last && now - last.at < intervalMs) { last.repeated++; return }
    seen.set(key, { at: now, repeated: 0 })
    const [level, event, fields, ...rest] = record
    log(level, event, { ...fields, ...(last?.repeated && { repeated: last.repeated }) }, ...rest)
  }
}

/** The end of a command. A configuration error names its variable. */
export function logCommandFailure(event: string, error: unknown, fields: Fields = {}) {
  log('error', event, { ...fields, ...(error instanceof ConfigError && { category: 'configuration_invalid', variable: error.variable }) }, error)
}

/** Node would print the message of a fatal error as it is, which can hold a connection address. */
export function logCrashes(fields: Fields = { component: 'core' }) {
  process.on('uncaughtException', (error, origin) => {
    log('error', 'core.crashed', { ...fields, origin }, error)
    process.exit(1)
  })
}
