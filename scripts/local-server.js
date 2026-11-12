const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
if (fs.existsSync(path.join(root, '.env'))) {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
if (!process.env.SUPABASE_URL) process.env.LOCAL_DATA_FILE = path.join(root, 'data.json');
const { handle } = require('../lib/api');
const port = Number(process.env.PORT || 3000);
http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  response.status = code => { response.statusCode = code; return response; };
  response.json = value => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value)); };
  response.send = value => response.end(value);
  if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); return response.end(fs.readFileSync(path.join(root, 'public/index.html'))); }
  if (url.pathname === '/research-ui.js') { response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); return response.end(fs.readFileSync(path.join(root, 'public/research-ui.js'))); }
  if (!url.pathname.startsWith('/api/')) return response.status(404).json({ error: 'Not found.' });
  request.query = { ...Object.fromEntries(url.searchParams), action: url.pathname.slice(5) };
  try {
    let raw = '';
    for await (const chunk of request) { raw += chunk; if (Buffer.byteLength(raw) > 4 * 1024 * 1024) return response.status(413).json({ error: 'Upload exceeds 4 MB request limit.' }); }
    request.body = raw ? JSON.parse(raw) : {};
    await handle(request, response);
  } catch { response.status(400).json({ error: 'Invalid request.' }); }
}).listen(port, '127.0.0.1', () => console.log(`Annotation Hub: http://localhost:${port} (${process.env.LOCAL_DATA_FILE ? 'local storage' : 'Supabase'})`));
