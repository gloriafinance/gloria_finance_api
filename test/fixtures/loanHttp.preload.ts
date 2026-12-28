import { mock } from "bun:test"

// Report/email template adapters import this constant from the ERP entrypoint.
// Never run the production bootstrap in this isolated HTTP test.
mock.module("@/app.ts", () => ({ APP_DIR: process.cwd() + "/src" }))
