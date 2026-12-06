import { Urn } from "@/Shared/adapter/Urn"
import { DatabaseTransaction } from "@/Shared/adapter/DatabaseTransaction.adapter"

// StorageProviderService.getInstance() is invoked at module load time by some
// transitive dependency (Financal.queue.ts). Configure the env so it does not
// blow up before any test runs.
process.env.BUCKET_FILES = "test-bucket"
process.env.CLOUD_PROVIDER = "gcp"

const buildLogger = () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  getRequestId: () => undefined,
})

jest.mock("uuid", () => ({
  v4: jest.fn(() => "test-uuid-value"),
  v1: jest.fn(() => "test-uuid-value"),
  v3: jest.fn(() => "test-uuid-value"),
  v5: jest.fn(() => "test-uuid-value"),
}))

jest.mock("nodemailer-express-handlebars", () => ({
  default: jest.fn(() => ({})),
}))

jest.mock("@/Shared/adapter/CustomLogger", () => ({
  Logger: buildLogger,
}))

// Partial mock: the adapters that would touch puppeteer/xls/storage are
// replaced, but the value objects the domain actually needs stay real.
jest.mock("@/Shared/adapter", () => ({
  IdentifyEntity: { get: (prefix: string) => `${prefix}-test-id` },
  Logger: buildLogger,
  XLSExportAdapter: jest.fn(),
  HandlebarsHTMLAdapter: jest.fn(),
  PuppeteerAdapter: jest.fn(),
  GeneratePDFAdapter: jest.fn(),
  MetaWhatsappGraphAdapter: jest.fn(),
  DatabaseTransaction,
  Urn,
}))

jest.mock("@/Shared/decorators", () => ({
  Cache:
    () =>
    (_target: any, _propertyKey: string, descriptor: PropertyDescriptor) =>
      descriptor,
}))

jest.mock("@/Shared/infrastructure/middleware/Permission.middleware", () => ({
  PermissionMiddleware: (_req: any, _res: any, next: any) => next(),
}))

jest.mock("@/Shared/infrastructure/middleware/Can.middleware", () => ({
  Can: () => (_req: any, _res: any, next: any) => next(),
}))
