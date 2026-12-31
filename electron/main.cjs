const { app, BrowserWindow, session, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function loadOptionalEnvFile() {
  const candidates = [
    path.join(path.dirname(process.execPath), '.env'),
    path.join(process.cwd(), '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
    break;
  }
}

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath.startsWith('/api/')) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error:
              'Fitur AI membutuhkan server backend aktif dengan GEMINI_API_KEY di file .env di sebelah file .exe.',
          })
        );
        return;
      }

      let safePath = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safePath === '/' || safePath === '\\' ? 'index.html' : safePath);

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

let activeServer = null;

async function startEmbeddedBackendIfAvailable() {
  const distDir = path.join(__dirname, '..', 'dist');
  const bundledServer = path.join(__dirname, 'server.mjs');

  if (process.env.GEMINI_API_KEY && fs.existsSync(bundledServer)) {
    const { pathToFileURL } = require('url');
    const port = 0;
    // Choose a free port then start the bundled Express + Gemini backend
    const probe = http.createServer();
    const freePort = await new Promise((resolve) => {
      probe.listen(port, '127.0.0.1', () => {
        const p = probe.address().port;
        probe.close(() => resolve(p));
      });
    });
    process.env.NODE_ENV = 'production';
    process.env.PORT = String(freePort);
    await import(pathToFileURL(bundledServer).href);
    return { url: `http://127.0.0.1:${freePort}`, server: null };
  }

  const started = await startStaticServer(distDir);
  return { url: `http://127.0.0.1:${started.port}`, server: started.server };
}

async function createWindow() {
  loadOptionalEnvFile();

  // Allow microphone permission for direct in-app Voiceover recording
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' || permission === 'microphone') {
      callback(true);
      return;
    }
    callback(false);
  });

  const { url, server } = await startEmbeddedBackendIfAvailable();
  activeServer = server;

  const iconPath = path.join(__dirname, 'icon.png');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Kinemara Studio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#0C0D10',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl.startsWith('http://127.0.0.1')) {
      return { action: 'allow' };
    }
    shell.openExternal(targetUrl);
    return { action: 'deny' };
  });

  await win.loadURL(url);
}

app.whenReady().then(createWindow).catch((err) => {
  console.error('Failed to launch Kinemara Studio:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (activeServer) {
    activeServer.close();
    activeServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
