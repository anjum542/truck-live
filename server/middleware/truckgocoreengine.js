const crypto = require("crypto");

const PEPPER = process.env.IDENTITY_PEPPER || "change-this-in-production-env";

const SUPPORTED_CURRENCIES = {
  EUR: { symbol: "€", code: "EUR", defaultIvaRate: 0.23, region: "EUROPE_UK_NO" },
  USD: { symbol: "$", code: "USD", defaultIvaRate: 0.0, region: "US" },
  CAD: { symbol: "CA$", code: "CAD", defaultIvaRate: 0.13, region: "CA" }
};

function normalizeEmail(email = "") {
  return String(email).trim().toLowerCase();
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
  return crypto
    .createHmac("sha256", PEPPER)
    .update(`${prefix}:${clean}`)
    .digest("hex");
}

function hashImageBase64(dataUrlOrBase64 = "") {
  const clean = String(dataUrlOrBase64)
    .replace(/^data:image\/\w+;base64,/, "")
    .trim();
  if (!clean || clean.length < 200) return null;
  return crypto.createHash("sha256").update(clean).digest("hex");
}

function isSuspiciousDummyId(cleanId = "") {
  if (!cleanId || cleanId.length < 5) return true;
  const blockedPatterns = [
    /^(.)\1+$/,
    /^(12345+|00000+|99999+|TEST+|DEMO+|FAKE+|NONE+|NULL+)$/i
  ];
  return blockedPatterns.some((rx) => rx.test(cleanId));
}

/**
 * 1) Duplicate Identity Guard (409 Conflict) — Prisma compatible
 */
async function checkDuplicateIdentity(prisma, payload = {}) {
  const emailNorm = normalizeEmail(payload.email);
  const phoneNorm = normalizePhone(payload.phone);
  const businessIdClean = normalizeDocId(
    payload.businessRegistration ||
      payload.vatNumber ||
      payload.usdotOrEin ||
      payload.carrierLicense ||
      ""
  );

  const phoneHash = hashValue("phone", phoneNorm);
  const bizIdHash = businessIdClean ? hashValue("biz_id", businessIdClean) : null;

  if (emailNorm) {
    const existingEmail = await prisma.user.findUnique({
      where: { email: emailNorm }
    });
    if (existingEmail) {
      return { conflict: true, code: 409, error: "Email already registered" };
    }
  }

  if (phoneNorm) {
    const existingPhone = await prisma.user.findFirst({
      where: { phone: phoneNorm }
    });
    if (existingPhone) {
      return {
        conflict: true,
        code: 409,
        error: "Phone number already registered on another account"
      };
    }
  }

  if (businessIdClean) {
    const existingBiz = await prisma.user.findFirst({
      where: { businessRegistration: businessIdClean }
    });
    if (existingBiz) {
      return {
        conflict: true,
        code: 409,
        error: "Business / registration ID already registered on another account"
      };
    }
  }

  return {
    conflict: false,
    identityMeta: {
      emailNorm,
      phoneNorm,
      phoneHash,
      bizIdClean,
      bizIdHash
    }
  };
}

/**
 * 2) Anti-Fraud Auto-Verification Engine — Prisma compatible
 */
async function runAutoVerification(prisma, user, input = {}) {
  const regRaw =
    input.businessRegistration ||
    input.vatNumber ||
    user.businessRegistration ||
    input.usdotOrEin ||
    input.carrierLicense ||
    "";
  const regClean = normalizeDocId(regRaw);
  const faceHash = hashImageBase64(input.faceSnapshot || input.faceImageBase64 || "");

  let fraudScore = 0;
  const reasons = [];
  const missingDocs = [];

  if (!regClean || isSuspiciousDummyId(regClean)) {
    fraudScore += 45;
    reasons.push("Invalid or missing business registration number");
    missingDocs.push("BUSINESS_REGISTRATION");
  }

  if (!user.fullName || String(user.fullName).trim().length < 2) {
    fraudScore += 20;
    reasons.push("Missing full name");
  }

  if (["DIRECT_SHIPPER", "BROKER", "TRUCK_OWNER"].includes(user.role)) {
    if (!user.companyName || String(user.companyName).trim().length < 2) {
      fraudScore += 20;
      reasons.push("Missing company name");
      missingDocs.push("BUSINESS_REGISTRATION");
    }
  }

  if (!faceHash) {
    fraudScore += 35;
    reasons.push("Live face capture missing or too small");
    missingDocs.push("LIVE_FACE_VERIFICATION");
  } else if (user.id) {
    const duplicateFace = await prisma.user.findFirst({
      where: {
        faceHash,
        id: { not: user.id }
      }
    }).catch(() => null);
    if (duplicateFace) {
      fraudScore += 70;
      reasons.push("Face biometric hash already linked to another account");
    }
  }

  if (regClean && user.id) {
    const duplicateBiz = await prisma.user.findFirst({
      where: {
        businessRegistration: regClean,
        id: { not: user.id }
      }
    }).catch(() => null);
    if (duplicateBiz) {
      fraudScore += 70;
      reasons.push("Business registration ID already used by another account");
    }
  }

  let verificationStatus = "UNVERIFIED";
  if (fraudScore >= 70) {
    verificationStatus = "FLAGGED_FRAUD";
  } else if (fraudScore === 0 && regClean && faceHash) {
    verificationStatus = "VERIFIED";
  } else {
    verificationStatus = "PENDING_REVIEW";
  }

  return {
    verificationStatus,
    verified: verificationStatus === "VERIFIED",
    fraudScore,
    reasons,
    requiredDocuments: verificationStatus === "VERIFIED" ? [] : [...new Set(missingDocs)],
    updates: {
      businessRegistration: regClean || user.businessRegistration || null,
      verificationStatus
    }
  };
}

