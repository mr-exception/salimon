import { useEffect, useRef, useState } from 'react'
import { FIRST_USE_KEY, GUIDE_ORDER, GUIDE_TOPICS, nextGuideTopic, readGuideProgress, recordGuideProgress,
  type GuideProgress, type GuideTopic } from './firstUseGuide.ts'
import { Button } from './ui/primitives.tsx'

const guideStorage = { getItem: (key: string) => localStorage.getItem(key) }
type Signals = Partial<Record<GuideTopic, boolean>>

export function useFirstUseGuide(startedFromMenu: boolean, enabled: boolean, eligible: Signals, observed: Signals) {
  const [progress, setProgress] = useState(() => readGuideProgress(guideStorage))
  const previous = useRef<Signals>({})
  const started = startedFromMenu || progress !== null

  useEffect(() => {
    if (startedFromMenu) setProgress(current => current ?? {})
  }, [startedFromMenu])
  useEffect(() => {
    if (progress === null) return
    try { localStorage.setItem(FIRST_USE_KEY, JSON.stringify(progress)) } catch { /* Keep progress in memory. */ }
  }, [progress])
  useEffect(() => {
    const done = GUIDE_ORDER.filter(id => observed[id] && !previous.current[id])
    previous.current = observed
    if (!started || !done.length) return
    setProgress(current => done.reduce((next, id) => recordGuideProgress(next, id, 'complete'), current ?? {}))
  })

  const topic = enabled && started ? nextGuideTopic(progress ?? {}, eligible) : undefined
  return {
    progress: progress ?? {},
    topic,
    reset: () => setProgress({}),
    dismiss: (id: GuideTopic) => setProgress(current => recordGuideProgress(current ?? {}, id, 'dismissed')),
  }
}

export function FirstUseTip({ id, onDismiss }: { id: GuideTopic; onDismiss: () => void }) {
  const { title, text } = GUIDE_TOPICS[id]
  return <aside className="first-use-tip" aria-label="First-use guidance">
    <div role="status"><strong>{title}</strong><p>{text}</p></div>
    <Button variant="secondary" onClick={onDismiss}>Dismiss tip</Button>
  </aside>
}

const categories = ['Surface', 'Survival', 'Scout', 'Flight'] as const

export function FieldManual({ progress, onReset }: { progress: GuideProgress; onReset: () => void }) {
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = GUIDE_ORDER.filter(id => {
    const { category, title, text } = GUIDE_TOPICS[id]
    const haystack = `${category} ${title} ${text}`.toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
  return <details className="field-manual">
    <summary>Field manual</summary>
    <label>Search help <input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
    {categories.map(category => {
      const topics = matches.filter(id => GUIDE_TOPICS[id].category === category)
      if (!topics.length) return null
      return <section key={category} aria-label={category}>
        <h3>{category}</h3>
        <dl>{topics.map(id => <div key={id}>
          <dt>{GUIDE_TOPICS[id].title}{progress[id] === 'complete' && <small> · Completed</small>}</dt>
          <dd>{GUIDE_TOPICS[id].text}</dd>
        </div>)}</dl>
      </section>
    })}
    {!matches.length && <p role="status">No help topics match this search.</p>}
    <Button variant="secondary" onClick={onReset}>Reset first-use guide</Button>
  </details>
}
