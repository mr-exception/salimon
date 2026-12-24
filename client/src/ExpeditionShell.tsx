import { useEffect, useRef, useState } from 'react'
import { useAudioPreferences } from './audio/ExpeditionAudio.tsx'
import { MenuScreen } from './MenuScreen.tsx'
import { PlayerSettings, usePlayerPreferences } from './PlayerSettings.tsx'
import { useWorldGraphics } from './rendering/WorldGraphicsSettings.tsx'
import { RESOURCE_SAVE_KEY, ResourceSession } from './resourceSession.ts'
import { TopDownView } from './TopDownView.tsx'
import { Button, Dialog } from './ui/primitives.tsx'
import { menuText } from './ui/interfaceText.ts'

type Launch = { kind: 'continue' } | { kind: 'new'; expectedSave: string | null }
type SavedJourney = { available: true; raw: string | null } | { available: false }

function readSavedJourney(): SavedJourney {
  try {
    return { available: true, raw: localStorage.getItem(RESOURCE_SAVE_KEY) }
  } catch {
    return { available: false }
  }
}

function setExpeditionRoute(playing: boolean) {
  const url = new URL(location.href)
  if (playing) url.searchParams.set('scene', 'expedition')
  else url.searchParams.delete('scene')
  history.replaceState(history.state, '', url)
}

export function ExpeditionShell({ direct }: { direct: boolean }) {
  const [playing, setPlaying] = useState(direct)
  const [launch, setLaunch] = useState<Launch>()
  const [retry, setRetry] = useState<Launch>()
  const [save, setSave] = useState(readSavedJourney)
  const [error, setError] = useState('')
  const focusMenu = useRef(false)
  useEffect(() => {
    const refresh = () => setSave(readSavedJourney())
    window.addEventListener('storage', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const begin = (request: Launch) => {
    setError('')
    setRetry(undefined)
    setLaunch(request)
  }
  const startup = (failure: string | null) => {
    if (failure) {
      setError(failure)
      const latest = readSavedJourney()
      const canRetry = launch?.kind === 'continue' ||
        (launch?.kind === 'new' && latest.available && latest.raw === launch.expectedSave)
      setRetry(canRetry ? launch : undefined)
      setSave(latest)
      focusMenu.current = true
      setLaunch(undefined)
      return
    }
    setExpeditionRoute(true)
    setPlaying(true)
  }
  const returnToMenu = () => {
    setSave(readSavedJourney())
    setError('')
    setRetry(undefined)
    focusMenu.current = true
    setPlaying(false)
    setLaunch(undefined)
    setExpeditionRoute(false)
  }

  return <>
    {(playing || launch) && <div inert={!playing} aria-hidden={!playing || undefined}>
      <TopDownView gameplay guidedEntry={Boolean(launch && playing)} onStartup={launch && startup} onReturnToMenu={returnToMenu}
        createResourceSession={launch?.kind === 'new'
          ? (storage, world) => new ResourceSession(storage, world, undefined, undefined, undefined, { expectedSave: launch.expectedSave, wholeCargo: true, lockerPlaytest: true, countedMachines: true })
          : undefined} />
    </div>}
    {!playing && <ExpeditionMenu launch={launch} retry={retry} save={save} error={error} begin={begin} focusMenu={focusMenu.current} />}
  </>
}

function ExpeditionMenu({ launch, retry, save, error, begin, focusMenu }: {
  launch?: Launch
  retry?: Launch
  save: SavedJourney
  error: string
  begin: (request: Launch) => void
  focusMenu: boolean
}) {
  const [replacement, setReplacement] = useState<string>()
  const exportSave = () => {
    const current = readSavedJourney()
    if (!current.available || current.raw === null) return
    const url = URL.createObjectURL(new Blob([current.raw], { type: 'application/octet-stream' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'salimon-expedition-save.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  const mainHeading = useRef<HTMLHeadingElement>(null)
  const player = usePlayerPreferences()
  const graphics = useWorldGraphics()
  const audio = useAudioPreferences()
  useEffect(() => {
    if (focusMenu && !launch) mainHeading.current?.focus()
  }, [focusMenu, launch])
  const openJourney = (request: Launch) => {
    setReplacement(undefined)
    begin(request)
  }

  return <MenuScreen graphics={graphics} player={player} headingRef={mainHeading} busy={!!launch}
    settings={<PlayerSettings audio={audio} graphics={graphics} player={player} />}
    entries={<>
      <Button disabledReason={!save.available ? menuText.storageUnavailable : save.raw === null ? menuText.noSave : undefined}
        onClick={() => openJourney({ kind: 'continue' })}>{menuText.continue}</Button>
      <Button variant="secondary" disabledReason={!save.available ? menuText.storageUnavailable : undefined} onClick={() => {
        if (!save.available) return
        if (save.raw === null) openJourney({ kind: 'new', expectedSave: null })
        else setReplacement(save.raw)
      }}>{menuText.newJourney}</Button>
    </>}
    after={<>
      {error && <p role="alert">{error}</p>}
      {save.available && save.raw !== null && <Button variant="secondary" onClick={exportSave}>{menuText.exportSave}</Button>}
      {retry && <Button variant="secondary" onClick={() => openJourney(retry)}>{menuText.retry}</Button>}
    </>}
    dialogs={replacement !== undefined && <Dialog open title={menuText.confirmTitle} initialFocus="heading" dismissLabel={menuText.keepSave}
      onDismiss={() => setReplacement(undefined)} actions={<Button variant="danger" onClick={() =>
        openJourney({ kind: 'new', expectedSave: replacement })}>{menuText.replaceSave}</Button>}>
      <p>{menuText.replaceWarning}</p>
    </Dialog>}>
    {launch && <p role="status">{menuText.opening}</p>}
  </MenuScreen>
}
