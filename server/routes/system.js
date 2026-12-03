const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { requireAuth, allowRoles, JWT_SECRET, prisma } = require("../middleware/auth");

const router = express.Router();
const IDENTITY_PEPPER = process.env.IDENTITY_PEPPER || "change-this-in-production-env";

const uploadDir = path.join(__dirname, "../../uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const allowedMime = ["application/pdf", "image/jpeg", "image/png"];
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const safeName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
      cb(null, safeName);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!allowedMime.includes(file.mimetype)) {
      return cb(new Error("Only PDF, JPG, and PNG files are allowed"));
    }
    cb(null, true);
  },
});

const rateBuckets = new Map();
const loginFailures = new Map();
const idempotencyCache = new Map();

function checkRateLimit(key, maxRequests, windowMs) {
  const now = Date.now();
  const entry = rateBuckets.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  rateBuckets.set(key, entry);
  return entry.count <= maxRequests;
}

function rateLimitMiddleware(prefix, maxRequests, windowMs) {
  return (req, res, next) => {
    const ip = req.headers["x-forwarded-for"] || req.ip || "unknown";
    if (!checkRateLimit(`${prefix}:${ip}`, maxRequests, windowMs)) {
      return res.status(429).json({ error: "Too many requests. Please try again later." });
    }
    next();
  };
}

function getIdempotencyRecord(key) {
  if (!key) return null;
  const rec = idempotencyCache.get(key);
  if (!rec) return null;
  if (Date.now() > rec.expiresAt) {
    idempotencyCache.delete(key);
    return null;
  }
  return rec;
}

function saveIdempotencyRecord(key, statusCode, payload, ttlMs = 10 * 60 * 1000) {
  if (!key) return;
  idempotencyCache.set(key, {
    statusCode,
    payload,
    expiresAt: Date.now() + ttlMs,
  });
}

function verifyFileMagicBytes(filePath, mimetype) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(8);
    fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);

    if (mimetype === "application/pdf") {
      return buf.subarray(0, 5).toString("utf8") === "%PDF-";
    }
    if (mimetype === "image/jpeg") {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mimetype === "image/png") {
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    }
    return false;
  } catch {
    return false;
  }
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup error
  }
}

function normalizePhone(phone = "") {
  return String(phone).replace(/[^\d+]/g, "").trim();
}

function normalizeDocId(id = "") {
  return String(id).replace(/[^A-Za-z0-9]/g, "").toUpperCase().trim();
}

function hashValue(prefix, rawValue) {
  const clean = String(rawValue || "").trim();
  if (!clean) return null;
  return crypto.createHmac("sha256", IDENTITY_PEPPER).update(`${prefix}:${clean}`).digest("hex");
}

function hashImageBase64(dataUrlOrBase64 = "") {
  const clean = String(dataUrlOrBase64).replace(/^data:image\/\w+;base64,/, "").trim();
  if (!clean || clean.length < 200) return null;
  return crypto.createHash("sha256").update(clean).digest("hex");
}

function isSuspiciousDummyId(cleanId = "") {
  if (!cleanId || cleanId.length < 5) return true;
  const blockedPatterns = [
    /^(.)\1+$/,
    /^(12345+|00000+|99999+|TEST+|DEMO+|FAKE+|NONE+|NULL+)$/i,
  ];
  return blockedPatterns.some((rx) => rx.test(cleanId));
}

const REGION_DEFAULTS = {
  EUROPE_UK_NO: { currency: "EUR", distanceUnit: "km", weightUnit: "kg", ivaRate: 0.23 },
  NA_USA_CAN: { currency: "USD", distanceUnit: "miles", weightUnit: "lbs", ivaRate: 0.0 },
  ARAB_GCC: { currency: "AED", distanceUnit: "km", weightUnit: "kg", ivaRate: 0.05 },
  AUSTRALIA: { currency: "AUD", distanceUnit: "km", weightUnit: "kg", ivaRate: 0.1 },
  CHINA: { currency: "CNY", distanceUnit: "km", weightUnit: "kg", ivaRate: 0.13 },
  RUSSIA: { currency: "RUB", distanceUnit: "km", weightUnit: "kg", ivaRate: 0.2 },
};

const ROLE_REQUIRED_DOCS = {
  DIRECT_SHIPPER: ["BUSINESS_REGISTRATION"],
  BROKER: ["BUSINESS_REGISTRATION", "COMPANY_TAX_ID"],
  DRIVER: ["DRIVERS_LICENSE"],
  TRUCK_OWNER: ["VEHICLE_REGISTRATION", "INSURANCE_CERTIFICATE"],
  WORKER: ["WORK_PERMIT_ID"],
};

const VALID_DOC_TYPES = [
  "DRIVERS_LICENSE",
  "COMMERCIAL_LICENSE_CDL",
  "VEHICLE_REGISTRATION",
  "INSURANCE_CERTIFICATE",
  "BUSINESS_REGISTRATION",
  "COMPANY_TAX_ID",
  "WORK_PERMIT_ID",
  "OTHER",
];

const VALID_TRUCK_TYPES = ["BOX", "DRY_VAN", "REEFER", "FLATBED", "LARGE"];
const VALID_TRUCK_STATUSES = ["AVAILABLE", "ON_LOAD", "MAINTENANCE", "INACTIVE"];

const ALLOWED_TRANSITIONS = {
  AVAILABLE: ["ACCEPTED"],
  ACCEPTED: ["PICKED_UP"],
  PICKED_UP: ["IN_TRANSIT"],
  IN_TRANSIT: ["DELIVERED"],
  DELIVERED: [],
};

const DEFAULT_PRICING_CONFIG = {
  id: "default",
  shipperMarginPct: 10.0,
  brokerMarginPct: 5.0,
  feeThresholdKm: 200.0,
  shortRangeFee: 2.0,
  longRangeFee: 5.0,
  baseFuelPrice: 1.6,
  currentFuelPrice: 1.6,
  fuelAdjustmentPerPct: 0.015,
  boxRatePerMile: 1.85,
  dryVanRatePerMile: 2.35,
  reeferRatePerMile: 2.75,
  flatbedRatePerMile: 2.65,
  largeRatePerMile: 3.1,
  crossBorderSurcharge: 45.0,
};

