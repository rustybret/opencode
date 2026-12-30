import type { z } from "zod"

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E }

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value }
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error }
}

export function assertNever(value: never): never {
  throw new Error(`Unexpected variant: ${JSON.stringify(value)}`)
}

export const ISSUE_CODES = [
  "jsonc_syntax",
  "file_missing",
  "file_read_error",
  "schema_load_error",
  "type_mismatch",
  "required",
  "additional_property",
  "enum_mismatch",
  "const_mismatch",
  "min_length",
  "max_length",
  "pattern_mismatch",
  "minimum",
  "maximum",
  "min_items",
  "max_items",
  "any_of",
  "one_of",
  "zod_validation",
  "custom_validation",
] as const

export type IssueCode = (typeof ISSUE_CODES)[number]

export type ConfigValidationIssue = {
  readonly target: string
  readonly path: string
  readonly message: string
  readonly code: IssueCode
}

export type TargetValidationContext = {
  readonly directory: string
  readonly targetPath: string
  readonly targetName: string
}

export type CustomTargetValidator = (
  data: unknown,
  context: TargetValidationContext,
) => readonly ConfigValidationIssue[] | Promise<readonly ConfigValidationIssue[]>

export type ConfigTarget = {
  readonly path: string
  readonly name?: string
  readonly required?: boolean
  readonly schemaPath?: string
  readonly schema?: z.ZodType
  readonly validate?: CustomTargetValidator
}

export type SchemaConfigGateOptions = {
  readonly permission?: string
  readonly targets?: readonly ConfigTarget[]
  readonly onWarn?: (message: string) => void
}

export type ResolvedGateConfig = {
  readonly permission: string
  readonly targets: readonly ConfigTarget[]
  readonly onWarn: (message: string) => void
}

export class InvalidGateOptionsError extends Error {
  override readonly name = "InvalidGateOptionsError"
  constructor(readonly issues: readonly string[]) {
    super(`Invalid schema config gate options: ${issues.join("; ")}`)
  }
}
