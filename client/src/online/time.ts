import { interfaceLocale } from '../ui/interfaceText.ts'

const clock = new Intl.DateTimeFormat(interfaceLocale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** The player's local time of a moment that Core names. */
export const clockTime = (iso: string) => clock.format(new Date(iso))

/** A span in its two largest units, rounded down to whole minutes. */
export function duration(seconds: number) {
  const minutes = Math.max(1, Math.floor(seconds / 60)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24)
  if (!hours) return `${minutes} min`
  return days ? `${days} d${hours % 24 ? ` ${hours % 24} h` : ''}` : `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
}