function normalizeLocKey(str) {
  return String(str || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function toKm(distanceValue, distanceUnit) {
  const val = Number(distanceValue || 0);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return distanceUnit === "miles" ? Number((val * 1.60934).toFixed(2)) : Number(val.toFixed(2));
}

function inferRouteDistance(pickupLocation, deliveryLocation, region, distanceUnit, routeRate) {
  if (routeRate && Number(routeRate.distanceKm) > 0) {
    const km = Number(routeRate.distanceKm);
    return distanceUnit === "miles" ? Number((km / 1.60934).toFixed(1)) : Number(km.toFixed(1));
  }

  const p = normalizeLocKey(pickupLocation);
  const d = normalizeLocKey(deliveryLocation);
  if (!p || !d) return 0;

  if (p === d) return distanceUnit === "miles" ? 25 : 40;

  let hash = 0;
  const pair = `${p}=>${d}`;
  for (let i = 0; i < pair.length; i += 1) {
    hash = (hash * 31 + pair.charCodeAt(i)) % 900;
  }
  const baseKm = 80 + hash;
  return distanceUnit === "miles" ? Number((baseKm / 1.60934).toFixed(1)) : Number(baseKm.toFixed(1));
}

async function getActivePricingConfig() {
  try {
    const cfg = await prisma.pricingConfig.findUnique({ where: { id: "default" } });
    return { ...DEFAULT_PRICING_CONFIG, ...(cfg || {}) };
  } catch {
    return { ...DEFAULT_PRICING_CONFIG };
  }
}

async function findMatchingRouteRate(pickupLocation, deliveryLocation) {
  const pNorm = normalizeLocKey(pickupLocation);
  const dNorm = normalizeLocKey(deliveryLocation);
  if (!pNorm || !dNorm) return null;

  try {
    const exact = await prisma.routeRate.findUnique({
      where: {
        pickupLocation_deliveryLocation: {
          pickupLocation: pNorm,
          deliveryLocation: dNorm,
        },
      },
    });
    if (exact) return exact;

    const all = await prisma.routeRate.findMany({ take: 200 });
    return (
      all.find(
        (r) =>
          (pNorm.includes(normalizeLocKey(r.pickupLocation)) &&
            dNorm.includes(normalizeLocKey(r.deliveryLocation))) ||
          (normalizeLocKey(r.pickupLocation).includes(pNorm) &&
            normalizeLocKey(r.deliveryLocation).includes(dNorm))
      ) || null
    );
  } catch {
    return null;
  }
}

function calculatePricing({
  role,
  distanceValue,
  weightValue,
  truckType,
  distanceUnit,
  isCrossBorder,
  config = DEFAULT_PRICING_CONFIG,
  routeRate = null,
}) {
  const perMileMap = {
    BOX: Number(config.boxRatePerMile ?? 1.85),
    DRY_VAN: Number(config.dryVanRatePerMile ?? 2.35),
    REEFER: Number(config.reeferRatePerMile ?? 2.75),
    FLATBED: Number(config.flatbedRatePerMile ?? 2.65),
    LARGE: Number(config.largeRatePerMile ?? 3.1),
  };

  const baseUnitRate = perMileMap[truckType] || Number(config.dryVanRatePerMile ?? 2.35);
  const effectiveUnitRate = distanceUnit === "km" ? baseUnitRate * 0.62 : baseUnitRate;
  const weightThreshold = distanceUnit === "km" ? 2250 : 5000;
  const weightFactor = Math.max(0, (Number(weightValue || 0) - weightThreshold) / 1000) * 0.08;
  const borderSurcharge = isCrossBorder ? Number(config.crossBorderSurcharge ?? 45.0) : 0;

  const dist = Math.max(0, Number(distanceValue || 0));
  const distKm = toKm(dist, distanceUnit);

  const baseFuel = Math.max(0.01, Number(config.baseFuelPrice ?? 1.6));
  const currFuel = Math.max(0, Number(config.currentFuelPrice ?? baseFuel));
  const fuelDeltaPct = ((currFuel - baseFuel) / baseFuel) * 100;
  const fuelMultiplier = Math.max(0.5, 1 + (fuelDeltaPct * Number(config.fuelAdjustmentPerPct ?? 0.015)) / 100);

  const routeAdj = Number(routeRate?.fixedOrAdjRate || 0);
  const computedRate = dist * (effectiveUnitRate + weightFactor) * fuelMultiplier + borderSurcharge;
  const baseRate = Number(
    Math.max(
      10,
      routeRate?.isFixedRate ? Math.max(0, routeAdj) * fuelMultiplier + borderSurcharge : computedRate + routeAdj
    ).toFixed(2)
  );

  const marginPercent =
    role === "BROKER" ? Number(config.brokerMarginPct ?? 5) : Number(config.shipperMarginPct ?? 10);
  const marginAmount = Number(((baseRate * marginPercent) / 100).toFixed(2));
  const rateWithProfit = Number((baseRate + marginAmount).toFixed(2));

  const feeThresholdKm = Math.max(1, Number(config.feeThresholdKm ?? 200));
  const shortRangeFee = Math.max(0, Number(config.shortRangeFee ?? 2));
  const longRangeFee = Math.max(0, Number(config.longRangeFee ?? 5));
  const platformFee = Number((distKm > feeThresholdKm ? longRangeFee : shortRangeFee).toFixed(2));

  const driverPayout = Number(Math.max(0, baseRate - platformFee).toFixed(2));

  return {
    baseRate,
    marginPercent,
    marginAmount,
    rateWithProfit,
    platformFee,
    feeRangeKm: feeThresholdKm,
    driverPayout,
    distanceKm: distKm,
    fuelDeltaPct: Number(fuelDeltaPct.toFixed(2)),
    currentFuelPrice: currFuel,
    baseFuelPrice: baseFuel,
    routeRateApplied: Boolean(routeRate),
  };
}

function buildTransparentPaymentBreakdown({
  carrierNetPayout = 0,
  platformFee = 5,
  currency = "EUR",
  region = "EUROPE_UK_NO",
  carrierStripeAccountId = null,
}) {
  const chosenRegion = REGION_DEFAULTS[region] ? region : "EUROPE_UK_NO";
  const regCfg = REGION_DEFAULTS[chosenRegion];
  const chosenCurrency = ["EUR", "USD", "CAD"].includes(currency) ? currency : regCfg.currency;

  const net = Number(Number(carrierNetPayout || 0).toFixed(2));
  const fee = Number(Number(platformFee ?? 5).toFixed(2));
  const ivaRate = regCfg.ivaRate ?? 0.23;
  const ivaAmount = Number((fee * ivaRate).toFixed(2));
  const totalAmount = Number((net + fee + ivaAmount).toFixed(2));

  return {
    currency: chosenCurrency,
    carrierNetPayout: net,
    platformFee: fee,
    ivaRate,
    ivaAmount,
    totalAmount,
    hiddenDeductions: 0,
    stripeConnect: {
      mode: "SOFTWARE_MARKETPLACE_SPLIT",
      carrierConnectedAccount: carrierStripeAccountId,
      carrierTransferAmount: net,
      platformFeeRetained: fee,
      platformTaxRetained: ivaAmount,
    },
  };
}

function buildComplianceAndContract(body = {}) {
  const directContractAccepted = Boolean(body.directContractAccepted);
  const compliance = {
    cmrNumber: body.cmrNumber ? String(body.cmrNumber).trim() : null,
    eGtReference: body.eGtReference ? String(body.eGtReference).trim() : null,
    carrierLicense: body.carrierLicense ? normalizeDocId(body.carrierLicense) : null,
    insurancePolicy: body.insurancePolicy ? String(body.insurancePolicy).trim() : null,
    bolNumber: body.bolNumber ? String(body.bolNumber).trim() : null,
    podReference: body.podReference ? String(body.podReference).trim() : null,
  };

  return {
    directContractAccepted,
    directContractAcceptedAt: directContractAccepted ? new Date().toISOString() : null,
    contractStatement:
      "The transport contract is directly between Shipper and Carrier. TruckGo acts solely as a software marketplace.",
    compliance,
  };
}

function generateDualInvoices({ breakdown, carrierName, shipperName, payerRole, compliance }) {
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const issuedAt = new Date().toISOString();

  const invoiceA = {
    invoiceNumber: `TG-FRT-${suffix}`,
    type: "CARRIER_TO_SHIPPER_FREIGHT_RECEIPT",
    issuedAt,
    from: carrierName || "Carrier",
    to: shipperName || "Shipper",
    freightAmount: breakdown.carrierNetPayout,
    currency: breakdown.currency,
    compliance,
  };

  const invoiceB = {
    invoiceNumber: `TG-FEE-${suffix}`,
    type: "TRUCKGO_TO_USER_PLATFORM_FEE_INVOICE",
    issuedAt,
    from: "TruckGo Marketplace",
    to: shipperName || "Marketplace User",
    role: payerRole || "DIRECT_SHIPPER",
    platformFee: breakdown.platformFee,
    ivaRate: breakdown.ivaRate,
    ivaAmount: breakdown.ivaAmount,
    totalFeeWithTax: Number((breakdown.platformFee + breakdown.ivaAmount).toFixed(2)),
    currency: breakdown.currency,
  };

  return { invoiceA, invoiceB };
}

async function postStageAlert(loadId, actorId, stageText) {
  await prisma.loadMessage.create({
    data: { loadId, senderId: actorId, body: stageText, isSystemMsg: true },
  });
}

async function logAudit(actorId, action, targetType, targetId, details = "") {
  await prisma.auditLog.create({
    data: { actorId, action, targetType, targetId, details },
  });
}

async function autoVerifyUserDocuments(userId, actorId = null, extraInput = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { documents: true },
  });
  if (!user) return null;

  const requiredDocs = ROLE_REQUIRED_DOCS[user.role] || [];
  const docNumberRegex = /^[A-Za-z0-9\-/]{5,35}$/;

  for (const doc of user.documents) {
    const isAllowedType = VALID_DOC_TYPES.includes(doc.docType);
    const cleanDocNum = normalizeDocId(doc.documentNumber || "");
    const hasValidNumber =
      typeof doc.documentNumber === "string" &&
      docNumberRegex.test(doc.documentNumber.trim()) &&
      !isSuspiciousDummyId(cleanDocNum);

    const fullDiskPath = doc.fileUrl ? path.join(uploadDir, path.basename(doc.fileUrl)) : null;
    const fileLooksReal =
      fullDiskPath &&
      verifyFileMagicBytes(
        fullDiskPath,
        path.extname(fullDiskPath).toLowerCase() === ".pdf"
          ? "application/pdf"
          : path.extname(fullDiskPath).toLowerCase() === ".png"
            ? "image/png"
            : "image/jpeg"
      );

    if (doc.status !== "VERIFIED" && isAllowedType && hasValidNumber && doc.fileUrl && fileLooksReal) {
      await prisma.userDocument.update({
        where: { id: doc.id },
        data: {
          status: "VERIFIED",
          reviewNote: "Auto-verified after document signature, number & anti-dummy check",
          reviewedById: actorId || user.id,
          reviewedAt: new Date(),
        },
      });
    }
  }

  const refreshedDocs = await prisma.userDocument.findMany({ where: { userId } });
  const hasRealVerifiedDoc = refreshedDocs.some((d) => d.status === "VERIFIED");
  const allRequiredVerified =
    requiredDocs.length > 0 &&
    requiredDocs.every((reqType) =>
      refreshedDocs.some((d) => d.docType === reqType && d.status === "VERIFIED")
    );

  const faceHash = hashImageBase64(extraInput.faceSnapshot || extraInput.faceImageBase64 || "");
  const autoVerified = allRequiredVerified || (hasRealVerifiedDoc && Boolean(faceHash));

  const nextStatus = autoVerified
    ? "VERIFIED"
    : refreshedDocs.length > 0
      ? "PENDING_REVIEW"
      : "UNVERIFIED";

  return prisma.user.update({
    where: { id: userId },
    data: {
      verificationStatus: nextStatus,
      isVerified: autoVerified,
      verifiedAt: autoVerified ? user.verifiedAt || new Date() : null,
      rejectionReason: null,
    },
    select: {
      id: true,
      role: true,
      isVerified: true,
      verificationStatus: true,
      verifiedAt: true,
    },
  });
}

