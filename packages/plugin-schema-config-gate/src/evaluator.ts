import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { validateJsonSchema } from "./json-schema.js"
import { parseJsonc } from "./jsonc.js"
import { resolveConfigPath } from "./paths.js"
import type { ConfigTarget, ConfigValidationIssue } from "./types.js"

type FileFingerprint = {
  readonly mtimeMs: number
  readonly size: number
}

type CachedTargetResult = {
  readonly fileFingerprint: FileFingerprint
  readonly schemaFingerprint: FileFingerprint | undefined
  readonly issues: readonly ConfigValidationIssue[]
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code === code
  )
}

async function readFingerprint(filePath: string): Promise<FileFingerprint | undefined> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return undefined
    return { mtimeMs: info.mtimeMs, size: info.size }
  } catch (error) {
    if (isErrnoWithCode(error, "ENOENT") || isErrnoWithCode(error, "ENOTDIR")) {
      return undefined
    }
    throw error
  }
}

function fingerprintsMatch(left: FileFingerprint | undefined, right: FileFingerprint | undefined): boolean {
  if (left === undefined && right === undefined) return true
  if (left === undefined || right === undefined) return false
  return left.mtimeMs === right.mtimeMs && left.size === right.size
}

function resolvePath(baseDir: string, rawPath: string): string {
  return resolveConfigPath(baseDir, rawPath)
}

function extractLocalInlineSchemaPath(data: unknown, configFilePath: string): string | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined
  if (!("$schema" in data)) return undefined
  const rawSchema = data.$schema
  if (typeof rawSchema !== "string") return undefined
  const trimmed = rawSchema.trim()
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return undefined
  return resolvePath(path.dirname(configFilePath), trimmed)
}

export class TargetEvaluator {
  // Mutable cache keyed by resolved target path; invalidated whenever file or schema fingerprint changes.
  private readonly cache = new Map<string, CachedTargetResult>()

  async evaluateAll(
    directory: string,
    targets: readonly ConfigTarget[],
  ): Promise<readonly ConfigValidationIssue[]> {
    const issues: ConfigValidationIssue[] = []
    for (const target of targets) {
      const targetIssues = await this.evaluateTarget(directory, target)
      issues.push(...targetIssues)
    }
    return issues
  }

  private async evaluateTarget(
    directory: string,
    target: ConfigTarget,
  ): Promise<readonly ConfigValidationIssue[]> {
    const targetName = target.name ?? target.path
    const resolvedTargetPath = resolvePath(directory, target.path)
    const fileFingerprint = await readFingerprint(resolvedTargetPath)

    if (!fileFingerprint) {
      this.cache.delete(resolvedTargetPath)
      if (!target.required) return []
      return [
        {
          target: targetName,
          path: "$",
          code: "file_missing",
          message: `Required config file not found: ${target.path}`,
        },
      ]
    }

    const explicitSchemaPath = target.schemaPath ? resolvePath(directory, target.schemaPath) : undefined
    const explicitSchemaFingerprint = explicitSchemaPath ? await readFingerprint(explicitSchemaPath) : undefined
    const canUseCache = target.validate === undefined
    const cached = canUseCache ? this.cache.get(resolvedTargetPath) : undefined

    if (
      cached &&
      fingerprintsMatch(cached.fileFingerprint, fileFingerprint) &&
      fingerprintsMatch(cached.schemaFingerprint, explicitSchemaFingerprint)
    ) {
      return cached.issues
    }

    const issues = await this.validateFile({
      directory,
      target,
      targetName,
      resolvedTargetPath,
      explicitSchemaPath,
    })

    if (canUseCache) {
      this.cache.set(resolvedTargetPath, {
        fileFingerprint,
        schemaFingerprint: explicitSchemaFingerprint,
        issues,
      })
    }
    return issues
  }

  private async validateFile(input: {
    readonly directory: string
    readonly target: ConfigTarget
    readonly targetName: string
    readonly resolvedTargetPath: string
    readonly explicitSchemaPath: string | undefined
  }): Promise<readonly ConfigValidationIssue[]> {
    let rawText: string
    try {
      rawText = await readFile(input.resolvedTargetPath, "utf8")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return [{ target: input.targetName, path: "$", code: "file_read_error", message }]
    }

    const parsed = parseJsonc(rawText)
    if (!parsed.ok) {
      return [
        {
          target: input.targetName,
          path: "$",
          code: parsed.error.code,
          message: parsed.error.message,
        },
      ]
    }

    const issues: ConfigValidationIssue[] = []
    const schemaPath =
      input.explicitSchemaPath ?? extractLocalInlineSchemaPath(parsed.value, input.resolvedTargetPath)

    if (schemaPath) {
      const schemaIssues = await this.validateWithJsonSchemaFile(input.targetName, schemaPath, parsed.value)
      issues.push(...schemaIssues)
    }

    if (input.target.schema) {
      const zodResult = input.target.schema.safeParse(parsed.value)
      if (!zodResult.success) {
        for (const zodIssue of zodResult.error.issues) {
          issues.push({
            target: input.targetName,
            path: zodIssue.path.length > 0 ? zodIssue.path.map(String).join(".") : "$",
            code: "zod_validation",
            message: zodIssue.message,
          })
        }
      }
    }

    if (input.target.validate) {
      const customIssues = await input.target.validate(parsed.value, {
        directory: input.directory,
        targetPath: input.resolvedTargetPath,
        targetName: input.targetName,
      })
      issues.push(...customIssues)
    }

    return issues
  }

  private async validateWithJsonSchemaFile(
    targetName: string,
    schemaPath: string,
    data: unknown,
  ): Promise<readonly ConfigValidationIssue[]> {
    let rawSchema: string
    try {
      rawSchema = await readFile(schemaPath, "utf8")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return [
        {
          target: targetName,
          path: "$",
          code: "schema_load_error",
          message: `Failed to read schema "${schemaPath}": ${message}`,
        },
      ]
    }

    const parsedSchema = parseJsonc(rawSchema)
    if (!parsedSchema.ok) {
      return [
        {
          target: targetName,
          path: "$",
          code: "schema_load_error",
          message: `Invalid JSON Schema "${schemaPath}": ${parsedSchema.error.message}`,
        },
      ]
    }

    return validateJsonSchema({ target: targetName, schema: parsedSchema.value, data })
  }
}
