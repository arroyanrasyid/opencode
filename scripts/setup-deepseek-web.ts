import path from "node:path"
import { unlink } from "node:fs/promises"

const root = process.cwd()

const files: Record<string, string> = {
  // 1. Chrome Multi-Profile Scanner & LevelDB userToken Extractor
  "packages/core/src/provider/deepseek-web/chrome.ts": `import path from "node:path"
import os from "node:os"
import { mkdir, readdir, rm } from "node:fs/promises"

export interface ChromeDeepSeekProfile {
  profileDir: string
  profileName: string
  email: string
  userToken: string
  updatedAt: number
}

interface LocalStateProfileInfo {
  name?: string
  user_name?: string
  gaia_name?: string
}

interface LocalStateFile {
  profile?: {
    info_cache?: Record<string, LocalStateProfileInfo>
  }
}

function getChromeUserDataDir(): string {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
    return path.join(localAppData, "Google", "Chrome", "User Data")
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome")
  }
  return path.join(os.homedir(), ".config", "google-chrome")
}

function extractTokenFromBuffer(bytes: Uint8Array): string | null {
  const text = new TextDecoder("latin1").decode(bytes)
  if (!text.includes("chat.deepseek.com") || !text.includes("userToken")) return null

  const jsonMatch = text.match(/\\{"value"\\s*:\\s*"([A-Za-z0-9._-]{40,})"/)
  if (jsonMatch?.[1]) return jsonMatch[1]

  const jwtMatch = text.match(/userToken[^A-Za-z0-9._-]{1,24}(eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+)/)
  if (jwtMatch?.[1]) return jwtMatch[1]

  return null
}

async function readProfileToken(levelDbDir: string): Promise<string | null> {
  const tempDir = path.join(os.tmpdir(), "opencode", \`ds-scan-\${crypto.randomUUID()}\`)
  await mkdir(tempDir, { recursive: true })

  const entries = await readdir(levelDbDir).catch(() => [] as string[])
  const targets = entries.filter((name) => name.endsWith(".ldb") || name.endsWith(".log"))

  let found: string | null = null
  for (const fileName of targets) {
    const src = path.join(levelDbDir, fileName)
    const dst = path.join(tempDir, fileName)
    const data = await Bun.file(src).bytes().catch(() => null)
    if (!data) continue
    await Bun.write(dst, data)
    const token = extractTokenFromBuffer(data)
    if (token) {
      found = token
      break
    }
  }

  await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  return found
}

export async function scanChromeDeepSeekProfiles(): Promise<ChromeDeepSeekProfile[]> {
  const userDataDir = getChromeUserDataDir()
  const localStateFile = Bun.file(path.join(userDataDir, "Local State"))
  if (!(await localStateFile.exists())) return []

  const localState = (await localStateFile.json().catch(() => ({}))) as LocalStateFile
  const infoCache = localState.profile?.info_cache ?? {}

  const dirEntries = await readdir(userDataDir, { withFileTypes: true }).catch(() => [])
  const candidateDirs = dirEntries
    .filter((d) => d.isDirectory() && (d.name === "Default" || d.name.startsWith("Profile ")))
    .map((d) => d.name)

  const results: ChromeDeepSeekProfile[] = []
  for (const profileDir of candidateDirs) {
    const levelDbDir = path.join(userDataDir, profileDir, "Local Storage", "leveldb")
    const token = await readProfileToken(levelDbDir)
    if (!token) continue

    const meta = infoCache[profileDir]
    results.push({
      profileDir,
      profileName: meta?.name ?? meta?.gaia_name ?? profileDir,
      email: meta?.user_name ?? "",
      userToken: token,
      updatedAt: Date.now(),
    })
  }

  return results
}
`,

  // 2. Native Bun WASM Proof-of-Work Solver (DeepSeekHash)
  "packages/core/src/provider/deepseek-web/pow.ts": `import path from "node:path"
import os from "node:os"
import { mkdir } from "node:fs/promises"

export interface PowChallenge {
  algorithm: string
  challenge: string
  salt: string
  difficulty: number
  expire_at: number
  signature: string
  target_path: string
}

interface DeepSeekWasmExports {
  memory: WebAssembly.Memory
  __wbindgen_add_to_stack_pointer: (delta: number) => number
  __wbindgen_export_0: (size: number, align: number) => number
  wasm_solve: (
    retptr: number,
    challengePtr: number,
    challengeLen: number,
    prefixPtr: number,
    prefixLen: number,
    difficulty: number,
  ) => void
}

const WASM_CACHE_PATH = path.join(
  os.homedir(),
  ".local",
  "share",
  "opencode",
  "cache",
  "deepseek-web",
  "sha3_wasm_bg.wasm",
)

const WASM_SOURCE_URL =
  "https://raw.githubusercontent.com/DhruvProgrammer/deepseekWEB-2-API/main/deepseek_web2api/sha3_wasm_bg.wasm"

let cachedInstance: WebAssembly.Instance | null = null

async function loadWasmInstance(): Promise<WebAssembly.Instance> {
  if (cachedInstance) return cachedInstance

  const localFile = Bun.file(WASM_CACHE_PATH)
  let bytes: Uint8Array
  if (await localFile.exists()) {
    bytes = await localFile.bytes()
  } else {
    const response = await fetch(WASM_SOURCE_URL)
    if (!response.ok) {
      throw new Error(\`Failed to download DeepSeek PoW WASM: HTTP \${response.status}\`)
    }
    bytes = new Uint8Array(await response.arrayBuffer())
    await mkdir(path.dirname(WASM_CACHE_PATH), { recursive: true })
    await Bun.write(WASM_CACHE_PATH, bytes)
  }

  const instantiated = await WebAssembly.instantiate(bytes, {})
  cachedInstance = instantiated.instance
  return cachedInstance
}

function writeUtf8(exports: DeepSeekWasmExports, text: string): { ptr: number; len: number } {
  const encoded = new TextEncoder().encode(text)
  const ptr = exports.__wbindgen_export_0(encoded.length, 1)
  new Uint8Array(exports.memory.buffer, ptr, encoded.length).set(encoded)
  return { ptr, len: encoded.length }
}

export async function solveDeepSeekPow(challenge: PowChallenge): Promise<string> {
  if (challenge.algorithm !== "DeepSeekHashV1") {
    throw new Error(\`Unsupported DeepSeek PoW algorithm: \${challenge.algorithm}\`)
  }

  const instance = await loadWasmInstance()
  const exports = instance.exports as unknown as DeepSeekWasmExports

  const prefix = \`\${challenge.salt}_\${challenge.expire_at}_\`
  const retptr = exports.__wbindgen_add_to_stack_pointer(-16)

  const chBuf = writeUtf8(exports, challenge.challenge)
  const pxBuf = writeUtf8(exports, prefix)

  exports.wasm_solve(retptr, chBuf.ptr, chBuf.len, pxBuf.ptr, pxBuf.len, challenge.difficulty)

  const view = new DataView(exports.memory.buffer)
  const status = view.getInt32(retptr, true)
  const answer = view.getFloat64(retptr + 8, true)
  exports.__wbindgen_add_to_stack_pointer(16)

  if (status === 0) {
    throw new Error("DeepSeek WASM PoW solver returned failure status")
  }

  const payload = JSON.stringify({
    algorithm: challenge.algorithm,
    challenge: challenge.challenge,
    salt: challenge.salt,
    answer: Math.floor(answer),
    signature: challenge.signature,
    target_path: challenge.target_path,
  })

  return Buffer.from(payload, "utf8").toString("base64")
}
`,

  // 3. DeepSeek Web Client, Tool-Calling Adapter & Auto-Delete Session Manager
  "packages/core/src/provider/deepseek-web/client.ts": `import { solveDeepSeekPow, type PowChallenge } from "./pow"
import { scanChromeDeepSeekProfiles, type ChromeDeepSeekProfile } from "./chrome"

export interface DeepSeekWebSettings {
  selectedProfileDir?: string
  manualToken?: string
  cookies?: string
  autoDeleteSession: boolean
  minimizeToTray: boolean
  searchEnabled: boolean
  enabledModels: {
    "deepseek-chat": boolean
    "deepseek-reasoner": boolean
  }
}

export interface DeepSeekWebState {
  connected: boolean
  source: "oauth-tray" | "chrome" | "manual" | "none"
  activeProfile?: ChromeDeepSeekProfile
  profiles: ChromeDeepSeekProfile[]
  settings: DeepSeekWebSettings
  lastSyncedAt?: number
}

export interface DeepSeekToolDefinition {
  name: string
  description?: string
  parameters?: unknown
}

export interface ParsedToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

const DEEPSEEK_BASE_URL = "https://chat.deepseek.com"

const DEFAULT_HEADERS = {
  "Content-Type": "application/json",
  Accept: "*/*",
  "x-client-platform": "web",
  "x-client-version": "1.0.0-always",
  "x-client-locale": "en_US",
  "x-app-version": "20241129.1",
  Origin: DEEPSEEK_BASE_URL,
  Referer: \`\${DEEPSEEK_BASE_URL}/\`,
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
}

export const DEEPSEEK_WEB_MODELS = [
  {
    id: "deepseek-chat",
    name: "DeepSeek Web - deepseek-chat",
    thinking: false,
  },
  {
    id: "deepseek-reasoner",
    name: "DeepSeek Web - deepseek-reasoner",
    thinking: true,
  },
] as const

const state: DeepSeekWebState = {
  connected: false,
  source: "none",
  profiles: [],
  settings: {
    autoDeleteSession: true,
    minimizeToTray: true,
    searchEnabled: false,
    enabledModels: {
      "deepseek-chat": true,
      "deepseek-reasoner": true,
    },
  },
}

export function getDeepSeekWebState(): DeepSeekWebState {
  return state
}

export async function refreshChromeProfiles(): Promise<DeepSeekWebState> {
  const profiles = await scanChromeDeepSeekProfiles()
  state.profiles = profiles
  state.lastSyncedAt = Date.now()

  if (state.settings.manualToken) {
    state.connected = true
    state.source = state.settings.cookies ? "oauth-tray" : "manual"
    return state
  }

  if (profiles.length === 0) {
    state.connected = false
    state.source = "none"
    state.activeProfile = undefined
    return state
  }

  const matched =
    profiles.find((p) => p.profileDir === state.settings.selectedProfileDir) ?? profiles[0]
  state.activeProfile = matched
  state.settings.selectedProfileDir = matched.profileDir
  state.connected = true
  state.source = "chrome"
  return state
}

export function applyOAuthSession(input: {
  userToken: string
  cookies?: string
  email?: string
}): DeepSeekWebState {
  state.settings.manualToken = input.userToken
  if (input.cookies) state.settings.cookies = input.cookies
  state.activeProfile = {
    profileDir: "oauth-session",
    profileName: "Google OAuth",
    email: input.email ?? "",
    userToken: input.userToken,
    updatedAt: Date.now(),
  }
  state.connected = true
  state.source = "oauth-tray"
  state.lastSyncedAt = Date.now()
  return state
}

export function selectChromeProfile(profileDir: string): DeepSeekWebState {
  state.settings.selectedProfileDir = profileDir
  const found = state.profiles.find((p) => p.profileDir === profileDir)
  if (found) {
    state.activeProfile = found
    state.connected = true
    state.source = "chrome"
  }
  return state
}

export function updateDeepSeekWebSettings(
  patch: Partial<DeepSeekWebSettings>,
): DeepSeekWebState {
  Object.assign(state.settings, patch)
  if (patch.manualToken !== undefined) {
    state.connected = Boolean(patch.manualToken || state.activeProfile)
    state.source = patch.manualToken ? "manual" : state.activeProfile ? "chrome" : "none"
  }
  return state
}

export function disconnectDeepSeekWeb(): DeepSeekWebState {
  state.settings.manualToken = undefined
  state.settings.cookies = undefined
  state.activeProfile = undefined
  state.connected = false
  state.source = "none"
  return state
}

export function buildToolSystemPrompt(tools: DeepSeekToolDefinition[]): string {
  if (tools.length === 0) return ""
  const specs = tools
    .map((t) => \`- \${t.name}: \${t.description ?? ""}\\n  schema: \${JSON.stringify(t.parameters ?? {})}\`)
    .join("\\n")
  return [
    "You have access to the following tools. To invoke a tool, emit one or more XML blocks:",
    "<tool_call>{\\"name\\":\\"<tool_name>\\",\\"arguments\\":{...}}</tool_call>",
    "Wait for tool results before giving the final answer.",
    "Available tools:",
    specs,
  ].join("\\n")
}

export function parseToolCalls(text: string): { cleanText: string; toolCalls: ParsedToolCall[] } {
  const toolCalls: ParsedToolCall[] = []
  const regex = /<tool_call>([\\s\\S]*?)<\\/tool_call>/g
  let match: RegExpExecArray | null = null

  while ((match = regex.exec(text)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as { name?: string; arguments?: Record<string, unknown> }
      if (parsed.name) {
        toolCalls.push({
          id: \`call_\${crypto.randomUUID()}\`,
          name: parsed.name,
          arguments: parsed.arguments ?? {},
        })
      }
    } catch {
      // Ignore malformed tool block
    }
  }

  const cleanText = text.replace(regex, "").trim()
  return { cleanText, toolCalls }
}

async function resolveActiveAuth(): Promise<{ token: string; cookies?: string }> {
  if (state.settings.manualToken) {
    return { token: state.settings.manualToken, cookies: state.settings.cookies }
  }
  if (!state.activeProfile) {
    await refreshChromeProfiles()
  }
  if (!state.activeProfile?.userToken) {
    throw new Error("DeepSeek Web belum terhubung. Klik Hubungkan atau login di Google Chrome.")
  }
  return { token: state.activeProfile.userToken, cookies: state.settings.cookies }
}

function authHeaders(auth: { token: string; cookies?: string }): Record<string, string> {
  return {
    ...DEFAULT_HEADERS,
    Authorization: \`Bearer \${auth.token}\`,
    ...(auth.cookies ? { Cookie: auth.cookies } : {}),
  }
}

export async function createDeepSeekSession(auth: { token: string; cookies?: string }): Promise<string> {
  const res = await fetch(\`\${DEEPSEEK_BASE_URL}/api/v0/chat/create_session\`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ character_id: null }),
  })
  const json = (await res.json()) as { data?: { biz_data?: { id?: string } } }
  const sessionId = json.data?.biz_data?.id
  if (!sessionId) throw new Error(\`Gagal membuat sesi DeepSeek Web (HTTP \${res.status})\`)
  return sessionId
}

export async function deleteDeepSeekSession(
  auth: { token: string; cookies?: string },
  chatSessionId: string,
): Promise<void> {
  await fetch(\`\${DEEPSEEK_BASE_URL}/api/v0/chat/delete_session\`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ chat_session_id: chatSessionId }),
  }).catch(() => undefined)
}

export async function createDeepSeekPowHeader(auth: {
  token: string
  cookies?: string
}): Promise<string> {
  const res = await fetch(\`\${DEEPSEEK_BASE_URL}/api/v0/chat/create_pow_challenge\`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ target_path: "/api/v0/chat/completion" }),
  })
  const json = (await res.json()) as { data?: { biz_data?: { challenge?: PowChallenge } } }
  const challenge = json.data?.biz_data?.challenge
  if (!challenge) throw new Error(\`Gagal mengambil PoW challenge (HTTP \${res.status})\`)
  return solveDeepSeekPow(challenge)
}

export async function streamDeepSeekCompletion(params: {
  model: "deepseek-chat" | "deepseek-reasoner"
  prompt: string
  onThinking?: (delta: string) => void
  onText?: (delta: string) => void
}): Promise<{ text: string; thinking: string }> {
  const auth = await resolveActiveAuth()
  const chatSessionId = await createDeepSeekSession(auth)

  let fullText = ""
  let fullThinking = ""
  let currentPath = "response/content"

  try {
    const powHeader = await createDeepSeekPowHeader(auth)
    const response = await fetch(\`\${DEEPSEEK_BASE_URL}/api/v0/chat/completion\`, {
      method: "POST",
      headers: {
        ...authHeaders(auth),
        "x-ds-pow-response": powHeader,
      },
      body: JSON.stringify({
        chat_session_id: chatSessionId,
        parent_message_id: null,
        prompt: params.prompt,
        ref_file_ids: [],
        thinking_enabled: params.model === "deepseek-reasoner",
        search_enabled: state.settings.searchEnabled,
      }),
    })

    if (!response.ok || !response.body) {
      throw new Error(\`DeepSeek Web completion gagal: HTTP \${response.status}\`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\\n")
      buffer = lines.pop() ?? ""

      for (const line of lines) {
        if (!line.startsWith("data:")) continue
        const raw = line.slice(5).trim()
        if (!raw || raw === "[DONE]") continue

        const evt = JSON.parse(raw) as { p?: string; v?: unknown }
        if (evt.p) currentPath = evt.p

        if (typeof evt.v === "string") {
          if (currentPath.includes("thinking")) {
            fullThinking += evt.v
            params.onThinking?.(evt.v)
          } else {
            fullText += evt.v
            params.onText?.(evt.v)
          }
        }
      }
    }

    return { text: fullText, thinking: fullThinking }
  } finally {
    if (state.settings.autoDeleteSession) {
      await deleteDeepSeekSession(auth, chatSessionId)
    }
  }
}
`,

  // 4. Desktop Main Process: Google OAuth Pop-up & Auto-Minimize to System Tray
  "packages/desktop/src/main/deepseek-web.ts": `import { BrowserWindow, Menu, Tray, app, nativeImage, session } from "electron"

const DEEPSEEK_PARTITION = "persist:deepseek-web"
const DEEPSEEK_URL = "https://chat.deepseek.com"
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"

let loginWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isConnected = false

export function ensureDeepSeekTray(onOpenMainWindow: () => void): Tray {
  if (tray) return tray

  const icon = nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip("OpenCode — DeepSeek Web Background Service")
  updateTrayMenu(onOpenMainWindow)

  tray.on("double-click", () => {
    onOpenMainWindow()
  })

  return tray
}

function updateTrayMenu(onOpenMainWindow: () => void): void {
  if (!tray) return
  const menu = Menu.buildFromTemplate([
    {
      label: isConnected
        ? "● DeepSeek Web: Connected (Background Active)"
        : "○ DeepSeek Web: Standby",
      enabled: false,
    },
    { type: "separator" },
    {
      label: "Buka OpenCode",
      click: () => onOpenMainWindow(),
    },
    {
      label: "Buka Login / Sesi DeepSeek",
      click: () => openDeepSeekOAuthPopup({ serverBaseUrl: "http://127.0.0.1:4096", onOpenMainWindow }),
    },
    { type: "separator" },
    {
      label: "Keluar OpenCode",
      click: () => app.quit(),
    },
  ])
  tray.setContextMenu(menu)
}

export function openDeepSeekOAuthPopup(options: {
  serverBaseUrl: string
  minimizeToTray?: boolean
  onOpenMainWindow: () => void
}): void {
  ensureDeepSeekTray(options.onOpenMainWindow)

  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show()
    loginWindow.focus()
    return
  }

  const ses = session.fromPartition(DEEPSEEK_PARTITION)
  ses.setUserAgent(CHROME_UA)

  loginWindow = new BrowserWindow({
    width: 480,
    height: 680,
    title: "Hubungkan DeepSeek Web (Google Login)",
    autoHideMenuBar: true,
    webPreferences: {
      partition: DEEPSEEK_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const checkSessionCaptured = async () => {
    if (!loginWindow || loginWindow.isDestroyed()) return
    const rawToken = (await loginWindow.webContents
      .executeJavaScript(\`localStorage.getItem("userToken")\`)
      .catch(() => null)) as string | null

    if (!rawToken) return

    let userToken = rawToken
    if (rawToken.startsWith("{")) {
      const parsed = JSON.parse(rawToken) as { value?: string }
      if (parsed.value) userToken = parsed.value
    }

    if (!userToken || userToken.length < 20) return

    const cookies = await ses.cookies.get({ url: DEEPSEEK_URL })
    const cookieHeader = cookies.map((c) => \`\${c.name}=\${c.value}\`).join("; ")

    await fetch(\`\${options.serverBaseUrl}/api/deepseek-web/oauth-callback\`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userToken, cookies: cookieHeader }),
    }).catch(() => undefined)

    isConnected = true
    updateTrayMenu(options.onOpenMainWindow)

    if (options.minimizeToTray !== false && loginWindow && !loginWindow.isDestroyed()) {
      loginWindow.hide()
    }
  }

  loginWindow.webContents.on("did-finish-load", () => {
    void checkSessionCaptured()
  })
  loginWindow.webContents.on("did-navigate-in-page", () => {
    void checkSessionCaptured()
  })

  loginWindow.on("close", (event) => {
    if (isConnected && options.minimizeToTray !== false && loginWindow && !loginWindow.isDestroyed()) {
      event.preventDefault()
      loginWindow.hide()
    }
  })

  void loginWindow.loadURL(DEEPSEEK_URL, { userAgent: CHROME_UA })
}
`,
}

for (const [relPath, content] of Object.entries(files)) {
  const fullPath = path.join(root, relPath)
  await Bun.write(fullPath, content)
  console.log(`[created] ${relPath}`)
}

const previewPath = path.join(root, "deepseek-web-preview.html")
if (await Bun.file(previewPath).exists()) {
  await unlink(previewPath)
  console.log("[removed] deepseek-web-preview.html")
}

console.log("\nSelesai membuat modul inti DeepSeek Web.")