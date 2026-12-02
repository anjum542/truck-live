require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const path = require("path");
const systemRoutes = require("./routes/system");

const app = express();
const PORT = process.env.PORT || 8080;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api", limiter);

app.use("/uploads", express.static(path.join(__dirname, "uploads")));
app.use(express.static(path.join(__dirname, "public")));

const loads = [];
const driverLocations = new Map();

const ALLOWED_TRANSITIONS = {
  AVAILABLE: ["ACCEPTED"],
  ACCEPTED: ["PICKED_UP"],
  PICKED_UP: ["IN_TRANSIT"],
  IN_TRANSIT: ["DELIVERED"],
  DELIVERED: [],
};

function calculatePricing(role, baseRate) {
  const base = Number(baseRate || 0);
  if (role === "BROKER") {
    const marginPercent = 5;
    const marginAmount = Number(((base * marginPercent) / 100).toFixed(2));
    return {
      baseRate: base,
      marginPercent,
      marginAmount,
      rateWithProfit: Number((base + marginAmount).toFixed(2)),
    };
  }

  // DIRECT_SHIPPER default: 10% platform profit added
  const marginPercent = 10;
  const marginAmount = Number(((base * marginPercent) / 100).toFixed(2));
  return {
    baseRate: base,
    marginPercent,
    marginAmount,
    rateWithProfit: Number((base + marginAmount).toFixed(2)),
  };
}

function shapeLoadForRole(load, role) {
  const out = { ...load };
  const loc = load.driverId ? driverLocations.get(load.driverId) : null;
  out.tracking = loc && loc.locationShared
    ? { shared: true, lat: loc.lat, lng: loc.lng, updatedAt: loc.updatedAt }
    : { shared: false, lat: null, lng: null, updatedAt: null };

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    out.totalFare = load.baseRate;
    out.driverOrderFee = 5.0;
    out.estimatedPayout = load.driverPayout;
  } else if (role === "BROKER") {
    out.platformProfitPercent = 5;
    out.brokerProfitAmount = load.marginAmount;
    out.rateWithPlatformProfit = load.rateWithProfit;
  } else if (role === "DIRECT_SHIPPER") {
    out.platformProfitPercent = 10;
    out.shipperProfitAmount = load.marginAmount;
    out.rateWithPlatformProfit = load.rateWithProfit;
  }
  return out;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, port: PORT, service: "truck-live-server" });
});

app.post("/api/loads", (req, res) => {
  const body = req.body || {};
  const role = body.role || "DIRECT_SHIPPER";
  const dist = Number(body.distanceValue || 100);
  const weight = Number(body.weightValue || 10000);
  const baseRate = Number(
    body.baseRate || (dist * 2.25 + Math.max(0, (weight - 5000) / 1000) * 8).toFixed(2)
  );
  const pricing = calculatePricing(role, baseRate);
  const platformFee = 5.0;

  const load = {
    id: `load_${Date.now()}`,
    title: body.title || "Freight Load",
    cargoType: body.cargoType || "General",
    truckType: body.truckType || "DRY_VAN",
    region: body.region || "NA_USA_CAN",
    currency: body.currency || "USD",
    weightValue: weight,
    distanceValue: dist,
    pickupLocation: body.pickupLocation || "Pickup",
    deliveryLocation: body.deliveryLocation || "Delivery",
    creatorRole: role,
    driverId: null,
    driverName: null,
    status: "AVAILABLE",
    paymentStatus: "UNPAID",
    platformFee,
    driverPayout: Number(Math.max(0, baseRate - platformFee).toFixed(2)),
    ...pricing,
  };

  loads.unshift(load);
  res.status(201).json(load);
});

app.get("/api/loads", (req, res) => {
  const role = req.headers["x-user-role"] || "DIRECT_SHIPPER";
  res.json(loads.map((l) => shapeLoadForRole(l, role)));
});

app.post("/api/loads/:id/accept", (req, res) => {
  const load = loads.find((l) => l.id === req.params.id);
  if (!load) return res.status(404).json({ error: "Load not found" });
  if (load.status !== "AVAILABLE") {
    return res.status(409).json({ error: "Load no longer available" });
  }

  const body = req.body || {};
  load.status = "ACCEPTED";
  load.paymentStatus = "HELD";
  load.driverId = body.driverId || "driver_default";
  load.driverName = body.driverName || "Assigned Driver";

  res.json(shapeLoadForRole(load, req.headers["x-user-role"] || "DRIVER"));
});

app.post("/api/loads/:id/status", (req, res) => {
  const load = loads.find((l) => l.id === req.params.id);
  if (!load) return res.status(404).json({ error: "Load not found" });

  const { nextStatus } = req.body || {};
  const allowed = ALLOWED_TRANSITIONS[load.status] || [];
  if (!allowed.includes(nextStatus)) {
    return res.status(400).json({
      error: `Invalid transition from ${load.status} to ${nextStatus}`,
    });
  }

  load.status = nextStatus;
  if (nextStatus === "DELIVERED") {
    load.paymentStatus = "RELEASED";
  }

  res.json(shapeLoadForRole(load, req.headers["x-user-role"] || "DRIVER"));
});

app.post("/api/location/toggle", (req, res) => {
  const body = req.body || {};
  const driverId = body.driverId || "driver_default";
  const shared = Boolean(body.locationShared);

  const record = {
    driverId,
    locationShared: shared,
    lat: shared && typeof body.lat === "number" ? body.lat : null,
    lng: shared && typeof body.lng === "number" ? body.lng : null,
    updatedAt: shared ? new Date().toISOString() : null,
  };

  driverLocations.set(driverId, record);
  res.json(record);
});

app.get("/api/ledger/monthly", (_req, res) => {
  const delivered = loads.filter((l) => l.status === "DELIVERED");
  const grossVolume = Number(
    delivered.reduce((s, l) => s + Number(l.baseRate || 0), 0).toFixed(2)
  );
  const marginSum = Number(
    delivered.reduce((s, l) => s + Number(l.marginAmount || 0), 0).toFixed(2)
  );
  const flatFees = Number((delivered.length * 5).toFixed(2));

  res.json({
    totalLoads: loads.length,
    deliveredLoads: delivered.length,
    grossVolume,
    totalDriverPayouts: Number(
      delivered.reduce((s, l) => s + Number(l.driverPayout || 0), 0).toFixed(2)
    ),
    platformMarginEarned: marginSum,
    platformFlatFeesEarned: flatFees,
    netPlatformRevenue: Number((marginSum + flatFees).toFixed(2)),
  });
});

app.use("/api", systemRoutes);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  if (err && err.message) {
    return res.status(400).json({ error: err.message });
  }
  return res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
