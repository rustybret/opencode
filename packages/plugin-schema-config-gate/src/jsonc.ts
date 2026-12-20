import { err, ok, type Result } from "./types.js"

export type JsoncParseError = {
  readonly code: "jsonc_syntax"
  readonly message: string
}

function stripComments(raw: string): string {
  const out: string[] = []
  let index = 0
  let inString = false

  while (index < raw.length) {
    const ch = raw[index]
    const next = raw[index + 1]

    if (inString) {
      out.push(ch ?? "")
      if (ch === "\\" && next !== undefined) {
        out.push(next)
        index += 2
        continue
      }
      if (ch === '"') {
        inString = false
      }
      index += 1
      continue
    }

    if (ch === '"') {
      inString = true
      out.push(ch)
      index += 1
      continue
    }

    if (ch === "/" && next === "/") {
      index += 2
      while (index < raw.length && raw[index] !== "\n") {
        index += 1
      }
      continue
    }

    if (ch === "/" && next === "*") {
      index += 2
      while (index < raw.length) {
        if (raw[index] === "*" && raw[index + 1] === "/") {
          index += 2
          break
        }
        if (raw[index] === "\n") {
          out.push("\n")
        }
        index += 1
      }
      continue
    }

    out.push(ch ?? "")
    index += 1
  }

  return out.join("")
}

function stripTrailingCommas(input: string): string {
  const out: string[] = []
  let index = 0
  let inString = false

  while (index < input.length) {
    const ch = input[index]
    const next = input[index + 1]

    if (inString) {
      out.push(ch ?? "")
      if (ch === "\\" && next !== undefined) {
        out.push(next)
        index += 2
        continue
      }
      if (ch === '"') {
        inString = false
      }
      index += 1
      continue
    }

    if (ch === '"') {
      inString = true
      out.push(ch)
      index += 1
      continue
    }

    if (ch === ",") {
      let lookahead = index + 1
      while (lookahead < input.length) {
        const probe = input[lookahead]
        if (probe === " " || probe === "\t" || probe === "\r" || probe === "\n") {
          lookahead += 1
          continue
        }
        break
      }
      const closing = input[lookahead]
      if (closing === "}" || closing === "]") {
        index += 1
        continue
      }
    }

    out.push(ch ?? "")
    index += 1
  }

  return out.join("")
}

export function parseJsonc(raw: string): Result<unknown, JsoncParseError> {
  const cleaned = stripTrailingCommas(stripComments(raw))
  try {
    return ok(JSON.parse(cleaned))
  } catch (error) {
    if (error instanceof SyntaxError) {
      return err({ code: "jsonc_syntax", message: error.message })
    }
    throw error
  }
}
