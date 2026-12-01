let token = localStorage.getItem("tg_token") || "";
let currentUser = safeParseUser(localStorage.getItem("tg_user"));
let activeChatLoadId = null;

const REGION_LABELS = {
  NA_USA_CAN: "USA & Canada",
  EUROPE_UK_NO: "Europe, UK & Norway",
  ARAB_GCC: "Arab Countries",
  AUSTRALIA: "Australia",
  CHINA: "China",
  RUSSIA: "Russia",
};

function safeParseUser(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function byId(id) {
  return document.getElementById(id);
}

function headers(isJson = true) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (isJson) h["Content-Type"] = "application/json";
  return h;
}

function setMonthDefault() {
  const el = byId("ledger-month");
  if (el && !el.value) {
    el.value = new Date().toISOString().slice(0, 7);
  }
}

async function registerUser() {
  const res = await fetch("/api/auth/register", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      email: byId("auth-email")?.value || "",
      password: byId("auth-password")?.value || "",
      fullName: byId("auth-name")?.value || "",
      role: byId("auth-role")?.value || "",
      region: byId("auth-region")?.value || "",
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
      email: byId("auth-email")?.value || "",
      password: byId("auth-password")?.value || "",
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
  byId("workspace")?.classList.add("hidden");
  byId("auth-section")?.classList.remove("hidden");
  if (byId("user-bar")) byId("user-bar").textContent = "Not signed in";
}

function renderSession() {
  if (!token || !currentUser) return;
  setMonthDefault();
  byId("auth-section")?.classList.add("hidden");
  byId("workspace")?.classList.remove("hidden");
  if (byId("user-bar")) byId("user-bar").textContent = currentUser.email;
  if (byId("active-role-badge")) byId("active-role-badge").textContent = currentUser.role;
  if (byId("active-region-badge")) {
    byId("active-region-badge").textContent =
      REGION_LABELS[currentUser.region] || currentUser.region;
  }
  if (byId("active-user-name")) byId("active-user-name").textContent = currentUser.fullName;

  byId("post-load-card")?.classList.toggle(
    "hidden",
    !["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role)
  );

  const locBtn = byId("loc-toggle-btn");
  if (locBtn) {
    const isTruckSide = ["DRIVER", "TRUCK_OWNER"].includes(currentUser.role);
    locBtn.classList.toggle("hidden", !isTruckSide);
    locBtn.textContent = `Location: ${currentUser.locationShared !== false ? "ON" : "OFF"}`;
  }

  byId("hidden-admin-panel")?.classList.toggle(
    "hidden",
    currentUser.role !== "SUPER_ADMIN"
  );

  loadAll();
}

async function toggleLocation() {
  if (!currentUser) return;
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
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Location toggle failed");

  currentUser.locationShared =
    typeof data.locationShared === "boolean" ? data.locationShared : nextShared;
  localStorage.setItem("tg_user", JSON.stringify(currentUser));
  const locBtn = byId("loc-toggle-btn");
  if (locBtn) {
    locBtn.textContent = `Location: ${currentUser.locationShared ? "ON" : "OFF"}`;
  }
  loadLoads();
}

async function createLoad() {
  const res = await fetch("/api/loads", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      title: byId("l-title")?.value || "",
      cargoType: byId("l-cargo")?.value || "",
      region: byId("l-region")?.value || "",
      currency: byId("l-currency")?.value || "",
      truckType: byId("l-truck")?.value || "",
      weightValue: Number(byId("l-weight")?.value || 0),
      distanceValue: Number(byId("l-dist")?.value || 0),
      originCountry: byId("l-origin-country")?.value || "",
      destinationCountry: byId("l-dest-country")?.value || "",
      borderPoint: byId("l-border")?.value || "",
      pickupLocation: byId("l-pickup")?.value || "",
      deliveryLocation: byId("l-delivery")?.value || "",
      scheduledDate: byId("l-date")?.value || new Date().toISOString(),
      isCrossBorder: Boolean(byId("l-cross")?.checked),
      isReturnLoad: Boolean(byId("l-return")?.checked),
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Failed to post load");
  loadAll();
}

async function loadAll() {
  await Promise.all([loadLoads(), loadMonthlyLedger(), loadAdminPanel()]);
}

function buildRoleFinanceView(load, role) {
  const base = Number(load.baseRate || 0);
  const currency = load.currency || "USD";

  // 1) Driver / Truck Owner: Total rate + $5 order fee collected from truck side
  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    const fee =
      load.driverOrderFee !== undefined
        ? Number(load.driverOrderFee)
        : load.adminFinance?.platformFee !== undefined
        ? Number(load.adminFinance.platformFee)
        : 5;
    const totalFare =
      load.totalFare !== undefined
        ? Number(load.totalFare)
        : load.estimatedPayout !== undefined
        ? Number(load.estimatedPayout)
        : base;
    const netAfterFee = Math.max(0, totalFare - fee);

    return `
      <div style="font-size:12px; color:#38bdf8; margin-top:4px;">
        Total Fare: <strong>${currency} ${totalFare.toFixed(2)}</strong> |
        Order Fee ($5): <strong>${currency} ${fee.toFixed(2)}</strong> |
        Net After Fee: <strong>${currency} ${netAfterFee.toFixed(2)}</strong>
      </div>
    `;
  }

  // 2) Broker: 5% platform profit added into rate calculation
  if (role === "BROKER") {
    const ratePct =
      load.adminFinance?.marginPercent !== undefined
        ? Number(load.adminFinance.marginPercent)
        : 5;
    const profit5 =
      load.adminFinance?.marginAmount !== undefined
        ? Number(load.adminFinance.marginAmount)
        : Number((base * (ratePct / 100)).toFixed(2));
    const rateWithProfit = Number((base + profit5).toFixed(2));

    return `
      <div style="font-size:12px; color:#fb923c; margin-top:4px;">
        Platform Profit (${ratePct}%): <strong>${currency} ${profit5.toFixed(2)}</strong> |
        Rate w/ Platform Profit: <strong>${currency} ${rateWithProfit.toFixed(2)}</strong>
      </div>
    `;
  }

  // 3) Direct Shipper: 10% platform profit added/taken on shipper load
  if (role === "DIRECT_SHIPPER") {
    const ratePct =
      load.adminFinance?.marginPercent !== undefined
        ? Number(load.adminFinance.marginPercent)
        : 10;
    const profit10 =
      load.adminFinance?.marginAmount !== undefined
        ? Number(load.adminFinance.marginAmount)
        : Number((base * (ratePct / 100)).toFixed(2));
    const shipperTotal = Number((base + profit10).toFixed(2));

    return `
      <div style="font-size:12px; color:#fb923c; margin-top:4px;">
        Platform Profit (${ratePct}%): <strong>${currency} ${profit10.toFixed(2)}</strong> |
        Shipper Total Rate: <strong>${currency} ${shipperTotal.toFixed(2)}</strong>
      </div>
    `;
  }

  return "";
}

async function loadLoads() {
  const params = new URLSearchParams();
  const region = byId("filter-region")?.value || "";
  const truck = byId("filter-truck")?.value || "";
  const cross = Boolean(byId("filter-cross")?.checked);
  const ret = Boolean(byId("filter-return")?.checked);
  if (region) params.set("region", region);
  if (truck) params.set("truckType", truck);
  if (cross) params.set("isCrossBorder", "true");
  if (ret) params.set("isReturnLoad", "true");

  const res = await fetch(`/api/loads?${params.toString()}`, { headers: headers(false) });
  if (!res.ok) return;
  const loads = await res.json();

  const list = byId("loads-list");
  if (!list) return;
  if (!loads.length) {
    list.innerHTML = "<p style='color:#94a3b8;'>No loads found for selected filters.</p>";
    return;
  }

  const role = currentUser?.role || "";

  list.innerHTML = loads
    .map((l) => {
      const hasCoords = l.tracking?.lat != null && l.tracking?.lng != null;
      const trackingText = l.tracking?.shared
        ? hasCoords
          ? `Live GPS (${Number(l.tracking.lat).toFixed(2)}, ${Number(l.tracking.lng).toFixed(2)})`
          : "Location Shared (Awaiting GPS Coords)"
        : "Driver Off Duty / Location Hidden";

      const borderBadge = l.isCrossBorder
        ? `<span class="badge intl">Cross-Border: ${l.originCountry} -> ${l.destinationCountry} (${l.customsStatus})</span>`
        : "";

      const roleFinanceHtml = buildRoleFinanceView(l, role);

      const invoiceText = l.invoice
        ? `<div style="font-size:12px; color:#4ade80; margin-top:4px;">Invoice: ${l.invoice.invoiceNumber} (${l.currency} ${l.invoice.totalAmount})</div>`
        : "";

      let actions = `<button type="button" class="secondary" onclick="openChat('${l.id}', '${String(l.title).replace(/'/g, "")}')">Messages &amp; Docs</button>`;

      if (["DRIVER", "TRUCK_OWNER"].includes(role) && l.status === "AVAILABLE") {
        actions += ` <button type="button" onclick="acceptLoad('${l.id}')">Accept Load</button>`;
      }

      if (["DRIVER", "TRUCK_OWNER", "WORKER"].includes(role)) {
        const nextMap = {
          ACCEPTED: "PICKED_UP",
          PICKED_UP: "IN_TRANSIT",
          IN_TRANSIT: "DELIVERED",
        };
        if (nextMap[l.status]) {
          actions += ` <button type="button" onclick="advanceStatus('${l.id}', '${nextMap[l.status]}')">Mark ${nextMap[l.status]}</button>`;
        }
      }

      if (l.isCrossBorder && ["SUPER_ADMIN", "WORKER", "DIRECT_SHIPPER", "BROKER", "DRIVER"].includes(role)) {
        const nextCustoms = l.customsStatus === "CLEARED" ? "PENDING_DOCS" : "CLEARED";
        actions += ` <button type="button" class="secondary" onclick="updateCustoms('${l.id}', '${nextCustoms}')">Customs: ${nextCustoms}</button>`;
      }

      if (["DIRECT_SHIPPER", "BROKER"].includes(role) && l.status === "AVAILABLE") {
        actions += ` <button type="button" class="danger" onclick="deleteLoad('${l.id}')">Delete</button>`;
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
            Rate: <strong>${l.currency} ${l.baseRate}</strong>
          </div>
          <div style="margin-top:4px; font-size:13px; color:#94a3b8;">
            Driver: ${l.driverName || "Unassigned"} | ${trackingText}
          </div>
          ${roleFinanceHtml}
          ${invoiceText}
          <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">${actions}</div>
        </div>
      `;
    })
    .join("");
}

async function acceptLoad(id) {
  const res = await fetch(`/api/loads/${id}/accept`, { method: "POST", headers: headers(false) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Could not accept load");
  loadAll();
}

async function advanceStatus(id, nextStatus) {
  const res = await fetch(`/api/loads/${id}/status`, {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({ nextStatus }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Status update failed");
  loadAll();
}

async function updateCustoms(id, customsStatus) {
  const res = await fetch(`/api/loads/${id}/customs`, {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({ customsStatus }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Customs update failed");
  loadAll();
}

async function deleteLoad(id) {
  const res = await fetch(`/api/loads/${id}`, { method: "DELETE", headers: headers(false) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Delete failed");
  loadAll();
}

async function loadMonthlyLedger() {
  const outEl = byId("ledger-output");
  if (!outEl) return;
  const month = byId("ledger-month")?.value || new Date().toISOString().slice(0, 7);
  const res = await fetch(`/api/ledger/monthly?month=${encodeURIComponent(month)}`, {
    headers: headers(false),
  });
  if (!res.ok) return;
  const s = await res.json();
  const role = currentUser?.role || "";

  let html = `
    <div class="route-box"><strong>Total Loads:</strong> ${s.totalLoads}</div>
    <div class="route-box"><strong>Delivered Loads:</strong> ${s.deliveredLoads}</div>
  `;

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    html += `
      <div class="route-box"><strong>Total Fare Volume:</strong> ${s.totalDriverPayouts ?? s.grossVolume}</div>
      <div class="route-box"><strong>Order Fees ($5/order):</strong> ${s.platformFlatFeesEarned ?? 0}</div>
    `;
  } else if (role === "BROKER") {
    html += `
      <div class="route-box"><strong>Gross Volume:</strong> ${s.grossVolume}</div>
      <div class="route-box"><strong>Platform Profit (5%):</strong> ${s.platformMarginEarned ?? 0}</div>
    `;
  } else if (role === "DIRECT_SHIPPER") {
    html += `
      <div class="route-box"><strong>Gross Volume:</strong> ${s.grossVolume}</div>
      <div class="route-box"><strong>Platform Profit (10%):</strong> ${s.platformMarginEarned ?? 0}</div>
    `;
  } else if (role === "SUPER_ADMIN") {
    html += `
      <div class="route-box"><strong>Gross Volume:</strong> ${s.grossVolume}</div>
      <div class="route-box"><strong>Driver Payouts:</strong> ${s.totalDriverPayouts}</div>
      <div class="route-box"><strong>Platform Margin:</strong> ${s.platformMarginEarned}</div>
      <div class="route-box"><strong>Flat Fees ($5/order):</strong> ${s.platformFlatFeesEarned}</div>
      <div class="route-box"><strong>Net Revenue:</strong> ${s.netPlatformRevenue}</div>
    `;
  }

  outEl.innerHTML = html;
}

function openChat(loadId, title) {
  activeChatLoadId = loadId;
  if (byId("chat-load-title")) byId("chat-load-title").textContent = title;
  byId("chat-card")?.classList.remove("hidden");
  fetchMessages();
}

async function fetchMessages() {
  if (!activeChatLoadId) return;
  const res = await fetch(`/api/loads/${activeChatLoadId}/messages`, { headers: headers(false) });
  if (!res.ok) return;
  const msgs = await res.json();
  const box = byId("chat-messages");
  if (!box) return;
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
  const body = (byId("chat-input")?.value || "").trim();
  const fileInput = byId("chat-file");
  const file = fileInput?.files?.[0];
  if (!body && !file) return alert("Enter a message or attach a document");

  const fd = new FormData();
  fd.append("body", body);
  if (file) fd.append("file", file);

  const res = await fetch(`/api/loads/${activeChatLoadId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: fd,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Send failed");

  if (byId("chat-input")) byId("chat-input").value = "";
  if (fileInput) fileInput.value = "";
  fetchMessages();
}

async function createWorker() {
  const res = await fetch("/api/admin/workers", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      fullName: byId("w-name")?.value || "",
      email: byId("w-email")?.value || "",
      password: byId("w-pass")?.value || "",
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "Worker creation failed");
  if (byId("w-name")) byId("w-name").value = "";
  if (byId("w-email")) byId("w-email").value = "";
  if (byId("w-pass")) byId("w-pass").value = "";
  loadAdminPanel();
}

async function loadAdminPanel() {
  if (currentUser?.role !== "SUPER_ADMIN") return;
  const res = await fetch("/api/admin/audit-logs", { headers: headers(false) });
  if (!res.ok) return;
  const logs = await res.json();
  const box = byId("audit-logs-box");
  if (!box) return;
  box.innerHTML = logs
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
