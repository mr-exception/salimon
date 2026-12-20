import { createRuntimeApp, probeDatabaseAtStartup } from './app'
import { ConfigError, loadConfig } from './config'

import { errorCategory } from './diagnostics'

async function main() {
  let phase = 'configuration'
  try {
    const config = loadConfig(process.env)
    phase = 'application_setup'
    const app = await createRuntimeApp(config, process.env)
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
