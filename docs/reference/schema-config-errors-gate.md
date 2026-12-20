# Schema & Config Errors Gate (`chat.message` Permission Hook)

## Overview

This fork adds a pre-save permission gate to the `chat.message` plugin hook so plugins—such as `oh-my-opencode` (OMO) when validating user/project config schemas—can block prompt submission and surface OpenCode's native permission prompt before a user message is persisted to SQLite or sent to an LLM.

Without this gate, plugins running in `chat.message` had no structured way to pause prompt admission, ask the user whether to proceed despite schema or configuration errors, or prevent an invalid turn from being saved.

## Architecture & Data Flow

1. **Prompt Admission (`packages/opencode/src/session/prompt.ts`)**
   - Inside `SessionPrompt.createUserMessage`, after resolving prompt parts and **before** normalizing images or writing the user message to the database, OpenCode invokes `plugin.trigger("chat.message", ...)`.
   - The hook input provides:
     - `messageID: info.id` — the concrete generated user message ID (even when `input.messageID` was omitted by the caller).
     - `ask(req: AskInput): Promise<void>` — an awaitable bridge (`EffectBridge.make()`) into `Permission.ask(...)`.

2. **Wildcard Rule Exclusion (`packages/opencode/src/session/prompt.ts`)**
   - When `ask(req)` delegates to `permission.ask(...)`, OpenCode constructs the ruleset by merging agent and session permissions and **filtering out wildcard permission rules** (`r.permission !== "*"`):
     ```ts
     ruleset: Permission.merge(ag.permission ?? [], current.permission ?? []).filter(
       (r) => r.permission !== "*",
     )
     ```
   - This prevents blanket tool-allow rules (such as `{ permission: "*", pattern: "*", action: "allow" }`) from silently bypassing plugin config or schema gates. Explicit rules targeting the plugin's named permission still apply.

3. **Permission Scope (`packages/schema/src/v1/permission.ts`, `packages/opencode/src/permission/index.ts`)**
   - `PermissionV1.Scope` defines `Schema.Literals(["session", "instance"])` (exported in OpenAPI and the JS SDK as `PermissionScope`).
   - `PermissionV1.Request` includes an optional `scope?: PermissionScope`.
   - `SessionPrompt.createUserMessage` defaults `scope` to `"session"` when `req.scope` is omitted.
   - `Permission.ask` resolves `scope` from `request.scope` (falling back to `request.metadata?.scope` if `"session"` or `"instance"`).
   - `Permission.reply` with `reply: "always"` records each approved pattern with `sessionID: existing.info.sessionID` when `existing.info.scope === "session"`, or without `sessionID` when `scope === "instance"`.
   - `Permission.ask` and `Permission.reply` filter cached `approved` rules to `(!rule.sessionID || rule.sessionID === sessionID)` so session-scoped `"always"` approvals never leak into other sessions.

4. **Cancellation Cleanup (`packages/opencode/src/session/prompt.ts`)**
   - `SessionPrompt.cancel(sessionID)` inspects `permission.list()` and rejects any pending permission requests belonging to `sessionID`.
   - This ensures cancelling a blocked prompt tears down pending plugin gates cleanly instead of leaving orphaned prompts in the UI.

## Behavioral Contract

| User Reply / Event | Effect on Current Prompt | Effect on Subsequent Prompts | Database Persistence |
| --- | --- | --- | --- |
| `reply: "once"` | Resolves `ask()`; prompt proceeds normally | Prompts again on the next message in the same session | User message saved after hook completes |
| `reply: "always"` (`scope: "session"`, default) | Resolves `ask()`; prompt proceeds normally | Auto-approved in the **same** session; **still prompts** in any other session | User message saved after hook completes |
| `reply: "always"` (`scope: "instance"`) | Resolves `ask()`; prompt proceeds normally | Auto-approved across all sessions in the current OpenCode instance | User message saved after hook completes |
| `reply: "reject"` (optional `message`) | Rejects `ask()` with `RejectedError` (or `CorrectedError` if `message` is provided) | Prompts again on future messages | Fails pre-save; **no** user message is written to `SessionMessageTable` |
| `SessionPrompt.cancel(sessionID)` | Rejects pending permission request(s) for that session | N/A | Fails pre-save; no orphaned pending permission remains |
| Hook ignores `ask` | Existing hook runs normally and can still mutate `output.parts` pre-save | Unchanged | User message and mutated parts saved normally |

## Plugin Usage Example

```ts
import type { Hooks } from "@opencode-ai/plugin"

export const hooks: Hooks = {
  "chat.message": async (input) => {
    const errors = validatePluginConfig()
    if (errors.length === 0) return

    await input.ask({
      permission: "omo_config_schema",
      patterns: [errors.map((e) => e.path).join(",") || "config"],
      always: ["*"],
      scope: "session", // default; omit for session-scoped approval
      metadata: {
        errors,
      },
    })
  },
}
```

If the user rejects the permission prompt (or cancels the session), `input.ask(...)` rejects and `createUserMessage` aborts before persisting the user message.

## Key Files & Commits

| File | Role |
| --- | --- |
| `packages/schema/src/v1/permission.ts` | Defines `PermissionScope` (`"session" \| "instance"`) and optional `scope` on `PermissionV1.Request` |
| `packages/plugin/src/tool.ts` | Exports `AskInput` with optional `scope?: "session" \| "instance"` |
| `packages/plugin/src/index.ts` | Exposes `ask: (input: AskInput) => Promise<void>` on `Hooks["chat.message"]` |
| `packages/opencode/src/permission/index.ts` | Enforces session-scoped vs. instance-scoped `approved` rules in `Permission.ask` and `Permission.reply` |
| `packages/opencode/src/session/prompt.ts` | Wires `ask` and `messageID: info.id` into `chat.message`, excludes wildcard `"*"` tool rules, and rejects pending requests on `cancel` |
| `packages/sdk/openapi.json`, `packages/sdk/js/src/v2/gen/types.gen.ts` | Generated OpenAPI and JS SDK types exposing `PermissionScope` and `PermissionRequest.scope` |
| `packages/opencode/test/session/chat-message-ask.test.ts` | Integration test suite covering `once`, `reject` (pre-save), `always` session isolation, `cancel` cleanup, and hook backward compatibility |

Related fork commits:
- `630c5c2a3a` — `opencode permission prompt on omo invalid config`
- `095f85b8a3` — `fix(session): forward user message id and exclude wildcard tool rules in hook ask`
- `d78627e254` — `chore(sdk): regenerate client types for PermissionScope`

## Verification

Run the dedicated integration test suite from `packages/opencode`:

```bash
bun test --cwd packages/opencode test/session/chat-message-ask.test.ts
```
