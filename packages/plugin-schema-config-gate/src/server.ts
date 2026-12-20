import type { Plugin, PluginModule } from "@opencode-ai/plugin"
import { createSchemaConfigGatePlugin, PLUGIN_ID } from "./plugin.js"

export const SchemaConfigGateServer: Plugin = createSchemaConfigGatePlugin()

export const schemaConfigGatePluginModule = {
  id: PLUGIN_ID,
  server: SchemaConfigGateServer,
} satisfies PluginModule

// OpenCode 1's readV1Plugin() requires a default export matching PluginModule ({ id, server }).
export default schemaConfigGatePluginModule
