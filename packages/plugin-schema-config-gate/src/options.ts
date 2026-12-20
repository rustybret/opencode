import { z } from "zod"
import {
  InvalidGateOptionsError,
  MISSING_ASK_BEHAVIORS,
  PERMISSION_SCOPES,
  type ConfigTarget,
  type MissingAskBehavior,
  type PermissionScope,
  type ResolvedGateConfig,
  type SchemaConfigGateOptions,
} from "./types.js"

export const DEFAULT_PERMISSION = "config_schema_gate"
export const DEFAULT_SCOPE: PermissionScope = "session"
export const DEFAULT_ALWAYS = ["*"] as const
export const DEFAULT_MISSING_ASK_BEHAVIOR: MissingAskBehavior = "throw"

export const DEFAULT_DISCOVERY_TARGETS: readonly ConfigTarget[] = [
  { path: "opencode.json" },
  { path: "opencode.jsonc" },
  { path: ".opencode/opencode.json" },
  { path: ".opencode/opencode.jsonc" },
  { path: ".opencode/oh-my-opencode.json" },
  { path: ".opencode/oh-my-opencode.jsonc" },
] as const

const rawTargetSchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1).optional(),
    required: z.boolean().optional(),
    schemaPath: z.string().min(1).optional(),
  })
  .strict()

const rawOptionsSchema = z
  .object({
    permission: z.string().min(1).optional(),
    scope: z.enum(PERMISSION_SCOPES).optional(),
    always: z.array(z.string().min(1)).min(1).optional(),
    missingAskBehavior: z.enum(MISSING_ASK_BEHAVIORS).optional(),
    targets: z.array(rawTargetSchema).optional(),
  })
  .strict()

function defaultWarn(message: string): void {
  console.warn(`[opencode-schema-config-gate] ${message}`)
}

function toConfigTarget(raw: z.infer<typeof rawTargetSchema>): ConfigTarget {
  return {
    path: raw.path,
    ...(raw.name !== undefined ? { name: raw.name } : {}),
    ...(raw.required !== undefined ? { required: raw.required } : {}),
    ...(raw.schemaPath !== undefined ? { schemaPath: raw.schemaPath } : {}),
  }
}

export function resolveGateOptions(options?: SchemaConfigGateOptions): ResolvedGateConfig {
  return {
    permission: options?.permission ?? DEFAULT_PERMISSION,
    scope: options?.scope ?? DEFAULT_SCOPE,
    always: options?.always ?? DEFAULT_ALWAYS,
    missingAskBehavior: options?.missingAskBehavior ?? DEFAULT_MISSING_ASK_BEHAVIOR,
    targets: options?.targets ?? DEFAULT_DISCOVERY_TARGETS,
    onWarn: options?.onWarn ?? defaultWarn,
  }
}

export function parseRawPluginOptions(raw: unknown): ResolvedGateConfig {
  if (raw === undefined) {
    return resolveGateOptions()
  }

  const parsed = rawOptionsSchema.safeParse(raw)
  if (!parsed.success) {
    const messages = parsed.error.issues.map((issue) => {
      const loc = issue.path.length > 0 ? issue.path.join(".") : "$"
      return `${loc}: ${issue.message}`
    })
    throw new InvalidGateOptionsError(messages)
  }

  const data = parsed.data
  return resolveGateOptions({
    ...(data.permission !== undefined ? { permission: data.permission } : {}),
    ...(data.scope !== undefined ? { scope: data.scope } : {}),
    ...(data.always !== undefined ? { always: data.always } : {}),
    ...(data.missingAskBehavior !== undefined ? { missingAskBehavior: data.missingAskBehavior } : {}),
    ...(data.targets !== undefined ? { targets: data.targets.map(toConfigTarget) } : {}),
  })
}
