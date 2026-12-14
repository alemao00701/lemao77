/**
 * Autenticação administrativa 100% client-side usando Web Crypto API.
 * - Derivação de chave PBKDF2-SHA256 (210.000 iterações) com salt fixo + comparação em tempo constante.
 * - Nenhuma senha em texto puro armazenada no código.
 * - Proteção contra força bruta com bloqueio progressivo persistido em localStorage.
 * - Sessão temporária em sessionStorage com expiração por inatividade (15 minutos).
 */

const ADMIN_USER = "cpessoal432@gmail.com";
const SALT_HEX = "7377696669742d73616c742d32303236";
const HASH_HEX = "7527ae27f63e53396bb992413e502ceae76bc64d1049b31d811e429c0ac0b74a";
const PBKDF2_ITERATIONS = 210000;

const SESSION_KEY = "swifit:admin-session";
const LOCKOUT_KEY = "swifit:admin-lockout";
const REQUEST_KEY = "swifit:access-request";
const SESSION_TTL_MS = 15 * 60 * 1000;

const loginView = document.getElementById("login-view");
const dashboardView = document.getElementById("dashboard-view");
const loginForm = document.getElementById("admin-login-form");
const loginError = document.getElementById("login-error");
const loginSubmit = document.getElementById("login-submit");
const passInput = document.getElementById("admin-pass");
const togglePassBtn = document.getElementById("toggle-pass");
const logoutBtn = document.getElementById("logout-btn");
const requestContainer = document.getElementById("request-container");
const sessionInfo = document.getElementById("session-info");

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePasswordHash(password) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: hexToBytes(SALT_HEX),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

function getLockoutState() {
  try {
    return JSON.parse(localStorage.getItem(LOCKOUT_KEY) || '{"fails":0,"until":0}');
  } catch {
    return { fails: 0, until: 0 };
  }
}

function setLockoutState(state) {
  localStorage.setItem(LOCKOUT_KEY, JSON.stringify(state));
}

function showError(msg) {
  loginError.textContent = msg;
  loginError.hidden = false;
}

function clearError() {
  loginError.textContent = "";
  loginError.hidden = true;
}

function createSession() {
  const token = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  const session = { token, expiresAt: Date.now() + SESSION_TTL_MS };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function getValidSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session.expiresAt || Date.now() > session.expiresAt) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function touchSession() {
  const session = getValidSession();
  if (session) {
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
}

function logout() {
  sessionStorage.removeItem(SESSION_KEY);
  loginForm.reset();
  clearError();
  renderView();
}

async function renderRequests() {
  requestContainer.innerHTML = '<p style="color: var(--muted); margin: 0;">Carregando solicitações…</p>';

  let requests = [];
  try {
    const res = await fetch("/api/access-requests");
    if (res.ok) {
      const data = await res.json();
      requests = Array.isArray(data.requests) ? data.requests : [];
    }
  } catch {
    requestContainer.innerHTML =
      '<p style="color: var(--bad); margin: 0;">Erro ao conectar com a API (/api/access-requests).</p>';
    return;
  }

  if (!requests.length) {
    requestContainer.innerHTML =
      '<p style="color: var(--muted); margin: 0;">Nenhuma solicitação cadastrada na API ainda.</p>';
    return;
  }

  const statusLabels = {
    pendente: "Em análise",
    aprovado: "Aprovado",
    recusado: "Não aprovado",
  };

  requestContainer.innerHTML = requests
    .slice()
    .reverse()
    .map(
      (req) => `
      <div class="req-box">
        <dl>
          <div><dt>Protocolo</dt><dd>#${String(req.id).padStart(5, "0")}</dd></div>
          <div><dt>Empresa</dt><dd>${req.companyName || "—"}</dd></div>
          <div><dt>CNPJ</dt><dd>${req.cnpj || "—"}</dd></div>
          <div><dt>Responsável</dt><dd>${req.responsibleName || "—"}</dd></div>
          <div><dt>WhatsApp</dt><dd>${req.whatsapp || "—"}</dd></div>
          <div><dt>Cidade/UF</dt><dd>${req.cityState || "—"}</dd></div>
          <div><dt>Status</dt><dd>${statusLabels[req.status] || req.status || "—"}</dd></div>
        </dl>
        <div class="admin-actions" style="margin-top: 0.9rem;">
          <button type="button" class="btn btn--cta btn--sm" data-id="${req.id}" data-set-status="aprovado">Aprovar</button>
          <button type="button" class="btn btn--navy btn--sm" data-id="${req.id}" data-set-status="pendente">Marcar Pendente</button>
          <button type="button" class="btn btn--ghost btn--sm" data-id="${req.id}" data-set-status="recusado">Recusar</button>
          <button type="button" class="btn btn--ghost btn--sm" data-delete-id="${req.id}">Excluir</button>
        </div>
      </div>
    `
    )
    .join("");

  requestContainer.querySelectorAll("[data-set-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const status = btn.dataset.setStatus;
      await fetch(`/api/access-requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      touchSession();
      renderRequests();
    });
  });

  requestContainer.querySelectorAll("[data-delete-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteId;
      await fetch(`/api/access-requests/${id}`, { method: "DELETE" });
      touchSession();
      renderRequests();
    });
  });
}

function renderView() {
  const session = getValidSession();
  const isAuth = Boolean(session);
  loginView.hidden = isAuth;
  dashboardView.hidden = !isAuth;

  if (isAuth) {
    renderRequests();
    const minsLeft = Math.max(1, Math.ceil((session.expiresAt - Date.now()) / 60000));
    sessionInfo.textContent = `Sessão expira em ~${minsLeft} min de inatividade.`;
  }
}

togglePassBtn.addEventListener("click", () => {
  passInput.type = passInput.type === "password" ? "text" : "password";
});

logoutBtn.addEventListener("click", logout);

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearError();

  const lock = getLockoutState();
  if (lock.until && Date.now() < lock.until) {
    const secs = Math.ceil((lock.until - Date.now()) / 1000);
    showError(`Muitas tentativas inválidas. Aguarde ${secs}s para tentar novamente.`);
    return;
  }

  const username = document.getElementById("admin-user").value.trim();
  const password = passInput.value;

  if (!username || !password) {
    showError("Informe operador e senha.");
    return;
  }

  loginSubmit.disabled = true;
  loginSubmit.textContent = "Verificando…";

  try {
    const derived = await derivePasswordHash(password);
    const expected = hexToBytes(HASH_HEX);
    const valid = username === ADMIN_USER && constantTimeEqual(derived, expected);

    if (!valid) {
      const fails = (lock.fails || 0) + 1;
      const waitMs = fails >= 3 ? Math.min(10 * 60 * 1000, 30000 * 2 ** (fails - 3)) : 0;
      setLockoutState({ fails, until: waitMs ? Date.now() + waitMs : 0 });
      showError(
        waitMs
          ? `Credenciais inválidas. Bloqueado por ${Math.ceil(waitMs / 1000)}s.`
          : "Credenciais inválidas."
      );
      return;
    }

    setLockoutState({ fails: 0, until: 0 });
    createSession();
    renderView();
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = "Autenticar";
  }
});

renderView();
