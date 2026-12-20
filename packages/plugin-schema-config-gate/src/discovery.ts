import { readdir } from "node:fs/promises"
import path from "node:path"
import {
  extractPluginSpecs,
  extractSchemaRef,
  findLocalSchemasInDir,
  isExistingDirectory,
  isExistingFile,
  listPluginConfigFiles,
  parseDebugPluginOrigins,
  parseJsoncFile,
  type DiscoveredPlugin,
} from "./discovery-plugins.js"
import {
  expandConfigPath,
  globalConfigDir,
  managedConfigDir,
  resolveConfigPath,
  walkUpCandidates,
  walkUpDirectories,
} from "./paths.js"
import type { ConfigTarget } from "./types.js"

export type { DiscoveredPlugin }

export const CONFIG_LAYERS = [
  "global",
  "env_file",
  "project",
  "config_dir",
  "managed",
  "plugin_config",
] as const

export type ConfigLayer = (typeof CONFIG_LAYERS)[number]

export type DiscoveredConfigFile = {
  readonly layer: ConfigLayer
  readonly path: string
  readonly schemaPath?: string
  readonly remoteSchemaUrl?: string
}

export type UnresolvedRemoteSchema = {
  readonly configPath: string
  readonly schemaUrl: string
}

export type DiscoveryInput = {
  readonly cwd: string
  readonly worktree?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly debugConfigJson?: string
}

export type DiscoveryReport = {
  readonly cwd: string
  readonly worktree: string
  readonly files: readonly DiscoveredConfigFile[]
  readonly plugins: readonly DiscoveredPlugin[]
  readonly unresolvedRemoteSchemas: readonly UnresolvedRemoteSchema[]
  readonly runtimeNotes: readonly string[]
  readonly targets: readonly ConfigTarget[]
}

const LOCAL_PLUGIN_DIRS = ["plugin", "plugins"] as const