async function requireVerifiedUser(req, res, next) {
  if (req.user.role === "SUPER_ADMIN") return next();

  const dbUser = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { isVerified: true, verificationStatus: true, role: true, isActive: true },
  });

  if (!dbUser || !dbUser.isActive) {
    return res.status(403).json({ error: "Account inactive or not found" });
  }

  if (!dbUser.isVerified && dbUser.verificationStatus !== "VERIFIED") {
    return res.status(403).json({
      error: "Account verification required before performing this action",
      verificationStatus: dbUser.verificationStatus || "UNVERIFIED",
      requiredDocuments: ROLE_REQUIRED_DOCS[dbUser.role] || [],
    });
  }
  next();
}

function shapeLoadForRole(load, role) {
  const tracking =
    load.driver && load.driver.locationShared
      ? { shared: true, lat: load.driver.lastLat, lng: load.driver.lastLng, updatedAt: load.driver.lastLocAt }
      : { shared: false, lat: null, lng: null, updatedAt: null };

  const marginAmount =
    load.marginAmount !== undefined && load.marginAmount !== null
      ? Number(load.marginAmount)
      : Number(((Number(load.baseRate || 0) * Number(load.marginPercent || 0)) / 100).toFixed(2));
  const rateWithProfit = Number((Number(load.baseRate || 0) + marginAmount).toFixed(2));
  const orderFee = Number(load.platformFee ?? 2);
  const driverPayout =
    load.driverPayout !== undefined && load.driverPayout !== null
      ? Number(load.driverPayout)
      : Number(Math.max(0, Number(load.baseRate || 0) - orderFee).toFixed(2));

  const shipperCompany = load.shipper?.companyName || load.shipper?.fullName || "Shipper / Company";
  const carrierCompany = load.truckOwner?.companyName || load.truckOwner?.fullName || load.driver?.fullName || null;
  const acceptedByName = load.driver?.fullName || load.truckOwner?.fullName || null;
  const truckNumber = load.truck?.truckNumber || null;
  const truckDetails = load.truck
    ? `${load.truck.truckNumber} (${load.truck.truckType})${load.truck.driverName ? ` - Driver: ${load.truck.driverName}` : ""}`
    : load.truckType || null;

  const item = {
    id: load.id,
    title: load.title,
    cargoType: load.cargoType,
    truckType: load.truckType,
    truckId: load.truckId || null,
    truckNumber,
    truckDetails,
    region: load.region,
    currency: load.currency,
    distanceUnit: load.distanceUnit,
    weightUnit: load.weightUnit,
    weightValue: load.weightValue,
    distanceValue: load.distanceValue,
    distanceKm: toKm(load.distanceValue, load.distanceUnit),
    feeRangeKm: Number(load.feeRangeKm ?? 200),
    originCountry: load.originCountry,
    destinationCountry: load.destinationCountry,
    isCrossBorder: load.isCrossBorder,
    borderPoint: load.borderPoint,
    customsStatus: load.customsStatus,
    pickupLocation: load.pickupLocation,
    deliveryLocation: load.deliveryLocation,
    scheduledDate: load.scheduledDate,
    isReturnLoad: load.isReturnLoad,
    status: load.status,
    paymentStatus: load.paymentStatus,
    baseRate: load.baseRate,
    companyName: shipperCompany,
    shipperCompanyName: shipperCompany,
    carrierCompanyName: carrierCompany,
    acceptedByName,
    driverName: load.driver ? load.driver.fullName : load.truck?.driverName || null,
    truckOwnerName: load.truckOwner ? load.truckOwner.fullName : null,
    acceptedAt: load.acceptedAt,
    pickedUpAt: load.pickedUpAt,
    inTransitAt: load.inTransitAt,
    deliveredAt: load.deliveredAt,
    createdAt: load.createdAt,
    tracking,
    invoice: load.invoice,
  };

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    item.totalFare = Number(load.baseRate || 0);
    item.driverOrderFee = orderFee;
    item.estimatedPayout = driverPayout;
  } else if (role === "BROKER") {
    item.platformProfitPercent = Number(load.marginPercent ?? 5);
    item.brokerProfitAmount = marginAmount;
    item.rateWithPlatformProfit = rateWithProfit;
  } else if (role === "DIRECT_SHIPPER") {
    item.platformProfitPercent = Number(load.marginPercent ?? 10);
    item.shipperProfitAmount = marginAmount;
    item.rateWithPlatformProfit = rateWithProfit;
  } else if (role === "SUPER_ADMIN") {
    item.adminFinance = {
      shipperId: load.shipperId,
      marginPercent: load.marginPercent,
      marginAmount,
      rateWithProfit,
      platformFee: orderFee,
      driverPayout,
      netAdminEarned: Number((marginAmount + orderFee).toFixed(2)),
    };
  }

  return item;
}

const loadIncludes = {
  driver: {
    select: { id: true, fullName: true, companyName: true, locationShared: true, lastLat: true, lastLng: true, lastLocAt: true },
  },
  shipper: {
    select: { id: true, fullName: true, companyName: true, role: true },
  },
  truckOwner: {
    select: { id: true, fullName: true, companyName: true },
  },
  truck: {
    select: { id: true, truckNumber: true, truckType: true, status: true, driverName: true, odometerKm: true },
  },
  invoice: true,
};

router.post("/auth/register", rateLimitMiddleware("register", 10, 60_000), upload.single("document"), async (req, res) => {
  try {
    const { email, password, fullName, companyName, role, region, docType, documentNumber, phone } = req.body;
    const publicRoles = ["DIRECT_SHIPPER", "BROKER", "DRIVER", "TRUCK_OWNER"];
    const validRegions = Object.keys(REGION_DEFAULTS);
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!email || !emailRegex.test(String(email).trim()) || !password || !fullName || !publicRoles.includes(role)) {
      if (req.file) safeUnlink(req.file.path);
      return res.status(400).json({ error: "Invalid registration details" });
    }
    if (String(password).length < 8) {
      if (req.file) safeUnlink(req.file.path);
      return res.status(400).json({ error: "Password must be at least 8 characters" });
    }

    if (req.file && !verifyFileMagicBytes(req.file.path, req.file.mimetype)) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: "Uploaded file content does not match its file type" });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      if (req.file) safeUnlink(req.file.path);
      return res.status(409).json({ error: "Email already registered" });
    }

    const cleanPhone = normalizePhone(phone);
    if (cleanPhone && cleanPhone.length >= 6) {
      const existingPhone = await prisma.user.findFirst({ where: { phone: cleanPhone } }).catch(() => null);
      if (existingPhone) {
        if (req.file) safeUnlink(req.file.path);
        return res.status(409).json({ error: "Phone number already registered" });
      }
    }

    const cleanDocNum = normalizeDocId(documentNumber);
    if (cleanDocNum && !isSuspiciousDummyId(cleanDocNum)) {
      const existingDoc = await prisma.userDocument.findFirst({ where: { documentNumber: cleanDocNum } }).catch(() => null);
      if (existingDoc) {
        if (req.file) safeUnlink(req.file.path);
        return res.status(409).json({ error: "Registration / document ID already registered" });
      }
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const chosenRegion = validRegions.includes(region) ? region : "EUROPE_UK_NO";

    const userCreateData = {
      email: normalizedEmail,
      passwordHash,
      fullName: String(fullName).trim(),
      companyName: companyName && String(companyName).trim() ? String(companyName).trim() : null,
      role,
      region: chosenRegion,
    };
    if (cleanPhone) userCreateData.phone = cleanPhone;

    const createdUser = await prisma.user.create({
      data: userCreateData,
      select: {
        id: true,
        email: true,
        fullName: true,
        companyName: true,
        role: true,
        region: true,
        isVerified: true,
        verificationStatus: true,
      },
    });

    if (req.file) {
      const chosenDocType = VALID_DOC_TYPES.includes(docType)
        ? docType
        : ROLE_REQUIRED_DOCS[role]?.[0] || "OTHER";

      const doc = await prisma.userDocument.create({
        data: {
          userId: createdUser.id,
          roleAtUpload: role,
          docType: chosenDocType,
          documentNumber: cleanDocNum || (documentNumber ? String(documentNumber).trim() : null),
          fileUrl: `/uploads/${req.file.filename}`,
          fileName: path.basename(req.file.originalname),
          status: "PENDING",
        },
      });
      await logAudit(createdUser.id, "UPLOAD_VERIFICATION_DOC", "DOCUMENT", doc.id, chosenDocType);
    }

    const verification = await autoVerifyUserDocuments(createdUser.id, createdUser.id, req.body);
    const token = jwt.sign({ userId: createdUser.id, role: createdUser.role }, JWT_SECRET, { expiresIn: "12h" });

    res.status(201).json({
      token,
      user: {
        ...createdUser,
        isVerified: verification?.isVerified ?? false,
        verificationStatus: verification?.verificationStatus ?? "UNVERIFIED",
      },
      requiredDocuments: ROLE_REQUIRED_DOCS[role] || [],
    });
  } catch (_err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(500).json({ error: "Registration failed" });
  }
});

