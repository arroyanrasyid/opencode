import { BrowserWindow, Menu, Tray, app, nativeImage, session } from "electron"

const DEEPSEEK_PARTITION = "persist:deepseek-web"

const DEEPSEEK_URL = "https://chat.deepseek.com"

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"

let loginWindow: BrowserWindow | null = null

let tray: Tray | null = null

let isConnected = false

let authorization: string | undefined

// The tray menu reopens the sign-in window on the same server the renderer connected to.
let serverBaseUrl = "http://127.0.0.1:4096"

let openMainWindow: () => void = () => undefined

export function ensureDeepSeekTray(onOpenMainWindow: () => void): Tray {
  openMainWindow = onOpenMainWindow

  if (tray) return tray

  const icon = nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip("OpenCode — DeepSeek Web Background Service")
  updateTrayMenu()

  tray.on("double-click", () => {
    openMainWindow()
  })

  return tray
}

function updateTrayMenu(): void {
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
      click: () => openMainWindow(),
    },
    {
      label: "Buka Login / Sesi DeepSeek",
      click: () => openDeepSeekOAuthPopup({ serverBaseUrl, onOpenMainWindow: openMainWindow }),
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
  authorization?: string
  minimizeToTray?: boolean
  onOpenMainWindow: () => void
}): void {
  serverBaseUrl = options.serverBaseUrl
  openMainWindow = options.onOpenMainWindow

  if (options.authorization) authorization = options.authorization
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

    // SAFETY: localStorage.getItem returns a string or null, and executeJavaScript resolves to that JSON value.
    const rawToken = (await loginWindow.webContents
      .executeJavaScript(`localStorage.getItem("userToken")`)
      .catch(() => null)) as string | null

    if (!rawToken) return

    let userToken = rawToken

    if (rawToken.startsWith("{")) {
      // SAFETY: the stored value starts with "{", so JSON.parse produces an object here.
      const parsed = JSON.parse(rawToken) as { value?: string }

      if (parsed.value) userToken = parsed.value
    }

    if (!userToken || userToken.length < 20) return

    const cookies = await ses.cookies.get({ url: DEEPSEEK_URL })
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ")

    const headers = { "Content-Type": "application/json" }

    if (authorization) Object.assign(headers, { Authorization: authorization })

    await fetch(`${serverBaseUrl}/api/experimental/deepseek-web/oauth-callback`, {
      method: "POST",
      headers,
      body: JSON.stringify({ userToken, cookies: cookieHeader }),
    }).catch(() => undefined)

    isConnected = true
    updateTrayMenu()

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
