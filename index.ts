import 'dotenv/config'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer, broadcast, setRunHandler, setState, setPreviewUrl } from './src/server.js'
import { createSandbox, destroySandbox } from './src/sandbox.js'
import { cloneAstroProject } from './src/clone.js'
import { startDevServer } from './src/devserver.js'
import { installOpenCode, startOpenCodeServer, runOpenCode } from './src/opencode.js'

const SSE_PORT  = Number(process.env.SSE_PORT  ?? 3000)
const NEXT_PORT = Number(process.env.NEXT_PORT ?? 3001)

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function startNextApp(): void {
  const nextAppDir = path.join(__dirname, 'next-app')
  const child = spawn('npm', ['run', 'dev', '--', '-p', String(NEXT_PORT)], {
    cwd: nextAppDir,
    stdio: 'inherit',
    env: { ...process.env, SSE_PORT: String(SSE_PORT) },
  })
  child.on('error', (err) => console.error('[next] Failed to start Next.js app:', err))
  console.log(`[next] Starting Next.js app on http://localhost:${NEXT_PORT}/`)
}

async function main() {
  // 1. Start the SSE/API server and the Next.js UI
  startServer(SSE_PORT)
  startNextApp()

  // 2. Create Daytona sandbox
  const session = await createSandbox()
  const { sandbox } = session
  broadcast('sandbox:ready', { id: sandbox.id })

  try {
    // 3. Clone Astro project
    const projectPath = await cloneAstroProject(sandbox)
    broadcast('clone:done', { projectPath })

    // 4. Start Astro dev server and get preview URL
    const previewUrl = await startDevServer(sandbox, projectPath)
    setPreviewUrl(previewUrl)
    broadcast('preview:ready', { url: previewUrl })

    // 5. Install opencode CLI and start the HTTP server
    await installOpenCode(sandbox)
    broadcast('opencode:installed', {})

    const opencodeServerUrl = await startOpenCodeServer(sandbox, projectPath)
    broadcast('opencode:server:ready', { url: opencodeServerUrl })

    // 6. Register the run handler — chat input is now enabled
    setRunHandler(async (prompt) => {
      setState('running')
      await runOpenCode(sandbox, projectPath, prompt, opencodeServerUrl)
      setState('ready')
    })

    setState('ready')
    console.log(`[main] Ready — waiting for prompts at http://localhost:${NEXT_PORT}/`)

    // Keep the process alive until the sandbox is manually stopped
    await new Promise(() => {})
  } finally {
    await destroySandbox(session)
    broadcast('sandbox:destroyed', {})
  }
}

main().catch((err) => {
  console.error('[main] Fatal error:', err)
  process.exit(1)
})
