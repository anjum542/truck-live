const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require("@prisma/client");
const { requireAuth, allowRoles, JWT_SECRET } = require("../middleware/auth");

const prisma = new PrismaClient();
const router = express.Router();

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

// In-memory security guards (rate limit, login lockout, idempotency)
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

    // PDF: %PDF- (25 50 44 46 2D)
    if (mimetype === "application/pdf") {
      return buf.subarray(0, 5).toString("utf8") === "%PDF-";
    }
    // JPEG: FF D8 FF
    if (mimetype === "image/jpeg") {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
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

const REGION_DEFAULTS = {
  NA_USA_CAN: { currency: "USD", distanceUnit: "miles", weightUnit: "lbs" },
  EUROPE_UK_NO: { currency: "EUR", distanceUnit: "km", weightUnit: "kg" },
  ARAB_GCC: { currency: "AED", distanceUnit: "km", weightUnit: "kg" },
  AUSTRALIA: { currency: "AUD", distanceUnit: "km", weightUnit: "kg" },
  CHINA: { currency: "CNY", distanceUnit: "km", weightUnit: "kg" },
  RUSSIA: { currency: "RUB", distanceUnit: "km", weightUnit: "kg" },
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

const ALLOWED_TRANSITIONS = {
  AVAILABLE: ["ACCEPTED"],
  ACCEPTED: ["PICKED_UP"],
  PICKED_UP: ["IN_TRANSIT"],
  IN_TRANSIT: ["DELIVERED"],
  DELIVERED: [],
};

function calculatePricing({ role, distanceValue, weightValue, truckType, distanceUnit, isCrossBorder }) {
  const perMileMap = {
    BOX: 1.85,
    DRY_VAN: 2.35,
    REEFER: 2.75,
    FLATBED: 2.65,
    LARGE: 3.1,
  };
  const baseUnitRate = perMileMap[truckType] || 2.25;
  const effectiveUnitRate = distanceUnit === "km" ? baseUnitRate * 0.62 : baseUnitRate;
  const weightThreshold = distanceUnit === "km" ? 2250 : 5000;
  const weightFactor = Math.max(0, (Number(weightValue || 0) - weightThreshold) / 1000) * 0.08;
  const borderSurcharge = isCrossBorder ? 45.0 : 0;

  const dist = Number(distanceValue || 0);
  const baseRate = Number((dist * (effectiveUnitRate + weightFactor) + borderSurcharge).toFixed(2));

  const marginPercent = role === "BROKER" ? 5 : 10;
  const marginAmount = Number(((baseRate * marginPercent) / 100).toFixed(2));
  const rateWithProfit = Number((baseRate + marginAmount).toFixed(2));

  const platformFee = 5.0;
  const driverPayout = Number(Math.max(0, baseRate - platformFee).toFixed(2));

  return {
    baseRate,
    marginPercent,
    marginAmount,
    rateWithProfit,
    platformFee,
    driverPayout,
  };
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

async function autoVerifyUserDocuments(userId, actorId = null) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { documents: true },
  });
  if (!user) return null;

  const requiredDocs = ROLE_REQUIRED_DOCS[user.role] || [];
  const docNumberRegex = /^[A-Za-z0-9\-/]{5,35}$/;

  for (const doc of user.documents) {
    const isAllowedType = VALID_DOC_TYPES.includes(doc.docType);
    const hasValidNumber =
      typeof doc.documentNumber === "string" && docNumberRegex.test(doc.documentNumber.trim());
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
          reviewNote: "Auto-verified after document number & file signature check",
          reviewedById: actorId || user.id,
          reviewedAt: new Date(),
        },
      });
    }
  }

  const refreshedDocs = await prisma.userDocument.findMany({ where: { userId } });
  const allRequiredVerified =
    requiredDocs.length > 0 &&
    requiredDocs.every((reqType) =>
      refreshedDocs.some((d) => d.docType === reqType && d.status === "VERIFIED")
    );

  const nextStatus = allRequiredVerified
    ? "VERIFIED"
    : refreshedDocs.length > 0
      ? "PENDING_REVIEW"
      : "UNVERIFIED";

  return prisma.user.update({
    where: { id: userId },
    data: {
      verificationStatus: nextStatus,
      isVerified: allRequiredVerified,
      verifiedAt: allRequiredVerified ? user.verifiedAt || new Date() : null,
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

  if (!dbUser.isVerified) {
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
  const orderFee = Number(load.platformFee ?? 5);
  const driverPayout =
    load.driverPayout !== undefined && load.driverPayout !== null
      ? Number(load.driverPayout)
      : Number(Math.max(0, Number(load.baseRate || 0) - orderFee).toFixed(2));

  const item = {
    id: load.id,
    title: load.title,
    cargoType: load.cargoType,
    truckType: load.truckType,
    region: load.region,
    currency: load.currency,
    distanceUnit: load.distanceUnit,
    weightUnit: load.weightUnit,
    weightValue: load.weightValue,
    distanceValue: load.distanceValue,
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
    driverName: load.driver ? load.driver.fullName : null,
    tracking,
    invoice: load.invoice,
  };

  if (role === "DRIVER" || role === "TRUCK_OWNER") {
    item.totalFare = Number(load.baseRate || 0);
    item.driverOrderFee = orderFee;
    item.estimatedPayout = driverPayout;
  } else if (role === "BROKER") {
    item.platformProfitPercent = 5;
    item.brokerProfitAmount = marginAmount;
    item.rateWithPlatformProfit = rateWithProfit;
  } else if (role === "DIRECT_SHIPPER") {
    item.platformProfitPercent = 10;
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
    };
  }

  return item;
}

// 1. Register (with rate limit, magic bytes check & auto-verification)
router.post("/auth/register", rateLimitMiddleware("register", 10, 60_000), upload.single("document"), async (req, res) => {
  try {
    const { email, password, fullName, role, region, docType, documentNumber } = req.body;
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

    const passwordHash = await bcrypt.hash(password, 12);
    const chosenRegion = validRegions.includes(region) ? region : "NA_USA_CAN";

    const createdUser = await prisma.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        fullName: String(fullName).trim(),
        role,
        region: chosenRegion,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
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
          documentNumber: documentNumber ? String(documentNumber).trim() : null,
          fileUrl: `/uploads/${req.file.filename}`,
          fileName: path.basename(req.file.originalname),
          status: "PENDING",
        },
      });
      await logAudit(createdUser.id, "UPLOAD_VERIFICATION_DOC", "DOCUMENT", doc.id, chosenDocType);
    }

    const verification = await autoVerifyUserDocuments(createdUser.id, createdUser.id);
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
  } catch (err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(500).json({ error: "Registration failed" });
  }
});

