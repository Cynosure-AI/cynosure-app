import { randomBytes } from 'node:crypto'
import { app, BrowserWindow, shell, protocol, net, ipcMain, Tray, Menu, nativeImage, globalShortcut, screen, dialog, session } from 'electron'
import { spawn, execSync, type ChildProcess } from 'child_process'
import { createServer } from 'net'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import ElectronStore from 'electron-store'
import appIcon from '../../build/icon.png?asset'
import trayProgressIcon from '../../build/tray_progress.png?asset'
import { checkForUpdates, initializeUpdater } from './updater'
import { isAutostartEnabled, setAutostartEnabled } from './autostart'

// ── Configuration ──────────────────────────────────────────────────────────────

const PREFERRED_PORT = 3099
const CYNOSURE_DATA_DIR_NAME = 'cynosure'
const DEFAULT_GLOBAL_HOTKEY = 'Control+Space'
const GLOBAL_HOTKEY_PREF = 'cy-global-hotkey'
const SHORTCUT_WINDOW_WIDTH = 440
const SHORTCUT_WINDOW_HEIGHT = 680

let serverPort = PREFERRED_PORT
let serverProcess: ChildProcess | null = null
let tray: Tray | null = null
let mainWindow: BrowserWindow | null = null
let uiPrefsStore: ElectronStore<Record<string, string>> | null = null
let registeredHotkey: string | null = null
let hotkeyRegistrationError: string | null = null
let hotkeyEnabled = true
let isQuitting = false
let activeTasks = 0
let trayWs: WebSocket | null = null

// ── Login ─────────────────────────────────────────────────────────────────────
// The server may ask browsers for a password. This app starts the server, so a
// secret shared at launch signs it in instead.
const DESKTOP_TOKEN_HEADER = 'x-cynosure-desktop-token'
const DESKTOP_HEADERS = { [DESKTOP_TOKEN_HEADER]: randomBytes(32).toString('hex') }

// ── Tray icon helpers ─────────────────────────────────────────────────────────

const trayNormalIcon = nativeImage.createFromPath(appIcon).resize({ width: 16, height: 16 })
const trayBusyIcon = nativeImage.createFromPath(trayProgressIcon).resize({ width: 16, height: 16 })

function updateTrayIcon(): void {
    if (!tray || isQuitting || tray.isDestroyed()) return
    tray.setImage(activeTasks > 0 ? trayBusyIcon : trayNormalIcon)
}

function connectTrayMonitor(): void {
    if (trayWs) return

    const wsUrl = `ws://127.0.0.1:${serverPort}/ws`
    // Node accepts headers here; the DOM types do not know about it.
    const ws = new WebSocket(wsUrl, { headers: DESKTOP_HEADERS } as unknown as string[])
    trayWs = ws

    ws.addEventListener('message', (ev: MessageEvent) => {
        try {
            const msg = JSON.parse(ev.data as string) as { event: string; data: { event?: string } }
            if (msg.event !== 'agent:execution-update') return
            const sub = msg.data?.event
            if (sub === 'task:started') {
                activeTasks++
                updateTrayIcon()
            } else if (sub === 'task:completed' || sub === 'task:error') {
                activeTasks = Math.max(0, activeTasks - 1)
                updateTrayIcon()
            }
        } catch {
            // ignore malformed messages
        }
    })

    ws.addEventListener('close', () => {
        trayWs = null
        activeTasks = 0
        updateTrayIcon()
        // Reconnect after a short delay unless quitting
        if (!isQuitting) setTimeout(connectTrayMonitor, 3000)
    })

    ws.addEventListener('error', () => {
        ws.close()
    })
}

// ── Find a free port ───────────────────────────────────────────────────────────

function findFreePort(preferred: number): Promise<number> {
    return new Promise((resolve) => {
        const srv = createServer()
        srv.listen(preferred, '127.0.0.1', () => {
            const addr = srv.address()
            srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : preferred))
        })
        srv.on('error', () => {
            srv.listen(0, '127.0.0.1', () => {
                const addr = srv.address()
                srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : preferred))
            })
        })
    })
}

