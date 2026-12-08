import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import pg from "pg";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT || 3000);
const sessionSecret = process.env.SESSION_SECRET || "";
const cookieName = "r3_dashboard_session";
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
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: false, limit: "256kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "../public"), { index: "index.html" }));

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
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
    "INSERT INTO accounts (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    [slug, accountName]
  );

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

function authenticate(req, res, next) {
  const token = req.cookies?.[cookieName];
  if (!token) return fail(res, "Sessão necessária.", 401);
  try {
    req.actor = jwt.verify(token, sessionSecret, {
      issuer: "r3-suporte-remoto-dashboard",
      audience: "r3-dashboard",
    });
    return next();
  } catch {
    return fail(res, "Sessão expirada. Entre novamente.", 401);
  }
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const compatibilityApiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });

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

app.get("/api/dashboard/summary", authenticate, async (req, res) => {
  const [devices, tickets] = await Promise.all([
    pool.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'online')::int AS online FROM devices WHERE account_id = $1", [req.actor.accountId]),
    pool.query("SELECT count(*) FILTER (WHERE status IN ('open', 'in_progress', 'waiting'))::int AS open FROM tickets WHERE account_id = $1", [req.actor.accountId]),
  ]);
  return ok(res, { devices: devices.rows[0], tickets: tickets.rows[0] });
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

app.all("/api", compatibilityApiLimiter, async (req, res) => {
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
        return ok(res, { dashboard_user_id: row.account_id, account_name: row.account_name, device_key: deviceKey });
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
      const device = await pool.query("SELECT device_name FROM devices WHERE account_id = $1 AND device_id = $2", [accountId, deviceId]);
      if (!device.rowCount) return fail(res, "Dispositivo não vinculado à conta.", 403);
      const subject = formValue(req, "subject", 200);
      const description = formValue(req, "description", 8000);
      if (!subject || !description) return fail(res, "Assunto e descrição são obrigatórios.");
      const priority = ["low", "normal", "high", "urgent"].includes(formValue(req, "priority")) ? formValue(req, "priority") : "normal";
      const ticket = await pool.query(
        "INSERT INTO tickets (account_id, device_id, device_name, requester_name, requester_email, subject, description, priority) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        [accountId, deviceId, device.rows[0].device_name, formValue(req, "user_name", 120), formValue(req, "user_email", 254), subject, description, priority]
      );
      await pool.query(
        "INSERT INTO ticket_messages (account_id, ticket_id, author_kind, author_name, body) VALUES ($1, $2, 'customer', $3, $4)",
        [accountId, ticket.rows[0].id, formValue(req, "user_name", 120), description]
      );
      return ok(res, { ticket_id: Number(ticket.rows[0].id), ticket_number: Number(ticket.rows[0].id) });
    }

    if (action === "getBranding" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const key = formValue(req, "device_key");
      const device = await pool.query("SELECT 1 FROM devices WHERE account_id = $1 AND device_id = $2 AND device_key_hash = $3", [accountId, formValue(req, "device_id"), sha256(key)]);
      if (!device.rowCount) return fail(res, "Dispositivo não autorizado.", 403);
      const account = await pool.query("SELECT name FROM accounts WHERE id = $1", [accountId]);
      return ok(res, { branding: { company_name: account.rows[0]?.name || "R3 Tech", support_email: "", phone_number: "", portal_slug: "" } });
    }

    if (action === "getMyTickets" && req.method === "POST") {
      const accountId = formValue(req, "dashboard_user_id");
      const deviceId = formValue(req, "device_id");
      const device = await pool.query("SELECT 1 FROM devices WHERE account_id = $1 AND device_id = $2 AND device_key_hash = $3", [accountId, deviceId, sha256(formValue(req, "device_key"))]);
      if (!device.rowCount) return fail(res, "Dispositivo não autorizado.", 403);
      const tickets = await pool.query(
        "SELECT id AS ticket_id, id AS ticket_number, subject, description, priority, status, created_at, updated_at FROM tickets WHERE account_id = $1 AND device_id = $2 ORDER BY created_at DESC LIMIT 100",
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
  return fail(res, "Erro interno do painel.", 500);
});

await initialize();
app.listen(port, "0.0.0.0", () => console.log(`R3 dashboard listening on ${port}`));

process.on("SIGTERM", async () => {
  await pool.end();
  process.exit(0);
});
