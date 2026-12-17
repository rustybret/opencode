import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

// Fork sync model audit — enforces the fast-forward-or-merge sync policy.
//
// The fork syncs upstream via script/fork-sync.sh (FF-or-merge, never rebase,
// never force-push). This audit is a code/config guard: it scans the
// executable surfaces (the sync script, the exclusion manifest, the doc
// command fences, and workflow directories) for history-rewriting commands or
// restored upstream workflows.

const REPO_ROOT = join(import.meta.dir, "../../..")
const SCRIPT = join(REPO_ROOT, "script/fork-sync.sh")
const EXCLUSIONS = join(REPO_ROOT, "script/fork-sync-exclusions")
const AGENTS_DOC = join(REPO_ROOT, "AGENTS.md")
const CONTRIBUTING_DOC = join(REPO_ROOT, "CONTRIBUTING.md")
const README_DOC = join(REPO_ROOT, "README.md")
const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows")

// (keep-deleted .github/workflows/*), so anything else here means a sync
// restored one.
const FORK_OWNED_WORKFLOWS = new Set(["release.yml", "smoke.yml"])

// Command tokens that must never appear in executable sync surface.
const FORBIDDEN_TOKENS: Array<{ token: RegExp; why: string }> = [
  { token: /\bgit\s+rebase\b/, why: "rebase-based sync is banned (rewrites published history)" },
  { token: /\bgit\s+pull\b/, why: "git pull may rebase; use fetch + merge --ff-only" },
  { token: /--force-with-lease/, why: "force-push is banned on fork/local" },
  { token: /\bgit\s+push\b.*--force/, why: "force-push is banned on fork/local" },
  { token: /\breset\s+--hard\b/, why: "destructive reset is banned on pushed branches" },
]

function parseManifest(text: string): { keepDeleted: string[]; takeTheirs: string[]; regenerate: string[] } {
  const keepDeleted: string[] = []
  const takeTheirs: string[] = []
  const regenerate: string[] = []
  for (const rawLine of text.split("\n")) {
    const line = rawLine.split("#")[0]!.trim()
    if (line === "") continue
    if (line.startsWith("keep-deleted:")) keepDeleted.push(line.slice("keep-deleted:".length).trim())
    else if (line.startsWith("take-theirs:")) takeTheirs.push(line.slice("take-theirs:".length).trim())
    else if (line.startsWith("regenerate:")) regenerate.push(line.slice("regenerate:".length).trim())
  }
  return { keepDeleted, takeTheirs, regenerate }
}

function codeFences(text: string): string[] {
  const fences: string[] = []
  let inFence = false
  let current = ""
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      if (inFence) fences.push(current)
      inFence = !inFence
      current = ""
      continue
    }
    if (inFence) current += line + "\n"
  }
  return fences
}

