import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = realpathSync(resolve(import.meta.dir, ".."))
const baseRef = process.argv[2]?.trim() || "origin/main"
const fallbackRefs = ["origin/main", "origin/HEAD", "HEAD"]
const diagnosticHeader = /^.+\(\d+,\d+\): error TS\d+: /
const decoder = new TextDecoder()

function run(command: string[], cwd: string, input?: Uint8Array) {
  const result = Bun.spawnSync(command, { cwd, stdin: input })
  if (!result.success) {
    throw new Error(
      `${command.join(" ")} failed:\n${decoder.decode(result.stderr)}`
    )
  }
  return result.stdout
}

function tryResolve(ref: string): string | undefined {
  const result = Bun.spawnSync(
    [
      "git",
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{commit}`,
    ],
    { cwd: root }
  )
  return result.success ? decoder.decode(result.stdout).trim() : undefined
}

/**
 * CI may hand over a commit that the local clone cannot see: force-pushed
 * history, a shallow checkout, or an empty `github.event.before` on the first
 * push. Fetch it when the remote still serves it, then fall back to the
 * branch the check compares against by default.
 */
function resolveBase(ref: string): { commit: string; label: string } {
  let commit = tryResolve(ref)
  if (
    !commit &&
    Bun.spawnSync(["git", "fetch", "--no-tags", "--quiet", "origin", ref], {
      cwd: root,
    }).success
  ) {
    commit = tryResolve(ref) ?? tryResolve("FETCH_HEAD")
  }
  if (commit) return { commit, label: ref }

  for (const fallback of fallbackRefs) {
    const fallbackCommit = tryResolve(fallback)
    if (fallbackCommit) return { commit: fallbackCommit, label: fallback }
  }
  throw new Error(
    `git cannot resolve the base revision "${ref}" nor any of ${fallbackRefs.join(", ")}. ` +
      "Fetch the base branch (git fetch origin main) or pass one explicitly."
  )
}

function collectDiagnostics(cwd: string): string[] {
  const result = Bun.spawnSync(
    [
      join(cwd, "node_modules", ".bin", "tsc"),
      "--project",
      "tsconfig.build.json",
      "--noEmit",
      "--pretty",
      "false",
    ],
    { cwd }
  )
  if (result.success) return []

  const output = decoder
    .decode(result.stdout)
    .replaceAll("\r\n", "\n")
    .trimEnd()
  const stderr = decoder.decode(result.stderr).trim()
  const diagnostics = output
    .split(/(?=^.+\(\d+,\d+\): error TS\d+: )/m)
    .map((diagnostic) => diagnostic.trimEnd())
  // Config and compiler failures are never treated as existing source debt.
  if (
    stderr ||
    diagnostics.some((diagnostic) => !diagnosticHeader.test(diagnostic)) ||
    /^error TS\d+:/m.test(output)
  ) {
    throw new Error(`TypeScript could not check ${cwd}:\n${output}\n${stderr}`)
  }
  return diagnostics
}

function diagnosticKeyFor(cwd: string) {
  const directories = [
    [realpathSync(join(cwd, "node_modules")), "<repo>/node_modules"],
    [cwd, "<repo>"],
    [root, "<repo>"],
  ] as const
  return (diagnostic: string) => {
    // Match by file and message, independent of line and checkout location.
    let key = diagnostic.replace(/^(.+)\(\d+,\d+\): /, "$1: ")
    for (const [directory, label] of directories) {
      key = key.replaceAll(`${directory}/`, `${label}/`)
      if (
        process.platform === "darwin" &&
        /^\/private\/(tmp|var)\//.test(directory)
      ) {
        key = key.replaceAll(
          `${directory.slice("/private".length)}/`,
          `${label}/`
        )
      }
    }
    return key
  }
}

const current = collectDiagnostics(root)
if (current.length === 0) {
  console.log("TypeScript: no errors.")
} else {
  const { commit: base, label: baseLabel } = resolveBase(baseRef)
  if (baseLabel !== baseRef) {
    console.warn(
      `TypeScript: base revision "${baseRef}" is not available in this clone; comparing against "${baseLabel}" instead.`
    )
  }
  const baselineDir = mkdtempSync(
    join(realpathSync(tmpdir()), "gloria-typecheck-")
  )
  try {
    run(["tar", "-xf", "-"], baselineDir, run(["git", "archive", base], root))
    // Compare both revisions under the same checking policy, even when the
    // base still uses the old TypeScript config.
    for (const config of ["tsconfig.json", "tsconfig.build.json"]) {
      copyFileSync(join(root, config), join(baselineDir, config))
    }
    if (
      readFileSync(join(root, "bun.lock"), "utf8") ===
      readFileSync(join(baselineDir, "bun.lock"), "utf8")
    ) {
      symlinkSync(
        join(root, "node_modules"),
        join(baselineDir, "node_modules"),
        "dir"
      )
    } else {
      run(["bun", "install", "--frozen-lockfile"], baselineDir)
    }

    const baseline = collectDiagnostics(baselineDir)
    const baselineKey = diagnosticKeyFor(baselineDir)
    const currentKey = diagnosticKeyFor(root)
    const counts = new Map<string, number>()
    for (const diagnostic of baseline) {
      const key = baselineKey(diagnostic)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const regressions = current.filter((diagnostic) => {
      const key = currentKey(diagnostic)
      const count = counts.get(key) ?? 0
      if (!count) return true
      counts.set(key, count - 1)
      return false
    })

    if (regressions.length) {
      console.error(
        `TypeScript: ${regressions.length} new errors against ${baseLabel}.\n${regressions.join("\n")}`
      )
      process.exitCode = 1
    } else {
      console.log(
        `TypeScript: no new errors against ${baseLabel} (${current.length} existing, ${baseline.length} in base).`
      )
    }
  } finally {
    rmSync(baselineDir, { recursive: true, force: true })
  }
}
