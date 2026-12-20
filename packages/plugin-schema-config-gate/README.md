# `opencode-schema-config-gate`

Standalone OpenCode 1 server plugin that gates `chat.message` prompt submission when JSON/JSONC configuration files fail syntax, JSON Schema, Zod, or custom validation.

When validation fails, the plugin calls `input.ask(...)` inside `chat.message` before the user message is persisted to SQLite or sent to an LLM. Approving with `"always"` defaults to `scope: "session"` so consent stays isolated to the active session; rejecting or cancelling aborts pre-save.

## Installation & Configuration

### Zero-code `opencode.json` setup

Load from a published package or directly from this repository path:

```jsonc
{
  "plugin": [
    [
      "opencode-schema-config-gate",
      {
        "permission": "config_schema_gate",
        "scope": "session",
        "always": ["*"],
        "missingAskBehavior": "throw",
        "targets": [
          {
            "path": ".opencode/oh-my-opencode.jsonc",
            "schemaPath": ".opencode/omo.schema.json",
            "required": false
          }
        ]
      }
    ]
  ]
}
```

For local development from this monorepo, point directly to the package directory:

```jsonc
{
  "plugin": ["./packages/plugin-schema-config-gate"]
}
```

When `targets` is omitted, the plugin auto-checks existing `opencode.json`, `opencode.jsonc`, `.opencode/opencode.json(c)`, and `.opencode/oh-my-opencode.json(c)` files for valid JSONC syntax and any local `"$schema"` file references.

### Programmatic usage (Zod or custom validators)

```ts
import { z } from "zod"
import { createSchemaConfigGatePlugin } from "opencode-schema-config-gate"

const configSchema = z
  .object({
    model: z.string().min(1),
  })
  .strict()

export default {
  id: "my-config-gate",
  server: createSchemaConfigGatePlugin({
    permission: "my_config_schema",
    scope: "session",
    targets: [
      {
        path: ".opencode/my-config.jsonc",
        schema: configSchema,
      },
    ],
  }),
}
```

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `permission` | `string` | `"config_schema_gate"` | Permission name passed to `input.ask(...)`. |
| `scope` | `"session" \| "instance"` | `"session"` | Scope for `"always"` approvals. |
| `always` | `readonly string[]` | `["*"]` | Approval patterns recorded when the user replies `"always"`. |
| `missingAskBehavior` | `"throw" \| "warn" \| "ignore"` | `"throw"` | Behavior if the OpenCode host does not expose `chat.message` `input.ask()`. |
| `targets` | `readonly ConfigTarget[]` | Standard OpenCode/OMO paths | Config files to validate. Files are re-validated automatically when `mtime` or `size` changes. |

## Offline Setup Script (Full Config Chain Discovery)

Run the built-in setup script from any project directory to scan OpenCode's local config chain (`global` → `OPENCODE_CONFIG` → project walk-up → `.opencode/` / `~/.opencode/` / `$OPENCODE_CONFIG_DIR` → enterprise managed dir → non-OpenCode plugin configs like `cortexkit.json(c)` and `oh-my-opencode.json(c)`), extract active plugins, and emit a `targets` JSON block with zero web search or network access:

```bash
bun run --cwd packages/plugin-schema-config-gate setup --cwd /path/to/project
# Optional: pull resolved plugin_origins from `opencode debug config` and write to a file
bun run --cwd packages/plugin-schema-config-gate setup --cwd /path/to/project --debug-cli --out /path/to/gate-options.json
```

When published or linked, the binary is also exposed as `opencode-schema-config-gate`. Both `path` and `schemaPath` in `targets` expand leading `~/` and `$ENV_VAR` / `${ENV_VAR}` references (such as `$XDG_CONFIG_HOME` and `$HOME`).

## Host Requirements

Requires an OpenCode 1 host exposing `chat.message` `input.ask(AskInput)` with `PermissionScope` (`"session" | "instance"`). See `docs/reference/schema-config-errors-gate.md` for the host contract.

## Development

```bash
bun run --cwd packages/plugin-schema-config-gate build
bun run --cwd packages/plugin-schema-config-gate typecheck
bun test --cwd packages/plugin-schema-config-gate
```
