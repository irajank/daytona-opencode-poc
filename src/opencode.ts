import type { Sandbox } from '@daytonaio/sdk'
import { broadcast } from './server.js'

/**
 * Install the opencode CLI globally inside the sandbox.
 * https://opencode.ai
 */
const NPM_PREFIX = '/home/daytona/.npm-global'
export const OPENCODE_BIN = `${NPM_PREFIX}/bin`
const OPENCODE_PORT = 4096
const SERVER_TTL = 7200 // seconds (2 hours)

export async function installOpenCode(sandbox: Sandbox): Promise<void> {
  console.log('[opencode] Installing opencode CLI...')

  const setup = await sandbox.process.executeCommand(
    `npm config set prefix ${NPM_PREFIX} && npm install -g opencode-ai`,
    undefined,
    undefined,
    120,
  )

  if (setup.exitCode !== 0) {
    throw new Error(`[opencode] Install failed (exit ${setup.exitCode}): ${setup.result}`)
  }

  console.log('[opencode] opencode CLI installed.')
}

/**
 * Start the opencode HTTP server inside the sandbox bound to all interfaces.
 * Returns the signed external URL to reach the server from the host.
 * https://opencode.ai/docs/server/
 */
export async function startOpenCodeServer(sandbox: Sandbox, projectPath: string): Promise<string> {
  console.log(`[opencode] Starting opencode server on port ${OPENCODE_PORT}...`)

  await sandbox.process.executeCommand(
    `nohup ${OPENCODE_BIN}/opencode serve --port ${OPENCODE_PORT} --hostname 0.0.0.0 > /tmp/opencode-server.log 2>&1 &`,
    projectPath,
    undefined,
    10,
  )

  await waitForServer(sandbox, OPENCODE_PORT, 30)

  const preview = await sandbox.getSignedPreviewUrl(OPENCODE_PORT, SERVER_TTL)
  console.log(`[opencode] Server ready → ${preview.url}`)
  return preview.url
}

async function waitForServer(sandbox: Sandbox, port: number, timeoutSecs: number): Promise<void> {
  const deadline = Date.now() + timeoutSecs * 1000
  while (Date.now() < deadline) {
    const { exitCode } = await sandbox.process.executeCommand(
      `curl -sf http://localhost:${port}/global/health`,
      undefined,
      undefined,
      5,
    )
    if (exitCode === 0) return
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error(`[opencode] Server did not become healthy within ${timeoutSecs}s`)
}

/**
 * Run a prompt through the opencode HTTP server API.
 * Creates a session, subscribes to the SSE event stream for live output,
 * then POSTs the message and waits for the response to complete.
 * https://opencode.ai/docs/server/
 */
export async function runOpenCode(
  _sandbox: Sandbox,
  projectPath: string,
  prompt: string,
  serverUrl: string,
): Promise<void> {
  console.log(`[opencode] Sending prompt in ${projectPath}`)
  console.log(`[opencode] Prompt: "${prompt}"`)

  broadcast('opencode:start', { projectPath, prompt, ts: Date.now() })

  // Create a new session
  const sessionRes = await fetch(`${serverUrl}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: prompt.slice(0, 80) }),
  })
  if (!sessionRes.ok) {
    throw new Error(`[opencode] Failed to create session: ${sessionRes.status} ${sessionRes.statusText}`)
  }
  const session = (await sessionRes.json()) as { id: string }
  console.log(`[opencode] Session created: ${session.id}`)

  // Subscribe to SSE before sending the message so no events are missed.
  // Attach .catch() immediately so there is never an unhandled-rejection window,
  // regardless of when abort() is called relative to microtask scheduling.
  const abortCtrl = new AbortController()
  const ssePromise = consumeEventStream(serverUrl, abortCtrl.signal).catch(() => {})

  try {
    // POST the message — this blocks until the AI finishes
    const msgRes = await fetch(`${serverUrl}/session/${session.id}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parts: [{ type: 'text', text: prompt }],
      }),
    })

    if (!msgRes.ok) {
      broadcast('opencode:error', { error: `Message failed: ${msgRes.status} ${msgRes.statusText}` })
    }
  } finally {
    abortCtrl.abort()
    await ssePromise
  }

  broadcast('opencode:done', { ts: Date.now() })
  console.log('\n[opencode] Session finished.')
}

/**
 * Subscribe to the global SSE event stream and forward text output events.
 * Exits cleanly when the AbortSignal fires.
 */
async function consumeEventStream(serverUrl: string, signal: AbortSignal): Promise<void> {
  let res: Response
  try {
    res = await fetch(`${serverUrl}/event`, { signal })
  } catch {
    return // aborted before or during connection
  }

  if (!res.ok || !res.body) return

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEvent = line.slice(7).trim()
        } else if (line.startsWith('data: ')) {
          handleSseData(line.slice(6), currentEvent)
          currentEvent = ''
        }
      }
    }
  } catch (err: unknown) {
    if (!signal.aborted) {
      console.error('[opencode] SSE stream error:', err)
    }
  } finally {
    reader.cancel().catch(() => {})
  }
}

/**
 * Event envelope from the opencode server:
 *   { "type": "<event-name>", "properties": { ... } }
 *
 * Relevant events:
 *   message.part.delta   → properties.field === "text", properties.delta  (streaming chunk)
 *   message.part.updated → properties.part.type === "text", properties.part.text  (final snapshot)
 *   file.edited          → properties.file  (path of file written by the agent)
 */
function handleSseData(raw: string, _eventName: string): void {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }

  if (!data || typeof data !== 'object') return
  const d = data as Record<string, unknown>
  const type = typeof d.type === 'string' ? d.type : ''
  const props = (d.properties ?? {}) as Record<string, unknown>

  console.log(`[opencode] event=${type}`, JSON.stringify(props).slice(0, 200))

  // Incremental text delta — stream each chunk to the UI as it arrives
  if (type === 'message.part.delta' && props.field === 'text') {
    const delta = typeof props.delta === 'string' ? props.delta : ''
    if (delta) {
      process.stdout.write(delta)
      broadcast('opencode:output', { text: delta, ts: Date.now() })
    }
    return
  }

  // File written by the agent
  if (type === 'file.edited' && typeof props.file === 'string') {
    broadcast('opencode:file-edited', { file: props.file, ts: Date.now() })
    return
  }
}
