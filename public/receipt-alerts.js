const COMPANY_NAME = "Truck Live Logistics";

let token = localStorage.getItem("tg_token") || "";
let currentUser = safeParseUser(localStorage.getItem("tg_user"));
let activeChatLoadId = null;
let latestLoads = [];
let latestLedger = null;
let ownerOverview = null;
let ownerOrderFilter = "ALL";
let previousLoadStatusMap = new Map();
let hasLoadedInitialLoads = false;
let livePollTimer = null;
let soundEnabled = true;
let voiceEnabled = true;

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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function makeIdempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function byId(id) {
  return document.getElementById(id);
}

function headers(isJson = true, extra = {}) {
  const h = { ...extra };
  if (token) h.Authorization = `Bearer ${token}`;
  if (isJson) h["Content-Type"] = "application/json";
  return h;
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 401 && token) {
    logout();
  }
  return res;
}

function setMonthDefault() {
  const el = byId("ledger-month");
  if (el && !el.value) {
    el.value = new Date().toISOString().slice(0, 7);
  }
}

function playAcceptBeep() {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch {
    // Ignore audio context restriction errors
  }
}

function announceAcceptedLoad(loads) {
  if (!voiceEnabled || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    for (const load of loads) {
      const driver = load.driverName || "a driver";
      const title = load.title || "your load";
      const msg = new SpeechSynthesisUtterance(
        `Load ${title} has been accepted by ${driver}.`
      );
      msg.lang = "en-US";
      msg.rate = 1;
      window.speechSynthesis.speak(msg);
    }
  } catch {
    // Ignore unsupported or blocked speech synthesis
  }
}

function toggleAlertAudio() {
  soundEnabled = !soundEnabled;
  voiceEnabled = soundEnabled;
  const btn = byId("alert-sound-btn");
  if (btn) {
    btn.textContent = `Alert Sound & Voice: ${soundEnabled ? "ON" : "OFF"}`;
  }
  if (soundEnabled) {
    playAcceptBeep();
  }
}

