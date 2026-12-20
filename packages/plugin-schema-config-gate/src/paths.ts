import os from "node:os"
import path from "node:path"

export type WalkUpInput = {
  readonly start: string
  readonly stop?: string
  readonly names: readonly string[]
}

function readHome(env: NodeJS.ProcessEnv): string {
  const fromEnv = env["HOME"]
  if (typeof fromEnv === "string" && fromEnv.length > 0) {
    return fromEnv
  }
  return os.homedir()
}

export function expandConfigPath(rawPath: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = readHome(env)
  let expanded = rawPath

  if (expanded === "~") {
    expanded = home
  } else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = path.join(home, expanded.slice(2))
  }

  expanded = expanded.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, braced: string | undefined, bare: string | undefined) => {
    const key = braced ?? bare
    if (!key) return match
    const value = env[key]
    return typeof value === "string" && value.length > 0 ? value : match
  })

  return expanded
}

export function resolveConfigPath(baseDir: string, rawPath: string, env: NodeJS.ProcessEnv = process.env): string {
  const expanded = expandConfigPath(rawPath, env)
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded)
}

export function globalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env["XDG_CONFIG_HOME"]
  const base = typeof xdg === "string" && xdg.length > 0 ? xdg : path.join(readHome(env), ".config")
  return path.join(base, "opencode")
}

export function managedConfigDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env["OPENCODE_TEST_MANAGED_CONFIG_DIR"]
  if (typeof override === "string" && override.length > 0) {
    return override
  }
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/opencode"
    case "win32": {
      const programData = env["ProgramData"]
      const base = typeof programData === "string" && programData.length > 0 ? programData : "C:\\ProgramData"
      return path.join(base, "opencode")
    }
    default:
      return "/etc/opencode"
  }
}

export function walkUpDirectories(start: string, stop?: string): readonly string[] {
  const resolvedStart = path.resolve(start)
  const resolvedStop = stop ? path.resolve(stop) : undefined
  const leafToRoot: string[] = []
  let current = resolvedStart

  while (true) {
    leafToRoot.push(current)
    if (resolvedStop !== undefined && current === resolvedStop) {
      break
    }
    const parent = path.dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }

  return leafToRoot.toReversed()
}

export function walkUpCandidates(input: WalkUpInput): readonly string[] {
  const dirs = walkUpDirectories(input.start, input.stop)
  const candidates: string[] = []
  for (const dir of dirs) {
    for (const name of input.names) {
      candidates.push(path.join(dir, name))
    }
  }
  return candidates
}