router.post("/verification/documents", requireAuth, upload.single("document"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Document file (PDF, JPG, PNG) is required" });
    }

    if (!verifyFileMagicBytes(req.file.path, req.file.mimetype)) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: "Invalid or forged document file" });
    }

    const docNum = String(req.body.documentNumber || "").trim();
    const cleanDocNum = normalizeDocId(docNum);
    if (!/^[A-Za-z0-9\-/]{5,35}$/.test(docNum) || isSuspiciousDummyId(cleanDocNum)) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: "Valid non-dummy documentNumber (5-35 characters) is required" });
    }

    const chosenDocType = VALID_DOC_TYPES.includes(req.body.docType)
      ? req.body.docType
      : ROLE_REQUIRED_DOCS[req.user.role]?.[0] || "OTHER";

    const doc = await prisma.userDocument.create({
      data: {
        userId: req.user.id,
        roleAtUpload: req.user.role,
        docType: chosenDocType,
        documentNumber: docNum,
        fileUrl: `/uploads/${req.file.filename}`,
        fileName: path.basename(req.file.originalname),
        status: "PENDING",
      },
    });

    const verification = await autoVerifyUserDocuments(req.user.id, req.user.id, req.body);
    await logAudit(req.user.id, "AUTO_VERIFY_DOC", "DOCUMENT", doc.id, chosenDocType);

    res.status(201).json({ document: doc, verification });
  } catch (_err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(400).json({ error: "Could not upload document" });
  }
});

router.get("/verification/my-status", requireAuth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        role: true,
        isVerified: true,
        verificationStatus: true,
        rejectionReason: true,
        verifiedAt: true,
        documents: { orderBy: { createdAt: "desc" } },
      },
    });

    res.json({
      ...user,
      requiredDocuments: ROLE_REQUIRED_DOCS[user.role] || [],
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch verification status" });
  }
});

router.post("/auth/login", rateLimitMiddleware("login", 20, 60_000), async (req, res) => {
  try {
    const normEmail = String(req.body.email || "").toLowerCase().trim();
    const failRec = loginFailures.get(normEmail) || { count: 0, lockUntil: 0 };

    if (failRec.lockUntil && Date.now() < failRec.lockUntil) {
      return res.status(429).json({ error: "Account temporarily locked due to repeated failed login attempts" });
    }

    const user = await prisma.user.findUnique({ where: { email: normEmail } });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: "Invalid credentials or account disabled" });
    }

    const ok = await bcrypt.compare(String(req.body.password || ""), user.passwordHash);
    if (!ok) {
      failRec.count += 1;
      if (failRec.count >= 5) {
        failRec.lockUntil = Date.now() + 15 * 60 * 1000;
        failRec.count = 0;
        await logAudit(user.id, "ACCOUNT_LOCKED", "USER", user.id, "Too many failed logins");
      }
      loginFailures.set(normEmail, failRec);
      return res.status(401).json({ error: "Invalid credentials" });
    }

    loginFailures.delete(normEmail);
    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: "12h" });
    await logAudit(user.id, "LOGIN", "USER", user.id, `Role: ${user.role}`);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        companyName: user.companyName,
        role: user.role,
        region: user.region,
        isVerified: user.isVerified,
        verificationStatus: user.verificationStatus,
        locationShared: user.locationShared,
      },
    });
  } catch (_err) {
    res.status(500).json({ error: "Login failed" });
  }
});