// 2. Upload verification document & auto-verify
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
    if (!/^[A-Za-z0-9\-/]{5,35}$/.test(docNum)) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: "Valid documentNumber (5-35 characters) is required" });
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

    const verification = await autoVerifyUserDocuments(req.user.id, req.user.id);
    await logAudit(req.user.id, "AUTO_VERIFY_DOC", "DOCUMENT", doc.id, chosenDocType);

    res.status(201).json({ document: doc, verification });
  } catch (err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(400).json({ error: "Could not upload document" });
  }
});

// 3. Check verification status & required documents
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
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch verification status" });
  }
});

// 4. Login (with Brute-Force Lockout after 5 failed attempts)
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
        role: user.role,
        region: user.region,
        isVerified: user.isVerified,
        verificationStatus: user.verificationStatus,
        locationShared: user.locationShared,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Login failed" });
  }
});

// 5. Create Load (with strict numeric & field validation)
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

      const dist = Number(distanceValue);
      const weight = weightValue === undefined || weightValue === null || weightValue === "" ? 0 : Number(weightValue);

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

      const chosenRegion = REGION_DEFAULTS[region] ? region : "NA_USA_CAN";
      const defaults = REGION_DEFAULTS[chosenRegion];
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
        truckType,
        distanceUnit: defaults.distanceUnit,
        isCrossBorder: crossBorder,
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
          originCountry: originCountry ? String(originCountry).trim() : "USA",
          destinationCountry: destinationCountry ? String(destinationCountry).trim() : originCountry ? String(originCountry).trim() : "USA",
          isCrossBorder: crossBorder,
          borderPoint: crossBorder ? String(borderPoint || "Standard Customs Port").trim() : null,
          customsStatus: crossBorder ? "PENDING_DOCS" : "NOT_REQUIRED",
          pickupLocation: String(pickupLocation).trim(),
          deliveryLocation: String(deliveryLocation).trim(),
          scheduledDate: scheduledDate ? new Date(scheduledDate) : new Date(),
          isReturnLoad: Boolean(isReturnLoad),
          shipperId: req.user.id,
          baseRate: pricing.baseRate,
          marginPercent: pricing.marginPercent,
          marginAmount: pricing.marginAmount,
          platformFee: pricing.platformFee,
          driverPayout: pricing.driverPayout,
        },
      });

      res.status(201).json({
        id: load.id,
        title: load.title,
        region: load.region,
        currency: load.currency,
        isCrossBorder: load.isCrossBorder,
        status: load.status,
        baseRate: load.baseRate,
        rateWithProfit: pricing.rateWithProfit,
        marginPercent: pricing.marginPercent,
        marginAmount: pricing.marginAmount,
      });
    } catch (err) {
      res.status(400).json({ error: "Could not create load" });
    }
  }
);

// 6. List Loads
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
      if (mine === "true") where.truckOwnerId = req.user.id;
      else where.status = { in: ["AVAILABLE", "ACCEPTED", "PICKED_UP", "IN_TRANSIT", "DELIVERED"] };
    }

    const loads = await prisma.load.findMany({
      where,
      orderBy: [{ scheduledDate: "asc" }, { createdAt: "desc" }],
      include: {
        driver: {
          select: { id: true, fullName: true, locationShared: true, lastLat: true, lastLng: true, lastLocAt: true },
        },
        invoice: true,
      },
    });

    res.json(loads.map((l) => shapeLoadForRole(l, req.user.role)));
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch loads" });
  }
});