export async function discoverConfigChain(input: DiscoveryInput): Promise<DiscoveryReport> {
  const env = input.env ?? process.env
  const platform = input.platform ?? process.platform
  const cwd = path.resolve(input.cwd)
  const worktree = path.resolve(input.worktree ?? cwd)
  const globalDir = globalConfigDir(env)
  const managedDir = managedConfigDir(platform, env)
  const homeDir = expandConfigPath("~", env)

  const seenPaths = new Set<string>()
  const files: DiscoveredConfigFile[] = []
  const pluginMap = new Map<string, DiscoveredPlugin>()
  const unresolvedRemoteSchemas: UnresolvedRemoteSchema[] = []
  const runtimeNotes: string[] = []

  const addFile = async (layer: ConfigLayer, rawPath: string): Promise<void> => {
    const filePath = path.resolve(rawPath)
    if (seenPaths.has(filePath) || !(await isExistingFile(filePath))) return
    seenPaths.add(filePath)

    const data = await parseJsoncFile(filePath)
    const schemaRef = extractSchemaRef(data, filePath)
    const validSchemaPath =
      schemaRef.schemaPath && (await isExistingFile(schemaRef.schemaPath)) ? schemaRef.schemaPath : undefined

    files.push({
      layer,
      path: filePath,
      ...(validSchemaPath ? { schemaPath: validSchemaPath } : {}),
      ...(schemaRef.remoteSchemaUrl ? { remoteSchemaUrl: schemaRef.remoteSchemaUrl } : {}),
    })

    if (schemaRef.remoteSchemaUrl) {
      unresolvedRemoteSchemas.push({ configPath: filePath, schemaUrl: schemaRef.remoteSchemaUrl })
    }

    const scope: "global" | "local" = layer === "global" || layer === "managed" ? "global" : "local"
    for (const spec of extractPluginSpecs(data)) {
      if (!pluginMap.has(spec)) {
        const localDir = path.isAbsolute(spec)
          ? spec
          : spec.startsWith(".")
            ? path.resolve(path.dirname(filePath), spec)
            : undefined
        const discoveredSchemas = localDir ? await findLocalSchemasInDir(localDir) : []
        pluginMap.set(spec, { spec, source: filePath, scope, discoveredSchemas })
      }
    }
  }

  for (const name of ["config.json", "opencode.json", "opencode.jsonc"]) {
    await addFile("global", path.join(globalDir, name))
  }
  for (const file of await listPluginConfigFiles(globalDir)) {
    await addFile("plugin_config", file)
  }

  const customEnvConfig = env["OPENCODE_CONFIG"]
  if (typeof customEnvConfig === "string" && customEnvConfig.length > 0) {
    await addFile("env_file", resolveConfigPath(cwd, customEnvConfig, env))
  }

  const disableProject = env["OPENCODE_DISABLE_PROJECT_CONFIG"]
  const projectConfigEnabled = disableProject !== "1" && disableProject !== "true"
  if (projectConfigEnabled) {
    for (const candidate of walkUpCandidates({
      start: cwd,
      stop: worktree,
      names: ["opencode.jsonc", "opencode.json"],
    })) {
      await addFile("project", candidate)
    }
  }

  const configDirs: string[] = []
  if (projectConfigEnabled) {
    for (const dir of walkUpDirectories(cwd, worktree)) {
      configDirs.push(path.join(dir, ".opencode"))
    }
  }
  configDirs.push(path.join(homeDir, ".opencode"))
  const envConfigDir = env["OPENCODE_CONFIG_DIR"]
  if (typeof envConfigDir === "string" && envConfigDir.length > 0) {
    configDirs.push(resolveConfigPath(cwd, envConfigDir, env))
  }

  for (const dir of configDirs) {
    if (!(await isExistingDirectory(dir))) continue
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      await addFile("config_dir", path.join(dir, name))
    }
    for (const file of await listPluginConfigFiles(dir)) {
      await addFile("plugin_config", file)
    }
    for (const pluginSubdir of LOCAL_PLUGIN_DIRS) {
      const fullSub = path.join(dir, pluginSubdir)
      if (!(await isExistingDirectory(fullSub))) continue
      const entries = await readdir(fullSub, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (!entry.isFile() && !entry.isDirectory()) continue
        const spec = path.join(fullSub, entry.name)
        if (!pluginMap.has(spec)) {
          const discoveredSchemas = entry.isDirectory() ? await findLocalSchemasInDir(spec) : []
          pluginMap.set(spec, { spec, source: fullSub, scope: "local", discoveredSchemas })
        }
      }
    }
  }

  for (const name of ["opencode.json", "opencode.jsonc"]) {
    await addFile("managed", path.join(managedDir, name))
  }

  if (input.debugConfigJson) {
    for (const plugin of parseDebugPluginOrigins(input.debugConfigJson)) {
      const discoveredSchemas = path.isAbsolute(plugin.spec)
        ? await findLocalSchemasInDir(plugin.spec)
        : []
      pluginMap.set(plugin.spec, { ...plugin, discoveredSchemas })
    }
  }

  if (typeof env["OPENCODE_CONFIG_CONTENT"] === "string" && env["OPENCODE_CONFIG_CONTENT"].length > 0) {
    runtimeNotes.push("OPENCODE_CONFIG_CONTENT is set in env (merged in-memory; not a disk file).")
  }
  if (platform === "darwin") {
    runtimeNotes.push("macOS MDM plist (/Library/Managed Preferences/.../ai.opencode.managed.plist) is checked at runtime by OpenCode.")
  }
  runtimeNotes.push("Remote well-known and console/org configs are merged in-memory; run with --debug-cli to inspect resolved plugin_origins.")

  const targets: ConfigTarget[] = files.map((file) => ({
    path: file.path,
    ...(file.schemaPath ? { schemaPath: file.schemaPath } : {}),
  }))

  return {
    cwd,
    worktree,
    files,
    plugins: Array.from(pluginMap.values()),
    unresolvedRemoteSchemas,
    runtimeNotes,
    targets,
  }
}