router.post("/pricing/quote", requireAuth, async (req, res) => {
  try {
    const {
      pickupLocation,
      deliveryLocation,
      region,
      truckType,
      distanceValue,
      weightValue,
      isCrossBorder,
    } = req.body || {};

    const chosenRegion = REGION_DEFAULTS[region] ? region : req.user.region || "EUROPE_UK_NO";
    const defaults = REGION_DEFAULTS[chosenRegion];
    const config = await getActivePricingConfig();
    const routeRate = await findMatchingRouteRate(pickupLocation, deliveryLocation);

    const parsedDist = Number(distanceValue);
    const dist =
      Number.isFinite(parsedDist) && parsedDist > 0
        ? parsedDist
        : inferRouteDistance(pickupLocation, deliveryLocation, chosenRegion, defaults.distanceUnit, routeRate);

    const parsedWeight = Number(weightValue);
    const weight = Number.isFinite(parsedWeight) && parsedWeight >= 0 ? parsedWeight : 0;

    const quote = calculatePricing({
      role: req.user.role,
      distanceValue: dist,
      weightValue: weight,
      truckType: truckType || "DRY_VAN",
      distanceUnit: defaults.distanceUnit,
      isCrossBorder: Boolean(isCrossBorder),
      config,
      routeRate,
    });

    const isCarrier = req.user.role === "DRIVER" || req.user.role === "TRUCK_OWNER";
    const safeQuote = isCarrier
      ? {
          platformFee: quote.platformFee,
          feeRangeKm: quote.feeRangeKm,
          driverPayout: quote.driverPayout,
          distanceKm: quote.distanceKm,
          fuelDeltaPct: quote.fuelDeltaPct,
          currentFuelPrice: quote.currentFuelPrice,
          baseFuelPrice: quote.baseFuelPrice,
          routeRateApplied: quote.routeRateApplied,
        }
      : quote;

    res.json({
      pickupLocation: String(pickupLocation || "").trim(),
      deliveryLocation: String(deliveryLocation || "").trim(),
      region: chosenRegion,
      currency: defaults.currency,
      distanceUnit: defaults.distanceUnit,
      weightUnit: defaults.weightUnit,
      distanceValue: dist,
      weightValue: weight,
      ...safeQuote,
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to calculate rate quote" });
  }
});

router.post(
  "/loads",
  requireAuth,
  allowRoles("DIRECT_SHIPPER", "BROKER"),
  requireVerifiedUser,
  rateLimitMiddleware("create_load", 30, 60_000),
  async (req, res) => {
    try {
      const {
        title,
        cargoType,
        truckType,
        region,
        currency,
        weightValue,
        distanceValue,
        originCountry,
        destinationCountry,
        isCrossBorder,
        borderPoint,
        pickupLocation,
        deliveryLocation,
        scheduledDate,
        isReturnLoad,
      } = req.body;

      const chosenRegion = REGION_DEFAULTS[region] ? region : "EUROPE_UK_NO";
      const defaults = REGION_DEFAULTS[chosenRegion];
      const config = await getActivePricingConfig();
      const routeRate = await findMatchingRouteRate(pickupLocation, deliveryLocation);

      const rawDist = Number(distanceValue);
      const dist =
        Number.isFinite(rawDist) && rawDist > 0
          ? rawDist
          : inferRouteDistance(pickupLocation, deliveryLocation, chosenRegion, defaults.distanceUnit, routeRate);

      const weight =
        weightValue === undefined || weightValue === null || weightValue === "" ? 0 : Number(weightValue);

      if (
        !title ||
        !String(title).trim() ||
        !pickupLocation ||
        !String(pickupLocation).trim() ||
        !deliveryLocation ||
        !String(deliveryLocation).trim() ||
        !Number.isFinite(dist) ||
        dist <= 0 ||
        dist > 25000 ||
        !Number.isFinite(weight) ||
        weight < 0 ||
        weight > 500000
      ) {
        return res.status(400).json({ error: "Invalid load fields or out-of-range distance/weight" });
      }

      const crossBorder =
        Boolean(isCrossBorder) ||
        Boolean(
          originCountry &&
            destinationCountry &&
            String(originCountry).trim().toLowerCase() !== String(destinationCountry).trim().toLowerCase()
        );

      const pricing = calculatePricing({
        role: req.user.role,
        distanceValue: dist,
        weightValue: weight,
        truckType: truckType || "DRY_VAN",
        distanceUnit: defaults.distanceUnit,
        isCrossBorder: crossBorder,
        config,
        routeRate,
      });

      const load = await prisma.load.create({
        data: {
          title: String(title).trim(),
          cargoType: cargoType ? String(cargoType).trim() : "General",
          truckType: truckType || "DRY_VAN",
          region: chosenRegion,
          currency: currency || defaults.currency,
          distanceUnit: defaults.distanceUnit,
          weightUnit: defaults.weightUnit,
          weightValue: weight,
          distanceValue: dist,
          originCountry: originCountry ? String(originCountry).trim() : "Germany",
          destinationCountry: destinationCountry
            ? String(destinationCountry).trim()
            : originCountry
              ? String(originCountry).trim()
              : "Germany",
          isCrossBorder: crossBorder,
          borderPoint: crossBorder ? String(borderPoint || "EU Customs / Border").trim() : null,
          customsStatus: crossBorder ? "PENDING_DOCS" : "NOT_REQUIRED",
          pickupLocation: String(pickupLocation).trim(),
          deliveryLocation: String(deliveryLocation).trim(),
          scheduledDate: scheduledDate ? new Date(scheduledDate) : new Date(),
          isReturnLoad: Boolean(isReturnLoad),
          shipperId: req.user.id,
          baseRate: pricing.baseRate,
          marginPercent: pricing.marginPercent,
          marginAmount: pricing.marginAmount,
          rateWithProfit: pricing.rateWithProfit,
          platformFee: pricing.platformFee,
          feeRangeKm: pricing.feeRangeKm,
          driverPayout: pricing.driverPayout,
        },
      });

      res.status(201).json({
        id: load.id,
        title: load.title,
        region: load.region,
        currency: load.currency,
        distanceValue: load.distanceValue,
        distanceUnit: load.distanceUnit,
        isCrossBorder: load.isCrossBorder,
        status: load.status,
        baseRate: load.baseRate,
        rateWithProfit: pricing.rateWithProfit,
        marginPercent: pricing.marginPercent,
        marginAmount: pricing.marginAmount,
        platformFee: pricing.platformFee,
        feeRangeKm: pricing.feeRangeKm,
      });
    } catch (_err) {
      res.status(400).json({ error: "Could not create load" });
    }
  }
);

router.post("/payments/send", requireAuth, async (req, res) => {
  try {
    const contractAndCompliance = buildComplianceAndContract(req.body || {});
    if (!contractAndCompliance.directContractAccepted) {
      return res.status(400).json({
        error:
          "You must confirm that the transport contract is directly between Shipper and Carrier and TruckGo acts solely as a software marketplace.",
      });
    }

    const breakdown = buildTransparentPaymentBreakdown({
      carrierNetPayout: req.body?.carrierNetPayout,
      platformFee: req.body?.platformFee ?? 5,
      currency: req.body?.currency || "EUR",
      region: req.body?.region || req.user.region || "EUROPE_UK_NO",
      carrierStripeAccountId: req.body?.carrierStripeAccountId || null,
    });

    const invoices = generateDualInvoices({
      breakdown,
      carrierName: req.body?.carrierName || "Verified Carrier",
      shipperName: req.user.companyName || req.user.fullName,
      payerRole: req.user.role,
      compliance: contractAndCompliance.compliance,
    });

    res.status(200).json({
      status: "CONFIRMED",
      breakdown,
      contract: contractAndCompliance,
      invoices,
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to process marketplace payment split" });
  }
});

router.get("/loads", requireAuth, async (req, res) => {
  try {
    const { truckType, region, isCrossBorder, isReturnLoad, mine } = req.query;
    const where = {};

    if (truckType) where.truckType = truckType;
    if (region && REGION_DEFAULTS[region]) where.region = region;
    if (isCrossBorder === "true") where.isCrossBorder = true;
    if (isReturnLoad === "true") where.isReturnLoad = true;

    if (req.user.role === "DIRECT_SHIPPER" || req.user.role === "BROKER") {
      where.shipperId = req.user.id;
    } else if (req.user.role === "DRIVER") {
      if (mine === "true") where.driverId = req.user.id;
      else where.status = "AVAILABLE";
    } else if (req.user.role === "TRUCK_OWNER") {
      if (mine === "true") {
        where.OR = [{ truckOwnerId: req.user.id }, { truck: { ownerId: req.user.id } }];
      } else {
        where.status = { in: ["AVAILABLE", "ACCEPTED", "PICKED_UP", "IN_TRANSIT", "DELIVERED"] };
      }
    }

    const loads = await prisma.load.findMany({
      where,
      orderBy: [{ scheduledDate: "asc" }, { createdAt: "desc" }],
      include: loadIncludes,
    });

    res.json(loads.map((l) => shapeLoadForRole(l, req.user.role)));
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch loads" });
  }
});

router.get("/loads/:id", requireAuth, async (req, res) => {
  try {
    const load = await prisma.load.findUnique({
      where: { id: req.params.id },
      include: loadIncludes,
    });

    if (!load) {
      return res.status(404).json({ error: "Load not found" });
    }

    const canAccess =
      ["SUPER_ADMIN", "WORKER"].includes(req.user.role) ||
      [load.shipperId, load.driverId, load.truckOwnerId].includes(req.user.id);

    if (!canAccess) {
      return res.status(403).json({ error: "Forbidden for this load" });
    }

    res.json({ data: shapeLoadForRole(load, req.user.role) });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch load" });
  }
});

router.post("/loads/:id/customs", requireAuth, async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load || !load.isCrossBorder) return res.status(400).json({ error: "Not a cross-border load" });

    const allowed =
      req.user.role === "SUPER_ADMIN" ||
      req.user.role === "WORKER" ||
      load.shipperId === req.user.id ||
      load.driverId === req.user.id;
    if (!allowed) return res.status(403).json({ error: "Forbidden" });

    const nextCustoms = req.body.customsStatus === "CLEARED" ? "CLEARED" : "PENDING_DOCS";
    const updated = await prisma.load.update({
      where: { id: load.id },
      data: { customsStatus: nextCustoms },
    });

    await postStageAlert(
      load.id,
      req.user.id,
      `Border / Customs status updated to ${nextCustoms} (${load.originCountry} -> ${load.destinationCountry}).`
    );
    res.json({ id: updated.id, customsStatus: updated.customsStatus });
  } catch (_err) {
    res.status(500).json({ error: "Failed to update customs status" });
  }
});

router.patch("/loads/:id", requireAuth, allowRoles("DIRECT_SHIPPER", "BROKER"), async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });
    if (load.shipperId !== req.user.id) return res.status(403).json({ error: "Not your load" });
    if (load.status !== "AVAILABLE") {
      return res.status(400).json({ error: "Cannot edit load after acceptance" });
    }

    const updateData = {};
    if (req.body.title !== undefined && String(req.body.title).trim()) {
      updateData.title = String(req.body.title).trim();
    }
    if (req.body.cargoType !== undefined && String(req.body.cargoType).trim()) {
      updateData.cargoType = String(req.body.cargoType).trim();
    }
    if (req.body.scheduledDate !== undefined) {
      const d = new Date(req.body.scheduledDate);
      if (!Number.isNaN(d.getTime())) updateData.scheduledDate = d;
    }

    const updated = await prisma.load.update({
      where: { id: load.id },
      data: updateData,
    });
    res.json(updated);
  } catch (_err) {
    res.status(500).json({ error: "Failed to update load" });
  }
});

router.delete("/loads/:id", requireAuth, allowRoles("DIRECT_SHIPPER", "BROKER"), async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });
    if (load.shipperId !== req.user.id) return res.status(403).json({ error: "Not your load" });
    if (load.status !== "AVAILABLE") {
      return res.status(400).json({ error: "Cannot delete load after acceptance" });
    }

    await prisma.load.delete({ where: { id: load.id } });
    res.json({ deleted: true, id: load.id });
  } catch (_err) {
    res.status(500).json({ error: "Failed to delete load" });
  }
});