// Register app:// as a privileged scheme (must happen before app.whenReady)
protocol.registerSchemesAsPrivileged([
    {
        scheme: 'app',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true
        }
    }
])

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
    app.quit()
} else {
    app.on('second-instance', () => {
        const win = mainWindow ?? BrowserWindow.getAllWindows()[0]
        if (!win || win.isDestroyed()) return

        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
    })
}

// ── Path resolution ────────────────────────────────────────────────────────────

function resolveServerEntry(): string {
    if (is.dev) return join(__dirname, '../../../server/src/index.ts')
    return join(process.resourcesPath, 'server/dist/index.js')
}

function resolveServerDir(): string {
    if (is.dev) return join(__dirname, '../../../server')
    return join(process.resourcesPath, 'server')
}

function resolveWebDist(): string {
    if (is.dev) return join(__dirname, '../../../web/dist')
    return join(process.resourcesPath, 'web/dist')
}

function getDataDir(): string {
    if (process.env.CYNOSURE_DATA_DIR) {
        return process.env.CYNOSURE_DATA_DIR
    }

    const home = homedir()

    switch (process.platform) {
        case 'darwin':
            return join(home, 'Library', 'Application Support', CYNOSURE_DATA_DIR_NAME)
        case 'win32':
            return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), CYNOSURE_DATA_DIR_NAME)
        default:
            return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), CYNOSURE_DATA_DIR_NAME)
    }
}

function getAppDataDir(): string {
    return join(getDataDir(), 'data')
}

// ── Node binary resolution ─────────────────────────────────────────────────────
// Native modules in the bundled server are N-API prebuilds, which load in
// Electron's runtime as-is. This makes the app fully self-contained — no
// system Node is required on the end-user's machine.
// We use Electron's own binary with ELECTRON_RUN_AS_NODE=1.

function resolveNodeBinary(): { bin: string; useElectronAsNode: boolean } {
    if (is.dev) {
        // In dev, run the TypeScript source with the system Node (tsx loader)
        return { bin: 'node', useElectronAsNode: false }
    }

    // Production: use Electron's own binary as a Node runtime.
    console.log('[electron] Using Electron binary with ELECTRON_RUN_AS_NODE')
    return { bin: process.execPath, useElectronAsNode: true }
}

// ── Resolve full PATH from login shell ─────────────────────────────────────────

function getShellPath(): string {
    if (process.platform === 'win32') {
        return process.env.PATH || ''
    }
    try {
        const sh = process.env.SHELL || '/bin/bash'
        const result = execSync(`"${sh}" -ilc 'echo -n "$PATH"'`, {
            encoding: 'utf-8',
            timeout: 5000,
            env: { ...process.env }
        })
        return result.trim()
    } catch {
        return process.env.PATH || ''
    }
}

let resolvedPath: string | null = null

function getFullPath(): string {
    if (resolvedPath === null) {
        resolvedPath = getShellPath()
    }
    return resolvedPath
}

// ── Server lifecycle ───────────────────────────────────────────────────────────

