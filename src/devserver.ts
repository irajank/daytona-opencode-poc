import type { Sandbox } from '@daytonaio/sdk'

const ASTRO_PORT = 4321
const PREVIEW_TTL = 7200 // seconds (2 hours)

export async function startDevServer(sandbox: Sandbox, projectPath: string): Promise<string> {
  console.log('[devserver] Starting Astro dev server in background...')

  // Start dev server bound to all interfaces, detached from the PTY
  await sandbox.process.executeCommand(
    'nohup npm run dev -- --host 0.0.0.0 > /tmp/astro-dev.log 2>&1 &',
    projectPath,
    undefined,
    10,
  )

  // Poll until the server is accepting connections (max 30s)
  console.log('[devserver] Waiting for dev server to be ready...')
  await waitForPort(sandbox, ASTRO_PORT, 300)

  const preview = await sandbox.getSignedPreviewUrl(ASTRO_PORT, PREVIEW_TTL)
  console.log(`[devserver] Preview ready → ${preview.url}`)
  return preview.url
}

async function waitForPort(sandbox: Sandbox, port: number, timeoutSecs: number): Promise<void> {
  const deadline = Date.now() + timeoutSecs * 1000
  while (Date.now() < deadline) {
    const { exitCode } = await sandbox.process.executeCommand(
      `curl -s -o /dev/null -w "%{http_code}" http://localhost:${port}`,
      undefined,
      undefined,
      5,
    )
    if (exitCode === 0) return
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error(`[devserver] Astro dev server did not start within ${timeoutSecs}s`)
}
