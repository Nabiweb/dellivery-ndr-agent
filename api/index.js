import { handle } from '../src/router.js';

export default function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const query = Object.fromEntries(url.searchParams);
  const path = String(query.path ?? url.pathname.replace(/^\/api\//, '')).replace(/\/$/, '');
  delete query.path;
  return handle(req, res, path, query);
}
