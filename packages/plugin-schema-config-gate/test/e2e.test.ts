import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { Hooks, PluginInput } from "@opencode-ai/plugin"
import { createSchemaConfigGatePlugin, InvalidGateOptionsError } from "../src/index"

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-schema-gate-e2e-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makePluginInput(directory: string): PluginInput {
  return {
    directory,
    worktree: directory,
    serverUrl: new URL("http://localhost:4096"),
    client: {} as PluginInput["client"],
    project: {} as PluginInput["project"],
    experimental_workspace: {
      register() {},
    },
    $: undefined as unknown as PluginInput["$"],
  }
}

describe("standalone OpenCode 1 plugin E2E", () => {
  it("resolves and executes the built dist/server.js entrypoint with inline local $schema", async () => {
    // Given: built package.json and dist/server.js entrypoint
    const pkgDir = path.resolve(import.meta.dir, "..")
    const pkgJson = JSON.parse(await readFile(path.join(pkgDir, "package.json"), "utf8")) as {
      exports: Record<string, { import: string }>
      engines: { opencode: string }
    }
    const serverExport = pkgJson.exports["./server"]?.import
    expect(serverExport).toBe("./dist/server.js")
    expect(pkgJson.engines.opencode).toBe(">=1.19.6 <2.0.0")

    const serverUrl = pathToFileURL(path.resolve(pkgDir, serverExport ?? "./dist/server.js")).href
    const loaded = (await import(serverUrl)) as {
      default: { id: string; server: (input: PluginInput, options?: Record<string, unknown>) => Promise<Hooks> }
    }

    const dir = await createTempDir()
    await writeFile(
      path.join(dir, "local-schema.json"),
      JSON.stringify({
        type: "object",
        required: ["provider"],
        properties: { provider: { type: "string" } },
      }),
    )
    await writeFile(
      path.join(dir, "opencode.jsonc"),
      `{ "$schema": "./local-schema.json", "provider": 123 }\n`,
    )

    // When: OpenCode initializes the built server plugin and a mutating tool runs
    const hooks = await loaded.default.server(makePluginInput(dir))

    // Then
    expect(loaded.default.id).toBe("opencode-schema-config-gate")
    await expect(
      hooks["tool.execute.before"]!({ tool: "bash", sessionID: "ses_e2e", callID: "call" }, { args: {} }),
    ).rejects.toThrow("opencode.jsonc at provider")
  })

  it("rejects malformed opencode.json plugin options with InvalidGateOptionsError", async () => {
    // Given
    const dir = await createTempDir()
    const plugin = createSchemaConfigGatePlugin()

    // When / Then
    await expect(
      plugin(makePluginInput(dir), {
        scope: "invalid_scope",
      }),
    ).rejects.toBeInstanceOf(InvalidGateOptionsError)
  })
})
