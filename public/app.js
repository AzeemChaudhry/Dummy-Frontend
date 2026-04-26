'use strict';

// ── Constants ─────────────────────────────────────────────────────────────────
const MAX_CHARS    = 2000;
const DEFAULT_TOPK = 5;
const TOAST_MS     = 3500;

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  sessions:          [],
  currentSessionId:  null,
  messages:          [],
  counties:          [],
  selectedCounty:    '',
  topK:              DEFAULT_TOPK,
  isLoading:         false,
  sidebarOpen:       false,
};

// ── DOM cache ─────────────────────────────────────────────────────────────────
let el = {};

const $ = id => document.getElementById(id);

function cacheEls() {
  el = {
    sidebar:        $('sidebar'),
    sidebarClose:   $('sidebarClose'),
    overlay:        $('overlay'),
    menuToggle:     $('menuToggle'),
    newSessionBtn:  $('newSessionBtn'),
    deleteBtn:      $('deleteSessionBtn'),
    sessionsList:   $('sessionsList'),
    sessionsEmpty:  $('sessionsEmpty'),
    countySelect:   $('countySelect'),
    topKRange:      $('topKRange'),
    topKValue:      $('topKValue'),
    countyPill:     $('countyPill'),
    messagesWrap:   $('messagesWrap'),
    welcome:        $('welcome'),
    messagesList:   $('messagesList'),
    typingIndicator:$('typingIndicator'),
    messageInput:   $('messageInput'),
    sendBtn:        $('sendBtn'),
    charCount:      $('charCount'),
    statusDot:      $('statusDot'),
    statusText:     $('statusText'),
    toast:          $('toast'),
    topbarTitle:    $('topbarTitle'),
  };
}

// ── API client (all requests go to the local proxy – key never touches browser) ──
const api = {
  async req(method, path, body) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);

    let res;
    try {
      res = await fetch(`/api${path}`, opts);
    } catch {
      throw new Error('Network error – server unreachable.');
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.detail || data.error || `HTTP ${res.status}`);
    }
    return data;
  },

  get:  (path)       => api.req('GET',    path),
  post: (path, body) => api.req('POST',   path, body),
  del:  (path)       => api.req('DELETE', path),
};

// ── Marked + highlight.js setup ───────────────────────────────────────────────
marked.use({ gfm: true, breaks: true });

function renderMd(text) {
  try   { return marked.parse(text || ''); }
  catch { return escHtml(text || ''); }
}

function applyHighlight(container) {
  container.querySelectorAll('pre code').forEach(block => {
    hljs.highlightElement(block);
    attachCopyCodeBtn(block.parentElement, block.textContent);
  });
  container.querySelectorAll('.md pre').forEach(pre => {
    if (!pre.querySelector('.copy-code-btn')) {
      const code = pre.querySelector('code');
      if (code) attachCopyCodeBtn(pre, code.textContent);
    }
  });
}

function attachCopyCodeBtn(pre, text) {
  if (!pre || pre.querySelector('.copy-code-btn')) return;
  const btn = document.createElement('button');
  btn.className = 'copy-code-btn';
  btn.textContent = 'Copy';
  btn.onclick = () => {
    navigator.clipboard.writeText(text).then(() => {
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = 'Copy'), 2000);
    });
  };
  pre.appendChild(btn);
}

