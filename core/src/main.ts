import { createRuntimeApp, probeDatabaseAtStartup } from './app'
import { ConfigError, loadConfig } from './config'

import { errorCategory } from './diagnostics'
import { openConfiguredGameplay } from './online/runtime-config'

async function main() {
  let phase = 'configuration'
  try {
    const config = loadConfig(process.env)
    phase = 'gameplay_setup'
    const gameplay = await openConfiguredGameplay(config, process.env)
    phase = 'application_setup'
    const app = await createRuntimeApp(config, process.env, gameplay?.simulation, gameplay?.transport)
      .catch(async error => {
        await gameplay?.simulation.close().catch(() => undefined)
        throw error
      })
    app.enableShutdownHooks()
    try {
      phase = 'listen'
      await app.listen(config.port, config.host)
    } catch (error) {
      await app.close().catch(() => undefined)
      throw error
    }
    process.stdout.write(JSON.stringify({ level: 'info', event: 'core.listening', port: config.port }) + '\n')
    probeDatabaseAtStartup(app)
  } catch (error) {
    const event = error instanceof ConfigError
      ? { level: 'error', event: 'core.invalid_configuration', phase, variable: error.variable }
      : { level: 'error', event: 'core.startup_failed', phase, category: errorCategory(error) }
    process.stderr.write(JSON.stringify(event) + '\n')
    process.exitCode = 1
  }
}

void main()