router.post("/loads/:id/accept", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER"), requireVerifiedUser, async (req, res) => {
  try {
    const idemKey = req.headers["idempotency-key"]
      ? `accept:${req.user.id}:${req.params.id}:${req.headers["idempotency-key"]}`
      : null;
    const cached = getIdempotencyRecord(idemKey);
    if (cached) {
      return res.status(cached.statusCode).json(cached.payload);
    }

    const existing = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Load not found" });

    if (existing.status !== "AVAILABLE" || existing.driverId) {
      const errPayload = { error: "Load no longer available" };
      saveIdempotencyRecord(idemKey, 409, errPayload);
      return res.status(409).json(errPayload);
    }

    let selectedTruck = null;
    if (req.user.role === "TRUCK_OWNER" && req.body?.truckId) {
      selectedTruck = await prisma.truck.findFirst({
        where: { id: String(req.body.truckId), ownerId: req.user.id },
      });
      if (!selectedTruck) {
        return res.status(400).json({ error: "Selected truck not found for this owner" });
      }
    }

    const assignedDriverId = req.user.role === "DRIVER" ? req.user.id : req.body?.driverId || req.user.id;
    const assignedOwnerId = req.user.role === "TRUCK_OWNER" ? req.user.id : null;
    const assignedTruckId = selectedTruck ? selectedTruck.id : null;

    const updated = await prisma.$transaction(async (tx) => {
      const claimResult = await tx.load.updateMany({
        where: {
          id: existing.id,
          status: "AVAILABLE",
          driverId: null,
        },
        data: {
          status: "ACCEPTED",
          paymentStatus: "HELD",
          driverId: assignedDriverId,
          truckOwnerId: assignedOwnerId,
          truckId: assignedTruckId,
          acceptedAt: new Date(),
        },
      });

      if (claimResult.count === 0) {
        return null;
      }

      if (assignedTruckId) {
        await tx.truck.update({
          where: { id: assignedTruckId },
          data: { status: "ON_LOAD" },
        });
      }

      return tx.load.findUnique({ where: { id: existing.id }, include: loadIncludes });
    });

    if (!updated) {
      const errPayload = { error: "Load was just accepted by another user" };
      saveIdempotencyRecord(idemKey, 409, errPayload);
      return res.status(409).json(errPayload);
    }

    const truckNote = selectedTruck ? ` [Truck: ${selectedTruck.truckNumber}]` : "";
    await postStageAlert(
      updated.id,
      req.user.id,
      `Order ACCEPTED by ${req.user.fullName}${truckNote}. Payment HELD.`
    );
    await logAudit(req.user.id, "ACCEPT_LOAD", "LOAD", updated.id, truckNote.trim());

    const okPayload = { id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus };
    saveIdempotencyRecord(idemKey, 200, okPayload);
    res.json(okPayload);
  } catch (_err) {
    res.status(500).json({ error: "Failed to accept load" });
  }
});

router.post("/loads/:id/status", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER", "WORKER"), async (req, res) => {
  try {
    const { nextStatus } = req.body || {};
    const idemKey = req.headers["idempotency-key"]
      ? `status:${req.user.id}:${req.params.id}:${nextStatus}:${req.headers["idempotency-key"]}`
      : null;

    const cached = getIdempotencyRecord(idemKey);
    if (cached) {
      return res.status(cached.statusCode).json(cached.payload);
    }

    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });

    if (req.user.role === "DRIVER" && load.driverId !== req.user.id) {
      return res.status(403).json({ error: "Not assigned to this driver" });
    }

    if (!nextStatus || typeof nextStatus !== "string") {
      return res.status(400).json({ error: "nextStatus is required" });
    }

    const allowedNext = ALLOWED_TRANSITIONS[load.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      return res.status(400).json({ error: `Invalid transition from ${load.status} to ${nextStatus}` });
    }

    const now = new Date();
    const data = { status: nextStatus };
    if (nextStatus === "PICKED_UP") data.pickedUpAt = now;
    if (nextStatus === "IN_TRANSIT") data.inTransitAt = now;
    if (nextStatus === "DELIVERED") {
      data.deliveredAt = now;
      data.paymentStatus = "RELEASED";
      data.invoiceNumber =
        load.invoiceNumber || `INV-${Date.now().toString().slice(-6)}-${load.id.slice(-4).toUpperCase()}`;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const moved = await tx.load.updateMany({
        where: { id: load.id, status: load.status },
        data,
      });
      if (moved.count === 0) return null;

      const freshLoad = await tx.load.findUnique({ where: { id: load.id } });

      if (nextStatus === "DELIVERED") {
        const marginAmount = Number(
          freshLoad.marginAmount ??
            ((Number(freshLoad.baseRate || 0) * Number(freshLoad.marginPercent || 0)) / 100).toFixed(2)
        );
        const invoiceTotalWithProfit = Number((Number(freshLoad.baseRate || 0) + marginAmount).toFixed(2));
        const fee = Number(freshLoad.platformFee ?? 2);

        await tx.invoice.upsert({
          where: { loadId: freshLoad.id },
          update: {
            totalAmount: invoiceTotalWithProfit,
            platformFee: fee,
          },
          create: {
            invoiceNumber: freshLoad.invoiceNumber,
            loadId: freshLoad.id,
            issuedToId: freshLoad.shipperId,
            currency: freshLoad.currency,
            totalAmount: invoiceTotalWithProfit,
            platformFee: fee,
          },
        });

        if (freshLoad.truckId) {
          const addKm = toKm(freshLoad.distanceValue, freshLoad.distanceUnit);
          const truck = await tx.truck.findUnique({ where: { id: freshLoad.truckId } });
          if (truck) {
            await tx.truck.update({
              where: { id: truck.id },
              data: {
                status: "AVAILABLE",
                odometerKm: Number((Number(truck.odometerKm || 0) + addKm).toFixed(2)),
              },
            });
          }
        }
      }

      return freshLoad;
    });

    if (!updated) {
      return res.status(409).json({ error: "Load status changed concurrently. Please refresh." });
    }

    if (nextStatus === "DELIVERED") {
      await postStageAlert(
        updated.id,
        req.user.id,
        `Order DELIVERED! Payment RELEASED (${updated.currency} ${updated.driverPayout}). Invoice ${updated.invoiceNumber} ready.`
      );
    } else if (nextStatus === "PICKED_UP") {
      await postStageAlert(updated.id, req.user.id, `Order PICKED UP by ${req.user.fullName}.`);
    }

    await logAudit(req.user.id, `STATUS_${nextStatus}`, "LOAD", updated.id);
    const okPayload = { id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus };
    saveIdempotencyRecord(idemKey, 200, okPayload);
    res.json(okPayload);
  } catch (_err) {
    res.status(500).json({ error: "Failed to progress status" });
  }
});

router.get("/trucks", requireAuth, allowRoles("TRUCK_OWNER", "SUPER_ADMIN"), async (req, res) => {
  try {
    const where = req.user.role === "SUPER_ADMIN" && req.query.ownerId ? { ownerId: String(req.query.ownerId) } : { ownerId: req.user.id };
    const trucks = await prisma.truck.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        loads: {
          orderBy: { createdAt: "desc" },
          include: loadIncludes,
        },
      },
    });

    res.json(
      trucks.map((t) => ({
        ...t,
        loads: t.loads.map((l) => shapeLoadForRole(l, req.user.role)),
      }))
    );
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch trucks" });
  }
});

router.post("/trucks", requireAuth, allowRoles("TRUCK_OWNER"), requireVerifiedUser, async (req, res) => {
  try {
    const { truckNumber, truckType, status, driverName, driverPhone, odometerKm, notes } = req.body || {};
    const cleanNum = String(truckNumber || "").trim().toUpperCase();
    if (!cleanNum || cleanNum.length < 2) {
      return res.status(400).json({ error: "Truck number is required" });
    }

    const chosenType = VALID_TRUCK_TYPES.includes(truckType) ? truckType : "DRY_VAN";
    const chosenStatus = VALID_TRUCK_STATUSES.includes(status) ? status : "AVAILABLE";
    const odo = Number(odometerKm);

    const created = await prisma.truck.create({
      data: {
        ownerId: req.user.id,
        truckNumber: cleanNum,
        truckType: chosenType,
        status: chosenStatus,
        driverName: driverName ? String(driverName).trim() : null,
        driverPhone: driverPhone ? String(driverPhone).trim() : null,
        odometerKm: Number.isFinite(odo) && odo >= 0 ? Number(odo.toFixed(2)) : 0,
        notes: notes ? String(notes).trim() : null,
      },
    });

    await logAudit(req.user.id, "CREATE_TRUCK", "TRUCK", created.id, created.truckNumber);
    res.status(201).json(created);
  } catch (_err) {
    res.status(400).json({ error: "Failed to add truck" });
  }
});

