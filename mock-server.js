/**
 * Local dev mock API server
 * Run with: node mock-server.js
 * Simulates the Lambda endpoints in memory so you can test locally
 * without deploying to AWS.
 */

import http from 'http';

// ── In-memory stores ──────────────────────────────────────────────────────────
const users = [
  {
    email: 'tech2@nexteducationgroup.com',
    name:  'Admin User',
    role:  'admin',
    pillars: ['Aviation', 'Built Environment', 'Tech', 'Business'],
    disabled: false,
  },
];

const dataStore = {}; // key → { pk, email, intake, payload, updatedAt }

const stagesStore = [
  { name: 'Inquiry',              order: 0, active: true },
  { name: 'Lead (Contacted)',     order: 1, active: true },
  { name: 'Lead Connected',       order: 2, active: true },
  { name: 'Prospect',             order: 3, active: true },
  { name: 'Hot Prospect',         order: 4, active: true },
  { name: 'Application Sent',     order: 5, active: true },
  { name: 'Application Received', order: 6, active: true },
  { name: 'Enrolled',             order: 7, active: true },
];

// ── HTTP server ───────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  };

  // Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(200, corsHeaders);
    res.end();
    return;
  }

  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const method = req.method;
    const url    = new URL(req.url, 'http://localhost:3001');
    const path   = url.pathname;

    const send = (code, data) => {
      res.writeHead(code, corsHeaders);
      res.end(JSON.stringify(data));
    };

    // ── /users ────────────────────────────────────────────────────────────────
    if (path === '/users') {
      if (method === 'GET') {
        return send(200, users);
      }
      if (method === 'POST') {
        const b = JSON.parse(body || '{}');
        if (!b.email || !b.name) return send(400, { error: 'name and email required' });
        if (users.find(u => u.email === b.email)) return send(409, { error: 'User exists' });
        users.push({ ...b, createdAt: new Date().toISOString() });
        return send(200, { success: true });
      }
    }

    const userMatch = path.match(/^\/users\/(.+)$/);
    if (userMatch) {
      const email = decodeURIComponent(userMatch[1]);
      if (method === 'PUT') {
        const idx = users.findIndex(u => u.email === email);
        if (idx === -1) return send(404, { error: 'Not found' });
        users[idx] = { ...users[idx], ...JSON.parse(body || '{}') };
        return send(200, { success: true });
      }
      if (method === 'DELETE') {
        const idx = users.findIndex(u => u.email === email);
        if (idx > -1) users.splice(idx, 1);
        return send(200, { success: true });
      }
    }

    // ── /data/team/:intake ────────────────────────────────────────────────────
    const teamMatch = path.match(/^\/data\/team\/(.+)$/);
    if (teamMatch) {
      const intake = decodeURIComponent(teamMatch[1]);
      if (method === 'GET') {
        const result = {};
        Object.values(dataStore)
          .filter(d => d.intake === intake)
          .forEach(d => { result[d.email] = { email: d.email, payload: d.payload }; });
        return send(200, result);
      }
    }

    // ── /data/:key ────────────────────────────────────────────────────────────
    const dataMatch = path.match(/^\/data\/(.+)$/);
    if (dataMatch) {
      const key = decodeURIComponent(dataMatch[1]);
      if (method === 'GET') {
        return send(200, dataStore[key] || null);
      }
      if (method === 'PUT') {
        const [emailPart, intake] = key.split('#');
        dataStore[key] = {
          pk: key, email: emailPart, intake,
          payload: JSON.parse(body || '{}'),
          updatedAt: new Date().toISOString(),
        };
        return send(200, { success: true });
      }
    }

    // ── /stages ───────────────────────────────────────────────────────────────
    if (path === '/stages') {
      if (method === 'GET') {
        return send(200, [...stagesStore].sort((a, b) => a.order - b.order));
      }
      if (method === 'POST') {
        const b = JSON.parse(body || '{}');
        if (!b.name || b.order === undefined) return send(400, { error: 'name and order required' });
        if (stagesStore.find(s => s.name === b.name)) return send(409, { error: 'Stage exists' });
        stagesStore.push({ ...b, active: true, createdAt: new Date().toISOString() });
        return send(200, { success: true });
      }
    }

    const stageMatch = path.match(/^\/stages\/(.+)$/);
    if (stageMatch) {
      const name = decodeURIComponent(stageMatch[1]);
      if (method === 'PUT') {
        const b = JSON.parse(body || '{}');
        const idx = stagesStore.findIndex(s => s.name === name);
        if (idx === -1) return send(404, { error: 'Not found' });
        if (b.newName) {
          stagesStore.push({ ...stagesStore[idx], ...b, name: b.newName });
          stagesStore.splice(idx, 1);
        } else {
          stagesStore[idx] = { ...stagesStore[idx], ...b };
        }
        return send(200, { success: true });
      }
      if (method === 'DELETE') {
        const idx = stagesStore.findIndex(s => s.name === name);
        if (idx > -1) stagesStore.splice(idx, 1);
        return send(200, { success: true });
      }
    }

    send(404, { error: 'Not found' });
  });
});

server.listen(3001, () => {
  console.log('🚀 Mock API running at http://localhost:3001');
  console.log('   Users seeded:', users.map(u => u.email).join(', '));
  console.log('   Press Ctrl+C to stop\n');
});