function startServer(): Promise<void> {
    return new Promise((resolve, reject) => {
        const entry = resolveServerEntry()
        const { bin: nodeBin, useElectronAsNode } = resolveNodeBinary()
        console.log('[electron] Starting server:', nodeBin, entry, 'on port', serverPort)

        // In dev, tsx is used for live TS import resolution.
        // In production, the server is compiled with proper .js extensions — no tsx needed.
        const args = is.dev
            ? ['--import', 'tsx', entry, '--port', String(serverPort)]
            : [entry, '--port', String(serverPort)]

        const env: Record<string, string | undefined> = {
            ...process.env,
            PATH: getFullPath(),
            CYNOSURE_DATA_DIR: getDataDir(),
            NODE_ENV: is.dev ? 'development' : 'production',
            CYNOSURE_DESKTOP_TOKEN: DESKTOP_HEADERS[DESKTOP_TOKEN_HEADER]
        }

        if (useElectronAsNode) {
            env.ELECTRON_RUN_AS_NODE = '1'
        }

        serverProcess = spawn(nodeBin, args, {
            cwd: resolveServerDir(),
            env,
            stdio: ['ignore', 'pipe', 'pipe']
        })

        let resolved = false

        serverProcess.stdout?.on('data', (chunk: Buffer) => {
            console.log('[server]', chunk.toString().trim())
        })

        serverProcess.stderr?.on('data', (chunk: Buffer) => {
            console.error('[server:err]', chunk.toString().trim())
        })

        serverProcess.on('error', (err) => {
            console.error('[electron] Failed to spawn server:', err)
            if (!resolved) { resolved = true; reject(err) }
        })

        serverProcess.on('exit', (code) => {
            console.log(`[server] exited with code ${code}`)
            serverProcess = null
            if (!resolved) {
                resolved = true
                reject(new Error(`Server exited with code ${code} before becoming ready`))
            }
        })

        // Poll /api/health until server responds
        const pollInterval = setInterval(async () => {
            try {
                const res = await net.fetch(`http://127.0.0.1:${serverPort}/api/health`)
                if (res.ok && !resolved) {
                    resolved = true
                    clearInterval(pollInterval)
                    console.log('[electron] Server is ready')
                    resolve()
                } else if (res.status === 503 && !resolved) {
                    // The server is up but could not start normally; the web UI shows why.
                    const body = await res.json().catch(() => null) as { startupError?: { message?: string } } | null
                    if (!body?.startupError || resolved) return
                    resolved = true
                    clearInterval(pollInterval)
                    reject(new Error(body.startupError.message || 'Server reported a startup error'))
                }
            } catch {
                // not ready yet
            }
        }, 500)

        setTimeout(() => {
            if (!resolved) {
                resolved = true
                clearInterval(pollInterval)
                console.warn('[electron] Server startup timed out — proceeding anyway')
                resolve()
            }
        }, 30_000)
    })
}

/** The page opens its WebSocket directly, and in development its API requests go past the app protocol. */
function signInWindowRequests(): void {
    const urls = [`ws://127.0.0.1:${serverPort}/ws`, ...(is.dev ? ['http://localhost:5180/api/*'] : [])]
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
        callback({ requestHeaders: { ...details.requestHeaders, ...DESKTOP_HEADERS } })
    })
}

// ── Custom protocol for serving web files in production ────────────────────────

function registerAppProtocol(): void {
    const webDist = resolveWebDist()

    protocol.handle('app', async (request) => {
        const url = new URL(request.url)

        // Proxy /api/ requests to the embedded server. Keep the pathname
        // percent-encoded: route parameters such as OpenRouter model IDs contain
        // slashes (for example `openai/gpt-5`). Decoding `%2F` here turns one
        // parameter into two path segments before Fastify can match the route.
        if (url.pathname.startsWith('/api/')) {
            const serverUrl = `http://127.0.0.1:${serverPort}${url.pathname}${url.search}`

            // On Windows, passing request.body (a ReadableStream) directly to
            // net.fetch is unreliable — the body can be silently dropped.
            // Buffer it first so POST/PUT/PATCH bodies are always forwarded.
            const hasBody = request.body !== null && request.method !== 'GET' && request.method !== 'HEAD'
            const body = hasBody ? Buffer.from(await request.arrayBuffer()) : undefined

            const headers = new Headers(request.headers)
            for (const [name, value] of Object.entries(DESKTOP_HEADERS)) headers.set(name, value)

            return net.fetch(serverUrl, {
                method: request.method,
                headers,
                body
            })
        }

        let pathname = decodeURIComponent(url.pathname)
        if (pathname === '/') pathname = '/index.html'
        const filePath = join(webDist, pathname)

        // SPA fallback
        if (!existsSync(filePath)) {
            return net.fetch(pathToFileURL(join(webDist, 'index.html')).toString())
        }
        return net.fetch(pathToFileURL(filePath).toString())
    })
}

