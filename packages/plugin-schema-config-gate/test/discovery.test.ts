import { afterEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { discoverConfigChain } from "../src/discovery.js"
import { TargetEvaluator } from "../src/evaluator.js"
import { expandConfigPath } from "../src/paths.js"

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-gate-discovery-"))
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

describe("expandConfigPath", () => {
  it("expands tilde and XDG_CONFIG_HOME environment variables", () => {
    // Given
    const env = { HOME: "/Users/alice", XDG_CONFIG_HOME: "/custom/xdg" }

    // When / Then
    expect(expandConfigPath("~/foo/bar.json", env)).toBe("/Users/alice/foo/bar.json")
    expect(expandConfigPath("$XDG_CONFIG_HOME/opencode/opencode.json", env)).toBe(
      "/custom/xdg/opencode/opencode.json",
    )
    expect(expandConfigPath("${HOME}/.opencode/config.jsonc", env)).toBe(
      "/Users/alice/.opencode/config.jsonc",
    )
  })
})

describe("discoverConfigChain", () => {
  it("discovers global, env override, project walk-up, .opencode, managed, and plugin configs in precedence order", async () => {
    // Given
    const root = await createTempDir()
    const home = path.join(root, "home")
    const xdg = path.join(home, ".config")
    const globalDir = path.join(xdg, "opencode")
    const managedDir = path.join(root, "managed")
    const worktree = path.join(root, "repo")
    const cwd = path.join(worktree, "apps", "web")
    const envConfig = path.join(root, "custom-opencode.json")

    await mkdir(globalDir, { recursive: true })
    await mkdir(managedDir, { recursive: true })
    await mkdir(path.join(worktree, ".opencode"), { recursive: true })
    await mkdir(path.join(home, ".opencode"), { recursive: true })
    await mkdir(cwd, { recursive: true })

    await writeFile(
      path.join(globalDir, "opencode.jsonc"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        plugin: ["opencode-schema-config-gate", "./local-plugin"],
      }),
    )
    await writeFile(
      path.join(globalDir, "cortexkit.jsonc"),
      JSON.stringify({ enabled: true }),
    )
    await writeFile(envConfig, JSON.stringify({ model: "anthropic/claude-sonnet" }))
    await writeFile(path.join(worktree, "opencode.json"), JSON.stringify({ share: "manual" }))
    await writeFile(
      path.join(worktree, ".opencode", "oh-my-opencode.jsonc"),
      JSON.stringify({ $schema: "./omo.schema.json", mode: "strict" }),
    )
    await writeFile(
      path.join(worktree, ".opencode", "omo.schema.json"),
      JSON.stringify({ type: "object", properties: { mode: { type: "string" } } }),
    )
    await writeFile(path.join(managedDir, "opencode.json"), JSON.stringify({ autoshare: false }))

    // When
    const report = await discoverConfigChain({
      cwd,
      worktree,
      env: {
        HOME: home,
        XDG_CONFIG_HOME: xdg,
        OPENCODE_CONFIG: envConfig,
        OPENCODE_TEST_MANAGED_CONFIG_DIR: managedDir,
        OPENCODE_CONFIG_CONTENT: '{"logLevel":"DEBUG"}',
      },
    })

    // Then
    const layers = report.files.map((file) => `${file.layer}:${path.basename(file.path)}`)
    expect(layers).toEqual([
      "global:opencode.jsonc",
      "plugin_config:cortexkit.jsonc",
      "env_file:custom-opencode.json",
      "project:opencode.json",
      "plugin_config:oh-my-opencode.jsonc",
      "managed:opencode.json",
    ])
    expect(report.plugins.map((plugin) => plugin.spec)).toContain("opencode-schema-config-gate")
    expect(report.unresolvedRemoteSchemas.some((item) => item.schemaUrl === "https://opencode.ai/config.json")).toBe(true)
    expect(report.runtimeNotes.some((note) => note.includes("OPENCODE_CONFIG_CONTENT"))).toBe(true)

    const omoTarget = report.targets.find((target) => target.path.endsWith("oh-my-opencode.jsonc"))
    expect(omoTarget?.schemaPath).toBe(path.join(worktree, ".opencode", "omo.schema.json"))
  })

  it("extracts plugin_origins from opencode debug config JSON when provided", async () => {
    // Given
    const root = await createTempDir()
    const pluginDir = path.join(root, "my-plugin")
    await mkdir(pluginDir, { recursive: true })
    await writeFile(
      path.join(pluginDir, "config.schema.json"),
      JSON.stringify({ type: "object" }),
    )
    const debugConfigJson = JSON.stringify({
      plugin_origins: [
        {
          spec: pluginDir,
          source: path.join(root, "opencode.json"),
          scope: "local",
        },
      ],
    })

    // When
    const report = await discoverConfigChain({
      cwd: root,
      worktree: root,
      env: { HOME: path.join(root, "empty-home") },
      debugConfigJson,
    })

    // Then
    expect(report.plugins).toHaveLength(1)
    expect(report.plugins[0]?.spec).toBe(pluginDir)
    expect(report.plugins[0]?.scope).toBe("local")
    expect(report.plugins[0]?.discoveredSchemas).toEqual([path.join(pluginDir, "config.schema.json")])
  })

  it("evaluates global tilde targets through TargetEvaluator", async () => {
    // Given
    const home = await createTempDir()
    const configDir = path.join(home, ".config", "opencode")
    await mkdir(configDir, { recursive: true })
    await writeFile(path.join(configDir, "cortexkit.json"), "{ invalid json")
    const originalHome = process.env["HOME"]
    process.env["HOME"] = home

    try {
      const evaluator = new TargetEvaluator()

      // When
      const issues = await evaluator.evaluateAll(home, [{ path: "~/.config/opencode/cortexkit.json" }])

      // Then
      expect(issues).toHaveLength(1)
      expect(issues[0]?.code).toBe("jsonc_syntax")
    } finally {
      if (originalHome === undefined) {
        delete process.env["HOME"]
      } else {
        process.env["HOME"] = originalHome
      }
    }
  })
})
