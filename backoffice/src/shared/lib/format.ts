/** Every time of the site is in UTC and says so, because staff compare it with logs. */
export function utc(time: string) {
  const text = new Date(time).toISOString()
  return `${text.slice(0, 10)} ${text.slice(11, 19)} UTC`
}

const steps = [[86_400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']] as const
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

export function ago(time: string, now = Date.now()) {
  const seconds = Math.round((Date.parse(time) - now) / 1000)
  const [size, unit] = steps.find(([size]) => Math.abs(seconds) >= size) ?? steps[3]
  return relative.format(Math.trunc(seconds / size), unit)
}

const numbers = new Intl.NumberFormat('en', { maximumFractionDigits: 3 })
/** A number always carries its unit. Only a count has none. */
export const quantity = (value: number, unit: string) => (numbers.format(value) + ' ' + unit).trim()
/** All digits that Core has, for physical values that staff compare with a publication. */
export const exact = (value: number, unit: string) => `${value} ${unit}`
