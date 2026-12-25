// From core/: node --experimental-strip-types test/ship-balance/stabilizers-report.mts
// Scouts that turn at different rates and about different axes, with one to four units and thrust that is a little off.
import { runStabilizers } from './stabilizers.mts'
import type { Vec3 } from '../../src/world/vector.ts'

const axes: Readonly<Record<string, Vec3>> = { yaw: [0, 0, 1], roll: [0, 1, 0], pitch: [1, 0, 0], tumble: [1, 1, 1] }
const row = (cells: readonly unknown[]) => console.log(`| ${cells.join(' | ')} |`)
const result = (run: ReturnType<typeof runStabilizers>) => [run.settled ? run.minutes.toFixed(1) : 'never', (run.energyJ / 1000).toFixed(1), run.worstWear.toFixed(1)]
row(['Program', 'Turn °/s', 'About', 'Units', 'Thrust', 'Minutes', 'kJ', 'Points of wear']); row(Array(8).fill('---'))
for (const degreesPerS of [0.5, 1, 5]) for (const [name, axis] of Object.entries(axes)) for (const count of [1, 2, 4]) for (const delivered of [0.9, 1.1]) {
  row(['stop', degreesPerS, name, count, `${Math.round(delivered * 100)} %`, ...result(runStabilizers({ program: 'stop', degreesPerS, axis, count, delivered, massKg: 105_000 }))])
}
for (const tiltDeg of [10, 90, 175]) for (const count of [1, 2, 4]) for (const degreesPerS of [0, 1]) {
  row([`align from ${tiltDeg}°`, degreesPerS, 'tumble', count, '100 %', ...result(runStabilizers({ program: 'align', degreesPerS, axis: axes.tumble!, count, tiltDeg }))])
}
for (const count of [1, 4]) row(['match 1 °/s', 0, 'yaw', count, '100 %', ...result(runStabilizers({ program: 'match', degreesPerS: 0, count, turn: [0, 0, Math.PI / 180] }))])
