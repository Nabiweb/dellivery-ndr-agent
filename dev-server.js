// Local server: same API handler as Vercel, plus static files.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import handler from './api/index.js';

const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/ops.html': 'ops.html', '/chat.html': 'chat.html' };
createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) return handler(req, res);
  if (!PAGES[pathname]) return res.writeHead(404).end('Not found');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(await readFile(new URL(`./public/${PAGES[pathname]}`, import.meta.url)));
}).listen(process.env.PORT || 3000, () => console.log(`http://localhost:${process.env.PORT || 3000}`));
