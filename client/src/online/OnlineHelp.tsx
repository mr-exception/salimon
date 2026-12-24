import { FieldManual, useFirstUseGuide } from '../FirstUseGuide.tsx'
import type { GuideProgress } from '../firstUseGuide.ts'
import { cockpitText, onlineText } from '../ui/interfaceText.ts'
import { Dialog } from '../ui/primitives.tsx'
import { guideSignals, onlineGuide, type GuideScene, type OnlineTopic } from './guide.ts'

export function useOnlineGuide({ enabled, ...scene }: GuideScene & { readonly enabled: boolean }) {
  const { eligible, observed } = guideSignals(scene)
  return useFirstUseGuide(onlineGuide, true, enabled, eligible, observed)
}

export function OnlineHelp({ progress, onReset, onClose }: { progress: GuideProgress<OnlineTopic>; onReset: () => void; onClose: () => void }) {
  return <Dialog open title={onlineText.help} initialFocus="heading" onDismiss={onClose}>
    <FieldManual guide={onlineGuide} progress={progress} open onReset={onReset} />
    <details className="field-control-reference">
      <summary>Control reference</summary>
      <p>Right-click ground or W A S D: walk. Walking stops gathering.</p>
      <p>E: use the nearest thing. Everything else in reach has a button.</p>
      <p>I: equipment · F1: this help · Escape: close the open window, or stop walking.</p>
      <p>In the cockpit: {cockpitText.camera}</p>
      <p>The world never pauses. Other travelers and your machines go on while a window is open.</p>
    </details>
  </Dialog>
}
