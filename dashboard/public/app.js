const $ = (selector) => document.querySelector(selector);
const loginView = $("#login-view");
const appView = $("#app-view");
const pageTitles = { overview: "Visão geral", devices: "Dispositivos", invites: "Convites", tickets: "Chamados", users: "Usuários", audit: "Auditoria", account: "Dados da conta" };
let currentUser = null;
let liveSocket = null;
let activeTicket = null;

async function request(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (!(options.body instanceof FormData)) headers["Content-Type"] ||= "application/json";
  const response = await fetch(url, { credentials: "same-origin", ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(body.error || "Não foi possível concluir a solicitação.");
  return body;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function setLoggedIn(user) {
  currentUser = user;
  loginView.classList.add("hidden");
  appView.classList.remove("hidden");
  $("#user-name").textContent = user.name || user.email;
  const canAdminister = ["owner", "admin"].includes(user.role);
  $("[data-page=\"users\"]").classList.toggle("hidden", !["owner", "admin", "technician"].includes(user.role));
  $("[data-page=\"audit\"]").classList.toggle("hidden", !["owner", "admin", "technician"].includes(user.role));
  $("[data-page=\"account\"]").classList.toggle("hidden", !canAdminister);
  $("#user-form").classList.toggle("hidden", !canAdminister);
  $("#ticket-reply-form").classList.toggle("hidden", !["owner", "admin", "technician"].includes(user.role));
  $("#ticket-status-form").classList.toggle("hidden", !["owner", "admin", "technician"].includes(user.role));
}

function renderDevices(devices) {
  const rows = $("#devices-table");
  rows.innerHTML = devices.map((device) => `<tr data-device="${escapeHtml(device.device_id)}">
    <td>${escapeHtml(device.device_name || device.computer_name || "Sem nome")}</td>
    <td class="mono">${escapeHtml(device.device_id)}</td>
    <td>${escapeHtml(device.os)}</td>
    <td>${escapeHtml(device.group_name || "Sem grupo")}</td>
    <td><span class="status ${device.status === "online" ? "online" : "offline"}">${device.status === "online" ? "Online" : "Offline"}</span></td>
    <td>${device.last_seen ? new Date(device.last_seen).toLocaleString("pt-BR") : "—"}</td>
    <td>${["owner", "admin", "technician"].includes(currentUser?.role) ? `<button class="row-action" data-rename="${escapeHtml(device.device_id)}">Editar</button>` : ""} ${["owner", "admin"].includes(currentUser?.role) ? `<button class="row-action" data-easy="${escapeHtml(device.device_id)}">Acesso temporário</button>` : ""}</td>
  </tr>`).join("");
  $("#devices-empty").classList.toggle("hidden", devices.length > 0);
}

function renderInvites(invites) {
  $("#invites-table").innerHTML = invites.map((invite) => `<tr>
    <td>${new Date(invite.created_at).toLocaleString("pt-BR")}</td>
    <td>${escapeHtml(invite.invite_type)}</td>
    <td>${invite.uses}/${invite.max_uses}</td>
    <td>${new Date(invite.expires_at).toLocaleString("pt-BR")}</td>
  </tr>`).join("");
}

function renderTickets(tickets) {
  $("#tickets-table").innerHTML = tickets.map((ticket) => `<tr>
    <td><button class="link-button" data-ticket="${ticket.id}">#${ticket.id}</button></td>
    <td><button class="link-button" data-ticket="${ticket.id}">${escapeHtml(ticket.subject)}</button></td>
    <td>${escapeHtml(ticket.requester_name || ticket.requester_email || ticket.device_name)}</td>
    <td>${escapeHtml(ticket.priority)}</td>
    <td>${escapeHtml(ticket.status)}</td>
    <td>${new Date(ticket.created_at).toLocaleString("pt-BR")}</td>
  </tr>`).join("");
  $("#tickets-empty").classList.toggle("hidden", tickets.length > 0);
}

function renderUsers(users) {
  $("#users-table").innerHTML = users.map((user) => `<tr>
    <td>${escapeHtml(user.display_name)}</td><td>${escapeHtml(user.email)}</td><td>${escapeHtml(user.role)}</td>
    <td>${user.active ? "Ativo" : "Desativado"}</td>
    <td><button class="row-action" data-user="${escapeHtml(user.id)}" data-active="${user.active}">${user.active ? "Desativar" : "Ativar"}</button></td>
  </tr>`).join("");
}

function connectPresence() {
  if (liveSocket || !window.io) return;
  liveSocket = window.io("/admin", { transports: ["websocket", "polling"] });
  liveSocket.on("presence:update", () => { loadDevices().catch(() => {}); loadOverview().catch(() => {}); });
  liveSocket.on("presence:snapshot", () => { loadDevices().catch(() => {}); loadOverview().catch(() => {}); });
}

async function loadUsers() {
  const data = await request("/api/users");
  renderUsers(data.users);
}

async function loadAudit() {
  const data = await request("/api/audit");
  $("#audit-table").innerHTML = data.events.map((event) => `<tr><td>${new Date(event.created_at).toLocaleString("pt-BR")}</td><td>${escapeHtml(event.email || "—")}</td><td>${escapeHtml(event.event)}</td><td>${escapeHtml(event.subject)}</td></tr>`).join("");
}

async function loadAccount() {
  const data = await request("/api/account");
  for (const [key, value] of Object.entries(data.account)) {
    const input = $("#account-form [name=\"" + key + "\"]");
    if (input) input.value = value || "";
  }
}

async function loadOverview() {
  const data = await request("/api/dashboard/summary");
  $("#device-count").textContent = data.devices.total;
  $("#online-count").textContent = data.devices.online;
  $("#ticket-count").textContent = data.tickets.open;
  $("#recent-tickets").innerHTML = data.recent_tickets.map((ticket) => `<div class="recent-item"><strong>#${ticket.id} · ${escapeHtml(ticket.subject)}</strong><span>${escapeHtml(ticket.device_name)} · ${escapeHtml(ticket.status)} · ${new Date(ticket.updated_at).toLocaleString("pt-BR")}</span></div>`).join("");
  $("#recent-empty").classList.toggle("hidden", data.recent_tickets.length > 0);
}

async function loadDevices() {
  const search = encodeURIComponent($("#device-search").value || "");
  const data = await request(`/api/devices?search=${search}`);
  renderDevices(data.devices);
}

async function loadInvites() {
  const data = await request("/api/invites");
  renderInvites(data.invites);
}

async function loadTickets() {
  const data = await request("/api/tickets");
  renderTickets(data.tickets);
}

async function refreshPage(page) {
  if (page === "overview") return loadOverview();
  if (page === "devices") return loadDevices();
  if (page === "invites") return loadInvites();
  if (page === "tickets") return loadTickets();
  if (page === "users") return loadUsers();
  if (page === "audit") return loadAudit();
  if (page === "account") return loadAccount();
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", async () => {
    const page = button.dataset.page;
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelectorAll(".page").forEach((section) => section.classList.toggle("hidden", section.id !== `${page}-page`));
    $("#page-title").textContent = pageTitles[page];
    try { await refreshPage(page); } catch (error) { alert(error.message); }
  });
});

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").textContent = "";
  try {
    const user = await request("/api/auth/login", { method: "POST", body: JSON.stringify({ email: $("#email").value, password: $("#password").value }) });
    setLoggedIn(user.user);
    connectPresence();
    await loadOverview();
  } catch (error) {
    $("#login-error").textContent = error.message;
  }
});

