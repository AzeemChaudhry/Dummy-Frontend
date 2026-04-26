'use strict';

require('dotenv').config({ override: true });

const path        = require('path');
const express     = require('express');
const axios       = require('axios');
const helmet      = require('helmet');
const cors        = require('cors');
const compression = require('compression');
const morgan      = require('morgan');
const rateLimit   = require('express-rate-limit');

// ── Config ────────────────────────────────────────────────────────────────────
const PORT        = parseInt(process.env.PORT || '3000', 10);
const BACKEND_URL = (process.env.BACKEND_URL || 'http://34.46.98.246:8000').replace(/\/$/, '');
const API_KEY     = process.env.API_KEY;
const NODE_ENV    = process.env.NODE_ENV || 'development';

if (!API_KEY) {
  console.error('[FATAL] API_KEY is not set. Add it to your .env file and restart.');
  process.exit(1);
}

// ── App ───────────────────────────────────────────────────────────────────────
const app = express();

// ── Security ──────────────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'", "'unsafe-inline'", 'cdnjs.cloudflare.com'],
      styleSrc:    ["'self'", "'unsafe-inline'", 'fonts.googleapis.com', 'cdnjs.cloudflare.com'],
      fontSrc:     ["'self'", 'fonts.gstatic.com', 'cdnjs.cloudflare.com'],
      imgSrc:      ["'self'", 'data:'],
      connectSrc:  ["'self'"],
      objectSrc:   ["'none'"],
      upgradeInsecureRequests: NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));

app.use(cors({ origin: NODE_ENV === 'production' ? false : '*' }));
app.use(compression());
app.use(morgan(NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use(express.json({ limit: '16kb' }));

// ── Rate Limiting ─────────────────────────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests – please try again in a few minutes.' },
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Chat rate limit reached – please wait a moment.' },
});

app.use('/api', globalLimiter);

// ── Backend Axios Client ──────────────────────────────────────────────────────
// The API key lives only here, server-side. The browser never sees it.
const backend = axios.create({
  baseURL: BACKEND_URL,
  timeout: 90_000,
  headers: {
    'X-API-Key':    API_KEY,
    'Content-Type': 'application/json',
  },
});

async function proxy(res, method, endpoint, data) {
  try {
    const response = await backend.request({ method, url: endpoint, data });
    return res.status(response.status).json(response.data);
  } catch (err) {
    if (err.response) {
      return res.status(err.response.status).json(err.response.data);
    }
    if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
      return res.status(504).json({ error: 'Backend request timed out.' });
    }
    console.error('[proxy]', err.message);
    return res.status(502).json({ error: 'Backend service unavailable.' });
  }
}

// ── API Routes (proxied) ──────────────────────────────────────────────────────
app.get('/api/health', (_req, res) =>
  proxy(res, 'GET', '/health'));

app.get('/api/counties', (_req, res) =>
  proxy(res, 'GET', '/counties'));

app.get('/api/sessions', (_req, res) =>
  proxy(res, 'GET', '/sessions'));

app.post('/api/sessions', (_req, res) =>
  proxy(res, 'POST', '/sessions'));

app.get('/api/sessions/:id', (req, res) =>
  proxy(res, 'GET', `/sessions/${req.params.id}`));

app.delete('/api/sessions/:id', (req, res) =>
  proxy(res, 'DELETE', `/sessions/${req.params.id}`));

app.post('/api/chat', chatLimiter, (req, res) => {
  const { message, session_id, county, program, chunk_type, top_k } = req.body;

  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'message is required and must be a non-empty string.' });
  }
  if (top_k !== undefined) {
    const k = Number(top_k);
    if (!Number.isInteger(k) || k < 1 || k > 15) {
      return res.status(400).json({ error: 'top_k must be an integer between 1 and 15.' });
    }
  }

  proxy(res, 'POST', '/chat', {
    message:    message.trim(),
    session_id: session_id  || undefined,
    county:     county      || undefined,
    program:    program     || undefined,
    chunk_type: chunk_type  || undefined,
    top_k:      top_k       ?? 5,
  });
});

// ── Static Files ──────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: NODE_ENV === 'production' ? '1d' : 0,
  etag:   true,
}));

app.get('*', (_req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`[server] http://localhost:${PORT}  (${NODE_ENV})`);
});

module.exports = app;