/**
 * 3) Role-Safe Pricing Quote Formatter
 * Shipper = 10% margin, Broker = 5% margin, Truck Owner & Driver = NO margin/rateWithProfit
 */
function formatQuoteForRole(role, rawQuote = {}) {
  const baseRate = Number(rawQuote.baseRate || 0);
  const platformFee = Number(rawQuote.platformFee ?? 5);
  const driverPayout = Number(
    rawQuote.driverPayout ?? Math.max(0, baseRate - platformFee)
  );

  const common = {
    pickupLocation: rawQuote.pickupLocation,
    deliveryLocation: rawQuote.deliveryLocation,
    region: rawQuote.region || "EUROPE_UK_NO",
    currency: rawQuote.currency || "EUR",
    distanceUnit: rawQuote.distanceUnit || "km",
    weightUnit: rawQuote.weightUnit || "kg",
    distanceValue: rawQuote.distanceValue,
    weightValue: rawQuote.weightValue,
    distanceKm: rawQuote.distanceKm ?? rawQuote.distanceValue,
    platformFee: Number(platformFee.toFixed(2)),
    feeRangeKm: rawQuote.feeRangeKm ?? 200,
    driverPayout: Number(driverPayout.toFixed(2)),
    fuelDeltaPct: rawQuote.fuelDeltaPct ?? 0,
    currentFuelPrice: rawQuote.currentFuelPrice ?? 1.6,
    baseFuelPrice: rawQuote.baseFuelPrice ?? 1.6,
    routeRateApplied: Boolean(rawQuote.routeRateApplied)
  };

  if (role === "DIRECT_SHIPPER" || role === "BROKER") {
    const marginPercent = role === "DIRECT_SHIPPER" ? 10 : 5;
    const marginAmount = Number(((baseRate * marginPercent) / 100).toFixed(2));
    const rateWithProfit = Number((baseRate + marginAmount).toFixed(2));

    return {
      ...common,
      baseRate: Number(baseRate.toFixed(2)),
      marginPercent,
      marginAmount,
      rateWithProfit
    };
  }

  return common;
}

/**
 * 4) Zero Hidden Deductions & Stripe Connect Split Breakdown
 */
function buildTransparentPaymentBreakdown(options = {}) {
  const currencyCode = SUPPORTED_CURRENCIES[options.currency]
    ? options.currency
    : "EUR";
  const currencyCfg = SUPPORTED_CURRENCIES[currencyCode];

  const carrierNetPayout = Number(Number(options.carrierNetPayout || 0).toFixed(2));
  const platformFee = Number(Number(options.platformFee ?? 5).toFixed(2));
  const ivaRate =
    options.ivaRate !== undefined
      ? Number(options.ivaRate)
      : currencyCfg.defaultIvaRate;

  const ivaAmount = Number((platformFee * ivaRate).toFixed(2));
  const platformTotalWithTax = Number((platformFee + ivaAmount).toFixed(2));
  const totalAmount = Number((carrierNetPayout + platformTotalWithTax).toFixed(2));

  return {
    currency: currencyCode,
    currencySymbol: currencyCfg.symbol,
    carrierNetPayout,
    platformFee,
    ivaRate,
    ivaPercent: Number((ivaRate * 100).toFixed(1)),
    ivaAmount,
    platformTotalWithTax,
    totalAmount,
    hiddenDeductions: 0,
    stripeConnectPlan: {
      mode: "SOFTWARE_MARKETPLACE_SPLIT",
      carrierDestinationAccount: options.carrierStripeAccountId || null,
      carrierTransferAmount: carrierNetPayout,
      platformRetainedAmount: platformTotalWithTax,
      platformFeeComponent: platformFee,
      platformTaxComponent: ivaAmount
    }
  };
}

