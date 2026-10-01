/**
 * Connecture desktop window.
 *
 * The API stays in WSL. This process is only the window: it makes sure the
 * server is answering, then opens the bot desk. On Windows it starts that
 * server through wsl.exe. Next to the source it starts `npm start`.
 */

const { app, BrowserWindow, Menu } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');

const ORIGIN = process.env.CONNECTURE_URL || 'http://localhost:8765';
const DESK = `${ORIGIN.replace(/\/$/, '')}/#bots`;
const REPO = '/home/jpanasuk/connecture';

let server = null;
let windowRef = null;

function splash(message) {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Connecture</title></head>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#05060a;color:#e8ecf4;font-family:Segoe UI,sans-serif">
  <div style="text-align:center;max-width:28rem;padding:2rem">
    <div style="letter-spacing:.32em;font-size:11px;color:#8ae7ff">CONNECTURE</div>
    <h1 style="font-weight:560;font-size:32px;margin:.6rem 0 .4rem">Waking the seats</h1>
    <p style="color:#9aa3b5;line-height:1.5">${message}</p>
  </div>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function healthy() {
  try {
    const res = await fetch(`${ORIGIN}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

function startServer() {
  if (process.platform === 'win32') {
    return spawn(
      'wsl.exe',
      ['-d', 'Ubuntu', '-e', 'bash', '-lc', `cd ${REPO} && test -f client/dist/index.html || npm run build -w client; npm start`],
      { windowsHide: true },
    );
  }
  return spawn('npm', ['start'], {
    cwd: path.join(__dirname, '..'),
    shell: true,
    stdio: 'ignore',
  });
}

async function ensureServer() {
  if (await healthy()) return true;
  server = startServer();
  for (let i = 0; i < 60; i += 1) {
    if (await healthy()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

function createWindow() {
  const win32 = process.platform === 'win32';
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#05060a',
    title: 'Connecture',
    autoHideMenuBar: true,
    titleBarStyle: win32 ? 'hidden' : 'default',
    titleBarOverlay: win32 ? { color: '#05060a', symbolColor: '#e8ecf4', height: 36 } : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  windowRef = win;
  win.once('ready-to-show', () => win.show());
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!windowRef) return;
    if (windowRef.isMinimized()) windowRef.restore();
    windowRef.show();
    windowRef.focus();
  });

  app.whenReady().then(async () => {
    const win = createWindow();
    await win.loadURL(splash('Starting the desk…'));
    const ok = await ensureServer();
    if (ok) {
      await win.loadURL(DESK);
    } else {
      await win.loadURL(splash('The server did not answer on port 8765. Start it from the Connecture folder with npm start, then open this window again.'));
    }
  });

  app.on('window-all-closed', () => {
    if (server) server.kill();
    app.quit();
  });
}
