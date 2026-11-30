import { functioningEquipment, GEAR_DEFINITIONS, type EquipmentState } from './equipment.ts'
import { HAZARD_TYPES, hazardRates, type HazardType } from './hazards.ts'
import { number as exactNumber } from './exact.ts'

const labels: Record<HazardType, string> = {
  temperature: 'Temperature', radiation: 'Radiation', poison: 'Toxicity',
}

export function temperatureHazardRate(temperatureC: number) {
  return exactNumber(hazardRates([{ id: 'ambient:temperature', type: 'temperature', temperatureC }]).temperature)
}

/** Project coverage from functioning installed gear and a read-only environment sample. */
export function assessHazardProtection(rates: Readonly<Record<HazardType, number | undefined>>, equipment?: EquipmentState) {
  const available = { temperature: 0, radiation: 0, poison: 0 }
  for (const gear of equipment ? functioningEquipment(equipment) : []) {
    const definition = GEAR_DEFINITIONS[gear.definitionId]!
    if (definition.hazard) available[definition.hazard] += definition.protection
  }
  return HAZARD_TYPES.map(type => {
    const incoming = rates[type], protection = available[type]
    const status = incoming === undefined ? 'Site requirement unknown'
      : incoming === 0 ? 'No protection needed'
      : protection === 0 ? 'Missing protection'
      : protection < incoming ? 'Insufficient protection'
      : 'Protection sufficient'
    return { label: labels[type], incoming, available: protection, status }
  })
}
