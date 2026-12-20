'use strict';

const http = require('node:http');

const MAX_BODY_BYTES = 16 * 1024;

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
      } catch {
        reject(Object.assign(new Error('body is not valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Create the notes API. State is in memory and belongs to this server instance.
 * Routes: GET /health, GET /notes, POST /notes {"text": "..."}, GET /notes/:id, DELETE /notes/:id
 */
function createServer() {
  const notes = new Map();
  let nextId = 1;

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const match = /^\/notes\/(\d+)$/.exec(url.pathname);
    try {
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/notes' && req.method === 'GET') return send(res, 200, [...notes.values()]);
      if (url.pathname === '/notes' && req.method === 'POST') {
        const body = await readJson(req);
        const text = body && typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(res, 400, { error: 'text is required' });
        const note = { id: nextId++, text };
        notes.set(note.id, note);
        return send(res, 201, note);
      }
      if (match && req.method === 'GET') {
        const note = notes.get(Number(match[1]));
        return note ? send(res, 200, note) : send(res, 404, { error: 'not found' });
      }
      if (match && req.method === 'DELETE') {
        return notes.delete(Number(match[1])) ? send(res, 204) : send(res, 404, { error: 'not found' });
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, err.status || 500, { error: err.status ? err.message : 'internal error' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, '127.0.0.1', () => {
    process.stdout.write(`notes API listening on http://127.0.0.1:${port}\n`);
  });
}

module.exports = { createServer, MAX_BODY_BYTES };
