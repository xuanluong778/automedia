# AutoMedia Desktop (Electron)

Thin native shell for **https://automedia.vn**.

## ZERO IMPACT WEB

- Production web app, Express, SQLite, Auth, Credit, Gemini/Veo/Ultra stay on VPS.
- Desktop does **not** embed or fork the Node server.
- BrowserWindow loads `https://automedia.vn` over HTTPS.
- Native features only via `window.electronAPI` (feature-detected in the web UI).

## Security

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`
- IPC channel whitelist (`electron/ipc/channels.js`)

## Scripts

```bash
cd desktop
npm install
npm run security:check
npm run test:ipc
npm start                 # opens https://automedia.vn
npm run dist:win         # build .exe (run on Windows or CI with wine)
```

## Update feed

`electron-builder` publish URL: `https://automedia.vn/desktop-updates/`  
Host release manifests/artifacts there when ready.