// ── Window ─────────────────────────────────────────────────────────────────────

function createTray(win: BrowserWindow): Tray {
    const newTray = new Tray(trayNormalIcon)

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Open',
            click: () => {
                win.show()
                win.focus()
            }
        },
        { type: 'separator' },
        {
            label: 'Quit Cynosure',
            click: () => {
                isQuitting = true
                app.quit()
            }
        }
    ])

    newTray.setToolTip('Cynosure')
    newTray.setContextMenu(contextMenu)
    newTray.on('click', () => {
        win.show()
        win.focus()
    })

    return newTray
}

function createWindow(): BrowserWindow {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 360,
        minHeight: 500,
        show: false,
        title: 'Cynosure',
        autoHideMenuBar: true,
        icon: nativeImage.createFromPath(appIcon),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false
        }
    })

    win.on('ready-to-show', () => win.show())

    // Keep Cynosure and its background server available from the tray. The
    // native minimize button retains the platform's normal minimize behavior.
    win.on('close', (event) => {
        if (isQuitting) return
        event.preventDefault()
        win.hide()
    })

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('http://') || url.startsWith('https://')) {
            shell.openExternal(url)
        }
        return { action: 'deny' }
    })

    if (is.dev) {
        // Must match the port in the package.json dev script. It is strict and
        // distinct from Vite's default 5173 so another project's dev server
        // can never be loaded in its place.
        const devUrl = 'http://localhost:5180'
        win.webContents.on('did-fail-load', (_event, errorCode, _desc, validatedURL) => {
            if (validatedURL === devUrl + '/' && errorCode === -102) {
                console.log('[electron] Web dev server not ready, retrying in 1s...')
                setTimeout(() => win.loadURL(devUrl), 1000)
            }
        })
        win.loadURL(devUrl)
        //win.webContents.openDevTools({ mode: 'detach' })

        // F12 / Ctrl+Shift+I to toggle DevTools
        win.webContents.on('before-input-event', (_event, input) => {
            if (input.key === 'F12' || (input.control && input.shift && input.key === 'I')) {
                win.webContents.toggleDevTools()
            }
        })

    } else {
        win.loadURL('app://cynosure/')
    }



    return win
}

function positionWindowNearCursor(win: BrowserWindow): void {
    const cursor = screen.getCursorScreenPoint()
    const { workArea } = screen.getDisplayNearestPoint(cursor)
    const width = Math.min(SHORTCUT_WINDOW_WIDTH, workArea.width)
    const height = Math.min(SHORTCUT_WINDOW_HEIGHT, workArea.height)
    const gap = 12
    const x = cursor.x + gap + width <= workArea.x + workArea.width
        ? cursor.x + gap
        : cursor.x - width - gap
    const y = cursor.y + gap + height <= workArea.y + workArea.height
        ? cursor.y + gap
        : cursor.y - height - gap

    win.setBounds({
        x: Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width)),
        y: Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height)),
        width,
        height,
    })
}

function showMainWindowNearCursor(): void {
    const win = mainWindow
    if (!win || win.isDestroyed()) return

    const requestNewChat = (): void => {
        if (!win.isDestroyed()) win.webContents.send('desktop:new-chat')
    }

    if (win.webContents.isLoadingMainFrame()) {
        win.webContents.once('did-finish-load', requestNewChat)
    } else {
        requestNewChat()
    }

    if (win.isFullScreen()) win.setFullScreen(false)
    if (win.isMaximized()) win.unmaximize()
    if (win.isMinimized()) win.restore()
    positionWindowNearCursor(win)
    win.show()
    win.focus()
}

function configuredHotkey(): string {
    return registeredHotkey || uiPrefsStore?.get(GLOBAL_HOTKEY_PREF) || DEFAULT_GLOBAL_HOTKEY
}