function notifyCompanyOnAcceptedLoads(loads) {
  const prevMap = previousLoadStatusMap;
  const shouldAlert =
    hasLoadedInitialLoads &&
    currentUser &&
    ["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role);

  const newlyAccepted = shouldAlert
    ? loads.filter((load) => {
        const prevStatus = prevMap.get(load.id);
        return prevStatus && prevStatus !== "ACCEPTED" && load.status === "ACCEPTED";
      })
    : [];

  previousLoadStatusMap = new Map(loads.map((l) => [l.id, l.status]));
  hasLoadedInitialLoads = true;

  if (!newlyAccepted.length) return;

  playAcceptBeep();
  announceAcceptedLoad(newlyAccepted);

  const banner = byId("accept-alert-banner");
  if (!banner) return;

  const itemsHtml = newlyAccepted
    .map((l) => {
      const safeId = escapeHtml(l.id);
      return `
        <div style="margin-bottom:8px;">
          <div>
            <strong>${escapeHtml(l.title)}</strong>
            (${escapeHtml(l.pickupLocation)} &rarr; ${escapeHtml(l.deliveryLocation)}) —
            Accepted by <strong>${escapeHtml(l.driverName || "Driver")}</strong>
            (${escapeHtml(l.truckType || "Truck")})
          </div>
          <div style="margin-top:4px; display:flex; gap:6px; flex-wrap:wrap;">
            <button type="button" class="secondary" onclick="printLoadReceipt('${safeId}')">Print Receipt</button>
            <button type="button" class="secondary" onclick="downloadLoadReceipt('${safeId}')">Download Receipt</button>
          </div>
        </div>
      `;
    })
    .join("");

  banner.innerHTML = `
    <div style="background:#064e3b; color:#ecfdf5; border:1px solid #10b981; padding:12px 14px; border-radius:8px; margin-bottom:12px;">
      <div style="font-weight:bold; margin-bottom:6px;">Load Accepted Notification</div>
      ${itemsHtml}
    </div>
  `;
  banner.classList.remove("hidden");
}

function startLiveSync() {
  stopLiveSync();
  livePollTimer = setInterval(() => {
    if (token && currentUser && !document.hidden) {
      loadLoads();
      if (currentUser.role === "TRUCK_OWNER") {
        loadOwnerOverview();
      }
    }
  }, 15000);
}

function stopLiveSync() {
  if (livePollTimer) {
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
}

async function registerUser() {
  const res = await apiFetch("/api/auth/register", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      email: (byId("auth-email")?.value || "").trim(),
      password: byId("auth-password")?.value || "",
      fullName: (byId("auth-name")?.value || "").trim(),
      companyName: (byId("auth-company")?.value || "").trim(),
      role: byId("auth-role")?.value || "",
      region: byId("auth-region")?.value || "",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Registration failed");
  onAuthSuccess(data);
}

async function login() {
  const res = await apiFetch("/api/auth/login", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      email: (byId("auth-email")?.value || "").trim(),
      password: byId("auth-password")?.value || "",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Login failed");
  onAuthSuccess(data);
}

function onAuthSuccess(data) {
  token = data.token;
  currentUser = data.user;
  previousLoadStatusMap.clear();
  hasLoadedInitialLoads = false;
  localStorage.setItem("tg_token", token);
  localStorage.setItem("tg_user", JSON.stringify(currentUser));
  renderSession();
}

function logout() {
  stopLiveSync();
  token = "";
  currentUser = null;
  activeChatLoadId = null;
  latestLoads = [];
  latestLedger = null;
  ownerOverview = null;
  previousLoadStatusMap.clear();
  hasLoadedInitialLoads = false;
  localStorage.removeItem("tg_token");
  localStorage.removeItem("tg_user");
  byId("workspace")?.classList.add("hidden");
  byId("truck-owner-portal")?.classList.add("hidden");
  byId("post-load-card")?.classList.add("hidden");
  byId("chat-card")?.classList.add("hidden");
  byId("accept-alert-banner")?.classList.add("hidden");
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
  if (byId("active-user-name")) {
    const comp = currentUser.companyName ? ` (${currentUser.companyName})` : "";
    byId("active-user-name").textContent = `${currentUser.fullName}${comp}`;
  }

  // Strictly only DIRECT_SHIPPER & BROKER get the Post Load auto-rate section
  const isShipperOrBroker = ["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role);
  byId("post-load-card")?.classList.toggle("hidden", !isShipperOrBroker);

  // Truck Owner portal has zero auto-rate sections
  byId("truck-owner-portal")?.classList.toggle("hidden", currentUser.role !== "TRUCK_OWNER");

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

  if (isShipperOrBroker) {
    previewAutoQuote();
  }

  loadAll();
  startLiveSync();
}

// Auto rate calculation ONLY during Shipper / Broker load posting
async function previewAutoQuote() {
  if (!currentUser || !["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role)) return;
  const box = byId("auto-rate-preview");
  if (!box || !token) return;

  const pickupLocation = (byId("l-pickup")?.value || "").trim();
  const deliveryLocation = (byId("l-delivery")?.value || "").trim();
  if (!pickupLocation || !deliveryLocation) {
    box.innerHTML =
      "Enter pickup and delivery locations to auto-calculate rate before posting.";
    return;
  }

  const res = await apiFetch("/api/pricing/quote", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      pickupLocation,
      deliveryLocation,
      region: byId("l-region")?.value || "",
      truckType: byId("l-truck")?.value || "DRY_VAN",
      distanceValue: byId("l-dist")?.value || "",
      weightValue: byId("l-weight")?.value || 0,
      isCrossBorder: Boolean(byId("l-cross")?.checked),
    }),
  });
  if (!res.ok) return;
  const q = await res.json();

  const fuelSign = q.fuelDeltaPct > 0 ? "+" : "";
  box.innerHTML = `
    <div>
      <strong>Auto Calculated Rate for Post:</strong>
      <span style="color:#fb923c;"><strong>${escapeHtml(q.currency)} ${Number(q.rateWithProfit || 0).toFixed(2)}</strong></span>
      (Base: ${escapeHtml(q.currency)} ${Number(q.baseRate || 0).toFixed(2)} | Margin: ${escapeHtml(q.marginPercent)}%)
    </div>
    <div style="font-size:12px; color:#94a3b8; margin-top:4px;">
      Route: <strong>${escapeHtml(pickupLocation)}</strong> &rarr; <strong>${escapeHtml(deliveryLocation)}</strong> |
      Distance: <strong>${escapeHtml(q.distanceValue)} ${escapeHtml(q.distanceUnit)}</strong> (${escapeHtml(q.distanceKm)} KM) |
      Fuel: <strong>${escapeHtml(q.currentFuelPrice)}</strong> (Base ${escapeHtml(q.baseFuelPrice)}, ${fuelSign}${escapeHtml(q.fuelDeltaPct)}%)
    </div>
  `;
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

  const res = await apiFetch("/api/location/toggle", {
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
  if (currentUser.role === "TRUCK_OWNER") loadOwnerOverview();
}

async function createLoad() {
  if (!currentUser || !["DIRECT_SHIPPER", "BROKER"].includes(currentUser.role)) {
    return alert("Only Shipper or Broker can post a load.");
  }

  const res = await apiFetch("/api/loads", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      title: (byId("l-title")?.value || "").trim(),
      cargoType: (byId("l-cargo")?.value || "").trim(),
      region: byId("l-region")?.value || "",
      currency: byId("l-currency")?.value || "",
      truckType: byId("l-truck")?.value || "",
      weightValue: Number(byId("l-weight")?.value || 0),
      distanceValue: byId("l-dist")?.value ? Number(byId("l-dist").value) : undefined,
      originCountry: (byId("l-origin-country")?.value || "").trim(),
      destinationCountry: (byId("l-dest-country")?.value || "").trim(),
      borderPoint: (byId("l-border")?.value || "").trim(),
      pickupLocation: (byId("l-pickup")?.value || "").trim(),
      deliveryLocation: (byId("l-delivery")?.value || "").trim(),
      scheduledDate: byId("l-date")?.value || new Date().toISOString(),
      isCrossBorder: Boolean(byId("l-cross")?.checked),
      isReturnLoad: Boolean(byId("l-return")?.checked),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to post load");
  loadAll();
}

async function loadAll() {
  const tasks = [loadLoads(), loadMonthlyLedger(), loadAdminPanel()];
  if (currentUser?.role === "TRUCK_OWNER") {
    tasks.push(loadOwnerOverview());
  }
  await Promise.all(tasks);
}

// TRUCK OWNER FLEET, DRIVERS, KM, ORDERS & MONTHLY STATEMENT
async function createOwnerTruck() {
  const res = await apiFetch("/api/trucks", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      truckNumber: (byId("t-number")?.value || "").trim(),
      truckType: byId("t-type")?.value || "DRY_VAN",
      status: byId("t-status")?.value || "AVAILABLE",
      driverName: (byId("t-driver")?.value || "").trim(),
      driverPhone: (byId("t-phone")?.value || "").trim(),
      odometerKm: Number(byId("t-odo")?.value || 0),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Could not add truck");
  if (byId("t-number")) byId("t-number").value = "";
  if (byId("t-driver")) byId("t-driver").value = "";
  if (byId("t-phone")) byId("t-phone").value = "";
  if (byId("t-odo")) byId("t-odo").value = "";
  loadOwnerOverview();
}

async function changeTruckDriver(truckId, currentDriverName, currentPhone) {
  const nextDriver = prompt("Enter new assigned driver name:", currentDriverName || "");
  if (nextDriver === null) return;
  const nextPhone = prompt("Enter driver phone (optional):", currentPhone || "");
  if (nextPhone === null) return;

  const res = await apiFetch(`/api/trucks/${encodeURIComponent(truckId)}`, {
    method: "PATCH",
    headers: headers(true),
    body: JSON.stringify({
      driverName: nextDriver.trim(),
      driverPhone: nextPhone.trim(),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to update driver");
  loadOwnerOverview();
}

async function updateTruckStatus(truckId, status) {
  const res = await apiFetch(`/api/trucks/${encodeURIComponent(truckId)}`, {
    method: "PATCH",
    headers: headers(true),
    body: JSON.stringify({ status }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to update truck status");
  loadOwnerOverview();
}

async function deleteOwnerTruck(truckId, truckNumber) {
  if (!confirm(`Delete truck ${truckNumber} from your fleet?`)) return;
  const res = await apiFetch(`/api/trucks/${encodeURIComponent(truckId)}`, {
    method: "DELETE",
    headers: headers(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to delete truck");
  loadOwnerOverview();
}

function setOwnerOrderFilter(filterKey, btnEl) {
  ownerOrderFilter = filterKey;
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  if (btnEl) btnEl.classList.add("active");
  renderOwnerOrdersTable();
}

function getFilteredOwnerOrders() {
  if (!ownerOverview) return [];
  if (ownerOrderFilter === "MONTHLY") {
    return ownerOverview.monthlyStatement?.orders || [];
  }
  const all = ownerOverview.orders || [];
  if (ownerOrderFilter === "ACTIVE") {
    return all.filter((o) => ["ACCEPTED", "PICKED_UP", "IN_TRANSIT"].includes(o.status));
  }
  if (ownerOrderFilter === "DELIVERED") {
    return all.filter((o) => o.status === "DELIVERED");
  }
  if (ownerOrderFilter === "CROSS_BORDER") {
    return all.filter((o) => o.isCrossBorder);
  }
  if (ownerOrderFilter === "RETURN") {
    return all.filter((o) => o.isReturnLoad);
  }
  return all;
}

function renderOwnerOrdersTable() {
  const wrap = byId("owner-orders-table-wrap");
  if (!wrap || !ownerOverview) return;

  const ms = ownerOverview.monthlyStatement || {};
  const list = getFilteredOwnerOrders();

  const monthBanner =
    ownerOrderFilter === "MONTHLY"
      ? `<div class="route-box" style="margin-bottom:10px;">
          <strong>Month ${escapeHtml(ms.month || "")} Statement:</strong>
          Orders: <strong>${escapeHtml(ms.totalOrders ?? 0)}</strong> |
          Delivered: <strong>${escapeHtml(ms.deliveredOrders ?? 0)}</strong> |
          Month KM: <strong>${escapeHtml(ms.totalKm ?? 0)} KM</strong> (Delivered: ${escapeHtml(ms.deliveredKm ?? 0)} KM) |
          Your Payout: <strong style="color:#34d399;">${escapeHtml(ms.netPayout ?? 0)}</strong> |
          Platform Fee: <strong>${escapeHtml(ms.totalFees ?? 0)}</strong>
        </div>`
      : "";

  if (!list.length) {
    wrap.innerHTML = `${monthBanner}<p style="color:#94a3b8;">No orders found in this filter.</p>`;
    return;
  }

  const rowsHtml = list
    .map((o) => {
      const orderTypeTags = [
        o.isCrossBorder ? "Cross-Border" : "Domestic",
        o.isReturnLoad ? "Return Load" : "Standard",
      ].join(", ");

      const payoutVal = Number(o.estimatedPayout ?? o.baseRate ?? 0).toFixed(2);
      const feeVal = Number(o.driverOrderFee ?? 0).toFixed(2);

      return `
        <tr>
          <td><strong>${escapeHtml(o.title)}</strong><br/><span style="font-size:11px; color:#94a3b8;">${escapeHtml(orderTypeTags)}</span></td>
          <td>${escapeHtml(o.pickupLocation)} &rarr; ${escapeHtml(o.deliveryLocation)}</td>
          <td><strong>${escapeHtml(o.distanceKm)} KM</strong></td>
          <td>${escapeHtml(o.truckNumber || o.truckType)}<br/><span style="font-size:11px; color:#94a3b8;">Driver: ${escapeHtml(o.driverName || "N/A")}</span></td>
          <td><span class="badge">${escapeHtml(o.status)}</span></td>
          <td><span class="badge">${escapeHtml(o.paymentStatus)}</span></td>
          <td>
            <strong style="color:#34d399;">Your Payout: ${escapeHtml(o.currency)} ${escapeHtml(payoutVal)}</strong><br/>
            <span style="font-size:11px; color:#fb923c;">Platform Fee: ${escapeHtml(o.currency)} ${escapeHtml(feeVal)}</span>
          </td>
          <td>
            <button type="button" class="secondary" onclick="printLoadReceipt('${escapeHtml(o.id)}')">Print</button>
          </td>
        </tr>
      `;
    })
    .join("");

  wrap.innerHTML = `
    ${monthBanner}
    <table class="data-table">
      <thead>
        <tr>
          <th>Order / Type</th>
          <th>Route</th>
          <th>Distance</th>
          <th>Truck &amp; Driver</th>
          <th>Status</th>
          <th>Payment</th>
          <th>Your Payout &amp; Fee</th>
          <th>Receipt</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function renderOwnerOverview() {
  if (!ownerOverview || currentUser?.role !== "TRUCK_OWNER") return;

  const kpi = byId("owner-kpi-grid");
  const km = ownerOverview.kmSummary || {};
  const br = ownerOverview.orderBreakdown || {};
  const ms = ownerOverview.monthlyStatement || {};

  if (kpi) {
    kpi.innerHTML = `
      <div class="route-box"><strong>Total KM:</strong> <span style="color:#38bdf8;"><strong>${escapeHtml(km.totalKm ?? 0)} KM</strong></span><br/><span style="font-size:12px; color:#94a3b8;">Delivered: ${escapeHtml(km.deliveredKm ?? 0)} KM | Active: ${escapeHtml(km.activeKm ?? 0)} KM</span></div>
      <div class="route-box"><strong>All Orders:</strong> <strong>${escapeHtml(br.totalCount ?? 0)}</strong><br/><span style="font-size:12px; color:#94a3b8;">Delivered: ${escapeHtml(br.deliveredCount ?? 0)} | Active: ${escapeHtml(br.activeCount ?? 0)}</span></div>
      <div class="route-box"><strong>Special Orders:</strong> Cross-Border: <strong>${escapeHtml(br.crossBorderCount ?? 0)}</strong> | Return: <strong>${escapeHtml(br.returnCount ?? 0)}</strong></div>
      <div class="route-box"><strong>Month (${escapeHtml(ms.month || "")}) Payout:</strong> <span style="color:#34d399;"><strong>${escapeHtml(ms.netPayout ?? 0)}</strong></span><br/><span style="font-size:12px; color:#94a3b8;">Month KM: ${escapeHtml(ms.totalKm ?? 0)} KM | Fee: ${escapeHtml(ms.totalFees ?? 0)}</span></div>
    `;
  }

  const trucksEl = byId("owner-trucks-list");
  const trucks = ownerOverview.trucks || [];
  if (trucksEl) {
    if (!trucks.length) {
      trucksEl.innerHTML = "<p style='color:#94a3b8;'>No trucks added yet. Add a truck above to manage your fleet and drivers.</p>";
    } else {
      trucksEl.innerHTML = trucks
        .map((t) => {
          const safeId = escapeHtml(t.id);
          const safeNum = escapeHtml(t.truckNumber);
          const safeDriver = escapeHtml(t.driverName || "Unassigned");
          const safePhone = escapeHtml(t.driverPhone || "");
          return `
            <div class="route-box">
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                <div>
                  <strong>${safeNum}</strong>
                  <span class="badge">${escapeHtml(t.truckType)}</span>
                  <span class="badge">${escapeHtml(t.status)}</span>
                  <span class="badge">${escapeHtml(t.odometerKm ?? 0)} KM</span>
                </div>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <button type="button" class="secondary" onclick="changeTruckDriver('${safeId}', '${safeDriver.replace(/'/g, "\\'")}', '${safePhone.replace(/'/g, "\\'")}')">Change / Adjust Driver</button>
                  <select onchange="updateTruckStatus('${safeId}', this.value)">
                    <option value="AVAILABLE" ${t.status === "AVAILABLE" ? "selected" : ""}>AVAILABLE</option>
                    <option value="ON_LOAD" ${t.status === "ON_LOAD" ? "selected" : ""}>ON_LOAD</option>
                    <option value="MAINTENANCE" ${t.status === "MAINTENANCE" ? "selected" : ""}>MAINTENANCE</option>
                    <option value="INACTIVE" ${t.status === "INACTIVE" ? "selected" : ""}>INACTIVE</option>
                  </select>
                  <button type="button" class="danger" onclick="deleteOwnerTruck('${safeId}', '${safeNum.replace(/'/g, "\\'")}')">Delete</button>
                </div>
              </div>
              <div style="margin-top:6px; font-size:13px; color:#94a3b8;">
                Driver: <strong>${safeDriver}</strong> ${safePhone ? `(${safePhone})` : ""}
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  renderOwnerOrdersTable();
}

async function loadOwnerOverview() {
  if (currentUser?.role !== "TRUCK_OWNER") return;
  const month = byId("ledger-month")?.value || new Date().toISOString().slice(0, 7);
  const res = await apiFetch(`/api/owner/overview?month=${encodeURIComponent(month)}`, {
    headers: headers(false),
  });
  if (!res.ok) return;
  ownerOverview = await res.json();
  renderOwnerOverview();
}

function printOwnerMonthlyStatement() {
  if (!ownerOverview?.monthlyStatement) return alert("Monthly statement not loaded yet");
  const ms = ownerOverview.monthlyStatement;
  const rowsHtml = (ms.orders || [])
    .map(
      (o) => `
        <tr>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.title)}</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.pickupLocation)} -> ${escapeHtml(o.deliveryLocation)}</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.distanceKm)} KM</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.status)} / ${escapeHtml(o.paymentStatus)}</td>
          <td style="padding:6px; border:1px solid #d1d5db;">Payout: ${escapeHtml(o.currency)} ${escapeHtml(Number(o.estimatedPayout ?? o.baseRate ?? 0).toFixed(2))} (Fee: ${escapeHtml(Number(o.driverOrderFee ?? 0).toFixed(2))})</td>
        </tr>
      `
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Truck Owner Monthly Account - ${escapeHtml(ms.month || "")}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111827; padding: 24px; max-width: 820px; margin: 0 auto; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th { background: #f3f4f6; text-align: left; padding: 8px; border: 1px solid #d1d5db; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <h2>TRUCK OWNER MONTHLY ACCOUNT STATEMENT</h2>
  <div><strong>Company / Owner:</strong> ${escapeHtml(currentUser?.companyName || currentUser?.fullName || "")}</div>
  <div><strong>Month:</strong> ${escapeHtml(ms.month || "")} | <strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  <p>
    <strong>Total Orders:</strong> ${escapeHtml(ms.totalOrders ?? 0)} |
    <strong>Delivered:</strong> ${escapeHtml(ms.deliveredOrders ?? 0)} |
    <strong>Month KM:</strong> ${escapeHtml(ms.totalKm ?? 0)} KM |
    <strong>Your Payout:</strong> ${escapeHtml(ms.netPayout ?? 0)} |
    <strong>Platform Fee:</strong> ${escapeHtml(ms.totalFees ?? 0)}
  </p>
  <table>
    <thead>
      <tr>
        <th>Order</th>
        <th>Route</th>
        <th>Distance</th>
        <th>Status / Pay</th>
        <th>Payout &amp; Fee</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="no-print" style="margin-top:16px;"><button onclick="window.print()">Print Monthly Account</button></div>
</body>
</html>`;

  const win = window.open("", "_blank", "width=850,height=700");
  if (!win) return alert("Please allow pop-ups to print report");
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 200);
}

function printOwnerOrdersReport() {
  const list = getFilteredOwnerOrders();
  if (!list.length) return alert("No orders available to print");

  const rowsHtml = list
    .map(
      (o) => `
        <tr>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.title)}</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.pickupLocation)} -> ${escapeHtml(o.deliveryLocation)}</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.distanceKm)} KM</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.truckNumber || o.truckType)} (${escapeHtml(o.driverName || "N/A")})</td>
          <td style="padding:6px; border:1px solid #d1d5db;">${escapeHtml(o.status)} (${escapeHtml(o.paymentStatus)})</td>
          <td style="padding:6px; border:1px solid #d1d5db;">Payout: ${escapeHtml(o.currency)} ${escapeHtml(Number(o.estimatedPayout ?? o.baseRate ?? 0).toFixed(2))} | Fee: ${escapeHtml(Number(o.driverOrderFee ?? 0).toFixed(2))}</td>
        </tr>
      `
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Truck Owner Orders Report</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111827; padding: 24px; max-width: 880px; margin: 0 auto; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th { background: #f3f4f6; text-align: left; padding: 8px; border: 1px solid #d1d5db; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <h2>TRUCK OWNER ORDERS REPORT (${escapeHtml(ownerOrderFilter)})</h2>
  <div><strong>Company / Owner:</strong> ${escapeHtml(currentUser?.companyName || currentUser?.fullName || "")} | <strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  <table>
    <thead>
      <tr>
        <th>Order</th>
        <th>Route</th>
        <th>Distance</th>
        <th>Truck &amp; Driver</th>
        <th>Status</th>
        <th>Payout &amp; Fee</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="no-print" style="margin-top:16px;"><button onclick="window.print()">Print Orders Report</button></div>
</body>
</html>`;

  const win = window.open("", "_blank", "width=900,height=700");
  if (!win) return alert("Please allow pop-ups to print report");
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 200);
}

// Acceptor (DRIVER / TRUCK_OWNER) sees ONLY their payout & platform fee
function getRoleFinanceSummary(load, role) {
  const base = Number(load.baseRate || 0);
  const currency = load.currency || "USD";

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    const fee =
      load.driverOrderFee !== undefined
        ? Number(load.driverOrderFee)
        : load.adminFinance?.platformFee !== undefined
          ? Number(load.adminFinance.platformFee)
          : 2;
    const payout =
      load.estimatedPayout !== undefined
        ? Number(load.estimatedPayout)
        : load.adminFinance?.driverPayout !== undefined
          ? Number(load.adminFinance.driverPayout)
          : Math.max(0, base - fee);

    return {
      text: `Your Amount (Payout): ${currency} ${payout.toFixed(2)} | Platform Fee: ${currency} ${fee.toFixed(2)}`,
      html: `
        <div style="font-size:13px; color:#34d399; margin-top:4px;">
          <strong>Your Amount (Payout): ${escapeHtml(currency)} ${payout.toFixed(2)}</strong> |
          <span style="color:#fb923c;"><strong>Platform Fee: ${escapeHtml(currency)} ${fee.toFixed(2)}</strong></span>
        </div>
      `,
    };
  }

  if (role === "BROKER") {
    const ratePct =
      load.adminFinance?.marginPercent !== undefined
        ? Number(load.adminFinance.marginPercent)
        : 5;
    const profit5 =
      load.brokerProfitAmount !== undefined
        ? Number(load.brokerProfitAmount)
        : load.adminFinance?.marginAmount !== undefined
          ? Number(load.adminFinance.marginAmount)
          : Number((base * (ratePct / 100)).toFixed(2));
    const rateWithProfit = Number((base + profit5).toFixed(2));

    return {
      text: `Platform Profit (${ratePct}%): ${currency} ${profit5.toFixed(2)} | Total Rate: ${currency} ${rateWithProfit.toFixed(2)}`,
      html: `
        <div style="font-size:12px; color:#fb923c; margin-top:4px;">
          Platform Profit (${escapeHtml(ratePct)}%): <strong>${escapeHtml(currency)} ${profit5.toFixed(2)}</strong> |
          Total Rate: <strong>${escapeHtml(currency)} ${rateWithProfit.toFixed(2)}</strong>
        </div>
      `,
    };
  }

  if (role === "DIRECT_SHIPPER") {
    const ratePct =
      load.adminFinance?.marginPercent !== undefined
        ? Number(load.adminFinance.marginPercent)
        : 10;
    const profit10 =
      load.shipperProfitAmount !== undefined
        ? Number(load.shipperProfitAmount)
        : load.adminFinance?.marginAmount !== undefined
          ? Number(load.adminFinance.marginAmount)
          : Number((base * (ratePct / 100)).toFixed(2));
    const shipperTotal = Number((base + profit10).toFixed(2));

    return {
      text: `Platform Profit (${ratePct}%): ${currency} ${profit10.toFixed(2)} | Total Rate: ${currency} ${shipperTotal.toFixed(2)}`,
      html: `
        <div style="font-size:12px; color:#fb923c; margin-top:4px;">
          Platform Profit (${escapeHtml(ratePct)}%): <strong>${escapeHtml(currency)} ${profit10.toFixed(2)}</strong> |
          Total Rate: <strong>${escapeHtml(currency)} ${shipperTotal.toFixed(2)}</strong>
        </div>
      `,
    };
  }

  return { text: "", html: "" };
}

function buildLoadReceiptHtml(load) {
  const role = currentUser?.role || "USER";
  const fin = getRoleFinanceSummary(load, role);
  const shipperCompany = load.companyName || load.shipperCompanyName || "Shipper / Company";
  const carrierCompany = load.carrierCompanyName || load.driverName || "Pending / Unassigned";
  const driverInfo = load.driverName || load.acceptedByName || "Pending / Unassigned";
  const truckInfo = load.truckType || "Standard Truck";
  const vehicleNo =
    load.truckNumber ||
    load.vehicleNumber ||
    load.plateNumber ||
    load.driverTruckNumber ||
    "Not Specified";
  const vehicleDetail = load.truckDetails || `${truckInfo} — ${vehicleNo}`;
  const regionText = REGION_LABELS[load.region] || load.region || "N/A";
  const invoiceBlock = load.invoice
    ? `<div class="row"><strong>Invoice / Bill No:</strong> ${escapeHtml(load.invoice.invoiceNumber)} | <strong>Invoice Total:</strong> ${escapeHtml(load.currency || "USD")} ${escapeHtml(load.invoice.totalAmount)}</div>`
    : `<div class="row"><strong>Invoice / Bill No:</strong> Pending / Not Issued Yet</div>`;

  const billingRow =
    role === "DRIVER" || role === "TRUCK_OWNER"
      ? `<div class="row"><strong>${escapeHtml(fin.text)}</strong></div>`
      : `<div class="row"><strong>Base Rate:</strong> ${escapeHtml(load.currency || "USD")} ${escapeHtml(Number(load.baseRate || 0).toFixed(2))}</div>
         ${fin.text ? `<div class="row"><strong>Role Breakdown:</strong> ${escapeHtml(fin.text)}</div>` : ""}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Receipt - ${escapeHtml(load.id)}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111827; padding: 24px; max-width: 740px; margin: 0 auto; }
    .hdr { border-bottom: 2px solid #111827; padding-bottom: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; gap: 12px; }
    .company { font-size: 13px; font-weight: bold; text-transform: uppercase; color: #374151; letter-spacing: 0.5px; }
    .box { border: 1px solid #d1d5db; border-radius: 8px; padding: 14px; margin-bottom: 14px; }
    .row { margin: 6px 0; font-size: 14px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; background: #f3f4f6; font-weight: bold; font-size: 12px; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div class="company">${escapeHtml(COMPANY_NAME)}</div>
      <h2 style="margin:4px 0 0;">LOAD DISPATCH &amp; RECEIPT</h2>
      <div style="font-size:12px; color:#4b5563;">Generated: ${escapeHtml(new Date().toLocaleString())}</div>
    </div>
    <div style="text-align:right;">
      <div><strong>Load ID:</strong> ${escapeHtml(load.id)}</div>
      <div style="margin-top:4px;"><span class="badge">${escapeHtml(load.status)}</span></div>
    </div>
  </div>

  <div class="box">
    <h3 style="margin-top:0;">Shipment &amp; Route Details</h3>
    <div class="row"><strong>Posting Company / Shipper:</strong> ${escapeHtml(shipperCompany)}</div>
    <div class="row"><strong>Title:</strong> ${escapeHtml(load.title)}</div>
    <div class="row"><strong>Cargo Type:</strong> ${escapeHtml(load.cargoType || "General")}</div>
    <div class="row"><strong>Region:</strong> ${escapeHtml(regionText)}</div>
    <div class="row"><strong>Route:</strong> ${escapeHtml(load.pickupLocation)} &rarr; ${escapeHtml(load.deliveryLocation)}</div>
    <div class="row"><strong>Distance / Weight:</strong> ${escapeHtml(load.distanceValue)} ${escapeHtml(load.distanceUnit)} (${escapeHtml(load.distanceKm ?? "")} KM) | ${escapeHtml(load.weightValue)} ${escapeHtml(load.weightUnit)}</div>
    <div class="row"><strong>Cross-Border:</strong> ${load.isCrossBorder ? `Yes (${escapeHtml(load.originCountry)} -> ${escapeHtml(load.destinationCountry)}, Customs: ${escapeHtml(load.customsStatus || "PENDING_DOCS")})` : "No (Domestic)"}</div>
  </div>

  <div class="box">
    <h3 style="margin-top:0;">Accepted Carrier, Driver &amp; Truck Verification</h3>
    <div class="row"><strong>Accepted By / Driver Name:</strong> ${escapeHtml(driverInfo)}</div>
    <div class="row"><strong>Carrier / Fleet Company:</strong> ${escapeHtml(carrierCompany)}</div>
    <div class="row"><strong>Truck / Vehicle No:</strong> ${escapeHtml(vehicleNo)}</div>
    <div class="row"><strong>Truck / Vehicle Details:</strong> ${escapeHtml(vehicleDetail)}</div>
    <div class="row"><strong>Return Load:</strong> ${load.isReturnLoad ? "Yes" : "No"}</div>
  </div>

  <div class="box">
    <h3 style="margin-top:0;">Rate &amp; Billing Summary</h3>
    ${billingRow}
    <div class="row"><strong>Payment Status:</strong> ${escapeHtml(load.paymentStatus || "UNPAID")}</div>
    ${invoiceBlock}
  </div>

  <div class="no-print" style="margin-top:18px;">
    <button onclick="window.print()">Print Receipt</button>
  </div>
</body>
</html>`;
}

function triggerFileDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function findLoadForReceipt(loadId) {
  const inMain = latestLoads.find((x) => String(x.id) === String(loadId));
  if (inMain) return inMain;
  const inOwner = (ownerOverview?.orders || []).find((x) => String(x.id) === String(loadId));
  return inOwner || null;
}

function printLoadReceipt(loadId) {
  const load = findLoadForReceipt(loadId);
  if (!load) return alert("Load details not found");
  const win = window.open("", "_blank", "width=800,height=700");
  if (!win) return alert("Please allow pop-ups in your browser to print receipt");
  win.document.open();
  win.document.write(buildLoadReceiptHtml(load));
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 200);
}

function downloadLoadReceipt(loadId) {
  const load = findLoadForReceipt(loadId);
  if (!load) return alert("Load details not found");
  const safeId = String(load.id).replace(/[^a-zA-Z0-9_-]/g, "_");
  triggerFileDownload(`receipt-${safeId}.html`, buildLoadReceiptHtml(load), "text/html;charset=utf-8");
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

  const res = await apiFetch(`/api/loads?${params.toString()}`, { headers: headers(false) });
  if (!res.ok) return;
  const loads = await res.json();
  latestLoads = Array.isArray(loads) ? loads : [];
  notifyCompanyOnAcceptedLoads(latestLoads);

  const list = byId("loads-list");
  if (!list) return;
  if (!latestLoads.length) {
    list.innerHTML = "<p style='color:#94a3b8;'>No loads found for selected filters.</p>";
    return;
  }

  const role = currentUser?.role || "";
  const isCarrier = ["DRIVER", "TRUCK_OWNER"].includes(role);

  list.innerHTML = latestLoads
    .map((l) => {
      const safeId = escapeHtml(l.id);
      const safeTitle = escapeHtml(l.title);
      const safeStatus = escapeHtml(l.status);
      const safeRegion = escapeHtml(REGION_LABELS[l.region] || l.region);
      const safeTruck = escapeHtml(l.truckType);
      const safeTruckNo = escapeHtml(l.truckNumber || "");
      const safePickup = escapeHtml(l.pickupLocation);
      const safeDelivery = escapeHtml(l.deliveryLocation);
      const safeCurrency = escapeHtml(l.currency);
      const safeDriver = escapeHtml(l.driverName || "Unassigned");
      const safeCompany = escapeHtml(l.companyName || "");

      const acceptedBanner =
        l.status === "ACCEPTED"
          ? `<div style="font-size:12px; color:#34d399; margin-top:4px;"><strong>Accepted by Driver:</strong> ${safeDriver} (${safeTruck}${safeTruckNo ? ` • ${safeTruckNo}` : ""})</div>`
          : "";

      const hasCoords = l.tracking?.lat != null && l.tracking?.lng != null;
      const trackingText = l.tracking?.shared
        ? hasCoords
          ? `Live GPS (${Number(l.tracking.lat).toFixed(2)}, ${Number(l.tracking.lng).toFixed(2)})`
          : "Location Shared (Awaiting GPS Coords)"
        : "Driver Off Duty / Location Hidden";

      const borderBadge = l.isCrossBorder
        ? `<span class="badge intl">Cross-Border: ${escapeHtml(l.originCountry)} -> ${escapeHtml(l.destinationCountry)} (${escapeHtml(l.customsStatus)})</span>`
        : "";

      const roleFinanceHtml = getRoleFinanceSummary(l, role).html;
      const ratePart = isCarrier
        ? ""
        : ` | Rate: <strong>${safeCurrency} ${escapeHtml(l.baseRate)}</strong>`;

      const invoiceText = l.invoice
        ? `<div style="font-size:12px; color:#4ade80; margin-top:4px;">Invoice: ${escapeHtml(l.invoice.invoiceNumber)} (${safeCurrency} ${escapeHtml(l.invoice.totalAmount)})</div>`
        : "";

      let actions = `
        <button type="button" class="secondary" onclick="openChat('${safeId}', '${safeTitle}')">Messages &amp; Docs</button>
        <button type="button" class="secondary" onclick="printLoadReceipt('${safeId}')">Print Receipt</button>
        <button type="button" class="secondary" onclick="downloadLoadReceipt('${safeId}')">Download Receipt</button>
      `;

      if (isCarrier && l.status === "AVAILABLE") {
        actions += ` <button type="button" onclick="acceptLoad('${safeId}')">Accept Load</button>`;
      }

      if (["DRIVER", "TRUCK_OWNER", "WORKER"].includes(role)) {
        const nextMap = {
          ACCEPTED: "PICKED_UP",
          PICKED_UP: "IN_TRANSIT",
          IN_TRANSIT: "DELIVERED",
        };
        if (nextMap[l.status]) {
          actions += ` <button type="button" onclick="advanceStatus('${safeId}', '${nextMap[l.status]}')">Mark ${nextMap[l.status]}</button>`;
        }
      }

      if (l.isCrossBorder && ["SUPER_ADMIN", "WORKER", "DIRECT_SHIPPER", "BROKER", "DRIVER"].includes(role)) {
        const nextCustoms = l.customsStatus === "CLEARED" ? "PENDING_DOCS" : "CLEARED";
        actions += ` <button type="button" class="secondary" onclick="updateCustoms('${safeId}', '${nextCustoms}')">Customs: ${nextCustoms}</button>`;
      }

      if (["DIRECT_SHIPPER", "BROKER"].includes(role) && l.status === "AVAILABLE") {
        actions += ` <button type="button" class="danger" onclick="deleteLoad('${safeId}')">Delete</button>`;
      }

      return `
        <div class="route-box">
          <div>
            <strong>${safeTitle}</strong>
            <span class="badge">${safeStatus}</span>
            <span class="badge">${safeRegion}</span>
            <span class="badge">${safeTruck}</span>
            ${safeTruckNo ? `<span class="badge">Truck: ${safeTruckNo}</span>` : ""}
            ${l.isReturnLoad ? '<span class="badge">Return Load</span>' : ""}
            ${borderBadge}
          </div>
          <div style="margin-top:6px; font-size:14px;">
            Route: <strong>${safePickup}</strong> &rarr; <strong>${safeDelivery}</strong> |
            ${escapeHtml(l.distanceValue)} ${escapeHtml(l.distanceUnit)} (${escapeHtml(l.distanceKm ?? "")} KM) | ${escapeHtml(l.weightValue)} ${escapeHtml(l.weightUnit)}${ratePart}
          </div>
          <div style="margin-top:4px; font-size:13px; color:#94a3b8;">
            ${safeCompany ? `Company: <strong>${safeCompany}</strong> | ` : ""}Driver: <strong>${safeDriver}</strong> | Truck: <strong>${safeTruck}</strong> | ${escapeHtml(trackingText)}
          </div>
          ${acceptedBanner}
          ${roleFinanceHtml}
          ${invoiceText}
          <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">${actions}</div>
        </div>
      `;
    })
    .join("");
}

async function acceptLoad(id) {
  let truckId = null;
  if (currentUser?.role === "TRUCK_OWNER" && ownerOverview?.trucks?.length) {
    const avail = ownerOverview.trucks.filter((t) => t.status === "AVAILABLE");
    if (avail.length === 1) {
      truckId = avail[0].id;
    } else if (avail.length > 1) {
      const choice = prompt(
        `Enter truck number to assign (${avail.map((t) => t.truckNumber).join(", ")}) or leave blank:`,
        avail[0].truckNumber
      );
      if (choice && choice.trim()) {
        const matched = avail.find((t) => t.truckNumber.toUpperCase() === choice.trim().toUpperCase());
        if (matched) truckId = matched.id;
      }
    }
  }

  const res = await apiFetch(`/api/loads/${encodeURIComponent(id)}/accept`, {
    method: "POST",
    headers: headers(true, { "Idempotency-Key": makeIdempotencyKey("accept") }),
    body: JSON.stringify(truckId ? { truckId } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Could not accept load");
  loadAll();
}

async function advanceStatus(id, nextStatus) {
  const res = await apiFetch(`/api/loads/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: headers(true, { "Idempotency-Key": makeIdempotencyKey("status") }),
    body: JSON.stringify({ nextStatus }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Status update failed");
  loadAll();
}

async function updateCustoms(id, customsStatus) {
  const res = await apiFetch(`/api/loads/${encodeURIComponent(id)}/customs`, {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({ customsStatus }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Customs update failed");
  loadAll();
}

async function deleteLoad(id) {
  const res = await apiFetch(`/api/loads/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: headers(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Delete failed");
  loadAll();
}

function getMonthlyLedgerRows(s, role) {
  const rows = [
    ["Month", s.month || ""],
    ["Total Loads", s.totalLoads ?? 0],
    ["Delivered Loads", s.deliveredLoads ?? 0],
  ];

  if (s.deliveredKm !== undefined) {
    rows.push(["Delivered Distance (KM)", `${s.deliveredKm} KM`]);
  }

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    rows.push(["Your Payouts Earned", s.totalDriverPayouts ?? 0]);
    rows.push(["Platform Fee", s.platformFlatFeesEarned ?? 0]);
  } else if (role === "BROKER") {
    rows.push(["Gross Volume", s.grossVolume ?? 0]);
    rows.push(["Platform Profit (5%)", s.platformMarginEarned ?? 0]);
  } else if (role === "DIRECT_SHIPPER") {
    rows.push(["Gross Volume", s.grossVolume ?? 0]);
    rows.push(["Platform Profit (10%)", s.platformMarginEarned ?? 0]);
  } else if (role === "SUPER_ADMIN") {
    rows.push(["Gross Volume", s.grossVolume ?? 0]);
    rows.push(["Driver Payouts", s.totalDriverPayouts ?? 0]);
    rows.push(["Platform Margin", s.platformMarginEarned ?? 0]);
    rows.push(["Platform Fee", s.platformFlatFeesEarned ?? 0]);
    rows.push(["Net Revenue", s.netPlatformRevenue ?? 0]);
  }
  return rows;
}

function printMonthlyLedger() {
  if (!latestLedger) return alert("Monthly ledger data is not loaded yet");
  const role = currentUser?.role || "USER";
  const rows = getMonthlyLedgerRows(latestLedger, role);
  const trHtml = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:8px; border:1px solid #d1d5db;"><strong>${escapeHtml(k)}</strong></td><td style="padding:8px; border:1px solid #d1d5db;">${escapeHtml(v)}</td></tr>`
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Monthly Ledger - ${escapeHtml(latestLedger.month || "")}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111827; padding: 24px; max-width: 720px; margin: 0 auto; }
    table { width: 100%; border-collapse: collapse; margin-top: 14px; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <h2>MONTHLY ACCOUNT &amp; LEDGER SUMMARY</h2>
  <div><strong>Account:</strong> ${escapeHtml(currentUser?.fullName || "")} (${escapeHtml(role)})</div>
  <div><strong>Month:</strong> ${escapeHtml(latestLedger.month || "")} | <strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  <table>
    <thead>
      <tr>
        <th style="text-align:left; padding:8px; border:1px solid #d1d5db; background:#f3f4f6;">Metric</th>
        <th style="text-align:left; padding:8px; border:1px solid #d1d5db; background:#f3f4f6;">Value</th>
      </tr>
    </thead>
    <tbody>${trHtml}</tbody>
  </table>
  <div class="no-print" style="margin-top:18px;">
    <button onclick="window.print()">Print Monthly Report</button>
  </div>
</body>
</html>`;

  const win = window.open("", "_blank", "width=800,height=650");
  if (!win) return alert("Please allow pop-ups in your browser to print monthly report");
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 200);
}

function downloadMonthlyLedgerCsv() {
  if (!latestLedger) return alert("Monthly ledger data is not loaded yet");
  const role = currentUser?.role || "USER";
  const rows = getMonthlyLedgerRows(latestLedger, role);
  const csv = [
    "Metric,Value",
    ...rows.map(([k, v]) => `"${String(k).replace(/"/g, '""')}","${String(v).replace(/"/g, '""')}"`),
  ].join("\n");
  const safeMonth = String(latestLedger.month || "report").replace(/[^0-9-]/g, "");
  triggerFileDownload(`monthly-ledger-${safeMonth}.csv`, csv, "text/csv;charset=utf-8");
}

async function loadMonthlyLedger() {
  const outEl = byId("ledger-output");
  if (!outEl) return;
  const month = byId("ledger-month")?.value || new Date().toISOString().slice(0, 7);
  const res = await apiFetch(`/api/ledger/monthly?month=${encodeURIComponent(month)}`, {
    headers: headers(false),
  });
  if (!res.ok) return;
  const s = await res.json();
  latestLedger = s;
  const role = currentUser?.role || "";
  const rows = getMonthlyLedgerRows(s, role);

  const cardsHtml = rows
    .filter(([k]) => k !== "Month")
    .map(
      ([k, v]) =>
        `<div class="route-box"><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</div>`
    )
    .join("");

  const exportBar = `
    <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">
      <button type="button" class="secondary" onclick="printMonthlyLedger()">Print Monthly Report</button>
      <button type="button" class="secondary" onclick="downloadMonthlyLedgerCsv()">Download CSV</button>
    </div>
  `;

  outEl.innerHTML = cardsHtml + exportBar;
}

function openChat(loadId, title) {
  activeChatLoadId = loadId;
  if (byId("chat-load-title")) byId("chat-load-title").textContent = title;
  byId("chat-card")?.classList.remove("hidden");
  fetchMessages();
}

async function fetchMessages() {
  if (!activeChatLoadId) return;
  const res = await apiFetch(`/api/loads/${encodeURIComponent(activeChatLoadId)}/messages`, {
    headers: headers(false),
  });
  if (!res.ok) return;
  const msgs = await res.json();
  const box = byId("chat-messages");
  if (!box) return;
  box.innerHTML = (Array.isArray(msgs) ? msgs : [])
    .map((m) => {
      const safeFileUrl =
        m.fileUrl && String(m.fileUrl).startsWith("/uploads/") ? escapeHtml(m.fileUrl) : "";
      const fileLink = safeFileUrl
        ? `<div><a href="${safeFileUrl}" target="_blank" rel="noopener noreferrer" style="color:#fb923c;">Attachment: ${escapeHtml(m.fileName || "File")}</a></div>`
        : "";
      return `<div style="margin-bottom:8px;"><strong>${escapeHtml(m.sender?.fullName || "System")}:</strong> ${escapeHtml(m.body || "")}${fileLink}</div>`;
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

  const res = await apiFetch(`/api/loads/${encodeURIComponent(activeChatLoadId)}/messages`, {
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

// ADMIN PRICING, OIL/FUEL RATE, DISTANCE FEE RANGE & AUDIT LOGS
async function saveAdminPricing() {
  const res = await apiFetch("/api/admin/pricing", {
    method: "PUT",
    headers: headers(true),
    body: JSON.stringify({
      shipperMarginPct: byId("cfg-shipper-margin")?.value,
      brokerMarginPct: byId("cfg-broker-margin")?.value,
      feeThresholdKm: byId("cfg-fee-km")?.value,
      shortRangeFee: byId("cfg-short-fee")?.value,
      longRangeFee: byId("cfg-long-fee")?.value,
      baseFuelPrice: byId("cfg-base-fuel")?.value,
      currentFuelPrice: byId("cfg-curr-fuel")?.value,
      dryVanRatePerMile: byId("cfg-dryvan-rate")?.value,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to update pricing config");
  alert("Pricing, fuel rate & distance fee range saved!");
  loadAdminPanel();
}

async function saveRouteRate() {
  const res = await apiFetch("/api/admin/route-rates", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      pickupLocation: (byId("rr-pickup")?.value || "").trim(),
      deliveryLocation: (byId("rr-delivery")?.value || "").trim(),
      distanceKm: byId("rr-km")?.value || undefined,
      fixedOrAdjRate: Number(byId("rr-rate")?.value || 0),
      isFixedRate: Boolean(byId("rr-fixed")?.checked),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Failed to save route rate");
  if (byId("rr-pickup")) byId("rr-pickup").value = "";
  if (byId("rr-delivery")) byId("rr-delivery").value = "";
  if (byId("rr-km")) byId("rr-km").value = "";
  if (byId("rr-rate")) byId("rr-rate").value = "";
  if (byId("rr-fixed")) byId("rr-fixed").checked = false;
  loadAdminPanel();
}

async function deleteRouteRate(id) {
  const res = await apiFetch(`/api/admin/route-rates/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: headers(false),
  });
  if (!res.ok) return alert("Failed to delete route rate");
  loadAdminPanel();
}

async function createWorker() {
  const res = await apiFetch("/api/admin/workers", {
    method: "POST",
    headers: headers(true),
    body: JSON.stringify({
      fullName: (byId("w-name")?.value || "").trim(),
      email: (byId("w-email")?.value || "").trim(),
      password: byId("w-pass")?.value || "",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return alert(data.error || "Worker creation failed");
  if (byId("w-name")) byId("w-name").value = "";
  if (byId("w-email")) byId("w-email").value = "";
  if (byId("w-pass")) byId("w-pass").value = "";
  loadAdminPanel();
}

async function loadAdminPanel() {
  if (currentUser?.role !== "SUPER_ADMIN") return;

  const pRes = await apiFetch("/api/admin/pricing", { headers: headers(false) });
  if (pRes.ok) {
    const pData = await pRes.json();
    const cfg = pData.config || {};
    if (byId("cfg-shipper-margin")) byId("cfg-shipper-margin").value = cfg.shipperMarginPct ?? 10;
    if (byId("cfg-broker-margin")) byId("cfg-broker-margin").value = cfg.brokerMarginPct ?? 5;
    if (byId("cfg-fee-km")) byId("cfg-fee-km").value = cfg.feeThresholdKm ?? 200;
    if (byId("cfg-short-fee")) byId("cfg-short-fee").value = cfg.shortRangeFee ?? 2;
    if (byId("cfg-long-fee")) byId("cfg-long-fee").value = cfg.longRangeFee ?? 5;
    if (byId("cfg-base-fuel")) byId("cfg-base-fuel").value = cfg.baseFuelPrice ?? 1.6;
    if (byId("cfg-curr-fuel")) byId("cfg-curr-fuel").value = cfg.currentFuelPrice ?? 1.6;
    if (byId("cfg-dryvan-rate")) byId("cfg-dryvan-rate").value = cfg.dryVanRatePerMile ?? 2.35;

    const rrBox = byId("route-rates-list");
    if (rrBox) {
      const rList = pData.routeRates || [];
      rrBox.innerHTML = rList.length
        ? rList
            .map(
              (r) =>
                `<div style="padding:4px 0; border-bottom:1px solid #1e293b; display:flex; justify-content:space-between; align-items:center;">
                  <span><strong>${escapeHtml(r.pickupLocation)}</strong> &rarr; <strong>${escapeHtml(r.deliveryLocation)}</strong> | ${r.isFixedRate ? "Fixed" : "Adj"}: <strong>${escapeHtml(r.fixedOrAdjRate)}</strong> ${r.distanceKm ? `| ${escapeHtml(r.distanceKm)} KM` : ""}</span>
                  <button type="button" class="danger" style="padding:4px 8px; font-size:12px;" onclick="deleteRouteRate('${escapeHtml(r.id)}')">Remove</button>
                </div>`
            )
            .join("")
        : "<span style='color:#94a3b8;'>No custom location-to-location rates set yet.</span>";
    }
  }

  const res = await apiFetch("/api/admin/audit-logs", { headers: headers(false) });
  if (!res.ok) return;
  const logs = await res.json();
  const box = byId("audit-logs-box");
  if (!box) return;
  box.innerHTML = (Array.isArray(logs) ? logs : [])
    .slice(0, 15)
    .map(
      (l) =>
        `<div style="padding:4px 0; border-bottom:1px solid #1e293b;">[${escapeHtml(new Date(
          l.createdAt
        ).toLocaleString())}] <strong>${escapeHtml(l.actor?.fullName || "User")}</strong> (${escapeHtml(l.actor?.role || "")}) &rarr; ${escapeHtml(l.action)} (${escapeHtml(l.details || "")})</div>`
    )
    .join("");
}

renderSession();
