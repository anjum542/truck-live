const COMPANY_NAME = "Truck Live Logistics";

let token = localStorage.getItem("tg_token") || "";
let currentUser = safeParseUser(localStorage.getItem("tg_user"));
let activeChatLoadId = null;
let latestLoads = [];
let latestLedger = null;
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
  previousLoadStatusMap.clear();
  hasLoadedInitialLoads = false;
  localStorage.removeItem("tg_token");
  localStorage.removeItem("tg_user");
  byId("workspace")?.classList.add("hidden");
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
  startLiveSync();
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
}

async function createLoad() {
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
      distanceValue: Number(byId("l-dist")?.value || 0),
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
  await Promise.all([loadLoads(), loadMonthlyLedger(), loadAdminPanel()]);
}

function getRoleFinanceSummary(load, role) {
  const base = Number(load.baseRate || 0);
  const currency = load.currency || "USD";

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    const fee =
      load.driverOrderFee !== undefined
        ? Number(load.driverOrderFee)
        : load.adminFinance?.platformFee !== undefined
          ? Number(load.adminFinance.platformFee)
          : 5;
    const payout =
      load.estimatedPayout !== undefined
        ? Number(load.estimatedPayout)
        : load.adminFinance?.driverPayout !== undefined
          ? Number(load.adminFinance.driverPayout)
          : Math.max(0, base - fee);

    return {
      text: `Base Rate: ${currency} ${base.toFixed(2)} | Order Fee: ${currency} ${fee.toFixed(2)} | Estimated Payout: ${currency} ${payout.toFixed(2)}`,
      html: `
        <div style="font-size:12px; color:#38bdf8; margin-top:4px;">
          Base Rate: <strong>${escapeHtml(currency)} ${base.toFixed(2)}</strong> |
          Order Fee: <strong>${escapeHtml(currency)} ${fee.toFixed(2)}</strong> |
          Estimated Payout: <strong>${escapeHtml(currency)} ${payout.toFixed(2)}</strong>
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
      text: `Platform Profit (${ratePct}%): ${currency} ${profit5.toFixed(2)} | Rate w/ Platform Profit: ${currency} ${rateWithProfit.toFixed(2)}`,
      html: `
        <div style="font-size:12px; color:#fb923c; margin-top:4px;">
          Platform Profit (${escapeHtml(ratePct)}%): <strong>${escapeHtml(currency)} ${profit5.toFixed(2)}</strong> |
          Rate w/ Platform Profit: <strong>${escapeHtml(currency)} ${rateWithProfit.toFixed(2)}</strong>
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
      text: `Platform Profit (${ratePct}%): ${currency} ${profit10.toFixed(2)} | Shipper Total Rate: ${currency} ${shipperTotal.toFixed(2)}`,
      html: `
        <div style="font-size:12px; color:#fb923c; margin-top:4px;">
          Platform Profit (${escapeHtml(ratePct)}%): <strong>${escapeHtml(currency)} ${profit10.toFixed(2)}</strong> |
          Shipper Total Rate: <strong>${escapeHtml(currency)} ${shipperTotal.toFixed(2)}</strong>
        </div>
      `,
    };
  }

  return { text: "", html: "" };
}