router.patch("/trucks/:id", requireAuth, allowRoles("TRUCK_OWNER"), async (req, res) => {
  try {
    const existing = await prisma.truck.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Truck not found" });
    if (existing.ownerId !== req.user.id) return res.status(403).json({ error: "Not your truck" });

    const data = {};
    if (req.body.truckNumber !== undefined && String(req.body.truckNumber).trim()) {
      data.truckNumber = String(req.body.truckNumber).trim().toUpperCase();
    }
    if (req.body.truckType !== undefined && VALID_TRUCK_TYPES.includes(req.body.truckType)) {
      data.truckType = req.body.truckType;
    }
    if (req.body.status !== undefined && VALID_TRUCK_STATUSES.includes(req.body.status)) {
      data.status = req.body.status;
    }
    if (req.body.driverName !== undefined) {
      data.driverName = String(req.body.driverName).trim() || null;
    }
    if (req.body.driverPhone !== undefined) {
      data.driverPhone = String(req.body.driverPhone).trim() || null;
    }
    if (req.body.odometerKm !== undefined) {
      const odo = Number(req.body.odometerKm);
      if (Number.isFinite(odo) && odo >= 0) data.odometerKm = Number(odo.toFixed(2));
    }
    if (req.body.notes !== undefined) {
      data.notes = String(req.body.notes).trim() || null;
    }

    const updated = await prisma.truck.update({ where: { id: existing.id }, data });
    await logAudit(req.user.id, "UPDATE_TRUCK", "TRUCK", updated.id, updated.truckNumber);
    res.json(updated);
  } catch (_err) {
    res.status(400).json({ error: "Failed to update truck" });
  }
});

router.get("/owner/overview", requireAuth, allowRoles("TRUCK_OWNER"), async (req, res) => {
  try {
    const month = String(req.query.month || new Date().toISOString().slice(0, 7));
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: "Invalid month format. Use YYYY-MM" });
    }

    const trucks = await prisma.truck.findMany({
      where: { ownerId: req.user.id },
      orderBy: { createdAt: "desc" },
    });

    const ownerLoadsRaw = await prisma.load.findMany({
      where: {
        OR: [{ truckOwnerId: req.user.id }, { truck: { ownerId: req.user.id } }],
      },
      orderBy: { createdAt: "desc" },
      include: loadIncludes,
    });

    const orders = ownerLoadsRaw.map((l) => shapeLoadForRole(l, "TRUCK_OWNER"));

    const totalKm = Number(orders.reduce((sum, o) => sum + Number(o.distanceKm || 0), 0).toFixed(2));
    const deliveredOrders = orders.filter((o) => o.status === "DELIVERED");
    const activeOrders = orders.filter((o) => ["ACCEPTED", "PICKED_UP", "IN_TRANSIT"].includes(o.status));
    const crossBorderOrders = orders.filter((o) => o.isCrossBorder);
    const returnOrders = orders.filter((o) => o.isReturnLoad);
    const cancelledOrders = orders.filter((o) => o.status === "CANCELLED");

    const deliveredKm = Number(
      deliveredOrders.reduce((sum, o) => sum + Number(o.distanceKm || 0), 0).toFixed(2)
    );
    const activeKm = Number(
      activeOrders.reduce((sum, o) => sum + Number(o.distanceKm || 0), 0).toFixed(2)
    );

    const monthOrders = orders.filter((o) => {
      const dt = new Date(o.deliveredAt || o.createdAt);
      const ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
      return ym === month;
    });

    const monthDelivered = monthOrders.filter((o) => o.status === "DELIVERED");
    const monthKm = Number(
      monthOrders.reduce((sum, o) => sum + Number(o.distanceKm || 0), 0).toFixed(2)
    );
    const monthDeliveredKm = Number(
      monthDelivered.reduce((sum, o) => sum + Number(o.distanceKm || 0), 0).toFixed(2)
    );
    const monthGrossFare = Number(
      monthDelivered.reduce((sum, o) => sum + Number(o.totalFare ?? o.baseRate ?? 0), 0).toFixed(2)
    );
    const monthFees = Number(
      monthDelivered.reduce((sum, o) => sum + Number(o.driverOrderFee ?? 0), 0).toFixed(2)
    );
    const monthNetPayout = Number(
      monthDelivered.reduce((sum, o) => sum + Number(o.estimatedPayout ?? 0), 0).toFixed(2)
    );

    res.json({
      month,
      trucksCount: trucks.length,
      trucks,
      kmSummary: {
        totalKm,
        deliveredKm,
        activeKm,
      },
      orderBreakdown: {
        totalCount: orders.length,
        deliveredCount: deliveredOrders.length,
        activeCount: activeOrders.length,
        crossBorderCount: crossBorderOrders.length,
        returnCount: returnOrders.length,
        cancelledCount: cancelledOrders.length,
      },
      monthlyStatement: {
        month,
        totalOrders: monthOrders.length,
        deliveredOrders: monthDelivered.length,
        totalKm: monthKm,
        deliveredKm: monthDeliveredKm,
        grossFare: monthGrossFare,
        totalFees: monthFees,
        netPayout: monthNetPayout,
        orders: monthOrders,
      },
      orders,
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to load owner overview" });
  }
});

router.post("/location/toggle", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER"), async (req, res) => {
  try {
    const { locationShared, lat, lng } = req.body;
    const validLat = typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : null;
    const validLng = typeof lng === "number" && Number.isFinite(lng) && lng >= -180 && lng <= 180 ? lng : null;

    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        locationShared: Boolean(locationShared),
        lastLat: locationShared ? validLat : null,
        lastLng: locationShared ? validLng : null,
        lastLocAt: locationShared ? new Date() : null,
      },
      select: { id: true, locationShared: true, lastLat: true, lastLng: true },
    });
    res.json(updated);
  } catch (_err) {
    res.status(500).json({ error: "Failed to toggle location" });
  }
});

router.get("/loads/:id/messages", requireAuth, async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });

    const canAccess =
      ["SUPER_ADMIN", "WORKER"].includes(req.user.role) ||
      [load.shipperId, load.driverId, load.truckOwnerId].includes(req.user.id);
    if (!canAccess) return res.status(403).json({ error: "Access denied" });

    const messages = await prisma.loadMessage.findMany({
      where: { loadId: load.id },
      orderBy: { createdAt: "asc" },
      include: { sender: { select: { fullName: true, role: true } } },
    });
    res.json(messages);
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

router.post("/loads/:id/messages", requireAuth, upload.single("file"), async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });

    const canAccess =
      ["SUPER_ADMIN", "WORKER"].includes(req.user.role) ||
      [load.shipperId, load.driverId, load.truckOwnerId].includes(req.user.id);
    if (!canAccess) return res.status(403).json({ error: "Access denied" });

    if (req.file && !verifyFileMagicBytes(req.file.path, req.file.mimetype)) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: "Invalid attachment file signature" });
    }

    const msg = await prisma.loadMessage.create({
      data: {
        loadId: load.id,
        senderId: req.user.id,
        body:
          String(req.body.body || "").trim() ||
          (req.file ? `Uploaded document: ${path.basename(req.file.originalname)}` : ""),
        fileUrl: req.file ? `/uploads/${req.file.filename}` : null,
        fileName: req.file ? path.basename(req.file.originalname) : null,
      },
    });
    res.status(201).json(msg);
  } catch (_err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(400).json({ error: "Message failed" });
  }
});

