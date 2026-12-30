import { realpath } from "node:fs/promises"
import path from "node:path"
import type { Hooks, Plugin, PluginInput } from "@opencode-ai/plugin"
import { TargetEvaluator } from "./evaluator.js"
import { parseRawPluginOptions, resolveGateOptions } from "./options.js"
import { resolveConfigPath } from "./paths.js"
import type { ConfigValidationIssue, ResolvedGateConfig, SchemaConfigGateOptions } from "./types.js"

export const PLUGIN_ID = "opencode-schema-config-gate"
export const APPROVE_TOOL_ID = "config_gate_approve"

const READ_ONLY_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "list",
  "question",
  "todoread",
  "todowrite",
  "invalid",
  APPROVE_TOOL_ID,
])

// Tools and the host can name one file through different symlinks, such as /tmp and /private/tmp on macOS.
async function canonical(file: string): Promise<string> {
  return realpath(file).catch(async () => {
    const parent = await realpath(path.dirname(file)).catch(() => path.dirname(file))
    return path.join(parent, path.basename(file))
  })
}

// Approval is bound to the session and the exact set of failures, so a new error asks again.
function approvalKey(sessionID: string, issues: readonly ConfigValidationIssue[]): string {
  return [sessionID, ...new Set(issues.map((issue) => `${issue.target}:${issue.path}`).sort())].join("|")
}

function describe(issues: readonly ConfigValidationIssue[]): string {
  return issues.map((issue) => `- ${issue.target} at ${issue.path}: ${issue.message}`).join("\n")
}

function editedPaths(tool: string, args: unknown): string[] {
  if (typeof args !== "object" || args === null) return []
  if ((tool === "edit" || tool === "write") && "filePath" in args && typeof args.filePath === "string") {
    return [args.filePath]
  }
  if (tool === "apply_patch" && "patchText" in args && typeof args.patchText === "string") {
    return Array.from(
      args.patchText.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm),
      (match) => (match[1] ?? "").trim(),
    )
  }
  return []
}

export function createGateHooks(input: Pick<PluginInput, "directory" | "client">, config: ResolvedGateConfig): Hooks {
  const evaluator = new TargetEvaluator()
  const approved = new Set<string>()
  const targets = config.targets.map((target) => resolveConfigPath(input.directory, target.path))

  const pendingIssues = async (sessionID: string) => {
    const issues = await evaluator.evaluateAll(input.directory, config.targets)
    if (issues.length === 0 || approved.has(approvalKey(sessionID, issues))) return []
    return issues
  }

  const repairsTarget = async (tool: string, args: unknown) => {
    const paths = editedPaths(tool, args)
    if (paths.length === 0) return false
    const allowed = new Set(await Promise.all(targets.map(canonical)))
    const edited = await Promise.all(paths.map((file) => canonical(path.resolve(input.directory, file))))
    return edited.every((file) => allowed.has(file))
  }

  return {
    // OpenCode 1 allows everything by default, which would auto-approve the gate without a prompt.
    config: async (opencode) => {
      const host = opencode as { permission?: string | Record<string, unknown> }
      const current = typeof host.permission === "string" ? { "*": host.permission } : (host.permission ?? {})
      if (config.permission in current) return
      host.permission = { ...current, [config.permission]: "ask" }
    },

    "chat.message": async (message, output) => {
      const issues = await pendingIssues(message.sessionID)
      if (issues.length === 0) return

      output.parts.push({
        id: `${output.parts.at(-1)?.id ?? "prt_"}_gate`,
        sessionID: message.sessionID,
        messageID: output.message.id,
        type: "text",
        synthetic: true,
        text: [
          "<config-gate>",
          "Configuration validation failed:",
          describe(issues),
          `Tools that change anything are blocked, except edits to the failing config files. Tell the user, and either fix the files or call ${APPROVE_TOOL_ID} to ask the user to continue anyway.`,
          "</config-gate>",
        ].join("\n"),
      })

      // Headless hosts have no toast surface; the gate itself does not depend on it.
      await input.client.tui
        .showToast({
          body: { title: "Invalid configuration", message: describe(issues), variant: "warning" },
        })
        .catch((error: unknown) => config.onWarn(`could not show toast: ${String(error)}`))
    },

    "tool.execute.before": async (call, output) => {
      if (READ_ONLY_TOOLS.has(call.tool)) return
      const issues = await pendingIssues(call.sessionID)
      if (issues.length === 0 || (await repairsTarget(call.tool, output.args))) return
      throw new Error(
        [
          `Blocked by ${PLUGIN_ID}: "${call.tool}" cannot run while configuration is invalid.`,
          describe(issues),
          `Fix the failing files, or call ${APPROVE_TOOL_ID} to ask the user to continue anyway.`,
        ].join("\n"),
      )
    },

    tool: {
      [APPROVE_TOOL_ID]: {
        description:
          "Ask the user to approve continuing this session despite invalid configuration files. Only call this when blocked by the config gate.",
        args: {},
        async execute(_args, context) {
          const issues = await pendingIssues(context.sessionID)
          if (issues.length === 0) return "Nothing to approve. The config gate is not blocking this session."
          const key = approvalKey(context.sessionID, issues)
          await context.ask({
            permission: config.permission,
            patterns: [key],
            always: [key],
            metadata: { source: PLUGIN_ID, errors: issues },
          })
          approved.add(key)
          return "The user approved continuing with the invalid configuration."
        },
      },
    },
  }
}

export function createSchemaConfigGatePlugin(options?: SchemaConfigGateOptions): Plugin {
  return async (pluginInput, runtimeOptions) => {
    const config = options !== undefined ? resolveGateOptions(options) : parseRawPluginOptions(runtimeOptions)
    return createGateHooks(pluginInput, config)
  }
}
