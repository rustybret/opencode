#!/usr/bin/env node
import { execFile } from "node:child_process"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { discoverConfigChain } from "./discovery.js"
import {
  DEFAULT_ALWAYS,
  DEFAULT_MISSING_ASK_BEHAVIOR,
  DEFAULT_PERMISSION,
  DEFAULT_SCOPE,
} from "./options.js"

const execFileAsync = promisify(execFile)

type SetupFlags = {
  readonly cwd: string
  readonly worktree?: string
  readonly out?: string
  readonly useDebugCli: boolean
  readonly jsonOnly: boolean
}

function parseFlags(argv: readonly string[]): SetupFlags {
  let cwd = process.cwd()
  let worktree: string | undefined
  let out: string | undefined
  let useDebugCli = false
  let jsonOnly = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === "--cwd" && next) {
      cwd = path.resolve(next)
      i += 1
    } else if (arg === "--worktree" && next) {
      worktree = path.resolve(next)
      i += 1
    } else if (arg === "--out" && next) {
      out = path.resolve(next)
      i += 1
    } else if (arg === "--debug-cli") {
      useDebugCli = true
    } else if (arg === "--json") {
      jsonOnly = true
    }
  }

  return {
    cwd,
    ...(worktree ? { worktree } : {}),
    ...(out ? { out } : {}),
    useDebugCli,
    jsonOnly,
  }
}

async function readDebugConfig(cwd: string): Promise<string | undefined> {
  try {
    const result = await execFileAsync("opencode", ["debug", "config"], {
      cwd,
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    return result.stdout
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2))
  const debugConfigJson = flags.useDebugCli ? await readDebugConfig(flags.cwd) : undefined
  const report = await discoverConfigChain({
    cwd: flags.cwd,
    ...(flags.worktree ? { worktree: flags.worktree } : {}),
    ...(debugConfigJson ? { debugConfigJson } : {}),
  })

  const generatedOptions = {
    permission: DEFAULT_PERMISSION,
    scope: DEFAULT_SCOPE,
    always: [...DEFAULT_ALWAYS],
    missingAskBehavior: DEFAULT_MISSING_ASK_BEHAVIOR,
    targets: report.targets,
  }

  if (flags.out) {
    await writeFile(flags.out, `${JSON.stringify(generatedOptions, null, 2)}\n`, "utf8")
  }

  if (flags.jsonOnly) {
    process.stdout.write(`${JSON.stringify(generatedOptions, null, 2)}\n`)
    return
  }

  process.stdout.write(`Discovered ${report.files.length} config file(s) and ${report.plugins.length} plugin(s) for ${report.cwd}\n`)
  for (const file of report.files) {
    const schemaSuffix = file.schemaPath
      ? ` [schema: ${file.schemaPath}]`
      : file.remoteSchemaUrl
        ? ` [remote schema unresolved: ${file.remoteSchemaUrl}]`
        : ""
    process.stdout.write(`  - (${file.layer}) ${file.path}${schemaSuffix}\n`)
  }
  if (report.plugins.length > 0) {
    process.stdout.write("Plugins:\n")
    for (const plugin of report.plugins) {
      const schemaInfo =
        plugin.discoveredSchemas.length > 0
          ? ` [schemas: ${plugin.discoveredSchemas.join(", ")}]`
          : ""
      process.stdout.write(`  - (${plugin.scope}) ${plugin.spec}${schemaInfo}\n`)
    }
  }
  if (report.runtimeNotes.length > 0) {
    process.stdout.write("Notes:\n")
    for (const note of report.runtimeNotes) {
      process.stdout.write(`  - ${note}\n`)
    }
  }
  if (flags.out) {
    process.stdout.write(`Wrote generated plugin options to ${flags.out}\n`)
  }
}

await main()