// ── Toast ─────────────────────────────────────────────────────────────────────
let toastTimer;
function toast(msg, type = 'info') {
  el.toast.textContent = msg;
  el.toast.className   = `toast ${type} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), TOAST_MS);
}

// ── Status indicator ──────────────────────────────────────────────────────────
function setStatus(online) {
  el.statusDot.className = `status-dot ${online ? 'online' : 'offline'}`;
  el.statusText.textContent = online ? 'Connected' : 'Offline';
}

// ── County pill ───────────────────────────────────────────────────────────────
function refreshCountyPill() {
  if (state.selectedCounty) {
    el.countyPill.textContent = state.selectedCounty.replace(/_/g, ' ');
    el.countyPill.style.display = 'inline-flex';
  } else {
    el.countyPill.style.display = 'none';
  }
}

// ── Load counties ─────────────────────────────────────────────────────────────
async function loadCounties() {
  try {
    const data = await api.get('/counties');
    // COUNTY_OPTIONS can be array of strings, array of objects, or a plain object dict
    let counties = data.counties ?? data;

    const sel = el.countySelect;
    while (sel.options.length > 1) sel.remove(1);

    if (Array.isArray(counties)) {
      counties.forEach(c => {
        const opt = document.createElement('option');
        if (typeof c === 'string') {
          opt.value       = c;
          opt.textContent = fmtCounty(c);
        } else {
          opt.value       = c.value ?? c.id ?? c.key ?? '';
          opt.textContent = c.label ?? c.name ?? fmtCounty(opt.value);
        }
        sel.appendChild(opt);
      });
      state.counties = counties;
    } else if (typeof counties === 'object' && counties !== null) {
      // dict: { "san_diego": "San Diego County", ... }
      Object.entries(counties).forEach(([k, v]) => {
        const opt = document.createElement('option');
        opt.value       = k;
        opt.textContent = v || fmtCounty(k);
        sel.appendChild(opt);
      });
      state.counties = Object.keys(counties);
    }
  } catch (e) {
    console.warn('[counties]', e.message);
  }
}

function fmtCounty(s) {
  return String(s).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ── Session list ──────────────────────────────────────────────────────────────
async function loadSessions() {
  try {
    const data = await api.get('/sessions');
    state.sessions = data.sessions ?? data ?? [];
    renderSessions();
  } catch (e) {
    console.warn('[sessions]', e.message);
    state.sessions = [];
    renderSessions();
  }
}

function renderSessions() {
  // Remove old items
  el.sessionsList.querySelectorAll('.session-item').forEach(n => n.remove());

  if (!state.sessions.length) {
    el.sessionsEmpty.style.display = '';
    return;
  }
  el.sessionsEmpty.style.display = 'none';

  const sorted = [...state.sessions].sort((a, b) => {
    const ta = +(new Date(a.created_at ?? a.timestamp ?? 0));
    const tb = +(new Date(b.created_at ?? b.timestamp ?? 0));
    return tb - ta;
  });

  sorted.forEach((s, idx) => {
    const id      = s.session_id ?? s.id ?? '';
    const label   = s.title ?? `Session ${sorted.length - idx}`;
    const county  = s.county ?? '';
    const count   = s.message_count ?? s.messages?.length ?? null;
    const active  = id === state.currentSessionId;

    const item = document.createElement('button');
    item.className = `session-item${active ? ' active' : ''}`;
    item.dataset.sid = id;

    item.innerHTML = `
      <div class="msg-avatar" style="width:26px;height:26px;border-radius:7px;font-size:11px;flex-shrink:0">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
        </svg>
      </div>
      <div class="session-item-body">
        <div class="session-item-name">${escHtml(label)}</div>
        ${county ? `<div class="session-item-county">${escHtml(fmtCounty(county))}</div>` : ''}
      </div>
      ${count !== null ? `<span class="session-badge">${count}</span>` : ''}
      <button class="session-del" data-sid="${escHtml(id)}" title="Delete" aria-label="Delete session">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-1 14H6L5 6"/>
          <path d="M9 6V4h6v2"/>
        </svg>
      </button>
    `;

    item.addEventListener('click', e => {
      if (e.target.closest('.session-del')) return;
      selectSession(id);
    });
    item.querySelector('.session-del').addEventListener('click', e => {
      e.stopPropagation();
      if (confirm('Delete this session? This cannot be undone.')) deleteSession(id);
    });

    el.sessionsList.insertBefore(item, el.sessionsEmpty);
  });
}

// ── Create session ────────────────────────────────────────────────────────────
async function createNewSession() {
  try {
    const data = await api.post('/sessions');
    const id = data.session_id ?? data.id;
    if (!id) throw new Error('Server returned no session ID.');

    state.currentSessionId = id;
    state.messages         = [];

    await loadSessions();
    showWelcome();
    updateDeleteBtn();
    closeSidebarMobile();
    toast('New session started', 'success');
  } catch (e) {
    toast(`Failed to create session: ${e.message}`, 'error');
  }
}

// ── Select / load session ─────────────────────────────────────────────────────
async function selectSession(id) {
  if (id === state.currentSessionId && state.messages.length) {
    closeSidebarMobile();
    return;
  }

  state.currentSessionId = id;
  state.messages         = [];

  // Update sidebar active class
  el.sessionsList.querySelectorAll('.session-item').forEach(n =>
    n.classList.toggle('active', n.dataset.sid === id));

  updateDeleteBtn();
  showLoading();

  try {
    const data = await api.get(`/sessions/${id}`);

    // Normalize: try multiple common field names for message history
    const raw = data.history ?? data.messages ?? data.chat_history ?? [];

    state.messages = raw.map(m => ({
      role:      normalizeRole(m.role ?? m.type ?? 'user'),
      content:   m.content ?? m.text ?? m.message ?? '',
      timestamp: m.timestamp ?? m.created_at ?? null,
      sources:   m.sources ?? m.references ?? [],
    }));

    // Sync county setting if stored on session
    if (data.county) {
      el.countySelect.value  = data.county;
      state.selectedCounty   = data.county;
      refreshCountyPill();
    }

    const label = data.title ?? data.county ? fmtCounty(data.county ?? '') + ' · Session' : 'CA Environmental Health Assistant';
    el.topbarTitle.textContent = label || 'CA Environmental Health Assistant';

    renderMessages();
    closeSidebarMobile();
  } catch (e) {
    hideLoading();
    toast(`Failed to load session: ${e.message}`, 'error');
  }
}

// ── Delete session ────────────────────────────────────────────────────────────
async function deleteSession(id) {
  try {
    await api.del(`/sessions/${id}`);

    if (state.currentSessionId === id) {
      state.currentSessionId = null;
      state.messages         = [];
      el.topbarTitle.textContent = 'CA Environmental Health Assistant';
      showWelcome();
      updateDeleteBtn();
    }

    await loadSessions();
    toast('Session deleted', 'info');
  } catch (e) {
    toast(`Failed to delete: ${e.message}`, 'error');
  }
}

// ── Send message ──────────────────────────────────────────────────────────────
async function sendMessage(text) {
  text = text.trim();
  if (!text || state.isLoading) return;

  state.isLoading = true;

  // Add user bubble immediately
  const userMsg = { role: 'user', content: text, timestamp: new Date().toISOString() };
  state.messages.push(userMsg);
  appendMsgEl(userMsg);

  // Reset input
  el.messageInput.value        = '';
  el.messageInput.style.height = 'auto';
  el.charCount.textContent     = `0 / ${MAX_CHARS}`;
  el.sendBtn.disabled          = true;

  hideWelcome();
  showTyping();
  scrollBottom();

  try {
    const body = {
      message: text,
      top_k:   state.topK,
    };
    if (state.currentSessionId) body.session_id = state.currentSessionId;
    if (state.selectedCounty)   body.county      = state.selectedCounty;

    const data = await api.post('/chat', body);

    // Capture session ID if newly created
    const sid = data.session_id ?? data.sessionId;
    if (sid && !state.currentSessionId) {
      state.currentSessionId = sid;
      updateDeleteBtn();
    }

    // Extract response text (handle several naming conventions)
    const responseText = data.answer ?? data.response ?? data.message ?? data.text ?? data.content ?? '';
    if (!responseText) throw new Error('Empty response from server.');

    const sources = data.sources ?? data.references ?? data.chunks ?? data.context ?? [];

    const assistantMsg = {
      role:      'assistant',
      content:   responseText,
      timestamp: new Date().toISOString(),
      sources,
    };
    state.messages.push(assistantMsg);

    hideTyping();
    appendMsgEl(assistantMsg);
    scrollBottom();

    // Refresh session list (new session may have been auto-created)
    await loadSessions();

  } catch (e) {
    hideTyping();

    const errMsg = {
      role:      'error',
      content:   `Something went wrong: ${e.message}`,
      timestamp: new Date().toISOString(),
    };
    state.messages.push(errMsg);
    appendMsgEl(errMsg);
    scrollBottom();
    toast(e.message, 'error');

  } finally {
    state.isLoading = false;
    refreshSendBtn();
  }
}

// ── Message rendering ─────────────────────────────────────────────────────────
function appendMsgEl(msg) {
  const node = buildMsgEl(msg);
  el.messagesList.appendChild(node);
  applyHighlight(node);
}

function renderMessages() {
  el.messagesList.innerHTML = '';

  if (!state.messages.length) {
    showWelcome();
    return;
  }

  hideWelcome();
  state.messages.forEach(msg => {
    const node = buildMsgEl(msg);
    el.messagesList.appendChild(node);
    applyHighlight(node);
  });
  scrollBottom(false);
}

function buildMsgEl(msg) {
  const isUser   = msg.role === 'user';
  const isError  = msg.role === 'error';
  const isAsst   = !isUser && !isError;

  const row = document.createElement('div');
  row.className = `msg-row ${msg.role}`;

  const time = msg.timestamp ? fmtTime(new Date(msg.timestamp)) : '';

  if (isUser) {
    row.innerHTML = `
      <div class="msg-body">
        <div class="bubble">${escHtml(msg.content)}</div>
        ${time ? `<div class="msg-meta"><span class="msg-time">${time}</span></div>` : ''}
      </div>
    `;
  } else {
    const html    = isError ? `<p>${escHtml(msg.content)}</p>` : renderMd(msg.content);
    const srcHtml = buildSources(msg.sources);

    row.innerHTML = `
      <div class="msg-avatar">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        </svg>
      </div>
      <div class="msg-body">
        <div class="bubble">
          <div class="md">${html}</div>
          ${srcHtml}
        </div>
        <div class="msg-meta">
          ${time ? `<span class="msg-time">${time}</span>` : ''}
          ${isAsst ? `<button class="msg-copy" data-content="">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg> Copy
          </button>` : ''}
        </div>
      </div>
    `;

    // Sources toggle
    const toggle = row.querySelector('.sources-toggle');
    const list   = row.querySelector('.sources-list');
    if (toggle && list) {
      toggle.addEventListener('click', () => {
        const open = list.classList.toggle('open');
        toggle.classList.toggle('open', open);
      });
    }

    // Copy button
    const copyBtn = row.querySelector('.msg-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(msg.content).then(() => {
          copyBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg> Copied!`;
          setTimeout(() => {
            copyBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
          }, 2200);
        });
      });
    }
  }

  return row;
}

