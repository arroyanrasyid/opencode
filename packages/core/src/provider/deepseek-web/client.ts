import { solveDeepSeekPow, type PowChallenge } from "./pow"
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
  Referer: `${DEEPSEEK_BASE_URL}/`,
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
    .map((t) => `- ${t.name}: ${t.description ?? ""}\n  schema: ${JSON.stringify(t.parameters ?? {})}`)
    .join("\n")
  return [
    "You have access to the following tools. To invoke a tool, emit one or more XML blocks:",
    "<tool_call>{\"name\":\"<tool_name>\",\"arguments\":{...}}</tool_call>",
    "Wait for tool results before giving the final answer.",
    "Available tools:",
    specs,
  ].join("\n")
}

export function parseToolCalls(text: string): { cleanText: string; toolCalls: ParsedToolCall[] } {
  const toolCalls: ParsedToolCall[] = []
  const regex = /<tool_call>([\s\S]*?)<\/tool_call>/g
  let match: RegExpExecArray | null = null

  while ((match = regex.exec(text)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as { name?: string; arguments?: Record<string, unknown> }
      if (parsed.name) {
        toolCalls.push({
          id: `call_${crypto.randomUUID()}`,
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
    Authorization: `Bearer ${auth.token}`,
    ...(auth.cookies ? { Cookie: auth.cookies } : {}),
  }
}

export async function createDeepSeekSession(auth: { token: string; cookies?: string }): Promise<string> {
  const res = await fetch(`${DEEPSEEK_BASE_URL}/api/v0/chat/create_session`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ character_id: null }),
  })
  const json = (await res.json()) as { data?: { biz_data?: { id?: string } } }
  const sessionId = json.data?.biz_data?.id
  if (!sessionId) throw new Error(`Gagal membuat sesi DeepSeek Web (HTTP ${res.status})`)
  return sessionId
}

export async function deleteDeepSeekSession(
  auth: { token: string; cookies?: string },
  chatSessionId: string,
): Promise<void> {
  await fetch(`${DEEPSEEK_BASE_URL}/api/v0/chat/delete_session`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ chat_session_id: chatSessionId }),
  }).catch(() => undefined)
}

export async function createDeepSeekPowHeader(auth: {
  token: string
  cookies?: string
}): Promise<string> {
  const res = await fetch(`${DEEPSEEK_BASE_URL}/api/v0/chat/create_pow_challenge`, {
    method: "POST",
    headers: authHeaders(auth),
    body: JSON.stringify({ target_path: "/api/v0/chat/completion" }),
  })
  const json = (await res.json()) as { data?: { biz_data?: { challenge?: PowChallenge } } }
  const challenge = json.data?.biz_data?.challenge
  if (!challenge) throw new Error(`Gagal mengambil PoW challenge (HTTP ${res.status})`)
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
    const response = await fetch(`${DEEPSEEK_BASE_URL}/api/v0/chat/completion`, {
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
      throw new Error(`DeepSeek Web completion gagal: HTTP ${response.status}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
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
