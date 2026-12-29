import { createRuntimeApp, probeDatabaseAtStartup, startEmbeddedMail, startHealthLog } from './app'
import { ConfigError, loadConfig } from './config'

import { log, logCrashes } from './log'
import { openConfiguredGameplay } from './online/runtime-config'

async function main() {
  logCrashes()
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
    // Not before Nest listens for the signal, because any listener keeps Node from stopping by itself.
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => log('info', 'core.stopping', { signal }))
    try {
      phase = 'listen'
      await app.listen(config.port, config.host)
    } catch (error) {
      await app.close().catch(() => undefined)
      throw error
    }
    log('info', 'core.listening', { port: config.port, gameplay: !!gameplay })
    probeDatabaseAtStartup(app)
    startEmbeddedMail(app)
    startHealthLog(app, config.healthLogSeconds)
  } catch (error) {
    if (error instanceof ConfigError) log('error', 'core.invalid_configuration', { component: 'core', phase, category: 'configuration_invalid', variable: error.variable })
    else log('error', 'core.startup_failed', { component: 'core', phase }, error)
    process.exitCode = 1
  }
}

void main()
