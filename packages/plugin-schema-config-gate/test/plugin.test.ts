import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Hooks, PluginInput, ToolContext } from "@opencode-ai/plugin"
import pluginModule, { APPROVE_TOOL_ID, createSchemaConfigGatePlugin, PLUGIN_ID } from "../src/index"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup(content: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-schema-gate-"))
  tempDirs.push(directory)
  await writeFile(path.join(directory, "app.json"), content)
  const toasts: unknown[] = []
  const hooks = await createSchemaConfigGatePlugin({ targets: [{ path: "app.json" }] })({
    directory,
    client: { tui: { showToast: async (input: unknown) => toasts.push(input) } },
  } as unknown as PluginInput)
  return { directory, hooks, toasts }
}

async function send(hooks: Hooks, sessionID = "ses_a") {
  const output = { message: { id: "msg_1" }, parts: [{ id: "prt_1" }] } as unknown as Parameters<
    NonNullable<Hooks["chat.message"]>
  >[1]
  await hooks["chat.message"]?.({ sessionID } as Parameters<NonNullable<Hooks["chat.message"]>>[0], output)
  return output.parts
}

function run(hooks: Hooks, tool: string, args: unknown = {}, sessionID = "ses_a") {
  return hooks["tool.execute.before"]!({ tool, sessionID, callID: "call" }, { args })
}

function approve(hooks: Hooks, ask: ToolContext["ask"], sessionID = "ses_a") {
  return hooks.tool![APPROVE_TOOL_ID]!.execute({}, { sessionID, ask } as unknown as ToolContext)
}

describe("opencode-schema-config-gate plugin", () => {
  it("exposes a PluginModule default export", () => {
    expect(pluginModule.id).toBe(PLUGIN_ID)
    expect(typeof pluginModule.server).toBe("function")
  })

  it("stays out of the way when configuration is valid", async () => {
    const { hooks, toasts } = await setup(`{ "ok": true }`)
    expect(await send(hooks)).toHaveLength(1)
    await run(hooks, "bash")
    expect(toasts).toEqual([])
  })

  it("warns the user and the model without rejecting the message", async () => {
    const { hooks, toasts } = await setup(`{ invalid`)
    const parts = await send(hooks)
    expect(parts).toHaveLength(2)
    expect(parts[1]).toMatchObject({ synthetic: true, sessionID: "ses_a", messageID: "msg_1" })
    expect(toasts).toHaveLength(1)
  })

  it("blocks mutating tools but allows reading and repairing the failing file", async () => {
    const { directory, hooks } = await setup(`{ invalid`)
    await expect(run(hooks, "bash")).rejects.toThrow("Blocked by")
    await expect(run(hooks, "some_mcp_tool")).rejects.toThrow("Blocked by")
    await expect(run(hooks, "write", { filePath: path.join(directory, "other.ts") })).rejects.toThrow("Blocked by")
    await run(hooks, "read", { filePath: "app.json" })
    await run(hooks, "edit", { filePath: path.join(directory, "app.json") })
    await run(hooks, "apply_patch", { patchText: "*** Update File: app.json\n" })
    await expect(
      run(hooks, "apply_patch", { patchText: "*** Update File: app.json\n*** Add File: other.ts\n" }),
    ).rejects.toThrow("Blocked by")
  })

  it("recognizes the failing file through a symlinked directory", async () => {
    const { directory, hooks } = await setup(`{ invalid`)
    const link = `${directory}-link`
    await symlink(directory, link)
    tempDirs.push(link)
    await run(hooks, "write", { filePath: path.join(link, "app.json") })
    await expect(run(hooks, "write", { filePath: path.join(link, "other.ts") })).rejects.toThrow("Blocked by")
  })

  it("unblocks only the approving session, and only after the user approves", async () => {
    const { hooks } = await setup(`{ invalid`)
    await expect(approve(hooks, async () => Promise.reject(new Error("rejected")))).rejects.toThrow("rejected")
    await expect(run(hooks, "bash")).rejects.toThrow("Blocked by")

    const asked: Parameters<ToolContext["ask"]>[0][] = []
    await approve(hooks, async (request) => void asked.push(request))
    expect(asked).toHaveLength(1)
    expect(asked[0]?.always).toEqual(asked[0]?.patterns)
    await run(hooks, "bash")
    await expect(run(hooks, "bash", {}, "ses_b")).rejects.toThrow("Blocked by")
  })

  it("clears the gate once the file is fixed", async () => {
    const { directory, hooks } = await setup(`{ invalid`)
    await expect(run(hooks, "bash")).rejects.toThrow("Blocked by")
    await writeFile(path.join(directory, "app.json"), `{ "fixed": true }`)
    await run(hooks, "bash")
  })

  it("defaults its permission to ask without overriding an explicit user setting", async () => {
    const { hooks } = await setup(`{}`)
    const fresh = { permission: "allow" } as unknown as Parameters<NonNullable<Hooks["config"]>>[0]
    await hooks.config?.(fresh)
    expect(fresh).toMatchObject({ permission: { "*": "allow", config_schema_gate: "ask" } })

    const explicit = { permission: { config_schema_gate: "deny" } } as unknown as Parameters<
      NonNullable<Hooks["config"]>
    >[0]
    await hooks.config?.(explicit)
    expect(explicit).toMatchObject({ permission: { config_schema_gate: "deny" } })
  })
})