$("#logout").addEventListener("click", async () => {
  await request("/api/auth/logout", { method: "POST", body: "{}" });
  location.reload();
});

$("#device-search").addEventListener("input", () => loadDevices().catch((error) => console.warn(error)));

$("#invite-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const data = await request("/api/invites", { method: "POST", body: JSON.stringify(Object.fromEntries(form)) });
    const result = $("#new-invite");
    result.innerHTML = `<strong>Código do convite:</strong> <code>${escapeHtml(data.invite_code)}</code><p>Copie e envie ao cliente. O código completo só aparece nesta criação.</p>`;
    result.classList.remove("hidden");
    await loadInvites();
  } catch (error) {
    alert(error.message);
  }
});

(async () => {
  try {
    const data = await request("/api/auth/me");
    setLoggedIn(data.user);
    connectPresence();
    await loadOverview();
  } catch {
    loginView.classList.remove("hidden");
    appView.classList.add("hidden");
  }
})();

$("#devices-table").addEventListener("click", async (event) => {
  const rename = event.target.closest("[data-rename]");
  const easy = event.target.closest("[data-easy]");
  try {
    if (rename) {
      const deviceId = rename.dataset.rename;
      const row = rename.closest("tr");
      const name = prompt("Nome do dispositivo:", row.cells[0].textContent);
      if (name === null) return;
      const groupText = row.cells[3].textContent;
      const group = prompt("Grupo:", groupText === "Sem grupo" ? "" : groupText);
      if (group === null) return;
      await request("/api/devices/" + encodeURIComponent(deviceId), { method: "PATCH", body: JSON.stringify({ name, group }) });
      await loadDevices();
    }
    if (easy) {
      const purpose = prompt("Motivo do acesso temporário:");
      if (!purpose) return;
      const result = await request("/api/devices/" + encodeURIComponent(easy.dataset.easy) + "/easy-access", { method: "POST", body: JSON.stringify({ purpose, expires_in_minutes: 15 }) });
      alert("Código de acesso temporário (15 min):\n" + result.token + "\n\nRegistre o motivo no chamado correspondente.");
      await loadAudit();
    }
  } catch (error) { alert(error.message); }
});

