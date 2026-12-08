const $ = (selector) => document.querySelector(selector);
const loginView = $("#login-view");
const appView = $("#app-view");
const pageTitles = { overview: "Visão geral", devices: "Dispositivos", invites: "Convites", tickets: "Chamados" };

async function request(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(body.error || "Não foi possível concluir a solicitação.");
  return body;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function setLoggedIn(user) {
  loginView.classList.add("hidden");
  appView.classList.remove("hidden");
  $("#user-name").textContent = user.name || user.email;
}

function renderDevices(devices) {
  const rows = $("#devices-table");
  rows.innerHTML = devices.map((device) => `<tr>
    <td>${escapeHtml(device.device_name || device.computer_name || "Sem nome")}</td>
    <td class="mono">${escapeHtml(device.device_id)}</td>
    <td>${escapeHtml(device.os)}</td>
    <td>${escapeHtml(device.group_name || "Sem grupo")}</td>
    <td><span class="status ${device.status === "online" ? "online" : "offline"}">${device.status === "online" ? "Online" : "Offline"}</span></td>
    <td>${device.last_seen ? new Date(device.last_seen).toLocaleString("pt-BR") : "—"}</td>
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
    <td>#${ticket.id}</td>
    <td>${escapeHtml(ticket.subject)}</td>
    <td>${escapeHtml(ticket.requester_name || ticket.requester_email || ticket.device_name)}</td>
    <td>${escapeHtml(ticket.priority)}</td>
    <td>${escapeHtml(ticket.status)}</td>
    <td>${new Date(ticket.created_at).toLocaleString("pt-BR")}</td>
  </tr>`).join("");
  $("#tickets-empty").classList.toggle("hidden", tickets.length > 0);
}

async function loadOverview() {
  const data = await request("/api/dashboard/summary");
  $("#device-count").textContent = data.devices.total;
  $("#online-count").textContent = data.devices.online;
  $("#ticket-count").textContent = data.tickets.open;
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
    await loadOverview();
  } catch {
    loginView.classList.remove("hidden");
    appView.classList.add("hidden");
  }
})();