// 6b. Get Single Load By ID
router.get("/loads/:id", requireAuth, async (req, res) => {
  try {
    const load = await prisma.load.findUnique({
      where: { id: req.params.id },
      include: {
        driver: {
          select: { id: true, fullName: true, locationShared: true, lastLat: true, lastLng: true, lastLocAt: true },
        },
        invoice: true,
      },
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
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch load" });
  }
});

// 7. Customs Status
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
  } catch (err) {
    res.status(500).json({ error: "Failed to update customs status" });
  }
});

// 8. Edit Load (strict field allow-list)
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
  } catch (err) {
    res.status(500).json({ error: "Failed to update load" });
  }
});

// 9. Delete Load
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
  } catch (err) {
    res.status(500).json({ error: "Failed to delete load" });
  }
});

// 10. Accept Load (Atomic transaction + Idempotency-Key + Race protection)
router.post("/loads/:id/accept", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER"), requireVerifiedUser, async (req, res) => {
  try {
    const idemKey = req.headers["idempotency-key"] ? `accept:${req.user.id}:${req.params.id}:${req.headers["idempotency-key"]}` : null;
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

    const assignedDriverId = req.user.role === "DRIVER" ? req.user.id : req.body.driverId || req.user.id;
    const assignedOwnerId = req.user.role === "TRUCK_OWNER" ? req.user.id : null;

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
          acceptedAt: new Date(),
        },
      });

      if (claimResult.count === 0) {
        return null;
      }

      return tx.load.findUnique({ where: { id: existing.id } });
    });

    if (!updated) {
      const errPayload = { error: "Load was just accepted by another user" };
      saveIdempotencyRecord(idemKey, 409, errPayload);
      return res.status(409).json(errPayload);
    }

    await postStageAlert(updated.id, req.user.id, `Order ACCEPTED by ${req.user.fullName}. Payment HELD.`);
    await logAudit(req.user.id, "ACCEPT_LOAD", "LOAD", updated.id);

    const okPayload = { id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus };
    saveIdempotencyRecord(idemKey, 200, okPayload);
    res.json(okPayload);
  } catch (err) {
    res.status(500).json({ error: "Failed to accept load" });
  }
});

// 11. Progress Status (Atomic transaction + Idempotency-Key + Single Invoice Guarantee)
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
      data.invoiceNumber = load.invoiceNumber || `INV-${Date.now().toString().slice(-6)}-${load.id.slice(-4).toUpperCase()}`;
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
          freshLoad.marginAmount ?? ((Number(freshLoad.baseRate || 0) * Number(freshLoad.marginPercent || 0)) / 100).toFixed(2)
        );
        const invoiceTotalWithProfit = Number((Number(freshLoad.baseRate || 0) + marginAmount).toFixed(2));
        const fee = Number(freshLoad.platformFee ?? 5);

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
  } catch (err) {
    res.status(500).json({ error: "Failed to progress status" });
  }
});

// 12. Location Toggle
router.post("/location/toggle", requireAuth, allowRoles("DRIVER"), async (req, res) => {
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
  } catch (err) {
    res.status(500).json({ error: "Failed to toggle location" });
  }
});

// 13. Messages & Documents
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
  } catch (err) {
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
        body: String(req.body.body || "").trim() || (req.file ? `Uploaded document: ${path.basename(req.file.originalname)}` : ""),
        fileUrl: req.file ? `/uploads/${req.file.filename}` : null,
        fileName: req.file ? path.basename(req.file.originalname) : null,
      },
    });
    res.status(201).json(msg);
  } catch (err) {
    if (req.file) safeUnlink(req.file.path);
    res.status(400).json({ error: "Message failed" });
  }
});

// 14. Monthly Ledger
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
    const flatFeesSum = Number((delivered.length * 5).toFixed(2));
    const driverPayoutsSum = Number(
      delivered.reduce((s, l) => s + Number(l.driverPayout ?? l.baseRate ?? 0), 0).toFixed(2)
    );

    const summary = {
      month,
      totalLoads: loads.length,
      deliveredLoads: delivered.length,
      grossVolume: Number(delivered.reduce((s, l) => s + Number(l.baseRate || 0), 0).toFixed(2)),
      totalDriverPayouts: driverPayoutsSum,
      platformMarginEarned: marginSum,
      platformFlatFeesEarned: flatFeesSum,
    };

    if (req.user.role === "SUPER_ADMIN") {
      summary.netPlatformRevenue = Number((marginSum + flatFeesSum).toFixed(2));
    }

    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch ledger" });
  }
});

// 15. Super Admin Worker & Audit Control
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
  } catch (err) {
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
  } catch (err) {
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
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch audit logs" });
  }
});

module.exports = router;
