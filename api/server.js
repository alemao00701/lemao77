const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const ROOT_DIR = path.resolve(__dirname, "..");
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "db.json");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function readDb() {
  try {
    if (!fs.existsSync(DB_PATH)) {
      const initial = { nextId: 1, requests: [] };
      fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2), "utf-8");
      return initial;
    }
    return JSON.parse(fs.readFileSync(DB_PATH, "utf-8"));
  } catch {
    return { nextId: 1, requests: [] };
  }
}

function writeDb(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), "utf-8");
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(reqPath, res) {
  const routeFiles = {
    "/": "index.html",
    "/admin": "admin.html",
  };
  const relativePath = routeFiles[pathnameFrom(reqPath)] || reqPath.replace(/^\/+/, "");
  const fullPath = path.resolve(ROOT_DIR, relativePath);
  const relativeFullPath = path.relative(ROOT_DIR, fullPath);

  if (relativeFullPath.startsWith("..") || path.isAbsolute(relativeFullPath)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
}

function pathnameFrom(reqPath) {
  return reqPath === "/admin/" ? "/admin" : reqPath;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  // Health check used by hosting platforms such as Railway.
  if (req.method === "GET" && pathname === "/health") {
    return sendJson(res, 200, { ok: true });
  }

  // GET /api/access-requests
  if (req.method === "GET" && pathname === "/api/access-requests") {
    const db = readDb();
    const idParam = url.searchParams.get("id");
    const cnpjParam = url.searchParams.get("cnpj");

    if (idParam || cnpjParam) {
      const found = db.requests.find(
        (r) =>
          (idParam && String(r.id) === String(idParam)) ||
          (cnpjParam && r.cnpj === cnpjParam)
      );
      if (!found) return sendJson(res, 404, { error: "Solicitação não encontrada." });
      return sendJson(res, 200, found);
    }

    return sendJson(res, 200, { requests: db.requests });
  }

  // POST /api/access-requests
  if (req.method === "POST" && pathname === "/api/access-requests") {
    try {
      const body = await readBody(req);
      const db = readDb();

      const existing = db.requests.find((r) => r.cnpj === body.cnpj);
      if (existing) {
        return sendJson(res, 200, {
          id: existing.id,
          cnpj: existing.cnpj,
          status: existing.status,
          duplicate: true,
        });
      }

      const now = new Date();
      const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
      const randPart = String(Math.floor(100000 + Math.random() * 900000));
      const protocolId = `SWF-${datePart}-${randPart}`;

      const record = {
        id: protocolId,
        cnpj: String(body.cnpj || "").trim(),
        companyName: String(body.companyName || "").trim(),
        responsibleName: String(body.responsibleName || "").trim(),
        whatsapp: String(body.whatsapp || "").trim(),
        cityState: String(body.cityState || "").trim(),
        status: "pendente",
        createdAt: new Date().toISOString(),
      };

      db.requests.push(record);
      writeDb(db);

      return sendJson(res, 201, {
        id: record.id,
        cnpj: record.cnpj,
        status: record.status,
        duplicate: false,
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || "Requisição inválida." });
    }
  }

  // PATCH /api/access-requests/:id
  if (req.method === "PATCH" && pathname.startsWith("/api/access-requests/")) {
    const id = pathname.split("/").pop();
    try {
      const body = await readBody(req);
      const db = readDb();
      const idx = db.requests.findIndex((r) => String(r.id) === String(id));
      if (idx === -1) return sendJson(res, 404, { error: "Solicitação não encontrada." });

      if (["pendente", "aprovado", "recusado"].includes(body.status)) {
        db.requests[idx].status = body.status;
        db.requests[idx].updatedAt = new Date().toISOString();
        writeDb(db);
      }

      return sendJson(res, 200, db.requests[idx]);
    } catch (err) {
      return sendJson(res, 400, { error: err.message || "Requisição inválida." });
    }
  }

  // DELETE /api/access-requests/:id
  if (req.method === "DELETE" && pathname.startsWith("/api/access-requests/")) {
    const id = pathname.split("/").pop();
    const db = readDb();
    const before = db.requests.length;
    db.requests = db.requests.filter((r) => String(r.id) !== String(id));
    if (db.requests.length === before) {
      return sendJson(res, 404, { error: "Solicitação não encontrada." });
    }
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  // Arquivos estáticos
  serveStatic(pathname, res);
});

server.listen(PORT, () => {
  console.log(`Servidor Swifit rodando em http://localhost:${PORT}`);
});
