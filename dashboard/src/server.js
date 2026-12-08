import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import multer from "multer";
import pg from "pg";
import { Server as SocketServer } from "socket.io";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const httpServer = http.createServer(app);
const io = new SocketServer(httpServer, { path: "/socket.io", maxHttpBufferSize: 1e6, pingInterval: 25000, pingTimeout: 20000 });
const port = Number(process.env.PORT || 3000);
const sessionSecret = process.env.SESSION_SECRET || "";
const cookieName = "r3_dashboard_session";
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3098").replace(/\/+$/, "");
const pool = new Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || "r3_dashboard",
  user: process.env.PGUSER || "r3_dashboard",
  password: process.env.PGPASSWORD || "",
  max: 10,
  idleTimeoutMillis: 30000,
});

if (sessionSecret.length < 32) {
  throw new Error("SESSION_SECRET precisa ter pelo menos 32 caracteres.");
}

app.disable("x-powered-by");
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 0));
app.use(helmet());
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: false, limit: "256kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "../public"), { index: "index.html" }));

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const decryptClientAttachment = (contents, accountId) => {
  const buffer = Buffer.from(contents);
  if (buffer.length < 4 || buffer.subarray(0, 4).toString("ascii") !== "HTDE") return buffer;
  const key = crypto.createHash("sha256").update(String(accountId)).digest();
  const data = Buffer.allocUnsafe(buffer.length - 4);
  for (let i = 4; i < buffer.length; i += 1) data[i - 4] = buffer[i] ^ key[(i - 4) % key.length];
  return data;
};
const clean = (value, max = 500) => String(value ?? "").trim().slice(0, max);
const formValue = (req, key, max = 500) => clean(req.body?.[key] ?? req.query?.[key] ?? "", max);
const ok = (res, data = {}) => res.json({ success: true, ...data });
const fail = (res, error, status = 400, code) =>
  res.status(status).json({ success: false, error, ...(code ? { code } : {}) });

async function initialize() {
  const schema = await fs.readFile(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);

  const accountName = clean(process.env.BOOTSTRAP_ACCOUNT_NAME || "R3 Tech", 120);
  const slug = "r3-tech";
  const account = await pool.query(
    "INSERT INTO accounts (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING RETURNING id",
    [slug, accountName]
  );
  if (!account.rowCount) {
    account.rows.push((await pool.query("SELECT id FROM accounts WHERE slug = $1", [slug])).rows[0]);
  }

  const email = clean(process.env.BOOTSTRAP_EMAIL, 254).toLowerCase();
  const password = process.env.BOOTSTRAP_PASSWORD || "";
  if (!email || password.length < 14 || password === "REPLACE_BEFORE_FIRST_START") {
    throw new Error("Configure BOOTSTRAP_EMAIL e uma BOOTSTRAP_PASSWORD forte antes de iniciar.");
  }

  const existing = await pool.query("SELECT id FROM users WHERE account_id = $1 AND email = $2", [account.rows[0].id, email]);
  if (!existing.rowCount) {
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      "INSERT INTO users (account_id, email, display_name, password_hash, role) VALUES ($1, $2, $3, $4, 'owner')",
      [account.rows[0].id, email, "Administrador R3", hash]
    );
  }
}

function issueSession(user) {
  return jwt.sign(
    { sub: user.id, accountId: user.account_id, role: user.role, email: user.email },
    sessionSecret,
    { expiresIn: "8h", issuer: "r3-suporte-remoto-dashboard", audience: "r3-dashboard" }
  );
}

async function authenticate(req, res, next) {
  const token = req.cookies?.[cookieName];
  if (!token) return fail(res, "Sessão necessária.", 401);
  try {
    const claims = jwt.verify(token, sessionSecret, {
      issuer: "r3-suporte-remoto-dashboard",
      audience: "r3-dashboard",
    });
    const result = await pool.query(
      "SELECT id, account_id, email, display_name, role FROM users WHERE id = $1 AND account_id = $2 AND active = true",
      [claims.sub, claims.accountId]
    );
    if (!result.rowCount) return fail(res, "Sessão expirada. Entre novamente.", 401);
    req.actor = {
      sub: result.rows[0].id,
      accountId: result.rows[0].account_id,
      email: result.rows[0].email,
      name: result.rows[0].display_name,
      role: result.rows[0].role,
    };
    return next();
  } catch {
    return fail(res, "Sessão expirada. Entre novamente.", 401);
  }
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const compatibilityApiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });
const ticketLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
const liveDevices = new Map();
const adminCookie = (header = "") => Object.fromEntries(header.split(";").map((part) => {
  const index = part.indexOf("=");
  return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
}));
const canManage = (role) => ["owner", "admin", "technician"].includes(role);
const audit = (accountId, userId, event, subject = "") =>
  pool.query("INSERT INTO audit_events (account_id, user_id, event, subject) VALUES ($1, $2, $3, $4)", [accountId, userId || null, event, clean(subject, 200)]);
const deviceForKey = async (accountId, deviceId, key) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId || "") || !deviceId || !key) return null;
  const result = await pool.query(
    "SELECT id, account_id, device_id, device_name FROM devices WHERE account_id = $1 AND device_id = $2 AND device_key_hash = $3",
    [accountId, deviceId, sha256(key)]
  );
  return result.rows[0] || null;
};
const deviceByKey = async (deviceId, key) => {
  if (!deviceId || !key) return null;
  const result = await pool.query(
    "SELECT id, account_id, device_id, device_name FROM devices WHERE device_id = $1 AND device_key_hash = $2 LIMIT 2",
    [deviceId, sha256(key)]
  );
  return result.rowCount === 1 ? result.rows[0] : null;
};