$("#tickets-table").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-ticket]");
  if (!button) return;
  activeTicket = Number(button.dataset.ticket);
  try {
    const [messages, attachments, tickets] = await Promise.all([
      request("/api/tickets/" + activeTicket + "/messages"),
      request("/api/tickets/" + activeTicket + "/attachments"),
      request("/api/tickets"),
    ]);
    const ticket = tickets.tickets.find((item) => Number(item.id) === activeTicket);
    $("#ticket-detail-title").textContent = "Chamado #" + activeTicket + ": " + (ticket?.subject || "");
    $("#ticket-detail-meta").textContent = (ticket?.requester_name || ticket?.device_name || "Cliente") + " · " + (ticket?.status || "");
    $("#ticket-status").value = ticket?.status || "open";
    $("#ticket-messages").innerHTML = messages.messages.map((message) => `<article class="message ${message.internal ? "internal" : ""}"><strong>${escapeHtml(message.author_name)}${message.internal ? " · nota interna" : ""}</strong><time>${new Date(message.created_at).toLocaleString("pt-BR")}</time><p>${escapeHtml(message.body).replace(/\n/g, "<br>")}</p></article>`).join("");
    $("#ticket-attachments").innerHTML = attachments.attachments.map((file) => `<a href="/api/tickets/${activeTicket}/attachments/${encodeURIComponent(file.id)}">${escapeHtml(file.file_name)} (${Math.ceil(file.size / 1024)} KB)</a>`).join(" · ");
    $("#ticket-detail").classList.remove("hidden");
    $("#ticket-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { alert(error.message); }
});

$("#ticket-detail-close").addEventListener("click", () => $("#ticket-detail").classList.add("hidden"));
$("#ticket-status-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeTicket) return;
  try {
    await request("/api/tickets/" + activeTicket, { method: "PATCH", body: JSON.stringify({ status: $("#ticket-status").value }) });
    await loadTickets();
  } catch (error) { alert(error.message); }
});
$("#ticket-reply-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeTicket) return;
  try {
    await request("/api/tickets/" + activeTicket + "/messages", { method: "POST", body: JSON.stringify({ body: $("#ticket-reply").value, internal: $("#ticket-internal").checked }) });
    $("#ticket-reply").value = "";
    $("#ticket-internal").checked = false;
    await loadTickets();
    document.querySelector("[data-ticket=\"" + activeTicket + "\"]")?.click();
  } catch (error) { alert(error.message); }
});

$("#user-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await request("/api/users", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
    event.currentTarget.reset();
    await loadUsers();
  } catch (error) { alert(error.message); }
});

$("#users-table").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-user]");
  if (!button) return;
  try {
    await request("/api/users/" + encodeURIComponent(button.dataset.user), { method: "PATCH", body: JSON.stringify({ active: button.dataset.active !== "true" }) });
    await loadUsers();
  } catch (error) { alert(error.message); }
});

$("#account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const result = await request("/api/account", { method: "PATCH", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
    $("#account-result").textContent = "Dados salvos para " + result.account.name + ".";
  } catch (error) { $("#account-result").textContent = error.message; }
});
