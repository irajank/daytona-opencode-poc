import { createServer, IncomingMessage, ServerResponse } from 'node:http'

export interface SSEEvent {
  event: string
  data: unknown
}

let clients: ServerResponse[] = []
let runHandler: ((prompt: string) => Promise<void>) | null = null
let isRunning = false

type ServerState = 'setup' | 'ready' | 'running'
let currentState: ServerState = 'setup'
let statePayload: Record<string, unknown> = {}
let previewUrl: string | null = null

export function setPreviewUrl(url: string): void {
  previewUrl = url
}

/** Update state — replayed to every new SSE client that connects */
export function setState(state: ServerState, extra: Record<string, unknown> = {}): void {
  currentState = state
  statePayload = { state, ...extra }
  broadcast('server:state', statePayload)
}

/** Register the function that will be called when POST /run is hit */
export function setRunHandler(fn: (prompt: string) => Promise<void>): void {
  runHandler = fn
}

export function broadcast(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  clients = clients.filter((client) => {
    try {
      client.write(payload)
      return true
    } catch {
      return false
    }
  })
}

const CHAT_HTML = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>opencode stream</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg: #0d0f14; --surface: #161b22; --border: #21262d;
    --accent: #58a6ff; --green: #3fb950; --yellow: #d29922;
    --red: #f85149; --purple: #bc8cff; --text: #e6edf3;
    --muted: #8b949e; --code-bg: #1c2128; --radius: 10px;
    --font-mono: 'JetBrains Mono', 'Fira Code', monospace;
  }
  body {
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    font-size: 14px; height: 100dvh; display: flex; flex-direction: column;
    overflow: hidden;
  }
  header {
    display: flex; align-items: center; gap: 10px;
    padding: 14px 20px; border-bottom: 1px solid var(--border);
    background: var(--surface); flex-shrink: 0;
  }
  header h1 { font-size: 15px; font-weight: 600; }
  #status-dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--muted); transition: background 0.3s; flex-shrink: 0;
  }
  #status-dot.connected { background: var(--green); box-shadow: 0 0 6px var(--green); }
  #status-dot.active    { background: var(--accent); box-shadow: 0 0 8px var(--accent); animation: pulse 1.2s infinite; }
  #status-dot.idle      { background: var(--green); box-shadow: 0 0 6px var(--green); }
  @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.4} }
  #status-label { font-size: 12px; color: var(--muted); margin-left: auto; }

  #feed {
    flex: 1; overflow-y: auto; padding: 20px 20px 10px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .msg { display: flex; gap: 12px; animation: fadeIn .18s ease; }
  @keyframes fadeIn { from{opacity:0;transform:translateY(4px)} to{opacity:1;transform:none} }
  .msg.user { flex-direction: row-reverse; }

  .avatar {
    width: 32px; height: 32px; border-radius: 8px;
    display: flex; align-items: center; justify-content: center;
    font-size: 14px; flex-shrink: 0; margin-top: 2px;
    background: var(--surface); border: 1px solid var(--border);
  }
  .bubble {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--radius); padding: 10px 14px;
    max-width: 820px; width: 100%; line-height: 1.55;
  }
  .msg.user .bubble {
    background: #1a2233; border-color: #2d3f5a; max-width: 560px; width: auto;
  }
  .bubble .tag {
    font-size: 10px; font-weight: 700; letter-spacing: .6px;
    text-transform: uppercase; margin-bottom: 5px;
  }
  .bubble.sandbox .tag { color: var(--green); }
  .bubble.clone   .tag { color: var(--purple); }
  .bubble.install .tag { color: var(--accent); }
  .bubble.output  { background: var(--code-bg); font-family: var(--font-mono); font-size: 12.5px; }
  .bubble.output  .tag { color: var(--yellow); }
  .bubble.error   .tag { color: var(--red); }
  .bubble.done    .tag { color: var(--green); }
  .bubble.user-prompt .tag { color: var(--accent); }
  pre { white-space: pre-wrap; word-break: break-word; color: #c9d1d9; }

  /* ── composer ── */
  #composer {
    padding: 14px 20px; border-top: 1px solid var(--border);
    background: var(--surface); display: flex; gap: 10px; flex-shrink: 0;
  }
  #prompt-input {
    flex: 1; background: var(--bg); color: var(--text);
    border: 1px solid var(--border); border-radius: 8px;
    padding: 10px 14px; font-size: 14px; font-family: inherit;
    resize: none; min-height: 44px; max-height: 140px; line-height: 1.5;
    outline: none; transition: border-color .2s;
  }
  #prompt-input:focus { border-color: var(--accent); }
  #prompt-input:disabled { opacity: .4; cursor: not-allowed; }
  #prompt-input::placeholder { color: var(--muted); }
  #send-btn {
    background: var(--accent); color: #000; border: none;
    border-radius: 8px; padding: 0 18px; font-size: 13px;
    font-weight: 600; cursor: pointer; transition: opacity .2s; flex-shrink: 0;
  }
  #send-btn:disabled { opacity: .35; cursor: not-allowed; }
  #send-btn:not(:disabled):hover { opacity: .85; }

  #main {
    flex: 1; display: flex; overflow: hidden;
  }

  /* ── left: chat pane ── */
  #chat-pane {
    display: flex; flex-direction: column;
    width: 420px; min-width: 320px; flex-shrink: 0;
    border-right: 1px solid var(--border);
  }

  /* ── right: preview pane ── */
  #preview-pane {
    flex: 1; display: flex; flex-direction: column;
    background: #fff; position: relative;
  }
  #preview-bar {
    display: flex; align-items: center; gap: 8px;
    padding: 8px 12px; background: var(--surface);
    border-bottom: 1px solid var(--border); flex-shrink: 0;
  }
  #preview-bar span { font-size: 12px; color: var(--muted); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #preview-bar a { font-size: 11px; color: var(--accent); text-decoration: none; flex-shrink: 0; }
  #preview-bar a:hover { text-decoration: underline; }
  #preview-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex-shrink: 0; }
  #preview-dot.live { background: var(--green); box-shadow: 0 0 5px var(--green); }

  #preview-frame {
    flex: 1; border: none; width: 100%; height: 100%;
    background: #fff;
  }
  #preview-placeholder {
    flex: 1; display: flex; align-items: center; justify-content: center;
    flex-direction: column; gap: 10px; color: var(--muted); font-size: 13px;
  }
  #preview-placeholder .spinner {
    width: 22px; height: 22px; border: 2px solid var(--border);
    border-top-color: var(--accent); border-radius: 50%;
    animation: spin .8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  ::-webkit-scrollbar { width: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
</style>
</head>
<body>
<header>
  <div id="status-dot"></div>
  <h1>opencode</h1>
  <span id="status-label">connecting…</span>
</header>

<div id="main">
  <div id="chat-pane">
    <div id="feed" style="flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;"></div>
        <div id="composer">
      <textarea id="prompt-input" rows="1" placeholder="Setting up sandbox…" disabled></textarea>
      <button id="send-btn" disabled>Send</button>
    </div>
  </div>

  <div id="preview-pane">
    <div id="preview-bar">
      <div id="preview-dot"></div>
      <span id="preview-url-label">Starting dev server…</span>
      <a id="preview-open-link" href="#" target="_blank" style="display:none">Open ↗</a>
    </div>
    <div id="preview-placeholder">
      <div class="spinner"></div>
      <span>Waiting for dev server…</span>
    </div>
    <iframe id="preview-frame" style="display:none" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
  </div>
</div>

<script>
const feed        = document.getElementById('feed')
const dot         = document.getElementById('status-dot')
const label       = document.getElementById('status-label')
const input       = document.getElementById('prompt-input')
const btn         = document.getElementById('send-btn')
const previewDot  = document.getElementById('preview-dot')
const previewLabel = document.getElementById('preview-url-label')
const previewLink = document.getElementById('preview-open-link')
const previewFrame = document.getElementById('preview-frame')
const previewPlaceholder = document.getElementById('preview-placeholder')

function showPreview(url) {
  previewDot.className = 'live'
  previewLabel.textContent = url
  previewLink.href = url
  previewLink.style.display = 'inline'
  previewPlaceholder.style.display = 'none'
  previewFrame.src = url
  previewFrame.style.display = 'block'
}

function reloadPreview() {
  if (previewFrame.src && previewFrame.src !== 'about:blank') {
    previewFrame.src = previewFrame.src
  }
}

let outputBubble = null
let outputPre    = null
let ready        = false   // true after opencode:installed

const icons = {
  sandbox: '🏗️', clone: '📦', install: '🔧',
  output: '🤖', error: '❌', done: '✅', connected: '🔌', user: '🧑',
}

function setReady(val) {
  ready = val
  input.disabled = !val
  btn.disabled   = !val
  if (val) input.placeholder = 'Ask opencode to make a change…'
}

function scrollEnd() {
  feed.scrollTop = feed.scrollHeight
}

function addMsg(type, tagText, content, accumulate = false) {
  if (accumulate && outputBubble) {
    outputPre.textContent += content
    scrollEnd()
    return
  }
  outputBubble = null; outputPre = null

  const isUser = type === 'user'
  const msg = document.createElement('div')
  msg.className = \`msg\${isUser ? ' user' : ''}\`

  const avatar = document.createElement('div')
  avatar.className = 'avatar'
  avatar.textContent = icons[type] ?? '💬'

  const bubble = document.createElement('div')
  bubble.className = \`bubble \${type}\`

  if (!isUser) {
    const tag = document.createElement('div')
    tag.className = 'tag'
    tag.textContent = tagText
    bubble.appendChild(tag)
  }

  if (type === 'output') {
    const pre = document.createElement('pre')
    pre.textContent = content
    bubble.appendChild(pre)
    outputBubble = bubble
    outputPre = pre
  } else {
    const p = document.createElement('p')
    p.textContent = content
    bubble.appendChild(p)
  }

  msg.appendChild(avatar)
  msg.appendChild(bubble)
  feed.appendChild(msg)
  scrollEnd()
}

/* ── send prompt ── */
async function sendPrompt() {
  const prompt = input.value.trim()
  if (!prompt || !ready) return

  addMsg('user', '', prompt)
  input.value = ''
  setReady(false)
  dot.className = 'active'
  label.textContent = 'running opencode…'

  try {
    const res = await fetch('/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    })
    if (!res.ok) {
      const err = await res.text()
      addMsg('error', 'error', err)
      setReady(true)
      dot.className = 'idle'
    }
    // result arrives via SSE — opencode:done re-enables the input
  } catch (e) {
    addMsg('error', 'error', String(e))
    setReady(true)
  }
}

btn.addEventListener('click', sendPrompt)
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendPrompt() }
})
input.addEventListener('input', () => {
  input.style.height = 'auto'
  input.style.height = Math.min(input.scrollHeight, 140) + 'px'
})

/* ── SSE ── */
const es = new EventSource('/events')

es.addEventListener('connected', () => {
  dot.className = 'connected'
  label.textContent = 'connected…'
  // server:state arrives right after — it will update the UI
})

es.addEventListener('server:state', (e) => {
  const d = JSON.parse(e.data)
  if (d.state === 'setup') {
    dot.className = 'connected'
    label.textContent = 'setting up sandbox…'
    input.placeholder = 'Setting up sandbox…'
    setReady(false)
  } else if (d.state === 'ready') {
    dot.className = 'idle'
    label.textContent = 'ready'
    setReady(true)
    input.focus()
  } else if (d.state === 'running') {
    dot.className = 'active'
    label.textContent = 'running opencode…'
    input.placeholder = 'opencode is running…'
    setReady(false)
  }
})

es.addEventListener('sandbox:ready', (e) => {
  const d = JSON.parse(e.data)
  dot.className = 'active'
  label.textContent = 'sandbox ready'
  addMsg('sandbox', 'sandbox', \`Sandbox ready: \${d.id}\`)
})

es.addEventListener('clone:done', (e) => {
  const d = JSON.parse(e.data)
  addMsg('clone', 'git clone', \`Astro project cloned → \${d.projectPath}\`)
})

es.addEventListener('opencode:installed', () => {
  dot.className = 'idle'
  label.textContent = 'ready'
  addMsg('install', 'install', 'opencode CLI installed. Type a prompt below to start.')
  setReady(true)
  input.focus()
})

es.addEventListener('opencode:start', (e) => {
  const d = JSON.parse(e.data)
  dot.className = 'active'
  label.textContent = 'running…'
  addMsg('output', 'opencode', \`Running: "\${d.prompt}"\`, false)
})

es.addEventListener('opencode:output', (e) => {
  const d = JSON.parse(e.data)
  addMsg('output', 'opencode output', d.text, true)
})

es.addEventListener('opencode:error', (e) => {
  const d = JSON.parse(e.data)
  outputBubble = null
  dot.className = 'idle'
  label.textContent = 'error'
  addMsg('error', 'error', \`Exit \${d.exitCode}: \${d.error ?? 'unknown'}\`)
  setReady(true)
})

es.addEventListener('preview:ready', (e) => {
  const d = JSON.parse(e.data)
  showPreview(d.url)
  addMsg('install', 'preview', \`Dev server live → \${d.url}\`)
})

es.addEventListener('opencode:done', () => {
  outputBubble = null
  dot.className = 'idle'
  label.textContent = 'ready'
  addMsg('done', 'done', 'Done. You can send another prompt.')
  setReady(true)
  input.focus()
  // Reload iframe to reflect file changes opencode made
  setTimeout(reloadPreview, 1000)
})

es.addEventListener('sandbox:destroyed', () => {
  dot.className = ''
  label.textContent = 'sandbox destroyed'
  setReady(false)
  input.placeholder = 'Sandbox has been destroyed.'
  addMsg('sandbox', 'sandbox', 'Sandbox destroyed.')
})

es.onerror = () => {
  dot.className = ''
  label.textContent = 'disconnected'
}
</script>
</body>
</html>`

export function startServer(port = 3000): void {
  createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`)

    if (url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      })
      res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`)
      res.write(`event: server:state\ndata: ${JSON.stringify(statePayload)}\n\n`)
      if (previewUrl) {
        res.write(`event: preview:ready\ndata: ${JSON.stringify({ url: previewUrl })}\n\n`)
      }
      clients.push(res)

      req.on('close', () => {
        clients = clients.filter((c) => c !== res)
        console.log(`[server] client disconnected (${clients.length} remaining)`)
      })
      return
    }

    if (url.pathname === '/chat') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(CHAT_HTML)
      return
    }

    if (url.pathname === '/run' && req.method === 'POST') {
      if (!runHandler) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Sandbox not ready yet' }))
        return
      }
      if (isRunning) {
        res.writeHead(409, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'opencode is already running' }))
        return
      }

      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        let prompt: string
        try {
          prompt = JSON.parse(body).prompt?.trim()
          if (!prompt) throw new Error('empty prompt')
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Body must be { "prompt": "..." }' }))
          return
        }

        res.writeHead(202, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'accepted', prompt }))

        isRunning = true
        runHandler!(prompt).finally(() => { isRunning = false })
      })
      return
    }

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', clients: clients.length }))
      return
    }

    res.writeHead(404)
    res.end('Not found')
  }).listen(port, () => {
    console.log(`[server] Chat UI     → http://localhost:${port}/chat`)
    console.log(`[server] SSE stream  → http://localhost:${port}/events`)
    console.log(`[server] Health      → http://localhost:${port}/health`)
  })
}
