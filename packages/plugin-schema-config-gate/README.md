# `opencode-schema-config-gate`

Server plugin for stock OpenCode 1.x (`>=1.19.6 <2`). While a JSON/JSONC configuration file fails syntax, JSON Schema, Zod, or custom validation, it blocks tools that change things until the file is fixed or you approve continuing.

## How it works

- **On each message:** a warning toast is shown and the errors are added to the conversation, so the model knows about them. The message itself is not rejected.
- **On each tool call:** everything except `read`, `glob`, `grep`, `list`, `question` and the todo tools is blocked. `edit`, `write` and `apply_patch` are allowed when they only touch failing-config targets.
- **To continue anyway:** the model calls `config_gate_approve`, which opens OpenCode's permission prompt. Approval covers that session and that set of errors. A new error asks again.
- **Once fixed:** the gate opens by itself. Files are re-read when `mtime` or size changes.

The plugin sets the `config_schema_gate` permission to `ask` unless you set it yourself, so a global `"permission": "allow"` does not approve it silently. A wildcard `allow` in an individual agent's permissions can still skip the prompt.

This is a guard against working on top of a broken configuration, not a security boundary. Shell commands you type yourself are not gated.

## Installation

Install the release tarball into a directory of your choice:

```bash
mkdir -p ~/.config/opencode/vendor && cd ~/.config/opencode/vendor
bun add https://github.com/rustybret/opencode/releases/download/opencode-schema-config-gate-v0.0.1-alpha.2/opencode-schema-config-gate-0.0.1-alpha.2.tgz
```

Then point `opencode.json` at the installed folder, using its full path:

```jsonc
{
  "plugin": [
    [
      "file:///home/you/.config/opencode/vendor/node_modules/opencode-schema-config-gate",
      {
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

When `targets` is omitted, the plugin checks existing `opencode.json(c)`, `.opencode/opencode.json(c)` and `.opencode/oh-my-opencode.json(c)` files for valid JSONC and any local `"$schema"` reference. OpenCode refuses to start on an invalid `opencode.json` of its own, so the gate is mainly useful for other configuration files and stricter schemas.

### Programmatic usage (Zod or custom validators)

```ts
import { z } from "zod"
import { createSchemaConfigGatePlugin } from "opencode-schema-config-gate"

export default {
  id: "my-config-gate",
  server: createSchemaConfigGatePlugin({
    targets: [{ path: ".opencode/my-config.jsonc", schema: z.object({ model: z.string().min(1) }).strict() }],
  }),
}
```

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `permission` | `string` | `"config_schema_gate"` | Permission name used for the approval prompt. |
| `targets` | `readonly ConfigTarget[]` | Standard OpenCode/OMO paths | Config files to validate. |

## Offline Setup Script (Full Config Chain Discovery)

Run the built-in setup script from any project directory to scan OpenCode's local config chain (`global` → `OPENCODE_CONFIG` → project walk-up → `.opencode/` / `~/.opencode/` / `$OPENCODE_CONFIG_DIR` → enterprise managed dir → non-OpenCode plugin configs like `cortexkit.json(c)` and `oh-my-opencode.json(c)`), extract active plugins, and emit a `targets` JSON block with zero web search or network access:

```bash
bun run --cwd packages/plugin-schema-config-gate setup --cwd /path/to/project
# Optional: pull resolved plugin_origins from `opencode debug config` and write to a file
bun run --cwd packages/plugin-schema-config-gate setup --cwd /path/to/project --debug-cli --out /path/to/gate-options.json
```

When published or linked, the binary is also exposed as `opencode-schema-config-gate`. Both `path` and `schemaPath` in `targets` expand leading `~/` and `$ENV_VAR` / `${ENV_VAR}` references (such as `$XDG_CONFIG_HOME` and `$HOME`).

## Host requirements

Verified against stock OpenCode `1.19.6`, using only public 1.x plugin hooks: `config`, `chat.message`, `tool.execute.before` and `tool`.

## Development

```bash
bun run --cwd packages/plugin-schema-config-gate build
bun run --cwd packages/plugin-schema-config-gate typecheck
bun test --cwd packages/plugin-schema-config-gate
```
