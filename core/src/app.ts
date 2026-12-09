import 'reflect-metadata'
import { Controller, DynamicModule, Get, Inject, Module, OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ApiOkResponse, ApiServiceUnavailableResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { MongoClient } from 'mongodb'
import type { CoreConfig } from './config'

const DATABASE = Symbol('Core database')
const prefix = 'api/v1'

class Database implements OnApplicationShutdown {
  private readonly client: MongoClient
  constructor(private readonly config: CoreConfig) {
    this.client = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: 1000, connectTimeoutMS: 1000 })
  }

  async ready() {
    try {
      const reply = await this.client.db(this.config.mongodbDatabase).command(
        { hello: 1 }, { readPreference: 'primary', timeoutMS: 1000 },
      )
      return reply.ok === 1 && reply.isWritablePrimary === true && typeof reply.setName === 'string' && !!reply.setName
    } catch {
      return false
    }
  }

  async onApplicationShutdown() {
    await this.client.close()
  }
}

@Controller('health')
class HealthController {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  @Get('live')
  @ApiOkResponse({ description: 'The Core process can serve HTTP.' })
  live() {
    return { status: 'live' }
  }

  @Get('ready')
  @ApiOkResponse({ description: 'A writable MongoDB replica-set primary is reachable.' })
  @ApiServiceUnavailableResponse({ description: 'The database is unavailable or has no writable replica-set primary.' })
  async ready() {
    if (!await this.database.ready()) {
      throw new ServiceUnavailableException({ status: 'not_ready', database: 'unavailable' })
    }
    return { status: 'ready', database: 'ready' }
  }
}

@Module({})
class CoreModule {}

export async function createApp(config: CoreConfig) {
  const module: DynamicModule = {
    module: CoreModule,
    controllers: [HealthController],
    providers: [{ provide: DATABASE, useFactory: () => new Database(config) }],
  }
  // Only the entry point emits fixed structured events. Exception/logger
  // messages, connection strings and HTTP headers never enter that stream.
  const app = await NestFactory.create(module, { logger: false, abortOnError: false, bodyParser: false })
  app.getHttpAdapter().getInstance().disable('x-powered-by')
  app.setGlobalPrefix(prefix)
  app.enableCors({ origin: config.corsOrigins })
  if (config.openApi) {
    const description = new DocumentBuilder().setTitle('Salimon Core').setVersion('1').build()
    SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, description), {
      useGlobalPrefix: true, raw: ['json'], swaggerOptions: { supportedSubmitMethods: [] },
    })
  }
  return app
}
