import type { EquipmentState } from './equipment.ts'
import { assessHazardProtection, temperatureHazardRate } from './hazardProtection.ts'
import { PLANET_DEFINITIONS } from './planetDefinition.ts'
import type { Body } from './sampleUniverse.ts'
import type { SurfaceLocation } from './surfaceCoordinates.ts'
import type { EnvironmentSample, bodyEnvironmentSummary } from './planetEnvironment.ts'

export interface ScannerEnvironmentSource {
  environmentSummary(bodyId: string): ReturnType<typeof bodyEnvironmentSummary>
  environmentAt(location: SurfaceLocation): EnvironmentSample
  snapshot: { inventory: { equipment?: EquipmentState } }
}

export function assessScannerEnvironment(selected: Body | undefined, source: ScannerEnvironmentSource, surface?: SurfaceLocation, equipment: EquipmentState | undefined = source.snapshot.inventory.equipment) {
  if (!selected || !PLANET_DEFINITIONS.some(planet => planet.bodyId === selected.id)) return
  const summary = source.environmentSummary(selected.id)
  const local = surface?.bodyId === selected.id ? source.environmentAt(surface) : undefined
  const rows = assessHazardProtection({
    temperature: local ? temperatureHazardRate(local.temperatureC) : undefined,
    radiation: local?.radiationHpPerSecond ?? (summary.safeStartingRegionOverride ? undefined : summary.radiationHpPerSecond),
    poison: local?.toxicityHpPerSecond ?? (summary.safeStartingRegionOverride ? undefined : summary.toxicityHpPerSecond),
  }, equipment)
  return { summary, local, rows }
}