function registerGlobalHotkey(accelerator: string): { success: boolean; accelerator: string; error?: string } {
    if (!hotkeyEnabled) {
        return { success: false, accelerator: configuredHotkey(), error: 'Turn on the shortcut before changing it.' }
    }
    const next = accelerator.trim()
    if (!next) {
        hotkeyRegistrationError = 'Enter a keyboard shortcut.'
        return { success: false, accelerator: configuredHotkey(), error: hotkeyRegistrationError }
    }
    if (next === registeredHotkey) return { success: true, accelerator: next }

    const previous = registeredHotkey
    if (previous) globalShortcut.unregister(previous)

    try {
        if (!globalShortcut.register(next, showMainWindowNearCursor)) {
            if (previous) globalShortcut.register(previous, showMainWindowNearCursor)
            hotkeyRegistrationError = 'That shortcut is unavailable or already used by another application.'
            return { success: false, accelerator: configuredHotkey(), error: hotkeyRegistrationError }
        }
    } catch {
        if (previous) globalShortcut.register(previous, showMainWindowNearCursor)
        hotkeyRegistrationError = 'That keyboard shortcut is not valid.'
        return { success: false, accelerator: configuredHotkey(), error: hotkeyRegistrationError }
    }

    registeredHotkey = next
    hotkeyRegistrationError = null
    uiPrefsStore?.set(GLOBAL_HOTKEY_PREF, next)
    return { success: true, accelerator: next }
}

/** Registers or releases the shortcut. The chosen key combination is kept while it is off. */
function applyHotkeyEnabled(enabled: boolean): void {
    hotkeyEnabled = enabled
    if (enabled) {
        registerGlobalHotkey(configuredHotkey())
        return
    }
    if (registeredHotkey) globalShortcut.unregister(registeredHotkey)
    registeredHotkey = null
    hotkeyRegistrationError = null
}

function getHotkeyStatus(): { enabled: boolean; success: boolean; accelerator: string; error?: string } {
    const success = !hotkeyEnabled || registeredHotkey !== null
    return {
        enabled: hotkeyEnabled,
        success,
        accelerator: configuredHotkey(),
        error: success ? undefined : hotkeyRegistrationError || undefined,
    }
}

