let token = localStorage.getItem("tg_token") || "";
let currentUser = JSON.parse(localStorage.getItem("tg_user") || "null");
let activeChatLoadId = null;

const REGION_LABELS = {
  NA_USA_CAN: "USA & Canada",
  EUROPE_UK_NO: "Europe, UK & Norway",
  ARAB_GCC: "Arab Countries",
  AUSTRALIA: "Australia",
  CHINA: "China",
  RUSSIA: "Russia",
};

function headers(isJson = true) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (isJson) h["Content-Type"] = "application/json";
  return h;
}

function setMonthDefault() {
  const el = document.getElementById("ledger-month");
  if (el && !el.value) {
    el.value = new Date().toISOString().slice(0, 7);
  }
}

async function registerUser() {
  const res = await fetch("/api/auth/register", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      email: document.getElementById("auth-email").value,
      password: document.getElementById("auth-password").value,
      fullName: document.getElementById("auth-name").value,
      role: document.getElementById("auth-role").value,
      region: document.getElementById("auth-region").value,
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Registration failed");
  onAuthSuccess(data);
}

async function login() {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      email: document.getElementById("auth-email").value,
      password: document.getElementById("auth-password").value,
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Login failed");
  onAuthSuccess(data);
}

function onAuthSuccess(data) {
  token = data.token;
  currentUser = data.user;
  localStorage.setItem("tg_token", token);
  localStorage.setItem("tg_user", JSON.stringify(currentUser));
  renderSession();
}

function logout() {
  token = "";
  currentUser = null;
  activeChatLoadId = null;
  localStorage.removeItem("tg_token");
  localStorage.removeItem("tg_user");
  document.getElementById("workspace").classList.add("hidden");
  document.getElementById("auth-section").classList.remove("hidden");
  document.getElementById("user-bar").textContent = "Not signed in";
}

function renderSession() {
  if (!token || !currentUser) return;
  setMonthDefault();
  document.getElementById("auth-section").classList.add("hidden");
  document.getElementById("workspace").classList.remove("hidden");
  document.getElementById("user-bar").textContent = currentUser.email;
  document.getElementById("active-role-badge").textContent = currentUser.role;
  document.getElementById("active-region-badge").textContent =
    REGION_LABELS[currentUser.region] || currentUser.region;
  document.getElementById("active-user-name").textContent = currentUser.fullName;

  document.getElementById("post-load-card").classList.toggle(
    "hidden",
    !["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role)
  );

  const locBtn = document.getElementById("loc-toggle-btn");
  locBtn.classList.toggle("hidden", currentUser.role !== "DRIVER");
  locBtn.textContent = `Location: ${currentUser.locationShared !== false ? "ON" : "OFF"}`;

  document.getElementById("hidden-admin-panel").classList.toggle(
    "hidden",
    currentUser.role !== "SUPER_ADMIN"
  );

  loadAll();
}

async function toggleLocation() {
  const nextShared = currentUser.locationShared === false;
  const payload = { locationShared: nextShared };

  if (nextShared && navigator.geolocation) {
    await new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          payload.lat = pos.coords.latitude;
          payload.lng = pos.coords.longitude;
          resolve();
        },
        () => resolve(),
        { timeout: 3000 }
      );
    });
  }

  const res = await fetch("/api/location/toggle", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    const updated = await res.json();
    currentUser.locationShared = updated.locationShared;
    localStorage.setItem("tg_user", JSON.stringify(currentUser));
    document.getElementById("loc-toggle-btn").textContent = `Location: ${
      updated.locationShared ? "ON" : "OFF"
    }`;
    loadAll();
  }
}

