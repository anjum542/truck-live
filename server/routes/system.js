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

  // Mutually exclusive platform profit: 5% for BROKER, 10% for DIRECT_SHIPPER (added on top of baseRate)
  const marginPercent = role === "BROKER" ? 5 : 10;
  const marginAmount = Number(((baseRate * marginPercent) / 100).toFixed(2));
  const rateWithProfit = Number((baseRate + marginAmount).toFixed(2));

  // $5 flat order fee collected from Driver / Truck Owner per order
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
  const docNumberRegex = /^[A-Za-z0-9\-/]{4,35}$/;

  for (const doc of user.documents) {
    const isAllowedType = VALID_DOC_TYPES.includes(doc.docType);
    const hasValidNumber = !doc.documentNumber || docNumberRegex.test(doc.documentNumber.trim());

    if (doc.status !== "VERIFIED" && isAllowedType && hasValidNumber && doc.fileUrl) {
      await prisma.userDocument.update({
        where: { id: doc.id },
        data: {
          status: "VERIFIED",
          reviewNote: "Auto-verified automatically",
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
      ? "PENDING"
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
    select: { isVerified: true, verificationStatus: true, role: true },
  });

  if (!dbUser || !dbUser.isVerified) {
    return res.status(403).json({
      error: "Account verification required before performing this action",
      verificationStatus: dbUser?.verificationStatus || "UNVERIFIED",
      requiredDocuments: ROLE_REQUIRED_DOCS[dbUser?.role] || [],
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

// 1. Register (with optional document upload & auto-verification)
router.post("/auth/register", upload.single("document"), async (req, res) => {
  try {
    const { email, password, fullName, role, region, docType, documentNumber } = req.body;
    const publicRoles = ["DIRECT_SHIPPER", "BROKER", "DRIVER", "TRUCK_OWNER"];
    const validRegions = Object.keys(REGION_DEFAULTS);

    if (!email || !password || !fullName || !publicRoles.includes(role)) {
      return res.status(400).json({ error: "Invalid registration details" });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters" });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) return res.status(409).json({ error: "Email already registered" });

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
          fileName: req.file.originalname,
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
    res.status(500).json({ error: err.message || "Registration failed" });
  }
});

// 2. Upload verification document & auto-verify
router.post("/verification/documents", requireAuth, upload.single("document"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Document file (PDF, JPG, PNG) is required" });
    }

    const chosenDocType = VALID_DOC_TYPES.includes(req.body.docType)
      ? req.body.docType
      : ROLE_REQUIRED_DOCS[req.user.role]?.[0] || "OTHER";

    const doc = await prisma.userDocument.create({
      data: {
        userId: req.user.id,
        roleAtUpload: req.user.role,
        docType: chosenDocType,
        documentNumber: req.body.documentNumber ? String(req.body.documentNumber).trim() : null,
        fileUrl: `/uploads/${req.file.filename}`,
        fileName: req.file.originalname,
        status: "PENDING",
      },
    });

    const verification = await autoVerifyUserDocuments(req.user.id, req.user.id);
    await logAudit(req.user.id, "AUTO_VERIFY_DOC", "DOCUMENT", doc.id, chosenDocType);

    res.status(201).json({ document: doc, verification });
  } catch (err) {
    res.status(400).json({ error: err.message || "Could not upload document" });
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

// 4. Login
router.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({ where: { email: String(email || "").toLowerCase().trim() } });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: "Invalid credentials or account disabled" });
    }

    const ok = await bcrypt.compare(String(password || ""), user.passwordHash);
    if (!ok) return res.status(401).json({ error: "Invalid credentials" });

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

// 5. Create Load
router.post("/loads", requireAuth, allowRoles("DIRECT_SHIPPER", "BROKER"), requireVerifiedUser, async (req, res) => {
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

    const chosenRegion = REGION_DEFAULTS[region] ? region : "NA_USA_CAN";
    const defaults = REGION_DEFAULTS[chosenRegion];
    const crossBorder =
      Boolean(isCrossBorder) ||
      (originCountry &&
        destinationCountry &&
        originCountry.trim().toLowerCase() !== destinationCountry.trim().toLowerCase());

    const pricing = calculatePricing({
      role: req.user.role,
      distanceValue: Number(distanceValue),
      weightValue: Number(weightValue),
      truckType,
      distanceUnit: defaults.distanceUnit,
      isCrossBorder: crossBorder,
    });

    const load = await prisma.load.create({
      data: {
        title,
        cargoType,
        truckType,
        region: chosenRegion,
        currency: currency || defaults.currency,
        distanceUnit: defaults.distanceUnit,
        weightUnit: defaults.weightUnit,
        weightValue: Number(weightValue),
        distanceValue: Number(distanceValue),
        originCountry: originCountry || "USA",
        destinationCountry: destinationCountry || originCountry || "USA",
        isCrossBorder: crossBorder,
        borderPoint: crossBorder ? borderPoint || "Standard Customs Port" : null,
        customsStatus: crossBorder ? "PENDING_DOCS" : "NOT_REQUIRED",
        pickupLocation,
        deliveryLocation,
        scheduledDate: new Date(scheduledDate || Date.now()),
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
});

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

// 8. Edit Load
router.patch("/loads/:id", requireAuth, allowRoles("DIRECT_SHIPPER", "BROKER"), async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });
    if (load.shipperId !== req.user.id) return res.status(403).json({ error: "Not your load" });
    if (load.status !== "AVAILABLE") {
      return res.status(400).json({ error: "Cannot edit load after acceptance" });
    }

    const updated = await prisma.load.update({
      where: { id: load.id },
      data: {
        title: req.body.title ?? load.title,
        cargoType: req.body.cargoType ?? load.cargoType,
        scheduledDate: req.body.scheduledDate ? new Date(req.body.scheduledDate) : load.scheduledDate,
      },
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

// 10. Accept Load
router.post("/loads/:id/accept", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER"), requireVerifiedUser, async (req, res) => {
  try {
    const load = await prisma.load.findUnique({ where: { id: req.params.id } });
    if (!load) return res.status(404).json({ error: "Load not found" });
    if (load.status !== "AVAILABLE" || load.driverId) {
      return res.status(409).json({ error: "Load no longer available" });
    }

    const updated = await prisma.load.update({
      where: { id: load.id },
      data: {
        status: "ACCEPTED",
        paymentStatus: "HELD",
        driverId: req.user.role === "DRIVER" ? req.user.id : req.body.driverId || req.user.id,
        truckOwnerId: req.user.role === "TRUCK_OWNER" ? req.user.id : null,
        acceptedAt: new Date(),
      },
    });

    await postStageAlert(load.id, req.user.id, `Order ACCEPTED by ${req.user.fullName}. Payment HELD.`);
    await logAudit(req.user.id, "ACCEPT_LOAD", "LOAD", load.id);
    res.json({ id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus });
  } catch (err) {
    res.status(500).json({ error: "Failed to accept load" });
  }
});

// 11. Progress Status (Role -> Validation -> Assignment -> Transition)
router.post("/loads/:id/status", requireAuth, allowRoles("DRIVER", "TRUCK_OWNER", "WORKER"), async (req, res) => {
  try {
    const { nextStatus } = req.body || {};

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
      data.invoiceNumber = `INV-${Date.now().toString().slice(-6)}-${load.id.slice(-4).toUpperCase()}`;
    }

    const updated = await prisma.load.update({ where: { id: load.id }, data });

    if (nextStatus === "DELIVERED") {
      const marginAmount = Number(
        load.marginAmount ?? ((Number(load.baseRate || 0) * Number(load.marginPercent || 0)) / 100).toFixed(2)
      );
      const invoiceTotalWithProfit = Number((Number(load.baseRate || 0) + marginAmount).toFixed(2));
      const fee = Number(load.platformFee ?? 5);

      await prisma.invoice.upsert({
        where: { loadId: load.id },
        update: {
          totalAmount: invoiceTotalWithProfit,
          platformFee: fee,
        },
        create: {
          invoiceNumber: updated.invoiceNumber,
          loadId: load.id,
          issuedToId: load.shipperId,
          currency: load.currency,
          totalAmount: invoiceTotalWithProfit,
          platformFee: fee,
        },
      });
      await postStageAlert(
        load.id,
        req.user.id,
        `Order DELIVERED! Payment RELEASED (${load.currency} ${load.driverPayout}). Invoice ${updated.invoiceNumber} ready.`
      );
    } else if (nextStatus === "PICKED_UP") {
      await postStageAlert(load.id, req.user.id, `Order PICKED UP by ${req.user.fullName}.`);
    }

    await logAudit(req.user.id, `STATUS_${nextStatus}`, "LOAD", load.id);
    res.json({ id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus });
  } catch (err) {
    res.status(500).json({ error: "Failed to progress status" });
  }
});

// 12. Location Toggle
router.post("/location/toggle", requireAuth, allowRoles("DRIVER"), async (req, res) => {
  try {
    const { locationShared, lat, lng } = req.body;
    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        locationShared: Boolean(locationShared),
        lastLat: locationShared && typeof lat === "number" ? lat : null,
        lastLng: locationShared && typeof lng === "number" ? lng : null,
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

    const msg = await prisma.loadMessage.create({
      data: {
        loadId: load.id,
        senderId: req.user.id,
        body: String(req.body.body || "").trim() || (req.file ? `Uploaded document: ${req.file.originalname}` : ""),
        fileUrl: req.file ? `/uploads/${req.file.filename}` : null,
        fileName: req.file ? req.file.originalname : null,
      },
    });
    res.status(201).json(msg);
  } catch (err) {
    res.status(400).json({ error: err.message || "Message failed" });
  }
});

// 14. Monthly Ledger
router.get("/ledger/monthly", requireAuth, async (req, res) => {
  try {
    const month = req.query.month || new Date().toISOString().slice(0, 7);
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
    const passwordHash = await bcrypt.hash(password, 12);
    const worker = await prisma.user.create({
      data: {
        email: email.toLowerCase().trim(),
        passwordHash,
        fullName: fullName.trim(),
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