describe("#given the fork sync model", () => {
  test("script/fork-sync.sh exists and never invokes banned commands", () => {
    expect(existsSync(SCRIPT)).toBe(true)
    const script = readFileSync(SCRIPT, "utf8")
    for (const { token, why } of FORBIDDEN_TOKENS) {
      const match = script.match(token)
      expect(match, `${token} found in ${SCRIPT} (${why})`).toBeNull()
    }
  })

  test("script/fork-sync.sh implements the ff-or-merge procedure", () => {
    const script = readFileSync(SCRIPT, "utf8")
    expect(script).toContain("merge --ff-only")
    expect(script).toContain("fork/local")
    expect(script).toContain("fork-sync-exclusions")
    expect(script).toContain("opencode-mirror")
    expect(script).toContain("origin/$LOCAL_BRANCH")
  })

  test("script/fork-sync.sh uses --no-verify on git push to bypass pre-push hooks", () => {
    const script = readFileSync(SCRIPT, "utf8")
    const pushLines = script.split("\n").filter((l) => l.includes("git push"))
    expect(pushLines.length).toBeGreaterThan(0)
    for (const line of pushLines) {
      expect(line).toContain("--no-verify")
    }
  })

  test("script/fork-sync.sh exports HUSKY=0 to suppress hooks during sync", () => {
    const script = readFileSync(SCRIPT, "utf8")
    expect(script).toContain("export HUSKY=0")
  })

  test("sync pins the canonical source and never checks out mirror", () => {
    const script = readFileSync(SCRIPT, "utf8")
    expect(script).toContain('REMOTE="upstream"')
    expect(script).toContain('BRANCH="v1"')
    expect(script).not.toMatch(/git\s+(checkout|switch)\s+[^\n]*\$MIRROR_BRANCH/)
    expect(script).not.toContain("--update-head-ok")
    expect(script).not.toMatch(/git\s+fetch[^\n]*\+/)
    expect(script).toContain('git fetch --no-tags . "refs/remotes/$REMOTE/$BRANCH:refs/heads/$MIRROR_BRANCH"')
  })

  test("sync gates both pushes on verification and includes real-Git safety tests", () => {
    const script = readFileSync(SCRIPT, "utf8")
    const gate = script.indexOf("bun turbo typecheck")
    expect(gate).toBeGreaterThan(0)
    expect(script).toContain("test/fork-sync-model.test.ts test/fork-sync-safety.test.ts")
    for (const branch of ["MIRROR_BRANCH", "LOCAL_BRANCH"]) {
      expect(script.indexOf(`git push --no-verify origin "$${branch}"`)).toBeGreaterThan(gate)
    }
  })

  test("all patchedDependencies in root package.json reference existing patch files", () => {
    const pkgPath = join(REPO_ROOT, "package.json")
    expect(existsSync(pkgPath)).toBe(true)
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
    const patched = pkg.patchedDependencies ?? {}
    expect(Object.keys(patched).length).toBeGreaterThan(0)
    for (const [dep, patchRel] of Object.entries(patched)) {
      const patchPath = join(REPO_ROOT, patchRel as string)
      expect(existsSync(patchPath), `missing patch file for ${dep}: ${patchRel}`).toBe(true)
    }
  })

  test("protected fork instruction files retain fork identity and two-branch documentation", () => {
    expect(existsSync(AGENTS_DOC)).toBe(true)
    const agents = readFileSync(AGENTS_DOC, "utf8")
    expect(agents).toContain("Fork Development")
    expect(agents).toContain("opencode-mirror")
    expect(agents).toContain("fork/local")

    expect(existsSync(CONTRIBUTING_DOC)).toBe(true)
    const contributing = readFileSync(CONTRIBUTING_DOC, "utf8")
    expect(contributing).toContain("Fork Development")
    expect(contributing).toContain("opencode-mirror")
    expect(contributing).toContain("fork/local")
  })

  test("maintenance doc code fences contain no banned commands", () => {
    for (const docPath of [AGENTS_DOC, CONTRIBUTING_DOC, README_DOC]) {
      if (!existsSync(docPath)) continue
      const docText = readFileSync(docPath, "utf8")
      const fences = codeFences(docText)
      for (const fence of fences) {
        for (const { token, why } of FORBIDDEN_TOKENS) {
          const match = fence.match(token)
          expect(match, `${token} found in code fence of ${docPath} (${why})`).toBeNull()
        }
      }
    }
  })

  test("only fork-owned GitHub Actions workflows exist in .github/workflows/", () => {
    if (!existsSync(WORKFLOWS_DIR)) return
    const files = readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    expect(files.filter((f) => !FORK_OWNED_WORKFLOWS.has(f))).toEqual([])
  })

  test("exclusion manifest parses and covers all standing fork deletions", () => {
    expect(existsSync(EXCLUSIONS)).toBe(true)
    const { keepDeleted, regenerate } = parseManifest(readFileSync(EXCLUSIONS, "utf8"))
    for (const glob of [
      ".github/CODEOWNERS",
      ".github/TEAM_MEMBERS",
      ".github/actions/*",
      ".github/publish-python-sdk.yml",
      ".github/pull_request_template.md",
      ".github/workflows/*",
      "SECURITY.md",
      "STATS.md",
    ]) {
      expect(keepDeleted, `missing keep-deleted glob: ${glob}`).toContain(glob)
    }
    expect(regenerate).toContain("bun.lock")
  })

  test("script/fork-sync.sh implements 3-verb handling and uses bun install --no-frozen-lockfile", () => {
    const script = readFileSync(SCRIPT, "utf8")
    expect(script).toContain("keep-deleted:*")
    expect(script).toContain("take-theirs:*")
    expect(script).toContain("regenerate:*")
    expect(script).toContain("bun install --no-frozen-lockfile")
    expect(script).toContain("ecosystem_for")
    expect(script).toContain("regenerate_targets")
  })

  test("script/fork-sync.sh auto-resolves package.json conflicts via fork-sync-merge-package-json.ts", () => {
    const script = readFileSync(SCRIPT, "utf8")
    expect(script).toContain("fork-sync-merge-package-json.ts")
    expect(existsSync(join(REPO_ROOT, "script/fork-sync-merge-package-json.ts"))).toBe(true)
  })
})
