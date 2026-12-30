export {
  CONFIG_LAYERS,
  discoverConfigChain,
  type ConfigLayer,
  type DiscoveredConfigFile,
  type DiscoveredPlugin,
  type DiscoveryInput,
  type DiscoveryReport,
  type UnresolvedRemoteSchema,
} from "./discovery.js"
export { TargetEvaluator } from "./evaluator.js"
export { validateJsonSchema, type JsonSchemaValidationInput } from "./json-schema.js"
export { parseJsonc, type JsoncParseError } from "./jsonc.js"
export { DEFAULT_DISCOVERY_TARGETS, DEFAULT_PERMISSION, parseRawPluginOptions, resolveGateOptions } from "./options.js"
export {
  expandConfigPath,
  globalConfigDir,
  managedConfigDir,
  resolveConfigPath,
  walkUpCandidates,
  walkUpDirectories,
  type WalkUpInput,
} from "./paths.js"
export { APPROVE_TOOL_ID, createGateHooks, createSchemaConfigGatePlugin, PLUGIN_ID } from "./plugin.js"
export {
  schemaConfigGatePluginModule,
  schemaConfigGatePluginModule as default,
  SchemaConfigGateServer,
} from "./server.js"
export {
  InvalidGateOptionsError,
  ISSUE_CODES,
  type ConfigTarget,
  type ConfigValidationIssue,
  type CustomTargetValidator,
  type IssueCode,
  type ResolvedGateConfig,
  type Result,
  type SchemaConfigGateOptions,
  type TargetValidationContext,
} from "./types.js"