/**
 * 5) Direct Contract & Compliance Payload Builder
 */
function buildComplianceAndContractRecord(input = {}) {
  const directContractAccepted = Boolean(input.directContractAccepted);
  const compliance = {
    cmrNumber: input.cmrNumber ? String(input.cmrNumber).trim() : null,
    eGtReference: input.eGtReference ? String(input.eGtReference).trim() : null,
    carrierLicense: input.carrierLicense
      ? normalizeDocId(input.carrierLicense)
      : null,
    insurancePolicy: input.insurancePolicy
      ? String(input.insurancePolicy).trim()
      : null,
    bolNumber: input.bolNumber ? String(input.bolNumber).trim() : null,
    podReference: input.podReference ? String(input.podReference).trim() : null
  };

  return {
    directContractAccepted,
    directContractAcceptedAt: directContractAccepted
      ? new Date().toISOString()
      : null,
    contractStatement:
      "The transport contract is directly between Shipper and Carrier. TruckGo acts solely as a software marketplace.",
    compliance
  };
}

/**
 * 6) Dual Automated Invoices Generator (Invoice A + Invoice B)
 */
function generateDualInvoices(params = {}) {
  const nowIso = new Date().toISOString();
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const currency = params.breakdown.currency || "EUR";

  const invoiceA = {
    invoiceNumber: `TG-FRT-${suffix}`,
    type: "CARRIER_TO_SHIPPER_FREIGHT_RECEIPT",
    issuedAt: nowIso,
    issuer: {
      name: params.carrierName || "Verified Carrier",
      role: "CARRIER",
      licenseOrTaxId: params.carrierTaxOrLicense || null
    },
    recipient: {
      name: params.shipperName || "Shipper",
      role: "SHIPPER",
      vatOrTaxId: params.shipperVatId || null
    },
    freightAmount: params.breakdown.carrierNetPayout,
    currency,
    complianceRefs: params.compliance || {},
    note: "Direct freight transport receipt between Shipper and Carrier."
  };

  const invoiceB = {
    invoiceNumber: `TG-FEE-${suffix}`,
    type: "TRUCKGO_TO_USER_PLATFORM_FEE_INVOICE",
    issuedAt: nowIso,
    issuer: {
      name: "TruckGo Marketplace",
      role: "SOFTWARE_MARKETPLACE"
    },
    recipient: {
      name: params.payerName || params.shipperName || "Marketplace User",
      role: params.payerRole || "DIRECT_SHIPPER"
    },
    platformFee: params.breakdown.platformFee,
    ivaRate: params.breakdown.ivaRate,
    ivaAmount: params.breakdown.ivaAmount,
    totalFeeWithTax: params.breakdown.platformTotalWithTax,
    currency,
    note: "TruckGo software marketplace service fee invoice."
  };

  return { invoiceA, invoiceB };
}

/**
 * 7) Load Creation Guard (Resolves 403 once VERIFIED)
 */
function canPostLoad(user) {
  const allowedRoles = ["DIRECT_SHIPPER", "BROKER"];
  if (!allowedRoles.includes(user.role)) {
    return {
      allowed: false,
      status: 403,
      body: {
        error: "Only verified shippers or brokers can post loads",
        verificationStatus: user.verificationStatus || "UNVERIFIED"
      }
    };
  }

  if (user.verificationStatus !== "VERIFIED") {
    return {
      allowed: false,
      status: 403,
      body: {
        error: "Account verification required before performing this action",
        verificationStatus: user.verificationStatus || "UNVERIFIED",
        requiredDocuments: ["BUSINESS_REGISTRATION", "LIVE_FACE_VERIFICATION"]
      }
    };
  }

  return { allowed: true };
}

module.exports = {
  SUPPORTED_CURRENCIES,
  normalizeEmail,
  normalizePhone,
  normalizeDocId,
  hashValue,
  hashImageBase64,
  checkDuplicateIdentity,
  runAutoVerification,
  formatQuoteForRole,
  buildTransparentPaymentBreakdown,
  buildComplianceAndContractRecord,
  generateDualInvoices,
  canPostLoad
};
