import { describe, expect, it } from "bun:test"
import { parseJsonc } from "../src/jsonc"

describe("parseJsonc", () => {
  it("parses valid JSONC with comments and trailing commas when syntax is valid", () => {
    // Given
    const raw = `{
      // line comment
      "model": "claude-sonnet",
      /* block comment
         spanning lines */
      "patterns": ["prefix//not-a-comment", "/* also-literal */",],
      "enabled": true,
    }`

    // When
    const result = parseJsonc(raw)

    // Then
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({
        model: "claude-sonnet",
        patterns: ["prefix//not-a-comment", "/* also-literal */"],
        enabled: true,
      })
    }
  })

  it("returns a structured syntax error when JSONC is malformed", () => {
    // Given
    const raw = `{\n  "model": "claude",\n  "broken": [1, 2\n}`

    // When
    const result = parseJsonc(raw)

    // Then
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe("jsonc_syntax")
      expect(result.error.message.length).toBeGreaterThan(0)
    }
  })

  it("handles escaped quotes inside string literals when stripping comments", () => {
    // Given
    const raw = `{"quote": "escaped \\" // still string"} // trailing comment`

    // When
    const result = parseJsonc(raw)

    // Then
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({ quote: 'escaped " // still string' })
    }
  })
})