app.get("/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "r3-suporte-remoto-dashboard" });
  } catch {
    res.status(503).json({ ok: false });
  }
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
  const email = clean(req.body?.email, 254).toLowerCase();
  const password = String(req.body?.password ?? "");
  const result = await pool.query(
    "SELECT id, account_id, email, display_name, password_hash, role FROM users WHERE email = $1 AND active = true LIMIT 1",
    [email]
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return fail(res, "E-mail ou senha inválidos.", 401);
  }
  res.cookie(cookieName, issueSession(user), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 8 * 60 * 60 * 1000,
  });
  return ok(res, { user: { email: user.email, name: user.display_name, role: user.role } });
});

app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie(cookieName, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/" });
  return ok(res);
});

app.get("/api/auth/me", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT email, display_name, role FROM users WHERE id = $1 AND account_id = $2 AND active = true",
    [req.actor.sub, req.actor.accountId]
  );
  if (!result.rowCount) return fail(res, "Usuário não encontrado.", 401);
  const user = result.rows[0];
  return ok(res, { user: { email: user.email, name: user.display_name, role: user.role } });
});

app.get("/api/users", authenticate, async (req, res) => {
  if (!canManage(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const result = await pool.query(
    "SELECT id, email, display_name, role, active, created_at FROM users WHERE account_id = $1 ORDER BY display_name, email",
    [req.actor.accountId]
  );
  return ok(res, { users: result.rows });
});

app.post("/api/users", authenticate, async (req, res) => {
  if (!["owner", "admin"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const email = clean(req.body?.email, 254).toLowerCase();
  const name = clean(req.body?.name, 120);
  const password = String(req.body?.password || "");
  const role = clean(req.body?.role, 20);
  if (!email.includes("@") || !name || password.length < 14 || !["admin", "technician", "viewer"].includes(role)) {
    return fail(res, "Informe nome, e-mail válido, senha com pelo menos 14 caracteres e perfil permitido.");
  }
  const hash = await bcrypt.hash(password, 12);
  try {
    const result = await pool.query(
      "INSERT INTO users (account_id, email, display_name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, display_name, role, active, created_at",
      [req.actor.accountId, email, name, hash, role]
    );
    await audit(req.actor.accountId, req.actor.sub, "user.created", email);
    return ok(res, { user: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") return fail(res, "Já existe um usuário com esse e-mail.", 409);
    throw error;
  }
});

app.patch("/api/users/:id", authenticate, async (req, res) => {
  if (!["owner", "admin"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const role = clean(req.body?.role, 20);
  const active = req.body?.active;
  if (role && !["admin", "technician", "viewer"].includes(role)) return fail(res, "Perfil inválido.");
  if (typeof active !== "boolean" && !role) return fail(res, "Nenhuma alteração informada.");
  if (req.params.id === req.actor.sub && active === false) return fail(res, "Não é possível desativar a própria conta.");
  const target = await pool.query("SELECT id, role, active FROM users WHERE account_id = $1 AND id = $2", [req.actor.accountId, req.params.id]);
  if (!target.rowCount) return fail(res, "Usuário não encontrado.", 404);
  if (target.rows[0].role === "owner" && req.actor.role !== "owner") return fail(res, "Somente o proprietário pode alterar outro proprietário.", 403);
  if (target.rows[0].role === "owner" && active === false) {
    const owners = await pool.query("SELECT count(*)::int AS total FROM users WHERE account_id = $1 AND role = 'owner' AND active = true", [req.actor.accountId]);
    if (owners.rows[0].total <= 1) return fail(res, "A conta precisa manter ao menos um proprietário ativo.");
  }
  const result = await pool.query(
    "UPDATE users SET role = COALESCE(NULLIF($3, ''), role), active = COALESCE($4, active) WHERE account_id = $1 AND id = $2 RETURNING id, email, display_name, role, active",
    [req.actor.accountId, req.params.id, role, typeof active === "boolean" ? active : null]
  );
  if (!result.rowCount) return fail(res, "Usuário não encontrado.", 404);
  await audit(req.actor.accountId, req.actor.sub, "user.updated", result.rows[0].email);
  return ok(res, { user: result.rows[0] });
});

app.get("/api/groups", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT group_name AS name, count(*)::int AS devices FROM devices WHERE account_id = $1 AND group_name <> '' GROUP BY group_name ORDER BY group_name",
    [req.actor.accountId]
  );
  return ok(res, { groups: result.rows });
});

app.get("/api/account", authenticate, async (req, res) => {
  const result = await pool.query("SELECT name, support_email, phone_number, portal_slug FROM accounts WHERE id = $1", [req.actor.accountId]);
  return ok(res, { account: result.rows[0] || {} });
});

app.patch("/api/account", authenticate, async (req, res) => {
  if (!["owner", "admin"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const values = [
    clean(req.body?.name, 120),
    clean(req.body?.support_email, 254).toLowerCase(),
    clean(req.body?.phone_number, 40),
    clean(req.body?.portal_slug, 80),
  ];
  if (!values[0] || (values[1] && !values[1].includes("@"))) return fail(res, "Informe o nome da conta e um e-mail de suporte válido.");
  const result = await pool.query(
    "UPDATE accounts SET name = $2, support_email = $3, phone_number = $4, portal_slug = $5 WHERE id = $1 RETURNING name, support_email, phone_number, portal_slug",
    [req.actor.accountId, ...values]
  );
  await audit(req.actor.accountId, req.actor.sub, "account.branding.updated", values[0]);
  return ok(res, { account: result.rows[0] });
});

app.get("/api/dashboard/summary", authenticate, async (req, res) => {
  const [devices, tickets, recent] = await Promise.all([
    pool.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'online')::int AS online FROM devices WHERE account_id = $1", [req.actor.accountId]),
    pool.query("SELECT count(*) FILTER (WHERE status IN ('open', 'in_progress', 'waiting'))::int AS open FROM tickets WHERE account_id = $1", [req.actor.accountId]),
    pool.query("SELECT id, subject, status, priority, device_name, updated_at FROM tickets WHERE account_id = $1 ORDER BY updated_at DESC LIMIT 5", [req.actor.accountId]),
  ]);
  return ok(res, { devices: devices.rows[0], tickets: tickets.rows[0], recent_tickets: recent.rows });
});

app.get("/api/devices", authenticate, async (req, res) => {
  const search = `%${clean(req.query.search, 100)}%`;
  const result = await pool.query(
    "SELECT device_id, device_name, computer_name, os, group_name, status, last_seen, created_at FROM devices WHERE account_id = $1 AND (device_name ILIKE $2 OR device_id ILIKE $2 OR group_name ILIKE $2) ORDER BY device_name, device_id LIMIT 500",
    [req.actor.accountId, search]
  );
  return ok(res, { devices: result.rows });
});

app.patch("/api/devices/:deviceId", authenticate, async (req, res) => {
  if (!["owner", "admin", "technician"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const name = clean(req.body?.name, 120);
  const group = clean(req.body?.group, 120);
  const result = await pool.query(
    "UPDATE devices SET device_name = COALESCE(NULLIF($3, ''), device_name), group_name = $4, updated_at = now() WHERE account_id = $1 AND device_id = $2 RETURNING device_id, device_name, group_name",
    [req.actor.accountId, clean(req.params.deviceId, 128), name, group]
  );
  if (!result.rowCount) return fail(res, "Dispositivo não encontrado.", 404);
  return ok(res, { device: result.rows[0] });
});

app.get("/api/invites", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT id, invite_type, max_uses, uses, expires_at, created_at FROM invites WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100",
    [req.actor.accountId]
  );
  return ok(res, { invites: result.rows });
});

app.post("/api/invites", authenticate, async (req, res) => {
  if (!["owner", "admin"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const maxUses = Math.max(1, Math.min(100, Number(req.body?.max_uses || 1)));
  const days = Math.max(1, Math.min(90, Number(req.body?.expires_in_days || 7)));
  const code = crypto.randomBytes(12).toString("hex").toUpperCase();
  const enrollmentToken = crypto.randomBytes(32).toString("base64url");
  const result = await pool.query(
    "INSERT INTO invites (account_id, code_hash, enrollment_token_hash, max_uses, expires_at, created_by) VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 day'), $6) RETURNING id, invite_type, max_uses, uses, expires_at, created_at",
    [req.actor.accountId, sha256(code), sha256(enrollmentToken), maxUses, days, req.actor.sub]
  );
  return ok(res, { invite: result.rows[0], invite_code: code });
});

app.get("/api/tickets", authenticate, async (req, res) => {
  const status = clean(req.query.status, 30);
  const params = [req.actor.accountId];
  let filter = "";
  if (status) {
    params.push(status);
    filter = " AND status = $2";
  }
  const result = await pool.query(
    `SELECT id, device_id, device_name, requester_name, requester_email, subject, priority, status, assigned_to, created_at, updated_at FROM tickets WHERE account_id = $1${filter} ORDER BY updated_at DESC LIMIT 500`,
    params
  );
  return ok(res, { tickets: result.rows });
});

app.patch("/api/tickets/:id", authenticate, async (req, res) => {
  if (!["owner", "admin", "technician"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const status = clean(req.body?.status, 20);
  const priority = clean(req.body?.priority, 20);
  const allowedStatus = ["open", "in_progress", "waiting", "resolved", "closed"];
  const allowedPriority = ["low", "normal", "high", "urgent"];
  if (status && !allowedStatus.includes(status)) return fail(res, "Status inválido.");
  if (priority && !allowedPriority.includes(priority)) return fail(res, "Prioridade inválida.");
  const result = await pool.query(
    "UPDATE tickets SET status = COALESCE(NULLIF($3, ''), status), priority = COALESCE(NULLIF($4, ''), priority), updated_at = now() WHERE account_id = $1 AND id = $2 RETURNING id, status, priority",
    [req.actor.accountId, Number(req.params.id), status, priority]
  );
  if (!result.rowCount) return fail(res, "Chamado não encontrado.", 404);
  return ok(res, { ticket: result.rows[0] });
});

app.get("/api/tickets/:id/messages", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT m.id, m.author_kind, m.author_name, m.body, m.internal, m.created_at FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id AND t.account_id = m.account_id WHERE m.account_id = $1 AND t.id = $2 AND (m.internal = false OR $3 = true) ORDER BY m.created_at",
    [req.actor.accountId, Number(req.params.id), canManage(req.actor.role)]
  );
  return ok(res, { messages: result.rows });
});

app.post("/api/tickets/:id/messages", authenticate, async (req, res) => {
  if (!canManage(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const body = clean(req.body?.body, 8000);
  if (!body) return fail(res, "Escreva uma mensagem.");
  const internal = req.body?.internal === true;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ticket = await client.query("SELECT id FROM tickets WHERE account_id = $1 AND id = $2 FOR UPDATE", [req.actor.accountId, Number(req.params.id)]);
    if (!ticket.rowCount) {
      await client.query("ROLLBACK");
      return fail(res, "Chamado não encontrado.", 404);
    }
    const user = await client.query("SELECT display_name FROM users WHERE id = $1 AND account_id = $2", [req.actor.sub, req.actor.accountId]);
    const message = await client.query(
      "INSERT INTO ticket_messages (account_id, ticket_id, author_kind, author_name, body, internal) VALUES ($1, $2, 'technician', $3, $4, $5) RETURNING id, author_kind, author_name, body, internal, created_at",
      [req.actor.accountId, Number(req.params.id), user.rows[0]?.display_name || req.actor.email, body, internal]
    );
    await client.query("UPDATE tickets SET status = CASE WHEN status IN ('resolved', 'closed') THEN 'in_progress' ELSE status END, updated_at = now() WHERE account_id = $1 AND id = $2", [req.actor.accountId, Number(req.params.id)]);
    await client.query("COMMIT");
    await audit(req.actor.accountId, req.actor.sub, internal ? "ticket.internal_note" : "ticket.reply", String(req.params.id));
    return ok(res, { message: message.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.get("/api/tickets/:id/attachments/:attachmentId", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT file_name, content_type, contents, account_id FROM ticket_attachments WHERE account_id = $1 AND ticket_id = $2 AND id = $3",
    [req.actor.accountId, Number(req.params.id), req.params.attachmentId]
  );
  if (!result.rowCount) return fail(res, "Anexo não encontrado.", 404);
  const row = result.rows[0];
  res.setHeader("Content-Type", row.content_type);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(decryptClientAttachment(row.contents, row.account_id));
});

app.get("/api/customer-attachments/:token", async (req, res) => {
  try {
    const claims = jwt.verify(req.params.token, sessionSecret, {
      issuer: "r3-suporte-remoto-dashboard",
      audience: "r3-ticket-attachment",
    });
    const result = await pool.query(
      "SELECT file_name, contents, account_id FROM ticket_attachments WHERE account_id = $1 AND ticket_id = $2 AND id = $3",
      [claims.accountId, claims.ticketId, claims.attachmentId]
    );
    if (!result.rowCount) return fail(res, "Anexo não encontrado ou link expirado.", 404);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(result.rows[0].file_name)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(decryptClientAttachment(result.rows[0].contents, result.rows[0].account_id));
  } catch {
    return fail(res, "Link do anexo expirado ou inválido.", 401);
  }
});

app.get("/api/tickets/:id/attachments", authenticate, async (req, res) => {
  const result = await pool.query(
    "SELECT id, file_name, content_type, octet_length(contents)::int AS size, created_at FROM ticket_attachments WHERE account_id = $1 AND ticket_id = $2 ORDER BY created_at",
    [req.actor.accountId, Number(req.params.id)]
  );
  return ok(res, { attachments: result.rows });
});

app.post("/api/devices/:deviceId/easy-access", authenticate, async (req, res) => {
  if (!["owner", "admin"].includes(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const deviceId = clean(req.params.deviceId, 128);
  const purpose = clean(req.body?.purpose, 300);
  const minutes = Number(req.body?.expires_in_minutes || 15);
  if (!purpose || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return fail(res, "Informe o motivo e um prazo de 1 a 60 minutos.");
  const exists = await pool.query("SELECT 1 FROM devices WHERE account_id = $1 AND device_id = $2", [req.actor.accountId, deviceId]);
  if (!exists.rowCount) return fail(res, "Dispositivo não encontrado.", 404);
  const token = crypto.randomBytes(24).toString("hex");
  await pool.query(
    "INSERT INTO easy_access_tokens (account_id, device_id, token_hash, purpose, authorized_by, expires_at) VALUES ($1, $2, $3, $4, $5, now() + ($6 * interval '1 minute'))",
    [req.actor.accountId, deviceId, sha256(token), purpose, req.actor.sub, minutes]
  );
  await audit(req.actor.accountId, req.actor.sub, "device.easy_access.created", deviceId);
  return ok(res, { token, expires_in_minutes: minutes });
});

app.get("/api/audit", authenticate, async (req, res) => {
  if (!canManage(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const result = await pool.query(
    "SELECT e.event, e.subject, e.created_at, u.email FROM audit_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.account_id = $1 ORDER BY e.created_at DESC LIMIT 200",
    [req.actor.accountId]
  );
  return ok(res, { events: result.rows });
});

app.get("/api/support-logs", authenticate, async (req, res) => {
  if (!canManage(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const result = await pool.query(
    "SELECT id, device_id, app_version, platform, file_name, created_at FROM support_logs WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100",
    [req.actor.accountId]
  );
  return ok(res, { logs: result.rows });
});

app.get("/api/support-logs/:id", authenticate, async (req, res) => {
  if (!canManage(req.actor.role)) return fail(res, "Sem permissão.", 403);
  const result = await pool.query(
    "SELECT file_name, contents FROM support_logs WHERE account_id = $1 AND id = $2",
    [req.actor.accountId, req.params.id]
  );
  if (!result.rowCount) return fail(res, "Arquivo de suporte não encontrado.", 404);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", "attachment; filename=\"logs.zip\"");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(result.rows[0].contents);
});

app.post("/api", (req, res, next) => {
  if (clean(req.query.action, 80) === "submitTicket") return ticketLimiter(req, res, next);
  return next();
});

app.all("/api", (req, res, next) => {
  if (req.is("multipart/form-data")) return upload.single("file")(req, res, next);
  return next();
}, compatibilityApiLimiter, async (req, res) => {
  try {
    const action = clean(req.query.action, 80);
    if (action === "validateInvite" && req.method === "GET") {
      const code = formValue(req, "invite_code").toUpperCase();
      const result = await pool.query(
        "SELECT i.id, i.enrollment_token_hash, i.invite_type, a.id AS dashboard_user_id, a.name AS account_name FROM invites i JOIN accounts a ON a.id = i.account_id WHERE i.code_hash = $1 AND i.expires_at > now() AND i.uses < i.max_uses",
        [sha256(code)]
      );
      if (!result.rowCount) return fail(res, "Convite inválido ou expirado.", 404);
      const enrollmentToken = crypto.randomBytes(32).toString("base64url");
      await pool.query("UPDATE invites SET enrollment_token_hash = $2 WHERE id = $1", [result.rows[0].id, sha256(enrollmentToken)]);
      const row = result.rows[0];
      return ok(res, { invite: { enrollment_token: enrollmentToken, dashboard_user_id: row.dashboard_user_id, invite_type: row.invite_type, account_name: row.account_name } });
    }

    if (action === "registerDevice" && req.method === "POST") {
      const code = formValue(req, "invite_code").toUpperCase();
      const enrollmentToken = formValue(req, "enrollment_token");
      const deviceId = formValue(req, "device_id");
      if (!code || !enrollmentToken || !deviceId) return fail(res, "Dados de vínculo incompletos.");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const invite = await client.query(
          "SELECT i.*, a.name AS account_name FROM invites i JOIN accounts a ON a.id = i.account_id WHERE i.code_hash = $1 AND i.enrollment_token_hash = $2 AND i.expires_at > now() FOR UPDATE",
          [sha256(code), sha256(enrollmentToken)]
        );
        if (!invite.rowCount) {
          await client.query("ROLLBACK");
          return fail(res, "Convite inválido ou expirado.", 403);
        }
        const row = invite.rows[0];
        const existing = await client.query("SELECT 1 FROM devices WHERE account_id = $1 AND device_id = $2", [row.account_id, deviceId]);
        if (!existing.rowCount && row.uses >= row.max_uses) {
          await client.query("ROLLBACK");
          return fail(res, "Limite de uso do convite atingido.", 403, "device_limit");
        }
        let deviceKey = formValue(req, "device_key");
        if (!deviceKey) deviceKey = crypto.randomBytes(32).toString("base64url");
        await client.query(
          "INSERT INTO devices (account_id, device_id, device_name, computer_name, os, mac_address, device_key_hash, status, last_seen) VALUES ($1, $2, $3, $4, $5, $6, $7, 'offline', NULL) ON CONFLICT (account_id, device_id) DO UPDATE SET device_name = EXCLUDED.device_name, computer_name = EXCLUDED.computer_name, os = EXCLUDED.os, mac_address = EXCLUDED.mac_address, device_key_hash = EXCLUDED.device_key_hash, status = 'offline', last_seen = NULL, updated_at = now()",
          [row.account_id, deviceId, formValue(req, "device_name", 120), formValue(req, "computer_name", 120), formValue(req, "os", 80), formValue(req, "mac_address", 80), sha256(deviceKey)]
        );
        if (!existing.rowCount) await client.query("UPDATE invites SET uses = uses + 1 WHERE id = $1", [row.id]);
        await client.query("COMMIT");
        return ok(res, { dashboard_user_id: row.account_id, account_name: row.account_name, device_key: deviceKey, deployment_settings: {} });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    if (action === "submitTicket" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const deviceId = formValue(req, "device_id");
      const device = await deviceForKey(accountId, deviceId, formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const subject = formValue(req, "subject", 200);
      const description = formValue(req, "description", 8000);
      if (!subject || !description) return fail(res, "Assunto e descrição são obrigatórios.");
      const priority = ["low", "normal", "high", "urgent"].includes(formValue(req, "priority")) ? formValue(req, "priority") : "normal";
      const ticket = await pool.query(
        "INSERT INTO tickets (account_id, device_id, device_name, requester_name, requester_email, subject, description, priority) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        [accountId, deviceId, device.device_name, formValue(req, "user_name", 120), formValue(req, "user_email", 254), subject, description, priority]
      );
      await pool.query(
        "INSERT INTO ticket_messages (account_id, ticket_id, author_kind, author_name, body) VALUES ($1, $2, 'customer', $3, $4)",
        [accountId, ticket.rows[0].id, formValue(req, "user_name", 120), description]
      );
      return ok(res, { ticket_id: Number(ticket.rows[0].id), ticket_number: Number(ticket.rows[0].id) });
    }

    if (action === "getShareInvite" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const device = await deviceForKey(accountId, formValue(req, "device_id"), formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const code = crypto.randomBytes(12).toString("hex").toUpperCase();
      const enrollmentToken = crypto.randomBytes(32).toString("base64url");
      await pool.query(
        "INSERT INTO invites (account_id, code_hash, enrollment_token_hash, invite_type, max_uses, expires_at) VALUES ($1, $2, $3, 'share', 1, now() + interval '15 minutes')",
        [accountId, sha256(code), sha256(enrollmentToken)]
      );
      return ok(res, { invite_code: code, expires_in_minutes: 15 });
    }

    if (action === "getNetworkSettingsByInvite" && req.method === "GET") {
      const code = formValue(req, "invite_code").toUpperCase();
      const invite = await pool.query("SELECT id FROM invites WHERE code_hash = $1 AND expires_at > now() AND uses < max_uses", [sha256(code)]);
      if (!invite.rowCount) return fail(res, "Convite inválido ou expirado.", 404);
      return ok(res, { network_type: "hoptodesk" });
    }

    if (["checkEasyAccess", "verifyEasyAccess"].includes(action) && req.method === "POST") {
      const token = clean(req.body?.token, 128);
      const deviceId = clean(req.body?.device_id, 128);
      const result = await pool.query(
        "SELECT e.account_id, e.device_id, e.purpose, e.expires_at, u.email, u.display_name FROM easy_access_tokens e LEFT JOIN users u ON u.id = e.authorized_by WHERE e.token_hash = $1 AND e.device_id = $2 AND e.revoked_at IS NULL AND e.expires_at > now() ORDER BY e.created_at DESC LIMIT 1",
        [sha256(token), deviceId]
      );
      const valid = Boolean(result.rowCount);
      if (action === "checkEasyAccess") return res.json({ ok: valid });
      if (!valid) return res.json({ ok: false });
      const row = result.rows[0];
      return res.json({
        ok: true,
        dashboard_user_id: row.account_id,
        authorized_by: { email: row.email || "", name: row.display_name || "Administrador R3" },
        purpose: row.purpose,
      });
    }

    if (action === "getCustomerConversation" && req.method === "POST") {
      const device = await deviceByKey(formValue(req, "device_id"), formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const result = await pool.query(
        "SELECT m.id, m.author_kind, m.author_name, m.body, m.body AS message, CASE WHEN m.author_kind = 'customer' THEN 1 ELSE 0 END AS is_customer, m.created_at FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id AND t.account_id = m.account_id WHERE t.account_id = $1 AND t.device_id = $2 AND t.id = $3 AND m.internal = false ORDER BY m.created_at",
        [device.account_id, device.device_id, Number(formValue(req, "ticket_id"))]
      );
      return ok(res, { messages: result.rows });
    }

    if (action === "getAttachments" && req.method === "POST") {
      const device = await deviceByKey(formValue(req, "device_id"), formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const ticketId = Number(formValue(req, "ticket_id"));
      const ticket = await pool.query("SELECT id FROM tickets WHERE account_id = $1 AND device_id = $2 AND id = $3", [device.account_id, device.device_id, ticketId]);
      if (!ticket.rowCount) return fail(res, "Chamado não encontrado.", 404);
      const result = await pool.query(
        "SELECT id, file_name, content_type, octet_length(contents)::int AS size, created_at FROM ticket_attachments WHERE account_id = $1 AND ticket_id = $2 ORDER BY created_at",
        [device.account_id, ticketId]
      );
      const attachments = result.rows.map((file) => {
        const token = jwt.sign({
          accountId: device.account_id,
          deviceId: device.device_id,
          ticketId,
          attachmentId: file.id,
        }, sessionSecret, {
          expiresIn: "10m",
          issuer: "r3-suporte-remoto-dashboard",
          audience: "r3-ticket-attachment",
        });
        return {
          file_name: file.file_name,
          file_size: Math.max(0, file.size - 4),
          download_url: publicBaseUrl + "/api/customer-attachments/" + token,
          created_at: file.created_at,
        };
      });
      return ok(res, { attachments });
    }

    if (action === "addCustomerReply" && req.method === "POST") {
      const device = await deviceByKey(formValue(req, "device_id"), formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const ticketId = Number(formValue(req, "ticket_id"));
      const message = formValue(req, "message", 8000);
      if (!message) return fail(res, "Mensagem vazia.");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const ticket = await client.query("SELECT id FROM tickets WHERE account_id = $1 AND device_id = $2 AND id = $3 FOR UPDATE", [device.account_id, device.device_id, ticketId]);
        if (!ticket.rowCount) {
          await client.query("ROLLBACK");
          return fail(res, "Chamado não encontrado.", 404);
        }
        await client.query(
          "INSERT INTO ticket_messages (account_id, ticket_id, author_kind, author_name, body) VALUES ($1, $2, 'customer', 'Cliente', $3)",
          [device.account_id, ticketId, message]
        );
        const updated = await client.query(
          "UPDATE tickets SET status = CASE WHEN status IN ('resolved', 'closed') THEN 'open' ELSE status END, updated_at = now() WHERE account_id = $1 AND id = $2 RETURNING status",
          [device.account_id, ticketId]
        );
        await client.query("COMMIT");
        return ok(res, { reopened: updated.rows[0].status === "open" });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    if (action === "customerUploadAttachment" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const device = await deviceForKey(accountId, formValue(req, "device_id"), formValue(req, "device_key"));
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const ticketId = Number(formValue(req, "ticket_id"));
      const ticket = await pool.query("SELECT id FROM tickets WHERE account_id = $1 AND device_id = $2 AND id = $3", [accountId, device.device_id, ticketId]);
      if (!ticket.rowCount) return fail(res, "Chamado não encontrado.", 404);
      if (!req.file?.buffer?.length) return fail(res, "Arquivo não recebido.");
      const allowance = await pool.query(
        "SELECT count(*)::int AS count, COALESCE(sum(octet_length(contents)), 0)::bigint AS bytes FROM ticket_attachments WHERE account_id = $1 AND ticket_id = $2",
        [accountId, ticketId]
      );
      if (allowance.rows[0].count >= 10 || Number(allowance.rows[0].bytes) + req.file.buffer.length > 100 * 1024 * 1024) {
        return fail(res, "Este chamado atingiu o limite de anexos.", 413);
      }
      const name = path.basename(clean(req.file.originalname, 180)).replace(/[\\/\r\n]/g, "_") || "arquivo.bin";
      const uploaded = await pool.query(
        "INSERT INTO ticket_attachments (account_id, ticket_id, uploaded_by, file_name, content_type, contents) VALUES ($1, $2, $3, $4, 'application/octet-stream', $5) RETURNING id",
        [accountId, ticketId, formValue(req, "customer_name", 120), name, req.file.buffer]
      );
      return ok(res, { attachment_id: uploaded.rows[0].id });
    }

    if (action === "uploadSupportLogs" && req.method === "POST") {
      const deviceId = formValue(req, "device_id");
      const device = await pool.query("SELECT account_id FROM devices WHERE device_id = $1 ORDER BY created_at DESC LIMIT 2", [deviceId]);
      if (device.rowCount !== 1) return fail(res, "Dispositivo inválido ou ambíguo.", 403, "device_key_invalid");
      const authorized = await deviceForKey(device.rows[0].account_id, deviceId, formValue(req, "device_key"));
      if (!authorized) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      if (!req.file?.buffer?.length) return fail(res, "Arquivo de logs não recebido.");
      const code = crypto.randomBytes(8).toString("hex").toUpperCase();
      await pool.query("DELETE FROM support_logs WHERE created_at < now() - interval '90 days'");
      await pool.query(
        "DELETE FROM support_logs WHERE id IN (SELECT id FROM support_logs WHERE account_id = $1 AND device_id = $2 ORDER BY created_at DESC OFFSET 99)",
        [authorized.account_id, deviceId]
      );
      await pool.query(
        "INSERT INTO support_logs (account_id, device_id, code_hash, app_version, platform, file_name, contents) VALUES ($1, $2, $3, $4, $5, 'logs.zip', $6)",
        [authorized.account_id, deviceId, sha256(code), formValue(req, "app_version", 80), formValue(req, "platform", 30), req.file.buffer]
      );
      return ok(res, { code });
    }

    if (action === "getBranding" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const key = formValue(req, "device_key");
      const device = await deviceForKey(accountId, formValue(req, "device_id"), key);
      if (!device) return fail(res, "Dispositivo não autorizado.", 403, "device_key_invalid");
      const account = await pool.query("SELECT name, support_email, phone_number, portal_slug FROM accounts WHERE id = $1", [accountId]);
      const row = account.rows[0] || {};
      return ok(res, { branding: { company_name: row.name || "R3 Tech", support_email: row.support_email || "", phone_number: row.phone_number || "", portal_slug: row.portal_slug || "" } });
    }

    if (action === "getMyTickets" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const deviceId = formValue(req, "device_id");
      const device = await pool.query("SELECT 1 FROM devices WHERE account_id = $1 AND device_id = $2 AND device_key_hash = $3", [accountId, deviceId, sha256(formValue(req, "device_key"))]);
      if (!device.rowCount) return fail(res, "Dispositivo não autorizado.", 403);
      const tickets = await pool.query(
        "SELECT id, id AS ticket_id, id AS ticket_number, subject AS title, subject, description, priority, status, created_at, updated_at FROM tickets WHERE account_id = $1 AND device_id = $2 ORDER BY created_at DESC LIMIT 100",
        [accountId, deviceId]
      );
      return ok(res, { tickets: tickets.rows });
    }

    return fail(res, "Ação da API ainda não implementada.", 501, "not_implemented");
  } catch (error) {
    console.error("dashboard request failed:", error?.message || "unknown error");
    return fail(res, "Erro interno do painel.", 500);
  }
});

app.use((error, _req, res, _next) => {
  console.error("dashboard server error:", error?.message || "unknown error");
  if (error?.code === "LIMIT_FILE_SIZE") return fail(res, "O arquivo excede o limite de 25 MB.", 413);
  return fail(res, "Erro interno do painel.", 500);
});

const deviceNamespace = io.of("/device");
deviceNamespace.on("connection", (socket) => {
  let registered = null;
  socket.on("register", async (data = {}) => {
    try {
      const deviceId = clean(data.device_id, 128);
      const accountId = clean(data.dashboard_user_id, 64);
      const device = await deviceByKey(deviceId, clean(data.device_key, 256));
      if (!device || device.account_id !== accountId) {
        socket.emit("error", { code: "device_key_invalid", message: "Dispositivo não autorizado." });
        socket.disconnect(true);
        return;
      }
      registered = { accountId, deviceId };
      const name = clean(data.requested_name, 120);
      const computerName = clean(data.computer_name, 120);
      const os = clean(data.os, 80);
      const mac = clean(data.mac_address, 80);
      const system = data.system && typeof data.system === "object" ? JSON.stringify(data.system) : "{}";
      const updated = await pool.query(
        "UPDATE devices SET device_name = COALESCE(NULLIF($3, ''), device_name), computer_name = COALESCE(NULLIF($4, ''), computer_name), os = COALESCE(NULLIF($5, ''), os), mac_address = COALESCE(NULLIF($6, ''), mac_address), status = 'online', last_seen = now(), system_info = $7::jsonb, updated_at = now() WHERE account_id = $1 AND device_id = $2 RETURNING device_name, last_seen",
        [accountId, deviceId, name, computerName, os, mac, system]
      );
      liveDevices.set(`${accountId}:${deviceId}`, socket.id);
      const deviceName = updated.rows[0]?.device_name || name || computerName;
      socket.emit("registered", {
        dashboard_user_id: accountId,
        device_key: data.device_key,
        device_name: deviceName,
      });
      io.of("/admin").to(accountId).emit("presence:update", {
        device_id: deviceId, status: "online", device_name: deviceName, last_seen: updated.rows[0]?.last_seen,
      });
    } catch (error) {
      console.error("device register failed:", error?.message || "unknown error");
      socket.emit("error", { code: "server_error", message: "Falha ao registrar dispositivo." });
    }
  });
  socket.on("heartbeat", async (data = {}) => {
    if (!registered || clean(data.device_id, 128) !== registered.deviceId) return;
    if (liveDevices.get(`${registered.accountId}:${registered.deviceId}`) !== socket.id) return;
    const system = data.system && typeof data.system === "object" ? JSON.stringify(data.system) : null;
    await pool.query(
      "UPDATE devices SET status = 'online', last_seen = now(), system_info = CASE WHEN $3::jsonb IS NULL THEN system_info ELSE system_info || $3::jsonb END, updated_at = now() WHERE account_id = $1 AND device_id = $2",
      [registered.accountId, registered.deviceId, system]
    );
    socket.emit("heartbeat_ack", { at: new Date().toISOString() });
  });
  socket.on("device:set_name", async (data = {}) => {
    if (!registered || clean(data.device_id, 128) !== registered.deviceId) return;
    if (liveDevices.get(`${registered.accountId}:${registered.deviceId}`) !== socket.id) return;
    const name = clean(data.name, 120);
    if (!name) return;
    await pool.query("UPDATE devices SET device_name = $3, updated_at = now() WHERE account_id = $1 AND device_id = $2", [registered.accountId, registered.deviceId, name]);
    io.of("/admin").to(registered.accountId).emit("presence:update", { device_id: registered.deviceId, device_name: name, status: "online" });
  });
  socket.on("log_token:request", () => {
    if (registered) socket.emit("log_token", { token: crypto.randomBytes(32).toString("hex") });
  });
  socket.on("disconnect", async () => {
    if (!registered) return;
    const key = `${registered.accountId}:${registered.deviceId}`;
    if (liveDevices.get(key) !== socket.id) return;
    liveDevices.delete(key);
    const result = await pool.query(
      "UPDATE devices SET status = 'offline', updated_at = now() WHERE account_id = $1 AND device_id = $2 RETURNING device_name, last_seen",
      [registered.accountId, registered.deviceId]
    );
    io.of("/admin").to(registered.accountId).emit("presence:update", {
      device_id: registered.deviceId, status: "offline", device_name: result.rows[0]?.device_name || "", last_seen: result.rows[0]?.last_seen,
    });
  });
});

const adminNamespace = io.of("/admin");
adminNamespace.use(async (socket, next) => {
  try {
    const token = adminCookie(socket.request.headers.cookie)[cookieName];
    const actor = jwt.verify(token || "", sessionSecret, {
      issuer: "r3-suporte-remoto-dashboard", audience: "r3-dashboard",
    });
    const user = await pool.query(
      "SELECT id, account_id, email, display_name, role FROM users WHERE id = $1 AND account_id = $2 AND active = true",
      [actor.sub, actor.accountId]
    );
    if (!user.rowCount) return next(new Error("Sessão inválida."));
    socket.data.actor = user.rows[0];
    return next();
  } catch {
    return next(new Error("Autenticação necessária."));
  }
});
adminNamespace.on("connection", async (socket) => {
  const { account_id: accountId } = socket.data.actor;
  socket.join(accountId);
  const result = await pool.query(
    "SELECT device_id, device_name, status, last_seen FROM devices WHERE account_id = $1 ORDER BY device_name",
    [accountId]
  );
  socket.emit("presence:snapshot", { devices: result.rows });
});

await initialize();
await pool.query("UPDATE devices SET status = 'offline' WHERE status <> 'offline'");
httpServer.listen(port, "0.0.0.0", () => console.log(`R3 dashboard listening on ${port}`));

process.on("SIGTERM", async () => {
  await new Promise((resolve) => io.close(resolve));
  await pool.end();
  process.exit(0);
});
