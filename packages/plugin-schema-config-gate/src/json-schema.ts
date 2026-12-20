import type { ConfigValidationIssue } from "./types.js"

type JsonRecord = Readonly<Record<string, unknown>>

export type JsonSchemaValidationInput = {
  readonly target: string
  readonly schema: unknown
  readonly data: unknown
}

type ValidationContext = {
  readonly target: string
  readonly root: JsonRecord
}

type NodeInput = {
  readonly data: unknown
  readonly path: string
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, idx) => deepEqual(item, right[idx]))
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every((key) => key in right && deepEqual(left[key], right[key]))
  }
  return false
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return typeof value === "boolean"
    case "null":
      return value === null
    case "array":
      return Array.isArray(value)
    case "object":
      return isRecord(value)
    default:
      return true
  }
}

function resolveRef(root: JsonRecord, ref: string): JsonRecord | undefined {
  if (!ref.startsWith("#/")) return undefined
  const segments = ref
    .slice(2)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))

  let current: unknown = root
  for (const segment of segments) {
    if (!isRecord(current)) return undefined
    current = current[segment]
  }
  return isRecord(current) ? current : undefined
}

function formatChildPath(parent: string, key: string): string {
  return parent === "$" ? key : `${parent}.${key}`
}

function validateScalars(
  ctx: ValidationContext,
  schema: JsonRecord,
  node: NodeInput,
): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = []
  const { data, path } = node

  if ("const" in schema && !deepEqual(data, schema["const"])) {
    issues.push({
      target: ctx.target,
      path,
      code: "const_mismatch",
      message: `Expected constant value ${JSON.stringify(schema["const"])}`,
    })
  }

  const enumValues = schema["enum"]
  if (Array.isArray(enumValues) && !enumValues.some((allowed) => deepEqual(data, allowed))) {
    issues.push({
      target: ctx.target,
      path,
      code: "enum_mismatch",
      message: `Value must be one of: ${enumValues.map((v) => JSON.stringify(v)).join(", ")}`,
    })
  }

  if (typeof data === "string") {
    const minLength = schema["minLength"]
    if (typeof minLength === "number" && data.length < minLength) {
      issues.push({ target: ctx.target, path, code: "min_length", message: `String length must be >= ${minLength}` })
    }
    const maxLength = schema["maxLength"]
    if (typeof maxLength === "number" && data.length > maxLength) {
      issues.push({ target: ctx.target, path, code: "max_length", message: `String length must be <= ${maxLength}` })
    }
    const pattern = schema["pattern"]
    if (typeof pattern === "string" && !new RegExp(pattern).test(data)) {
      issues.push({
        target: ctx.target,
        path,
        code: "pattern_mismatch",
        message: `String must match pattern /${pattern}/`,
      })
    }
  }

  if (typeof data === "number") {
    const minimum = schema["minimum"]
    if (typeof minimum === "number" && data < minimum) {
      issues.push({ target: ctx.target, path, code: "minimum", message: `Number must be >= ${minimum}` })
    }
    const maximum = schema["maximum"]
    if (typeof maximum === "number" && data > maximum) {
      issues.push({ target: ctx.target, path, code: "maximum", message: `Number must be <= ${maximum}` })
    }
  }

  return issues
}

function validateNode(
  ctx: ValidationContext,
  schema: JsonRecord,
  node: NodeInput,
): readonly ConfigValidationIssue[] {
  const { data, path } = node
  const ref = schema["$ref"]
  if (typeof ref === "string") {
    const resolved = resolveRef(ctx.root, ref)
    if (!resolved) {
      return [{ target: ctx.target, path, code: "schema_load_error", message: `Unresolved local $ref "${ref}"` }]
    }
    return validateNode(ctx, resolved, node)
  }

  const expectedType = schema["type"]
  if (typeof expectedType === "string") {
    if (!matchesType(data, expectedType)) {
      return [{ target: ctx.target, path, code: "type_mismatch", message: `Expected type "${expectedType}"` }]
    }
  } else if (Array.isArray(expectedType)) {
    const allowed = expectedType.filter((item): item is string => typeof item === "string")
    if (allowed.length > 0 && !allowed.some((item) => matchesType(data, item))) {
      return [
        {
          target: ctx.target,
          path,
          code: "type_mismatch",
          message: `Expected one of types: ${allowed.join(", ")}`,
        },
      ]
    }
  }

  const issues: ConfigValidationIssue[] = [...validateScalars(ctx, schema, node)]

  if (Array.isArray(data)) {
    const minItems = schema["minItems"]
    if (typeof minItems === "number" && data.length < minItems) {
      issues.push({ target: ctx.target, path, code: "min_items", message: `Array must have >= ${minItems} items` })
    }
    const maxItems = schema["maxItems"]
    if (typeof maxItems === "number" && data.length > maxItems) {
      issues.push({ target: ctx.target, path, code: "max_items", message: `Array must have <= ${maxItems} items` })
    }
    const itemSchema = schema["items"]
    if (isRecord(itemSchema)) {
      for (let i = 0; i < data.length; i += 1) {
        const itemPath = path === "$" ? `[${i}]` : `${path}[${i}]`
        issues.push(...validateNode(ctx, itemSchema, { data: data[i], path: itemPath }))
      }
    }
  }

  if (isRecord(data)) {
    const required = schema["required"]
    if (Array.isArray(required)) {
      for (const field of required) {
        if (typeof field === "string" && !(field in data)) {
          issues.push({
            target: ctx.target,
            path: formatChildPath(path, field),
            code: "required",
            message: `Missing required property "${field}"`,
          })
        }
      }
    }

    const properties = isRecord(schema["properties"]) ? schema["properties"] : undefined
    const additional = schema["additionalProperties"]

    for (const [key, value] of Object.entries(data)) {
      const childPath = formatChildPath(path, key)
      const propSchema = properties?.[key]
      if (isRecord(propSchema)) {
        issues.push(...validateNode(ctx, propSchema, { data: value, path: childPath }))
        continue
      }
      if (additional === false) {
        issues.push({
          target: ctx.target,
          path: childPath,
          code: "additional_property",
          message: `Unknown property "${key}" is not allowed`,
        })
      } else if (isRecord(additional)) {
        issues.push(...validateNode(ctx, additional, { data: value, path: childPath }))
      }
    }
  }

  const anyOf = schema["anyOf"]
  if (Array.isArray(anyOf)) {
    const variants = anyOf.filter(isRecord)
    if (variants.length > 0 && !variants.some((variant) => validateNode(ctx, variant, node).length === 0)) {
      issues.push({ target: ctx.target, path, code: "any_of", message: "Value failed to match anyOf schema" })
    }
  }

  const oneOf = schema["oneOf"]
  if (Array.isArray(oneOf)) {
    const variants = oneOf.filter(isRecord)
    if (variants.length > 0) {
      const matchCount = variants.filter((variant) => validateNode(ctx, variant, node).length === 0).length
      if (matchCount !== 1) {
        issues.push({
          target: ctx.target,
          path,
          code: "one_of",
          message: `Value matched ${matchCount} of ${variants.length} oneOf schemas (expected 1)`,
        })
      }
    }
  }

  return issues
}

export function validateJsonSchema(input: JsonSchemaValidationInput): readonly ConfigValidationIssue[] {
  if (!isRecord(input.schema)) {
    return [
      {
        target: input.target,
        path: "$",
        code: "schema_load_error",
        message: "JSON Schema root must be an object",
      },
    ]
  }
  return validateNode({ target: input.target, root: input.schema }, input.schema, { data: input.data, path: "$" })
}