function buildSources(sources) {
  if (!Array.isArray(sources) || !sources.length) return '';

  const items = sources.map((src, i) => {
    const meta      = src.metadata ?? src.meta ?? {};
    const name      = meta.source ?? meta.file ?? meta.filename ?? src.source ?? `Source ${i + 1}`;
    const page      = meta.page ?? meta.page_number;
    const score     = src.score ?? meta.score;
    const content   = src.content ?? src.text ?? src.chunk ?? '';
    const preview   = content.length > 220 ? content.slice(0, 220) + '…' : content;

    return `
      <div class="source-item">
        <div class="source-header">
          <span class="source-name">${escHtml(String(name))}</span>
          ${page  !== undefined ? `<span class="source-meta">p. ${page}</span>` : ''}
          ${score !== undefined ? `<span class="source-score">${Math.round(Number(score) * 100)}%</span>` : ''}
        </div>
        ${preview ? `<div class="source-content">${escHtml(preview)}</div>` : ''}
      </div>`;
  }).join('');

  return `
    <div class="sources">
      <button class="sources-toggle" type="button">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
        </svg>
        ${sources.length} source${sources.length !== 1 ? 's' : ''}
        <svg class="sources-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>
      <div class="sources-list">${items}</div>
    </div>`;
}

// ── UI state helpers ──────────────────────────────────────────────────────────
function showWelcome() {
  el.welcome.style.display       = '';
  el.messagesList.style.display  = 'none';
}

