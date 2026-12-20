import { describe, expect, it } from "bun:test"
import { validateJsonSchema } from "../src/json-schema"

describe("validateJsonSchema", () => {
  it("returns no issues when data conforms to schema with refs and nested objects", () => {
    // Given
    const schema = {
      type: "object",
      required: ["mode", "agents"],
      additionalProperties: false,
      $defs: {
        agent: {
          type: "object",
          required: ["model"],
          properties: {
            model: { type: "string", minLength: 1 },
            temperature: { type: "number", minimum: 0, maximum: 2 },
          },
          additionalProperties: false,
        },
      },
      properties: {
        mode: { enum: ["strict", "permissive"] },
        agents: {
          type: "object",
          additionalProperties: { $ref: "#/$defs/agent" },
        },
      },
    }
    const data = {
      mode: "strict",
      agents: {
        oracle: { model: "openai/gpt-5", temperature: 0.2 },
      },
    }

    // When
    const issues = validateJsonSchema({ target: "omo.json", schema, data })

    // Then
    expect(issues).toEqual([])
  })

  it("reports missing required fields, unknown keys, type mismatches, and bounds violations", () => {
    // Given
    const schema = {
      type: "object",
      required: ["model", "retries"],
      additionalProperties: false,
      properties: {
        model: { type: "string", minLength: 3 },
        retries: { type: "integer", minimum: 0, maximum: 5 },
        tags: { type: "array", items: { type: "string" }, minItems: 1 },
      },
    }
    const data = {
      model: "x",
      extraKey: true,
      tags: [123],
    }

    // When
    const issues = validateJsonSchema({ target: "config.json", schema, data })

    // Then
    const codes = issues.map((issue) => `${issue.path}:${issue.code}`).sort()
    expect(codes).toEqual([
      "extraKey:additional_property",
      "model:min_length",
      "retries:required",
      "tags[0]:type_mismatch",
    ])
  })

  it("validates anyOf and oneOf union schemas", () => {
    // Given
    const schema = {
      type: "object",
      properties: {
        timeout: {
          anyOf: [{ type: "integer", minimum: 1 }, { const: false }],
        },
        auth: {
          oneOf: [
            { type: "object", required: ["apiKey"], additionalProperties: false, properties: { apiKey: { type: "string" } } },
            { type: "object", required: ["token"], additionalProperties: false, properties: { token: { type: "string" } } },
          ],
        },
      },
    }

    // When
    const validIssues = validateJsonSchema({
      target: "config.json",
      schema,
      data: { timeout: false, auth: { token: "abc" } },
    })
    const invalidIssues = validateJsonSchema({
      target: "config.json",
      schema,
      data: { timeout: 0, auth: { apiKey: "a", token: "b" } },
    })

    // Then
    expect(validIssues).toEqual([])
    expect(invalidIssues.map((issue) => `${issue.path}:${issue.code}`).sort()).toEqual([
      "auth:one_of",
      "timeout:any_of",
    ])
  })
})
