import path from "node:path"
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

  const jsonMatch = text.match(/\{"value"\s*:\s*"([A-Za-z0-9._-]{40,})"/)
  if (jsonMatch?.[1]) return jsonMatch[1]

  const jwtMatch = text.match(/userToken[^A-Za-z0-9._-]{1,24}(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)
  if (jwtMatch?.[1]) return jwtMatch[1]

  return null
}

async function readProfileToken(levelDbDir: string): Promise<string | null> {
  const tempDir = path.join(os.tmpdir(), "opencode", `ds-scan-${crypto.randomUUID()}`)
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
