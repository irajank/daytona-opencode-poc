import { Daytona, Image } from '@daytonaio/sdk'
import type { Sandbox } from '@daytonaio/sdk'
import type { SandboxSession } from './sandbox.js'

/**
 * Default base repository. Swap per-customer by passing a different repoUrl
 * to buildOpencodeImage() or createSandboxWithDeclarativeImage().
 */
const DEFAULT_REPO_URL = 'https://github.com/irajank/blog-astro'

/**
 * Workspace directory baked into the image during build.
 * All subsequent sandbox operations reference this path.
 */
export const DECLARATIVE_WORKSPACE = '/workspace'

/**
 * opencode binary location — installed globally at image-build time.
 * Available on PATH, so just `opencode` works too, but explicit is safer.
 */
export const DECLARATIVE_OPENCODE_BIN = '/usr/local/bin/opencode'

/**
 * Builds a declarative Daytona image that contains:
 *  - Node.js 22 (bookworm-slim base)
 *  - git, curl, and minimal system tools
 *  - opencode-ai CLI pre-installed globally (no runtime npm install needed)
 *  - The target GitHub repo pre-cloned at /workspace with npm deps installed
 *
 * Because identical build commands are cached by Daytona for 24 hours, the
 * image is rebuilt only once per unique (repoUrl + opencode version) combination.
 * Subsequent sandbox creations using the same image are near-instant.
 *
 * To target a different repo per customer, just pass a different repoUrl:
 *   buildOpencodeImage('https://github.com/customer-org/their-repo')
 *
 * @param repoUrl - Public GitHub repo to pre-clone into the image.
 */
export function buildOpencodeImage(repoUrl = DEFAULT_REPO_URL): Image {
  return (
    Image.base('node:22-bookworm-slim')
      // ── System tools ────────────────────────────────────────────────────────
      .runCommands(
        'apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates && rm -rf /var/lib/apt/lists/*',
      )
      // ── opencode CLI (pre-installed globally, no runtime install step) ──────
      .runCommands('npm install -g opencode-ai')
      // ── Clone base repo and install its dependencies ─────────────────────────
      .runCommands(
        `git clone --depth 1 ${repoUrl} ${DECLARATIVE_WORKSPACE}`,
        `npm install --prefix ${DECLARATIVE_WORKSPACE}`,
        // Grant the daytona runtime user full access to the workspace
        `chmod -R 777 ${DECLARATIVE_WORKSPACE}`,
      )
      // ── Runtime environment ──────────────────────────────────────────────────
      .env({
        OPENCODE_WORKSPACE: DECLARATIVE_WORKSPACE,
        // Ensures opencode binary is always on PATH
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      })
      .workdir(DECLARATIVE_WORKSPACE)
  )
}

/**
 * Creates a Daytona sandbox using a declarative image that already has
 * Node.js, opencode-ai, and the target repo baked in.
 *
 * Compared to createSandbox() + installOpenCode() + cloneAstroProject():
 *  - No runtime npm install -g opencode-ai (saved ~60-120 s)
 *  - No runtime git clone + npm install (saved ~30-60 s)
 *  - Total cold-start time reduced by 2-3 minutes
 *
 * @param repoUrl - GitHub repo URL pre-baked into the image. Defaults to blog-astro.
 */
export async function createSandboxWithDeclarativeImage(
  repoUrl = DEFAULT_REPO_URL,
): Promise<SandboxSession & { projectPath: string }> {
  const daytona = new Daytona()

  const image = buildOpencodeImage(repoUrl)

  console.log('[declarative] Building image and creating sandbox...')
  console.log(`[declarative] Repo: ${repoUrl}`)

  const sandbox = await daytona.create(
    { image },
    {
      timeout: 0,
      onSnapshotCreateLogs: (chunk: string) => process.stdout.write(chunk),
    },
  )

  const homeDir = (await sandbox.getUserHomeDir()) ?? '/root'
  console.log(`[declarative] Sandbox ready — id: ${sandbox.id}, home: ${homeDir}`)
  console.log(`[declarative] Workspace pre-loaded at: ${DECLARATIVE_WORKSPACE}`)

  return { sandbox, daytona, projectPath: DECLARATIVE_WORKSPACE }
}

/**
 * Destroys a sandbox created via createSandboxWithDeclarativeImage().
 */
export async function destroyDeclarativeSandbox({
  sandbox,
  daytona,
}: SandboxSession): Promise<void> {
  console.log(`[declarative] Destroying sandbox ${sandbox.id}...`)
  await daytona.delete(sandbox)
  console.log('[declarative] Destroyed.')
}

/**
 * Verifies that the opencode binary is available inside the sandbox.
 * Call this after sandbox creation to assert the image is correct before
 * attempting to start the opencode server.
 */
export async function verifyOpencodeInstall(sandbox: Sandbox): Promise<void> {
  const { exitCode, result } = await sandbox.process.executeCommand(
    'opencode --version',
    DECLARATIVE_WORKSPACE,
    undefined,
    15,
  )

  if (exitCode !== 0) {
    throw new Error(
      `[declarative] opencode binary not found in image (exit ${exitCode}): ${result}`,
    )
  }

  console.log(`[declarative] opencode verified: ${result.trim()}`)
}
