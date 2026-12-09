import { createApp } from './app'
import { ConfigError, loadConfig } from './config'

async function main() {
  try {
    const config = loadConfig(process.env)
    const app = await createApp(config)
    app.enableShutdownHooks()
    try {
      await app.listen(config.port, config.host)
    } catch (error) {
      await app.close()
      throw error
    }
    process.stdout.write(JSON.stringify({ level: 'info', event: 'core.listening', port: config.port }) + '\n')
  } catch (error) {
    const event = error instanceof ConfigError
      ? { level: 'error', event: 'core.invalid_configuration', variable: error.variable }
      : { level: 'error', event: 'core.startup_failed' }
    process.stderr.write(JSON.stringify(event) + '\n')
    process.exitCode = 1
  }
}

void main()
