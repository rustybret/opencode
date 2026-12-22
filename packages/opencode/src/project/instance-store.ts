import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { makeGlobalNode, Node } from "@opencode-ai/core/effect/app-node"
import { GlobalBus } from "@/bus/global"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { WorkspaceContext } from "@/control-plane/workspace-context"
import { InstanceRef } from "@/effect/instance-ref"
import { disposeInstance as runDisposers } from "@/effect/instance-registry"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { existsSync, realpathSync } from "fs"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope } from "effect"
import { type InstanceContext } from "./instance-context"
import { InstanceBootstrap } from "./bootstrap-service"
import * as Project from "./project"

export interface LoadInput {
  directory: string
  worktree?: string
  project?: Project.Info
}

export interface Interface {
  readonly load: (input: LoadInput) => Effect.Effect<InstanceContext>
  readonly reload: (input: LoadInput) => Effect.Effect<InstanceContext>
  readonly dispose: (ctx: InstanceContext) => Effect.Effect<void>
  readonly disposeDirectory: (directory: string) => Effect.Effect<void>
  readonly disposeAll: () => Effect.Effect<void>
  readonly provide: <A, E, R>(input: LoadInput, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/InstanceStore") {}

export const use = serviceUse(Service)

interface Entry {
  readonly deferred: Deferred.Deferred<InstanceContext>
  ctx?: InstanceContext
  failed?: boolean
  lastAccessed: number
}

const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000
const DEFAULT_MAX_INSTANCES = 16
const DEFAULT_REAP_INTERVAL_MS = 60 * 1000

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function canonicalizeDirectory(input: string): string {
  const resolved = FSUtil.resolve(input)
  try {
    return realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

const layer: Layer.Layer<Service, never, Project.Service | InstanceBootstrap.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const project = yield* Project.Service
    const bootstrap = yield* InstanceBootstrap.Service
    const scope = yield* Scope.Scope
    const cache = new Map<string, Entry>()
    const idleTtlMs = parsePositiveInt(process.env.OPENCODE_INSTANCE_IDLE_TTL_MS, DEFAULT_IDLE_TTL_MS)
    const maxInstances = parsePositiveInt(process.env.OPENCODE_INSTANCE_MAX_COUNT, DEFAULT_MAX_INSTANCES)
    const reapIntervalMs = parsePositiveInt(process.env.OPENCODE_INSTANCE_REAP_INTERVAL_MS, DEFAULT_REAP_INTERVAL_MS)

    const boot = (input: LoadInput & { directory: string }) =>
      Effect.gen(function* () {
        const ctx: InstanceContext =
          input.project && input.worktree
            ? {
                directory: input.directory,
                worktree: input.worktree,
                project: input.project,
              }
            : yield* project.fromDirectory(input.directory).pipe(
                Effect.map((result) => ({
                  directory: input.directory,
                  worktree: result.sandbox,
                  project: result.project,
                })),
              )
        yield* bootstrap.run.pipe(Effect.provideService(InstanceRef, ctx))
        return ctx
      }).pipe(Effect.withSpan("InstanceStore.boot"))

    const removeEntry = (directory: string, entry: Entry) =>
      Effect.sync(() => {
        if (cache.get(directory) !== entry) return false
        cache.delete(directory)
        return true
      })

    const completeLoad = (key: string, input: LoadInput & { directory: string }, entry: Entry) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(boot(input))
        if (Exit.isFailure(exit)) {
          entry.failed = true
          yield* removeEntry(key, entry)
        } else {
          entry.ctx = exit.value
        }
        yield* Deferred.done(entry.deferred, exit).pipe(Effect.asVoid)
      })

    const emitDisposed = (input: { directory: string; project?: string }) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: input.directory,
          project: input.project,
          workspace: WorkspaceContext.workspaceID,
          payload: {
            type: "server.instance.disposed",
            properties: {
              directory: input.directory,
            },
          },
        }),
      )

    const disposeContext = Effect.fn("InstanceStore.disposeContext")(function* (ctx: InstanceContext) {
      yield* Effect.logInfo("disposing instance", { directory: ctx.directory })
      yield* Effect.promise(() => runDisposers(ctx.directory))
      yield* emitDisposed({ directory: ctx.directory, project: ctx.project.id })
    })

    const disposeEntry = Effect.fnUntraced(function* (directory: string, entry: Entry, ctx: InstanceContext) {
      if (cache.get(directory) !== entry) return false
      yield* disposeContext(ctx)
      if (cache.get(directory) !== entry) return false
      cache.delete(directory)
      return true
    })

    const evictOverflow = Effect.fnUntraced(function* (keepKey?: string) {
      if (cache.size <= maxInstances) return
      const candidates: Array<{ key: string; entry: Entry; ctx: InstanceContext }> = []
      for (const [key, entry] of cache.entries()) {
        if (key === keepKey || !entry.ctx) continue
        candidates.push({ key, entry, ctx: entry.ctx })
      }
      candidates.sort((a, b) => a.entry.lastAccessed - b.entry.lastAccessed)
      const excess = cache.size - maxInstances
      for (const victim of candidates.slice(0, Math.max(0, excess))) {
        yield* disposeEntry(victim.key, victim.entry, victim.ctx).pipe(Effect.ignore)
      }
    })

    const reapIdle = Effect.fnUntraced(function* () {
      const now = Date.now()
      const stale: Array<{ key: string; entry: Entry; ctx: InstanceContext }> = []
      for (const [key, entry] of cache.entries()) {
        if (entry.failed) {
          yield* removeEntry(key, entry)
          continue
        }
        if (!entry.ctx) continue
        const expired = now - entry.lastAccessed >= idleTtlMs
        const missing = !existsSync(entry.ctx.directory)
        if (expired || missing) stale.push({ key, entry, ctx: entry.ctx })
      }
      for (const item of stale) {
        yield* disposeEntry(item.key, item.entry, item.ctx).pipe(Effect.ignore)
      }
      yield* evictOverflow()
    })

    yield* Effect.forever(Effect.sleep(Duration.millis(reapIntervalMs)).pipe(Effect.andThen(reapIdle()))).pipe(
      Effect.forkIn(scope),
    )

    const load = (input: LoadInput): Effect.Effect<InstanceContext> => {
      const directory = FSUtil.resolve(input.directory)
      const key = canonicalizeDirectory(directory)
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const existing = cache.get(key)
          if (existing) {
            existing.lastAccessed = Date.now()
            return yield* restore(Deferred.await(existing.deferred))
          }

          const entry: Entry = { deferred: Deferred.makeUnsafe<InstanceContext>(), lastAccessed: Date.now() }
          cache.set(key, entry)
          yield* Effect.gen(function* () {
            yield* Effect.logInfo("creating instance", { directory: directory })
            yield* completeLoad(key, { ...input, directory }, entry)
            if (cache.size > maxInstances) yield* evictOverflow(key)
          }).pipe(Effect.forkIn(scope, { startImmediately: true }))
          return yield* restore(Deferred.await(entry.deferred))
        }),
      ).pipe(Effect.withSpan("InstanceStore.load"))
    }

    const reload = (input: LoadInput): Effect.Effect<InstanceContext> => {
      const directory = FSUtil.resolve(input.directory)
      const key = canonicalizeDirectory(directory)
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const previous = cache.get(key)
          const entry: Entry = { deferred: Deferred.makeUnsafe<InstanceContext>(), lastAccessed: Date.now() }
          cache.set(key, entry)
          yield* Effect.gen(function* () {
            yield* Effect.logInfo("reloading instance", { directory: directory })
            if (previous) {
              const prevExit = yield* Deferred.await(previous.deferred).pipe(Effect.exit)
              const prevDir = Exit.isSuccess(prevExit) ? prevExit.value.directory : directory
              yield* Effect.promise(() => runDisposers(prevDir))
              yield* emitDisposed({ directory: prevDir, project: input.project?.id })
            }
            yield* completeLoad(key, { ...input, directory }, entry)
          }).pipe(Effect.forkIn(scope, { startImmediately: true }))
          return yield* restore(Deferred.await(entry.deferred))
        }),
      ).pipe(Effect.withSpan("InstanceStore.reload"))
    }

    const dispose = Effect.fn("InstanceStore.dispose")(function* (ctx: InstanceContext) {
      const key = canonicalizeDirectory(ctx.directory)
      const entry = cache.get(key)
      if (!entry) return yield* disposeContext(ctx)

      const exit = yield* Deferred.await(entry.deferred).pipe(Effect.exit)
      if (Exit.isFailure(exit)) return yield* removeEntry(key, entry).pipe(Effect.asVoid)
      if (exit.value !== ctx) return
      yield* disposeEntry(key, entry, ctx).pipe(Effect.asVoid)
    })

    const disposeDirectory = Effect.fn("InstanceStore.disposeDirectory")(function* (input: string) {
      const key = canonicalizeDirectory(input)
      const entry = cache.get(key)
      if (!entry) return
      const exit = yield* Deferred.await(entry.deferred).pipe(Effect.exit)
      if (Exit.isFailure(exit)) return yield* removeEntry(key, entry).pipe(Effect.asVoid)
      yield* disposeEntry(key, entry, exit.value).pipe(Effect.asVoid)
    })

    const disposeAllOnce = Effect.fnUntraced(function* () {
      yield* Effect.logInfo("disposing all instances")
      yield* Effect.forEach(
        [...cache.entries()],
        (item) =>
          Effect.gen(function* () {
            const exit = yield* Deferred.await(item[1].deferred).pipe(Effect.exit)
            if (Exit.isFailure(exit)) {
              yield* Effect.logWarning("instance dispose failed", { key: item[0], cause: exit.cause })
              yield* removeEntry(item[0], item[1])
              return
            }
            yield* disposeEntry(item[0], item[1], exit.value)
          }),
        { discard: true },
      )
    })

    const cachedDisposeAll = yield* Effect.cachedWithTTL(disposeAllOnce(), Duration.zero)
    const disposeAll = Effect.fn("InstanceStore.disposeAll")(function* () {
      return yield* cachedDisposeAll
    })

    const provide = <A, E, R>(input: LoadInput, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      load(input).pipe(Effect.flatMap((ctx) => effect.pipe(Effect.provideService(InstanceRef, ctx))))

    yield* Effect.addFinalizer(() => disposeAll().pipe(Effect.ignore))

    return Service.of({
      load,
      reload,
      dispose,
      disposeDirectory,
      disposeAll,
      provide,
    })
  }),
)

export const bootstrapNode = LayerNode.unbound(InstanceBootstrap.Service, Node.tags.values.global)

export const node = makeGlobalNode({
  service: Service,
  layer: layer,
  deps: [Project.node, bootstrapNode],
})

export * as InstanceStore from "./instance-store"
