import { expect, it } from "bun:test"
import path from "node:path"

// APP_DIR is imported from the application entry point by the real HTML
// adapter. Isolate its test mock in a child Bun process so it cannot affect
// unrelated controller/bootstrap tests in the full suite.
it("validates the cash-flow REST contract in isolation", () => {
  const run = Bun.spawnSync([
    process.execPath,
    "test",
    path.join(import.meta.dir, "CashFlowContract.fixture.ts"),
  ])
  const output = run.stdout.toString() + run.stderr.toString()
  if (run.exitCode !== 0) throw new Error(output)
  expect(output).toContain("3 pass")
  expect(output).toContain("0 fail")
})