router.get("/ledger/monthly", requireAuth, async (req, res) => {
  try {
    const month = String(req.query.month || new Date().toISOString().slice(0, 7));
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: "Invalid month format. Use YYYY-MM" });
    }

    const start = new Date(`${month}-01T00:00:00.000Z`);
    const end = new Date(start);
    end.setMonth(end.getMonth() + 1);

    const where = { createdAt: { gte: start, lt: end } };
    if (["DIRECT_SHIPPER", "BROKER"].includes(req.user.role)) where.shipperId = req.user.id;
    if (req.user.role === "DRIVER") where.driverId = req.user.id;
    if (req.user.role === "TRUCK_OWNER") where.truckOwnerId = req.user.id;

    const loads = await prisma.load.findMany({ where });
    const delivered = loads.filter((l) => l.status === "DELIVERED");
    const marginSum = Number(
      delivered
        .reduce(
          (s, l) =>
            s +
            Number(
              l.marginAmount ?? ((Number(l.baseRate || 0) * Number(l.marginPercent || 0)) / 100)
            ),
          0
        )
        .toFixed(2)
    );
    const feesSum = Number(
      delivered.reduce((s, l) => s + Number(l.platformFee ?? 2), 0).toFixed(2)
    );
    const driverPayoutsSum = Number(
      delivered.reduce((s, l) => s + Number(l.driverPayout ?? l.baseRate ?? 0), 0).toFixed(2)
    );
    const deliveredKm = Number(
      delivered.reduce((s, l) => s + toKm(l.distanceValue, l.distanceUnit), 0).toFixed(2)
    );

    const summary = {
      month,
      totalLoads: loads.length,
      deliveredLoads: delivered.length,
      deliveredKm,
      grossVolume: Number(delivered.reduce((s, l) => s + Number(l.baseRate || 0), 0).toFixed(2)),
      totalDriverPayouts: driverPayoutsSum,
      platformMarginEarned: marginSum,
      platformFlatFeesEarned: feesSum,
    };

    if (req.user.role === "SUPER_ADMIN") {
      summary.netPlatformRevenue = Number((marginSum + feesSum).toFixed(2));
    }

    res.json(summary);
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch ledger" });
  }
});

router.get("/admin/pricing", requireAuth, allowRoles("SUPER_ADMIN"), async (_req, res) => {
  try {
    const config = await getActivePricingConfig();
    const routeRates = await prisma.routeRate.findMany({ orderBy: { createdAt: "desc" } });
    res.json({ config, routeRates });
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch pricing configuration" });
  }
});

router.put("/admin/pricing", requireAuth, allowRoles("SUPER_ADMIN"), async (req, res) => {
  try {
    const body = req.body || {};
    const numOr = (val, fallback, min = -100000, max = 1000000) => {
      if (val === undefined || val === null || val === "") return fallback;
      const n = Number(val);
      if (!Number.isFinite(n) || n < min || n > max) return null;
      return Number(n.toFixed(4));
    };

    const current = await getActivePricingConfig();
    const updatedFields = {
      shipperMarginPct: numOr(body.shipperMarginPct, current.shipperMarginPct, 0, 100),
      brokerMarginPct: numOr(body.brokerMarginPct, current.brokerMarginPct, 0, 100),
      feeThresholdKm: numOr(body.feeThresholdKm, current.feeThresholdKm, 1, 50000),
      shortRangeFee: numOr(body.shortRangeFee, current.shortRangeFee, 0, 100000),
      longRangeFee: numOr(body.longRangeFee, current.longRangeFee, 0, 100000),
      baseFuelPrice: numOr(body.baseFuelPrice, current.baseFuelPrice, 0.01, 100000),
      currentFuelPrice: numOr(body.currentFuelPrice, current.currentFuelPrice, 0, 100000),
      fuelAdjustmentPerPct: numOr(body.fuelAdjustmentPerPct, current.fuelAdjustmentPerPct, 0, 100),
      boxRatePerMile: numOr(body.boxRatePerMile, current.boxRatePerMile, 0.01, 100000),
      dryVanRatePerMile: numOr(body.dryVanRatePerMile, current.dryVanRatePerMile, 0.01, 100000),
      reeferRatePerMile: numOr(body.reeferRatePerMile, current.reeferRatePerMile, 0.01, 100000),
      flatbedRatePerMile: numOr(body.flatbedRatePerMile, current.flatbedRatePerMile, 0.01, 100000),
      largeRatePerMile: numOr(body.largeRatePerMile, current.largeRatePerMile, 0.01, 100000),
      crossBorderSurcharge: numOr(body.crossBorderSurcharge, current.crossBorderSurcharge, 0, 100000),
    };

    if (Object.values(updatedFields).some((v) => v === null)) {
      return res.status(400).json({ error: "Invalid numeric values in pricing configuration" });
    }

    const saved = await prisma.pricingConfig.upsert({
      where: { id: "default" },
      update: updatedFields,
      create: { id: "default", ...updatedFields },
    });

    await logAudit(
      req.user.id,
      "UPDATE_PRICING_CONFIG",
      "PRICING_CONFIG",
      "default",
      `Fuel: ${saved.currentFuelPrice} (base ${saved.baseFuelPrice}), FeeRange: <=${saved.feeThresholdKm}km:${saved.shortRangeFee} / >${saved.feeThresholdKm}km:${saved.longRangeFee}`
    );

    res.json({ config: saved });
  } catch (_err) {
    res.status(500).json({ error: "Failed to update pricing configuration" });
  }
});

router.post("/admin/route-rates", requireAuth, allowRoles("SUPER_ADMIN"), async (req, res) => {
  try {
    const pNorm = normalizeLocKey(req.body?.pickupLocation);
    const dNorm = normalizeLocKey(req.body?.deliveryLocation);
    if (!pNorm || !dNorm) {
      return res.status(400).json({ error: "Pickup and delivery locations are required" });
    }

    const distKm =
      req.body?.distanceKm !== undefined && req.body?.distanceKm !== "" && Number(req.body.distanceKm) > 0
        ? Number(Number(req.body.distanceKm).toFixed(2))
        : null;
    const rateVal = Number(req.body?.fixedOrAdjRate || 0);
    if (!Number.isFinite(rateVal)) {
      return res.status(400).json({ error: "Invalid rate amount" });
    }

    const saved = await prisma.routeRate.upsert({
      where: {
        pickupLocation_deliveryLocation: {
          pickupLocation: pNorm,
          deliveryLocation: dNorm,
        },
      },
      update: {
        region: req.body?.region ? String(req.body.region).trim() : null,
        distanceKm: distKm,
        fixedOrAdjRate: Number(rateVal.toFixed(2)),
        isFixedRate: Boolean(req.body?.isFixedRate),
      },
      create: {
        pickupLocation: pNorm,
        deliveryLocation: dNorm,
        region: req.body?.region ? String(req.body.region).trim() : null,
        distanceKm: distKm,
        fixedOrAdjRate: Number(rateVal.toFixed(2)),
        isFixedRate: Boolean(req.body?.isFixedRate),
      },
    });

    await logAudit(req.user.id, "UPSERT_ROUTE_RATE", "ROUTE_RATE", saved.id, `${pNorm} -> ${dNorm}`);
    res.status(201).json(saved);
  } catch (_err) {
    res.status(400).json({ error: "Failed to save route rate" });
  }
});

router.delete("/admin/route-rates/:id", requireAuth, allowRoles("SUPER_ADMIN"), async (req, res) => {
  try {
    await prisma.routeRate.delete({ where: { id: req.params.id } });
    await logAudit(req.user.id, "DELETE_ROUTE_RATE", "ROUTE_RATE", req.params.id);
    res.json({ deleted: true, id: req.params.id });
  } catch (_err) {
    res.status(400).json({ error: "Failed to delete route rate" });
  }
});

router.post("/admin/workers", requireAuth, allowRoles("SUPER_ADMIN"), async (req, res) => {
  try {
    const { email, password, fullName } = req.body;
    if (!email || !password || !fullName || String(password).length < 8) {
      return res.status(400).json({ error: "Valid email, name, and 8+ char password required" });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const worker = await prisma.user.create({
      data: {
        email: String(email).toLowerCase().trim(),
        passwordHash,
        fullName: String(fullName).trim(),
        role: "WORKER",
        isVerified: true,
        verificationStatus: "VERIFIED",
        verifiedAt: new Date(),
        createdById: req.user.id,
      },
      select: { id: true, email: true, fullName: true, role: true, isActive: true, isVerified: true },
    });
    await logAudit(req.user.id, "CREATE_WORKER", "USER", worker.id, worker.email);
    res.status(201).json(worker);
  } catch (_err) {
    res.status(500).json({ error: "Failed to create worker" });
  }
});

router.patch("/admin/workers/:id/status", requireAuth, allowRoles("SUPER_ADMIN"), async (req, res) => {
  try {
    const worker = await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive: Boolean(req.body.isActive) },
      select: { id: true, email: true, fullName: true, isActive: true },
    });
    await logAudit(req.user.id, req.body.isActive ? "ENABLE_WORKER" : "DISABLE_WORKER", "USER", worker.id);
    res.json(worker);
  } catch (_err) {
    res.status(500).json({ error: "Failed to update worker status" });
  }
});

router.get("/admin/audit-logs", requireAuth, allowRoles("SUPER_ADMIN"), async (_req, res) => {
  try {
    const logs = await prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { actor: { select: { fullName: true, role: true } } },
    });
    res.json(logs);
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch audit logs" });
  }
});

module.exports = router;