function hideWelcome() {
  el.welcome.style.display       = 'none';
  el.messagesList.style.display  = 'flex';
}

function showTyping()   { el.typingIndicator.style.display = 'flex'; scrollBottom(); }
function hideTyping()   { el.typingIndicator.style.display = 'none'; }

function showLoading() {
  el.messagesList.innerHTML = `
    <div class="loading-session">
      <div class="spinner"></div>
      <span>Loading session…</span>
    </div>`;
  hideWelcome();
}

function hideLoading()  { el.messagesList.innerHTML = ''; }

function updateDeleteBtn() {
  el.deleteBtn.style.display = state.currentSessionId ? 'inline-flex' : 'none';
}

function refreshSendBtn() {
  el.sendBtn.disabled = !el.messageInput.value.trim() || state.isLoading;
}

function scrollBottom(smooth = true) {
  el.messagesWrap.scrollTo({ top: el.messagesWrap.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function openSidebar() {
  state.sidebarOpen = true;
  el.sidebar.classList.add('open');
  el.overlay.classList.add('show');
}

function closeSidebar() {
  state.sidebarOpen = false;
  el.sidebar.classList.remove('open');
  el.overlay.classList.remove('show');
}

function closeSidebarMobile() {
  if (window.innerWidth < 768) closeSidebar();
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function normalizeRole(r) {
  r = String(r).toLowerCase();
  if (r === 'human' || r === 'user')                           return 'user';
  if (r === 'ai' || r === 'assistant' || r === 'bot')          return 'assistant';
  return r;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTime(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  const diffMs = Date.now() - date;
  if (diffMs < 60_000)   return 'just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  if (diffMs < 86_400_000) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// ── Event listeners ───────────────────────────────────────────────────────────
function bindEvents() {
  // Sidebar
  el.menuToggle.addEventListener('click',  () => state.sidebarOpen ? closeSidebar() : openSidebar());
  el.sidebarClose.addEventListener('click', closeSidebar);
  el.overlay.addEventListener('click',      closeSidebar);

  // Session management
  el.newSessionBtn.addEventListener('click', createNewSession);
  el.deleteBtn.addEventListener('click', () => {
    if (state.currentSessionId && confirm('Delete the current session?')) {
      deleteSession(state.currentSessionId);
    }
  });

  // Settings
  el.countySelect.addEventListener('change', e => {
    state.selectedCounty = e.target.value;
    refreshCountyPill();
  });

  el.topKRange.addEventListener('input', e => {
    state.topK = parseInt(e.target.value, 10);
    el.topKValue.textContent = state.topK;
  });

  // Input
  el.messageInput.addEventListener('input', () => {
    // Auto-grow textarea
    el.messageInput.style.height = 'auto';
    el.messageInput.style.height = Math.min(el.messageInput.scrollHeight, 200) + 'px';

    // Char count
    const len = el.messageInput.value.length;
    el.charCount.textContent = `${len} / ${MAX_CHARS}`;
    el.charCount.className   = `char-count${len > MAX_CHARS * 0.9 ? ' warn' : ''}${len >= MAX_CHARS ? ' danger' : ''}`;

    refreshSendBtn();
  });

  el.messageInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!el.sendBtn.disabled) sendMessage(el.messageInput.value);
    }
  });

  el.sendBtn.addEventListener('click', () => sendMessage(el.messageInput.value));

  // Welcome suggestions
  document.querySelectorAll('.sug-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      el.messageInput.value = btn.dataset.msg;
      el.messageInput.dispatchEvent(new Event('input'));
      el.messageInput.focus();
    });
  });

  // Responsive: close sidebar when resizing to desktop
  window.addEventListener('resize', () => {
    if (window.innerWidth >= 768) closeSidebar();
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  cacheEls();
  bindEvents();
  showWelcome();

  try {
    await api.get('/health');
    setStatus(true);
    await Promise.all([loadCounties(), loadSessions()]);
  } catch (e) {
    setStatus(false);
    toast('Could not reach the server', 'error');
  }
}

document.addEventListener('DOMContentLoaded', init);