// ── App lifecycle ──────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
    if (!hasSingleInstanceLock) return

    electronApp.setAppUserModelId('com.cynosure.desktop')

    app.on('browser-window-created', (_, window) => {
        optimizer.watchWindowShortcuts(window)
    })

    // Resolve a free port first
    serverPort = await findFreePort(PREFERRED_PORT)
    console.log(`[electron] Using server port ${serverPort}`)

    // Expose the port to the renderer via synchronous IPC
    ipcMain.on('get-server-port', (event) => {
        event.returnValue = serverPort
    })
    ipcMain.handle('file-access:choose-directory', async () => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
        return result.canceled ? null : result.filePaths[0] || null
    })

    // ── UI preferences persistence (electron-store) ──────────────────────────────────────
    // Chromium's LevelDB "Reusing old log" optimization causes sequence-number
    // conflicts across app restarts, making localStorage unreliable in Electron.
    // electron-store persists prefs to a plain JSON file in the shared app data dir.
    const prefsStore = new ElectronStore<Record<string, string>>({
        name: 'ui-prefs',
        cwd: getAppDataDir(),
    })
    uiPrefsStore = prefsStore

    const desktopSettingsStore = new ElectronStore<{ autostart: boolean; globalHotkeyEnabled: boolean }>({
        name: 'desktop-settings',
        cwd: getAppDataDir(),
    })

    // Refresh the launch target after an app update. No login item is created
    // until the user has explicitly enabled Autostart.
    if (desktopSettingsStore.get('autostart') === true && app.isPackaged
        && process.platform === 'linux') {
        try {
            setAutostartEnabled(true)
        } catch (error) {
            console.error('[electron] Could not restore autostart:', error)
        }
    }

    ipcMain.handle('autostart:get', () => ({ enabled: app.isPackaged && isAutostartEnabled() }))
    ipcMain.handle('autostart:set', (_event, enabled: boolean) => {
        if (typeof enabled !== 'boolean') return { enabled: false, error: 'Invalid Autostart setting.' }
        if (!app.isPackaged) return { enabled: false, error: 'Autostart is available in the installed desktop app.' }
        try {
            setAutostartEnabled(enabled)
            const actual = isAutostartEnabled()
            if (actual !== enabled) return { enabled: actual, error: 'The operating system did not apply the Autostart setting.' }
            desktopSettingsStore.set('autostart', enabled)
            return { enabled: actual }
        } catch (error) {
            console.error('[electron] Could not change autostart:', error)
            let actual = desktopSettingsStore.get('autostart') === true
            try {
                actual = isAutostartEnabled()
            } catch {
                // Keep the last persisted value if the operating system state cannot be read.
            }
            return { enabled: actual, error: 'Could not change the Autostart setting.' }
        }
    })

    ipcMain.on('get-ui-prefs', (event) => {
        event.returnValue = prefsStore.store
    })

    ipcMain.on('set-ui-prefs', (event, prefs: Record<string, string>) => {
        uiPrefsStore!.store = prefs
        event.returnValue = null
    })

    ipcMain.handle('global-hotkey:get', () => getHotkeyStatus())
    ipcMain.handle('global-hotkey:set', (_event, accelerator: string) => registerGlobalHotkey(accelerator))
    ipcMain.handle('global-hotkey:set-enabled', (_event, enabled: boolean) => {
        if (typeof enabled !== 'boolean') {
            return { ...getHotkeyStatus(), success: false, error: 'Invalid shortcut setting.' }
        }
        desktopSettingsStore.set('globalHotkeyEnabled', enabled)
        applyHotkeyEnabled(enabled)
        return getHotkeyStatus()
    })
    ipcMain.handle('app:quit', () => {
        isQuitting = true
        app.quit()
    })

    initializeUpdater()

    registerAppProtocol()
    signInWindowRequests()

    // On unless the user has explicitly turned the shortcut off.
    hotkeyEnabled = desktopSettingsStore.get('globalHotkeyEnabled') !== false
    if (hotkeyEnabled) {
        const savedHotkey = configuredHotkey()
        const hotkeyResult = registerGlobalHotkey(savedHotkey)
        if (!hotkeyResult.success && savedHotkey !== DEFAULT_GLOBAL_HOTKEY) {
            registerGlobalHotkey(DEFAULT_GLOBAL_HOTKEY)
        }
    }

    // Start the server in the background — the UI handles reconnection.
    // Once ready, connect the tray monitor WS to track active tasks.
    startServer()
        .then(() => connectTrayMonitor())
        .catch((err) => {
            console.error('[electron] Server failed to start:', err)
        })

    // Show the UI immediately — the web app's WebSocket logic will auto-connect
    // once the server is ready. This avoids a blank wait while MCPs load.
    mainWindow = createWindow()
    tray = createTray(mainWindow)

    // Check after the first window exists so the renderer receives every state change.
    void checkForUpdates()

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            mainWindow = createWindow()
            tray = createTray(mainWindow)
        } else {
            const win = mainWindow ?? BrowserWindow.getAllWindows()[0]
            if (!win || win.isDestroyed()) return
            win.show()
            win.focus()
        }
    })
})

// ── Robust server shutdown ─────────────────────────────────────────────────────

function killServer(): void {
    if (!serverProcess) return
    const pid = serverProcess.pid
    console.log(`[electron] Killing server process (pid=${pid})`)
    try {
        if (process.platform === 'win32' && pid) {
            execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' })
        } else {
            serverProcess.kill('SIGTERM')
        }
    } catch {
        // Process may already be dead
    }
    serverProcess = null
}

app.on('before-quit', () => {
    isQuitting = true
    globalShortcut.unregisterAll()
    trayWs?.close()
    trayWs = null
    tray?.destroy()
    killServer()
})
process.on('exit', killServer)
process.on('SIGINT', () => { killServer(); process.exit() })
process.on('SIGTERM', () => { killServer(); process.exit() })

app.on('window-all-closed', () => {
    // The tray owns the application lifecycle. Quit explicitly from its menu.
})
