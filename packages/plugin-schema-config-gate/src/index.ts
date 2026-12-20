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
export {
  DEFAULT_ALWAYS,
  DEFAULT_DISCOVERY_TARGETS,
  DEFAULT_MISSING_ASK_BEHAVIOR,
  DEFAULT_PERMISSION,
  DEFAULT_SCOPE,
  parseRawPluginOptions,
  resolveGateOptions,
} from "./options.js"
export {
  expandConfigPath,
  globalConfigDir,
  managedConfigDir,
  resolveConfigPath,
  walkUpCandidates,
  walkUpDirectories,
  type WalkUpInput,
} from "./paths.js"
export { createGateHooks, createSchemaConfigGatePlugin, PLUGIN_ID } from "./plugin.js"
export {
  schemaConfigGatePluginModule,
  schemaConfigGatePluginModule as default,
  SchemaConfigGateServer,
} from "./server.js"
export {
  InvalidGateOptionsError,
  ISSUE_CODES,
  MISSING_ASK_BEHAVIORS,
  MissingAskCapabilityError,
  PERMISSION_SCOPES,
  type ConfigTarget,
  type ConfigValidationIssue,
  type CustomTargetValidator,
  type IssueCode,
  type MissingAskBehavior,
  type PermissionScope,
  type ResolvedGateConfig,
  type Result,
  type SchemaConfigGateOptions,
  type TargetValidationContext,
} from "./types.js"
