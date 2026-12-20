import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { parseJsonc } from "./jsonc.js"
import { resolveConfigPath } from "./paths.js"

export type DiscoveredPlugin = {
  readonly spec: string
  readonly source: string
  readonly scope: "global" | "local" | "unknown"
  readonly discoveredSchemas: readonly string[]
}

const OPENCODE_CONFIG_FILENAMES = new Set(["config.json", "opencode.json", "opencode.jsonc"])

export async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

export async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory()
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function parseJsoncFile(filePath: string): Promise<unknown | undefined> {
  try {
    const raw = await readFile(filePath, "utf8")
    const parsed = parseJsonc(raw)
    return parsed.ok ? parsed.value : undefined
  } catch {
    return undefined
  }
}

export function extractPluginSpecs(data: unknown): readonly string[] {
  if (!isRecord(data)) return []
  const raw = data["plugin"]
  if (!Array.isArray(raw)) return []
  const specs: string[] = []
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) {
      specs.push(item.trim())
    } else if (Array.isArray(item) && typeof item[0] === "string" && item[0].trim().length > 0) {
      specs.push(item[0].trim())
    }
  }
  return specs
}

export function extractSchemaRef(
  data: unknown,
  configPath: string,
): {
  readonly schemaPath?: string
  readonly remoteSchemaUrl?: string
} {
  if (!isRecord(data)) return {}
  const raw = data["$schema"]
  if (typeof raw !== "string") return {}
  const trimmed = raw.trim()
  if (!trimmed) return {}
  if (/^https?:\/\//i.test(trimmed)) {
    return { remoteSchemaUrl: trimmed }
  }
  return { schemaPath: resolveConfigPath(path.dirname(configPath), trimmed) }
}

export async function findLocalSchemasInDir(dirPath: string): Promise<readonly string[]> {
  if (!(await isExistingDirectory(dirPath))) return []
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && (entry.name.endsWith(".schema.json") || entry.name === "schema.json"))
      .map((entry) => path.join(dirPath, entry.name))
      .sort()
  } catch {
    return []
  }
}

export function parseDebugPluginOrigins(jsonText: string): readonly DiscoveredPlugin[] {
  const parsed = parseJsonc(jsonText)
  if (!parsed.ok || !isRecord(parsed.value)) return []
  const origins = parsed.value["plugin_origins"]
  if (!Array.isArray(origins)) return []
  const out: DiscoveredPlugin[] = []
  for (const item of origins) {
    if (!isRecord(item)) continue
    const specRaw = item["spec"]
    const spec =
      typeof specRaw === "string"
        ? specRaw.trim()
        : Array.isArray(specRaw) && typeof specRaw[0] === "string"
          ? specRaw[0].trim()
          : ""
    if (!spec) continue
    const source = typeof item["source"] === "string" ? item["source"] : "opencode debug config"
    const scope = item["scope"] === "global" || item["scope"] === "local" ? item["scope"] : "unknown"
    out.push({ spec, source, scope, discoveredSchemas: [] })
  }
  return out
}

export async function listPluginConfigFiles(dirPath: string): Promise<readonly string[]> {
  if (!(await isExistingDirectory(dirPath))) return []
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name.endsWith(".json") || entry.name.endsWith(".jsonc")) &&
          !OPENCODE_CONFIG_FILENAMES.has(entry.name) &&
          !entry.name.endsWith(".schema.json") &&
          entry.name !== "schema.json" &&
          entry.name !== "package.json" &&
          entry.name !== "package-lock.json" &&
          entry.name !== "tsconfig.json",
      )
      .map((entry) => path.join(dirPath, entry.name))
      .sort()
  } catch {
    return []
  }
}
