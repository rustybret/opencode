import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AskInput, Hooks, PluginInput } from "@opencode-ai/plugin"
import { z } from "zod"
import pluginModule, {
  createSchemaConfigGatePlugin,
  MissingAskCapabilityError,
  PLUGIN_ID,
} from "../src/index"

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-schema-gate-"))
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

function makePluginInput(directory: string): PluginInput {
  return {
    directory,
    worktree: directory,
    serverUrl: new URL("http://localhost:4096"),
    client: {} as PluginInput["client"],
    project: {} as PluginInput["project"],
    experimental_workspace: {
      register() {},
    },
    $: undefined as unknown as PluginInput["$"],
  }
}

type ChatMessageHook = NonNullable<Hooks["chat.message"]>
type ChatMessageInput = Parameters<ChatMessageHook>[0]
type ChatMessageOutput = Parameters<ChatMessageHook>[1]

function makeChatOutput(): ChatMessageOutput {
  return {
    message: {} as ChatMessageOutput["message"],
    parts: [],
  }
}

describe("opencode-schema-config-gate plugin", () => {
  it("exposes a valid OpenCode 1 PluginModule default export with id and server", () => {
    // Given / When / Then
    expect(pluginModule.id).toBe(PLUGIN_ID)
    expect(typeof pluginModule.server).toBe("function")
  })

  it("allows chat.message without prompting when all configured targets are valid", async () => {
    // Given
    const dir = await createTempDir()
    await writeFile(path.join(dir, "config.jsonc"), `{ "model": "claude-sonnet" }\n`)
    const askCalls: AskInput[] = []
    const plugin = createSchemaConfigGatePlugin({
      targets: [
        {
          path: "config.jsonc",
          schema: z.object({ model: z.string().min(1) }).strict(),
        },
      ],
    })
    const hooks = await plugin(makePluginInput(dir))

    // When
    await hooks["chat.message"]?.(
      {
        sessionID: "ses_valid",
        ask: async (req) => {
          askCalls.push(req)
        },
      },
      makeChatOutput(),
    )

    // Then
    expect(askCalls).toEqual([])
  })

  it("prompts via input.ask with session scope and structured issues when validation fails", async () => {
    // Given
    const dir = await createTempDir()
    await writeFile(
      path.join(dir, "schema.json"),
      JSON.stringify({
        type: "object",
        required: ["model"],
        additionalProperties: false,
        properties: { model: { type: "string" } },
      }),
    )
    await writeFile(path.join(dir, "omo.jsonc"), `{ "unknownField": 42 }\n`)

    const askCalls: AskInput[] = []
    const hooks = await pluginModule.server(makePluginInput(dir), {
      permission: "omo_config_schema",
      targets: [{ path: "omo.jsonc", schemaPath: "schema.json" }],
    })

    // When
    await hooks["chat.message"]?.(
      {
        sessionID: "ses_invalid",
        ask: async (req) => {
          askCalls.push(req)
        },
      },
      makeChatOutput(),
    )

    // Then
    expect(askCalls).toHaveLength(1)
    const call = askCalls[0]
    expect(call?.permission).toBe("omo_config_schema")
    expect(call?.scope).toBe("session")
    expect(call?.always).toEqual(["*"])
    expect(call?.patterns).toEqual(["omo.jsonc:model", "omo.jsonc:unknownField"])
    expect(call?.metadata["issueCount"]).toBe(2)
  })

  it("propagates rejection from input.ask so OpenCode aborts pre-save persistence", async () => {
    // Given
    const dir = await createTempDir()
    await writeFile(path.join(dir, "broken.jsonc"), `{ "broken": [1, 2 }`)
    const plugin = createSchemaConfigGatePlugin({
      targets: [{ path: "broken.jsonc" }],
    })
    const hooks = await plugin(makePluginInput(dir))

    // When / Then
    await expect(
      hooks["chat.message"]?.(
        {
          sessionID: "ses_reject",
          ask: async () => {
            throw new Error("Permission rejected by user")
          },
        },
        makeChatOutput(),
      ),
    ).rejects.toThrow("Permission rejected by user")
  })

  it("clears the gate automatically on subsequent messages after the config file is fixed", async () => {
    // Given
    const dir = await createTempDir()
    const configPath = path.join(dir, "app.json")
    await writeFile(configPath, `{ "bad": true }\n`)
    const askCalls: AskInput[] = []
    const plugin = createSchemaConfigGatePlugin({
      targets: [
        {
          path: "app.json",
          schema: z.object({ ok: z.literal(true) }).strict(),
        },
      ],
    })
    const hooks = await plugin(makePluginInput(dir))

    // When: first message hits invalid config, then user fixes file and sends second message
    await hooks["chat.message"]?.(
      {
        sessionID: "ses_fix",
        ask: async (req) => {
          askCalls.push(req)
        },
      },
      makeChatOutput(),
    )
    await writeFile(configPath, `{ "ok": true }\n`)
    await hooks["chat.message"]?.(
      {
        sessionID: "ses_fix",
        ask: async (req) => {
          askCalls.push(req)
        },
      },
      makeChatOutput(),
    )

    // Then
    expect(askCalls).toHaveLength(1)
  })

  it("reports missing required config files and skips missing optional files", async () => {
    // Given
    const dir = await createTempDir()
    const askCalls: AskInput[] = []
    const plugin = createSchemaConfigGatePlugin({
      targets: [
        { path: "optional.jsonc", required: false },
        { path: "required.jsonc", required: true },
      ],
    })
    const hooks = await plugin(makePluginInput(dir))

    // When
    await hooks["chat.message"]?.(
      {
        sessionID: "ses_missing",
        ask: async (req) => {
          askCalls.push(req)
        },
      },
      makeChatOutput(),
    )

    // Then
    expect(askCalls).toHaveLength(1)
    expect(askCalls[0]?.patterns).toEqual(["required.jsonc:$"])
  })

  it("handles hosts without chat.message input.ask according to missingAskBehavior", async () => {
    // Given
    const dir = await createTempDir()
    await writeFile(path.join(dir, "bad.json"), "{ invalid")
    const inputWithoutAsk = { sessionID: "ses_legacy" } as unknown as ChatMessageInput

    const throwHooks = await createSchemaConfigGatePlugin({
      targets: [{ path: "bad.json" }],
      missingAskBehavior: "throw",
    })(makePluginInput(dir))

    const ignoreHooks = await createSchemaConfigGatePlugin({
      targets: [{ path: "bad.json" }],
      missingAskBehavior: "ignore",
    })(makePluginInput(dir))

    // When / Then
    await expect(throwHooks["chat.message"]?.(inputWithoutAsk, makeChatOutput())).rejects.toBeInstanceOf(
      MissingAskCapabilityError,
    )
    await expect(ignoreHooks["chat.message"]?.(inputWithoutAsk, makeChatOutput())).resolves.toBeUndefined()
  })
})