async function createLoad() {
  const res = await fetch("/api/loads", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      title: document.getElementById("l-title").value,
      cargoType: document.getElementById("l-cargo").value,
      region: document.getElementById("l-region").value,
      currency: document.getElementById("l-currency").value,
      truckType: document.getElementById("l-truck").value,
      weightValue: Number(document.getElementById("l-weight").value),
      distanceValue: Number(document.getElementById("l-dist").value),
      originCountry: document.getElementById("l-origin-country").value,
      destinationCountry: document.getElementById("l-dest-country").value,
      borderPoint: document.getElementById("l-border").value,
      pickupLocation: document.getElementById("l-pickup").value,
      deliveryLocation: document.getElementById("l-delivery").value,
      scheduledDate: document.getElementById("l-date").value || new Date().toISOString(),
      isCrossBorder: document.getElementById("l-cross").checked,
      isReturnLoad: document.getElementById("l-return").checked,
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Failed to post load");
  loadAll();
}

async function loadAll() {
  await Promise.all([loadLoads(), loadMonthlyLedger(), loadAdminPanel()]);
}

async function loadLoads() {
  const params = new URLSearchParams();
  const region = document.getElementById("filter-region").value;
  const truck = document.getElementById("filter-truck").value;
  const cross = document.getElementById("filter-cross").checked;
  const ret = document.getElementById("filter-return").checked;
  if (region) params.set("region", region);
  if (truck) params.set("truckType", truck);
  if (cross) params.set("isCrossBorder", "true");
  if (ret) params.set("isReturnLoad", "true");

  const res = await fetch(`/api/loads?${params.toString()}`, { headers: headers(false) });
  if (!res.ok) return;
  const loads = await res.json();

  const list = document.getElementById("loads-list");
  if (!loads.length) {
    list.innerHTML = "<p style='color:#94a3b8;'>No loads found for selected filters.</p>";
    return;
  }

  list.innerHTML = loads
    .map((l) => {
      const trackingText = l.tracking?.shared
        ? `Live GPS (${Number(l.tracking.lat).toFixed(2)}, ${Number(l.tracking.lng).toFixed(2)})`
        : "Driver Off Duty / Location Hidden";

      const borderBadge = l.isCrossBorder
        ? `<span class="badge intl">Cross-Border: ${l.originCountry} -> ${l.destinationCountry} (${l.customsStatus})</span>`
        : "";

      const payoutText =
        l.estimatedPayout !== undefined
          ? ` | Payout: <strong>${l.currency} ${l.estimatedPayout}</strong>`
          : "";

      const adminFinanceText = l.adminFinance
        ? `<div style="font-size:12px; color:#fb923c; margin-top:4px;">Admin Margin: ${l.adminFinance.marginPercent}% (${l.currency} ${l.adminFinance.marginAmount}) | Fee: ${l.currency} ${l.adminFinance.platformFee}</div>`
        : "";

      const invoiceText = l.invoice
        ? `<div style="font-size:12px; color:#4ade80; margin-top:4px;">Invoice: ${l.invoice.invoiceNumber} (${l.currency} ${l.invoice.totalAmount})</div>`
        : "";

      let actions = `<button class="secondary" onclick="openChat('${l.id}', '${String(l.title).replace(/'/g, "")}')">Messages &amp; Docs</button>`;

      if (["DRIVER", "TRUCK_OWNER"].includes(currentUser.role) && l.status === "AVAILABLE") {
        actions += ` <button onclick="acceptLoad('${l.id}')">Accept Load</button>`;
      }

      if (["DRIVER", "TRUCK_OWNER", "WORKER"].includes(currentUser.role)) {
        const nextMap = {
          ACCEPTED: "PICKED_UP",
          PICKED_UP: "IN_TRANSIT",
          IN_TRANSIT: "DELIVERED",
        };
        if (nextMap[l.status]) {
          actions += ` <button onclick="advanceStatus('${l.id}', '${nextMap[l.status]}')">Mark ${nextMap[l.status]}</button>`;
        }
      }

      if (l.isCrossBorder && ["SUPER_ADMIN", "WORKER", "DIRECT_SHIPPER", "BROKER", "DRIVER"].includes(currentUser.role)) {
        const nextCustoms = l.customsStatus === "CLEARED" ? "PENDING_DOCS" : "CLEARED";
        actions += ` <button class="secondary" onclick="updateCustoms('${l.id}', '${nextCustoms}')">Customs: ${nextCustoms}</button>`;
      }

      if (["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role) && l.status === "AVAILABLE") {
        actions += ` <button class="danger" onclick="deleteLoad('${l.id}')">Delete</button>`;
      }

      return `
        <div class="route-box">
          <div>
            <strong>${l.title}</strong>
            <span class="badge">${l.status}</span>
            <span class="badge">${REGION_LABELS[l.region] || l.region}</span>
            <span class="badge">${l.truckType}</span>
            ${l.isReturnLoad ? '<span class="badge">Return Load</span>' : ""}
            ${borderBadge}
          </div>
          <div style="margin-top:6px; font-size:14px;">
            Route: <strong>${l.pickupLocation}</strong> &rarr; <strong>${l.deliveryLocation}</strong> |
            ${l.distanceValue} ${l.distanceUnit} | ${l.weightValue} ${l.weightUnit} |
            Rate: <strong>${l.currency} ${l.baseRate}</strong>${payoutText}
          </div>
          <div style="margin-top:4px; font-size:13px; color:#94a3b8;">
            Driver: ${l.driverName || "Unassigned"} | ${trackingText}
          </div>
          ${invoiceText}
          ${adminFinanceText}
          <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">${actions}</div>
        </div>
      `;
    })
    .join("");
}

async function acceptLoad(id) {
  const res = await fetch(`/api/loads/${id}/accept`, { method: "POST", headers: headers(false) });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Could not accept load");
  loadAll();
}

async function advanceStatus(id, nextStatus) {
  const res = await fetch(`/api/loads/${id}/status`, {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({ nextStatus }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Status update failed");
  loadAll();
}

async function updateCustoms(id, customsStatus) {
  const res = await fetch(`/api/loads/${id}/customs`, {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({ customsStatus }),
  });
  if (res.ok) loadAll();
}

async function deleteLoad(id) {
  const res = await fetch(`/api/loads/${id}`, { method: "DELETE", headers: headers(false) });
  if (res.ok) loadAll();
}

async function loadMonthlyLedger() {
  const month = document.getElementById("ledger-month").value || new Date().toISOString().slice(0, 7);
  const res = await fetch(`/api/ledger/monthly?month=${encodeURIComponent(month)}`, {
    headers: headers(false),
  });
  if (!res.ok) return;
  const s = await res.json();

  let html = `
    <div class="route-box"><strong>Total Loads:</strong> ${s.totalLoads}</div>
    <div class="route-box"><strong>Delivered Loads:</strong> ${s.deliveredLoads}</div>
    <div class="route-box"><strong>Gross Volume:</strong> ${s.grossVolume}</div>
    <div class="route-box"><strong>Driver Payouts:</strong> ${s.totalDriverPayouts}</div>
  `;

  if (currentUser.role === "SUPER_ADMIN") {
    html += `
      <div class="route-box"><strong>Platform Margin:</strong> ${s.platformMarginEarned}</div>
      <div class="route-box"><strong>Flat Fees ($5/load):</strong> ${s.platformFlatFeesEarned}</div>
      <div class="route-box"><strong>Net Revenue:</strong> ${s.netPlatformRevenue}</div>
    `;
  }

  document.getElementById("ledger-output").innerHTML = html;
}

function openChat(loadId, title) {
  activeChatLoadId = loadId;
  document.getElementById("chat-load-title").textContent = title;
  document.getElementById("chat-card").classList.remove("hidden");
  fetchMessages();
}

async function fetchMessages() {
  if (!activeChatLoadId) return;
  const res = await fetch(`/api/loads/${activeChatLoadId}/messages`, { headers: headers(false) });
  if (!res.ok) return;
  const msgs = await res.json();
  const box = document.getElementById("chat-messages");
  box.innerHTML = msgs
    .map((m) => {
      const fileLink = m.fileUrl
        ? `<div><a href="${m.fileUrl}" target="_blank" style="color:#fb923c;">Attachment: ${m.fileName || "File"}</a></div>`
        : "";
      return `<div style="margin-bottom:8px;"><strong>${m.sender?.fullName || "System"}:</strong> ${m.body || ""}${fileLink}</div>`;
    })
    .join("");
}

async function sendMessage() {
  if (!activeChatLoadId) return;
  const body = document.getElementById("chat-input").value;
  const fileInput = document.getElementById("chat-file");
  const fd = new FormData();
  fd.append("body", body);
  if (fileInput.files[0]) fd.append("file", fileInput.files[0]);

  const res = await fetch(`/api/loads/${activeChatLoadId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: fd,
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Send failed");

  document.getElementById("chat-input").value = "";
  fileInput.value = "";
  fetchMessages();
}

async function createWorker() {
  const res = await fetch("/api/admin/workers", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      fullName: document.getElementById("w-name").value,
      email: document.getElementById("w-email").value,
      password: document.getElementById("w-pass").value,
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Worker creation failed");
  document.getElementById("w-name").value = "";
  document.getElementById("w-email").value = "";
  document.getElementById("w-pass").value = "";
  loadAdminPanel();
}

async function loadAdminPanel() {
  if (currentUser?.role !== "SUPER_ADMIN") return;
  const res = await fetch("/api/admin/audit-logs", { headers: headers(false) });
  if (!res.ok) return;
  const logs = await res.json();
  document.getElementById("audit-logs-box").innerHTML = logs
    .slice(0, 15)
    .map(
      (l) =>
        `<div style="padding:4px 0; border-bottom:1px solid #1e293b;">[${new Date(
          l.createdAt
        ).toLocaleString()}] <strong>${l.actor?.fullName || "User"}</strong> (${l.actor?.role || ""}) &rarr; ${l.action} (${l.details || ""})</div>`
    )
    .join("");
}

renderSession();
