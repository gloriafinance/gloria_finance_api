import "reflect-metadata"
import {
  BunKitServer,
  CorsModule,
  FileUploadModule,
  HealthModule,
  RequestContextModule,
  SecurityModule,
} from "bun-platform-kit"

import { controllersModule, SocketIOService } from "./bootstrap"
import { FactoryService } from "./bootstrap/FactoryService"
import {
  McpRuntimeService,
  readMcpRuntimeConfig,
} from "./SecuritySystem/infrastructure/mcp/McpRuntime"
import { StartQueueService } from "@/Shared/infrastructure"
import { Queues } from "./queues"
import { RateLimitModule } from "@/Shared/infrastructure/modules/RateLimitModule"
import { MongoDBService } from "@/bootstrap/MongoDB.service.ts"
import { ChurchBankingWebhookBunAdapter } from "@/Webhook/infrastructure/http/ChurchBankingWebhookBun.adapter.ts"

const mcpConfig = readMcpRuntimeConfig()
const mongoService = new MongoDBService()

const socketIOService = SocketIOService.getInstance()
const socketOptions = socketIOService.getBunWebSocketAdapterOptions()
let mcpRuntime: McpRuntimeService | undefined
if (mcpConfig) {
  try {
    await mongoService.initialize()
    mcpRuntime = await McpRuntimeService.open(mcpConfig, socketOptions)
  } catch {
    await mongoService.stop()
    throw new Error(
      "MCP runtime initialization failed; check the ERP MongoDB policy and OAuth configuration"
    )
  }
}

const adapterOptions = mcpRuntime?.getAdapterOptions() ?? socketOptions
const server = new BunKitServer(Number(process.env.APP_PORT || 8080), {
  adapter: new ChurchBankingWebhookBunAdapter(adapterOptions),
  hostname: process.env.NODE_ENV === "production" ? "127.0.0.1" : "0.0.0.0",
})

server.addModules([
  new CorsModule({
    allowedHeaders: ["content-type", "authorization"],
  }),
  new HealthModule(),
  new SecurityModule(),
  new RequestContextModule(),
  new RateLimitModule({
    excludePaths: [
      "/ui/queues",
      "/health",
      "/webhooks/church-banking",
      "/webhooks/telegram",
      "/docs",
    ],
    windowMs: 8 * 60 * 1000,
    limit: 100,
    standardHeaders: true,
    legacyHeaders: false,
  }),
  new FileUploadModule({
    maxBodyBytes: Number(process.env.UPLOAD_MAX_BODY_BYTES ?? 25 * 1024 * 1024),
    maxFileBytes: Number(process.env.UPLOAD_MAX_FILE_BYTES ?? 25 * 1024 * 1024),
    maxFiles: 10,
    allowedMimeTypes: [
      "image/*",
      "application/pdf",
      "text/csv",
      "application/csv",
      "application/vnd.ms-excel",
    ],
  }),
  controllersModule(),
])

server.addServices([
  new FactoryService(),
  mongoService,
  ...(mcpRuntime ? [mcpRuntime] : []),
])

server.getApp().set?.("trustProxy", ["127.0.0.1/8"])
StartQueueService({
  app: server.getApp(),
  listQueues: Queues(),
  credentials: {
    user: process.env.BULL_USER!,
    password: process.env.BULL_PASS!,
  },
})
server.start()
