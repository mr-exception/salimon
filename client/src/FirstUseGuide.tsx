import { useEffect, useRef, useState } from 'react'
import { guideOrder, nextGuideTopic, readGuideProgress, recordGuideProgress, type Guide, type GuideEntry, type GuideProgress } from './firstUseGuide.ts'
import { Button } from './ui/primitives.tsx'

const guideStorage = { getItem: (key: string) => localStorage.getItem(key) }
type Signals<Topic extends string> = Partial<Record<Topic, boolean>>

export function useFirstUseGuide<Topic extends string>(guide: Guide<Topic>, startedFromMenu: boolean, enabled: boolean, eligible: Signals<Topic>, observed: Signals<Topic>) {
  const [progress, setProgress] = useState(() => readGuideProgress(guide, guideStorage))
  const previous = useRef<Signals<Topic>>({})
  const started = startedFromMenu || progress !== null

  useEffect(() => {
    if (startedFromMenu) setProgress(current => current ?? {})
  }, [startedFromMenu])
  useEffect(() => {
    if (progress === null) return
    try { localStorage.setItem(guide.key, JSON.stringify(progress)) } catch { /* Keep progress in memory. */ }
  }, [guide, progress])
  useEffect(() => {
    const done = guideOrder(guide).filter(id => observed[id] && !previous.current[id])
    previous.current = observed
    if (!started || !done.length) return
    setProgress(current => done.reduce((next, id) => recordGuideProgress(next, id, 'complete'), current ?? {}))
  })

  const topic = enabled && started ? nextGuideTopic(guide, progress ?? {}, eligible) : undefined
  return {
    progress: progress ?? {},
    topic,
    reset: () => setProgress({}),
    dismiss: (id: Topic) => setProgress(current => recordGuideProgress(current ?? {}, id, 'dismissed')),
  }
}

export function FirstUseTip({ topic: { title, text }, onDismiss }: { topic: GuideEntry; onDismiss: () => void }) {
  return <aside className="first-use-tip" aria-label="First-use guidance">
    <div role="status"><strong>{title}</strong><p>{text}</p></div>
    <Button variant="secondary" onClick={onDismiss}>Dismiss tip</Button>
  </aside>
}

const categories = ['Surface', 'Survival', 'Scout', 'Flight'] as const

/** The topics that contain every word of the query, by category. */
export function searchManual<Topic extends string>(guide: Guide<Topic>, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = guideOrder(guide).filter(id => {
    const { category, title, text } = guide.topics[id]
    const haystack = `${category} ${title} ${text}`.toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
  return categories.map(category => ({ category, topics: matches.filter(id => guide.topics[id].category === category) })).filter(({ topics }) => topics.length)
}

export function FieldManual<Topic extends string>({ guide, progress, open, onReset }: { guide: Guide<Topic>; progress: GuideProgress<Topic>; open?: boolean; onReset: () => void }) {
  const [query, setQuery] = useState('')
  const groups = searchManual(guide, query)
  return <details className="field-manual" open={open}>
    <summary>Field manual</summary>
    <label>Search help <input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
    {groups.map(({ category, topics }) => <section key={category} aria-label={category}>
      <h3>{category}</h3>
      <dl>{topics.map(id => <div key={id}>
        <dt>{guide.topics[id].title}{progress[id] === 'complete' && <small> · Completed</small>}</dt>
        <dd>{guide.topics[id].text}</dd>
      </div>)}</dl>
    </section>)}
    {!groups.length && <p role="status">No help topics match this search.</p>}
    <Button variant="secondary" onClick={onReset}>Reset first-use guide</Button>
  </details>
}