function buildLoadReceiptHtml(load) {
  const role = currentUser?.role || "USER";
  const fin = getRoleFinanceSummary(load, role);
  const driverInfo = load.driverName ? load.driverName : "Pending / Unassigned";
  const truckInfo = load.truckType || "Standard Truck";
  const vehicleNo =
    load.truckNumber ||
    load.vehicleNumber ||
    load.plateNumber ||
    load.driverTruckNumber ||
    "Not Specified";
  const builtyNo = load.builtyNumber || load.biltyNumber || load.waybillNumber || "N/A";
  const regionText = REGION_LABELS[load.region] || load.region || "N/A";
  const invoiceBlock = load.invoice
    ? `<div class="row"><strong>Invoice / Bill No:</strong> ${escapeHtml(load.invoice.invoiceNumber)} | <strong>Invoice Total:</strong> ${escapeHtml(load.currency || "USD")} ${escapeHtml(load.invoice.totalAmount)}</div>`
    : `<div class="row"><strong>Invoice / Bill No:</strong> Pending / Not Issued Yet</div>`;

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
    <div class="row"><strong>Title:</strong> ${escapeHtml(load.title)}</div>
    <div class="row"><strong>Cargo Type:</strong> ${escapeHtml(load.cargoType || "General")}</div>
    <div class="row"><strong>Region:</strong> ${escapeHtml(regionText)}</div>
    <div class="row"><strong>Route:</strong> ${escapeHtml(load.pickupLocation)} &rarr; ${escapeHtml(load.deliveryLocation)}</div>
    <div class="row"><strong>Distance / Weight:</strong> ${escapeHtml(load.distanceValue)} ${escapeHtml(load.distanceUnit)} | ${escapeHtml(load.weightValue)} ${escapeHtml(load.weightUnit)}</div>
    <div class="row"><strong>Builty / Waybill No:</strong> ${escapeHtml(builtyNo)}</div>
    <div class="row"><strong>Cross-Border:</strong> ${load.isCrossBorder ? `Yes (${escapeHtml(load.originCountry)} -> ${escapeHtml(load.destinationCountry)}, Customs: ${escapeHtml(load.customsStatus || "PENDING_DOCS")})` : "No (Domestic)"}</div>
  </div>

  <div class="box">
    <h3 style="margin-top:0;">Accepted Driver &amp; Truck Details</h3>
    <div class="row"><strong>Accepted By / Driver Name:</strong> ${escapeHtml(driverInfo)}</div>
    <div class="row"><strong>Truck Type:</strong> ${escapeHtml(truckInfo)}</div>
    <div class="row"><strong>Truck / Vehicle No:</strong> ${escapeHtml(vehicleNo)}</div>
    <div class="row"><strong>Return Load:</strong> ${load.isReturnLoad ? "Yes" : "No"}</div>
  </div>

  <div class="box">
    <h3 style="margin-top:0;">Rate &amp; Billing Summary</h3>
    <div class="row"><strong>Base Rate:</strong> ${escapeHtml(load.currency || "USD")} ${escapeHtml(Number(load.baseRate || 0).toFixed(2))}</div>
    <div class="row"><strong>Payment Status:</strong> ${escapeHtml(load.paymentStatus || "UNPAID")}</div>
    ${fin.text ? `<div class="row"><strong>Role Breakdown:</strong> ${escapeHtml(fin.text)}</div>` : ""}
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

function printLoadReceipt(loadId) {
  const load = latestLoads.find((x) => String(x.id) === String(loadId));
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
  const load = latestLoads.find((x) => String(x.id) === String(loadId));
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

  list.innerHTML = latestLoads
    .map((l) => {
      const safeId = escapeHtml(l.id);
      const safeTitle = escapeHtml(l.title);
      const safeStatus = escapeHtml(l.status);
      const safeRegion = escapeHtml(REGION_LABELS[l.region] || l.region);
      const safeTruck = escapeHtml(l.truckType);
      const safePickup = escapeHtml(l.pickupLocation);
      const safeDelivery = escapeHtml(l.deliveryLocation);
      const safeCurrency = escapeHtml(l.currency);
      const safeDriver = escapeHtml(l.driverName || "Unassigned");

      const acceptedBanner =
        l.status === "ACCEPTED"
          ? `<div style="font-size:12px; color:#34d399; margin-top:4px;"><strong>Accepted by Driver:</strong> ${safeDriver} (${safeTruck})</div>`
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

      const invoiceText = l.invoice
        ? `<div style="font-size:12px; color:#4ade80; margin-top:4px;">Invoice: ${escapeHtml(l.invoice.invoiceNumber)} (${safeCurrency} ${escapeHtml(l.invoice.totalAmount)})</div>`
        : "";

      let actions = `
        <button type="button" class="secondary" onclick="openChat('${safeId}', '${safeTitle}')">Messages &amp; Docs</button>
        <button type="button" class="secondary" onclick="printLoadReceipt('${safeId}')">Print Receipt</button>
        <button type="button" class="secondary" onclick="downloadLoadReceipt('${safeId}')">Download Receipt</button>
      `;

      if (["DRIVER", "TRUCK_OWNER"].includes(role) && l.status === "AVAILABLE") {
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
            ${l.isReturnLoad ? '<span class="badge">Return Load</span>' : ""}
            ${borderBadge}
          </div>
          <div style="margin-top:6px; font-size:14px;">
            Route: <strong>${safePickup}</strong> &rarr; <strong>${safeDelivery}</strong> |
            ${escapeHtml(l.distanceValue)} ${escapeHtml(l.distanceUnit)} | ${escapeHtml(l.weightValue)} ${escapeHtml(l.weightUnit)} |
            Rate: <strong>${safeCurrency} ${escapeHtml(l.baseRate)}</strong>
          </div>
          <div style="margin-top:4px; font-size:13px; color:#94a3b8;">
            Driver: <strong>${safeDriver}</strong> | Truck: <strong>${safeTruck}</strong> | ${escapeHtml(trackingText)}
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
  const res = await apiFetch(`/api/loads/${encodeURIComponent(id)}/accept`, {
    method: "POST",
    headers: headers(false, { "Idempotency-Key": makeIdempotencyKey("accept") }),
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

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    rows.push(["Driver Payouts Earned", s.totalDriverPayouts ?? 0]);
    rows.push(["Order Fees ($5/order)", s.platformFlatFeesEarned ?? 0]);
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
    rows.push(["Flat Fees ($5/order)", s.platformFlatFeesEarned ?? 0]);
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
