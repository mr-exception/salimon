/** What a source sent is not what its adapter can read. */
export class MalformedSource extends Error {}

const limits = { columns: 200, rows: 200_000 }

/** Rows of an RFC 4180 document by the names of its header. Every value stays text, so 64-bit names keep all digits. */
export function readCsv(text: string, required: readonly string[]): { readonly columns: readonly string[]; readonly rows: readonly Readonly<Record<string, string>>[] } {
  const lines: string[][] = []
  let line: string[] = [], at = 0
  const end = text.length
  while (at < end) {
    let value = ''
    if (text[at] === '"') {
      for (at++; ;) {
        const quote = text.indexOf('"', at)
        if (quote < 0) throw new MalformedSource('Quoted value without an end')
        value += text.slice(at, quote)
        at = quote + 1
        if (text[at] !== '"') break
        value += '"'
        at++
      }
      if (at < end && !',\r\n'.includes(text[at]!)) throw new MalformedSource('Text after a quoted value')
    } else {
      const start = at
      while (at < end && !',\r\n'.includes(text[at]!)) at++
      value = text.slice(start, at)
      if (value.includes('"')) throw new MalformedSource('Quote inside a plain value')
    }
    line.push(value)
    if (line.length > limits.columns) throw new MalformedSource('Too many columns')
    if (text[at] === ',') {
      at++
      if (at === end) line.push('')
      else continue
    } else if (at < end) at += text.startsWith('\r\n', at) ? 2 : 1
    lines.push(line)
    line = []
    if (lines.length > limits.rows + 1) throw new MalformedSource('Too many rows')
  }
  const [columns, ...rows] = lines
  if (!columns || new Set(columns).size !== columns.length || required.some(name => !columns.includes(name))) throw new MalformedSource('Unexpected columns')
  if (rows.some(row => row.length !== columns.length)) throw new MalformedSource('Row with another number of values than columns')
  return { columns, rows: rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index]!]))) }
}

/** A number, nothing where the source has none, and an error for anything else. */
export function optionalNumber(value: string | undefined): number | null {
  const text = value?.trim() ?? ''
  if (text === '' || text === 'null') return null
  const number = Number(text)
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text) || !Number.isFinite(number)) throw new MalformedSource('Value is no number')
  // A source can write -0, which has no canonical form.
  return number + 0
}
