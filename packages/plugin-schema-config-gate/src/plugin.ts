import type { AskInput, Hooks, Plugin } from "@opencode-ai/plugin"
import { TargetEvaluator } from "./evaluator.js"
import { parseRawPluginOptions, resolveGateOptions } from "./options.js"
import {
  assertNever,
  MissingAskCapabilityError,
  type ConfigValidationIssue,
  type ResolvedGateConfig,
  type SchemaConfigGateOptions,
} from "./types.js"

export const PLUGIN_ID = "opencode-schema-config-gate"

type ChatMessageHook = NonNullable<Hooks["chat.message"]>
type ChatMessageInput = Parameters<ChatMessageHook>[0]

function hasAskCapability(
  input: ChatMessageInput,
): input is ChatMessageInput & { readonly ask: (req: AskInput) => Promise<void> } {
  return typeof input.ask === "function"
}

function buildPatterns(issues: readonly ConfigValidationIssue[]): string[] {
  const unique = new Set<string>()
  for (const issue of issues) {
    unique.add(`${issue.target}:${issue.path}`)
  }
  return Array.from(unique).sort()
}

function buildAskInput(config: ResolvedGateConfig, issues: readonly ConfigValidationIssue[]): AskInput {
  const targets = Array.from(new Set(issues.map((issue) => issue.target))).sort()
  return {
    permission: config.permission,
    patterns: buildPatterns(issues),
    always: [...config.always],
    scope: config.scope,
    metadata: {
      source: PLUGIN_ID,
      issueCount: issues.length,
      targets,
      errors: issues,
    },
  }
}

function handleMissingAsk(config: ResolvedGateConfig, issues: readonly ConfigValidationIssue[]): void {
  switch (config.missingAskBehavior) {
    case "throw":
      throw new MissingAskCapabilityError(config.permission, issues.length)
    case "warn":
      config.onWarn(
        `OpenCode host does not expose chat.message input.ask(); skipping gate for "${config.permission}" (${issues.length} issue(s))`,
      )
      return
    case "ignore":
      return
    default:
      assertNever(config.missingAskBehavior)
  }
}

export function createGateHooks(directory: string, config: ResolvedGateConfig): Hooks {
  const evaluator = new TargetEvaluator()

  return {
    "chat.message": async (input) => {
      const issues = await evaluator.evaluateAll(directory, config.targets)
      if (issues.length === 0) return

      if (!hasAskCapability(input)) {
        handleMissingAsk(config, issues)
        return
      }

      await input.ask(buildAskInput(config, issues))
    },
  }
}

export function createSchemaConfigGatePlugin(options?: SchemaConfigGateOptions): Plugin {
  return async (pluginInput, runtimeOptions) => {
    const config = options !== undefined ? resolveGateOptions(options) : parseRawPluginOptions(runtimeOptions)
    return createGateHooks(pluginInput.directory, config)
  }
}
