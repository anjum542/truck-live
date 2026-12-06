const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'zorviko-db.json');

const CONFIG = {
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@zorviko.com').trim().toLowerCase(),
  adminPasscode: (process.env.ADMIN_PASSCODE || 'ZorvikoAdmin2026').trim(),
  staffEmail: (process.env.STAFF_EMAIL || 'support@zorviko.com').trim().toLowerCase(),
  staffPasscode: (process.env.STAFF_PASSCODE || 'ZorvikoStaff2026').trim(),
  googleMapsApiKey: (process.env.GOOGLE_MAPS_API_KEY || '').trim(),
  baseDieselPrice: Number(process.env.BASE_DIESEL_PRICE || 3.00),
  liveDieselPrice: Number(process.env.LIVE_DIESEL_PRICE || 3.90),
  truckMpg: Number(process.env.TRUCK_MPG || 6.0),
  shortHaulFlatRate: Number(process.env.SHORT_HAUL_FLAT_RATE || 400.00),
  roleFees: {
    SHIPPER: Number(process.env.SHIPPER_FEE || 99),
    BROKER: Number(process.env.BROKER_FEE || 79),
    TRUCK_OWNER: Number(process.env.TRUCK_OWNER_FEE || 49),
    DRIVER: 0,
  },
  commissions: {
    SHIPPER: { base: 10, promo: 7 },
    BROKER: { base: 5, promo: 3 },
    TRUCK_OWNER: { base: 10, promo: 7 },
    DRIVER: { base: 10, promo: 7 },
  },
};

const BRAND_NAME = 'ZORVIKO';
const BRAND_TAGLINE = 'Move • Connect • Grow';
const BRAND_SUBTITLE = 'The Global Trucking Marketplace — Find Loads. Book Smart. Drive More. Earn More.';

const NON_REFUNDABLE_POLICY =
  'One-time pre-launch subscription only. All subscription fees are non-refundable once activated. After launch (LIVE), new subscriptions close; active offers run for 3 months post-launch, then normal system applies.';

const TRUCK_SIZES = [
  '53 ft Dry Van',
  '53 ft Refrigerated (Reefer)',
  '48 ft Flatbed',
  '26 ft Box Truck',
  'Hotshot / Gooseneck',
];

const BASE_CPM = {
  '53 ft Dry Van': 1.70,
  'Dry Van': 1.70,
  '53 ft Refrigerated (Reefer)': 1.95,
  Reefer: 1.95,
  '48 ft Flatbed': 2.10,
  Flatbed: 2.10,
  '26 ft Box Truck': 1.55,
  'Hotshot / Gooseneck': 1.85,
};

const ZONE_MULTIPLIERS = {
  NY: 1.2,
  IL: 1.2,
  CA: 1.2,
  TX: 1.0,
  GA: 1.0,
  OH: 1.0,
  FL: 0.8,
  AZ: 0.8,
  NV: 0.8,
};

const CITY_COORDS = {
  'dallas, tx': { lat: 32.7767, lon: -96.7970 },
  'houston, tx': { lat: 29.7604, lon: -95.3698 },
  'austin, tx': { lat: 30.2672, lon: -97.7431 },
  'san antonio, tx': { lat: 29.4241, lon: -98.4936 },
  'atlanta, ga': { lat: 33.7490, lon: -84.3880 },
  'memphis, tn': { lat: 35.1495, lon: -90.0490 },
  'nashville, tn': { lat: 36.1627, lon: -86.7816 },
  'miami, fl': { lat: 25.7617, lon: -80.1918 },
  'orlando, fl': { lat: 28.5383, lon: -81.3792 },
  'jacksonville, fl': { lat: 30.3322, lon: -81.6557 },
  'chicago, il': { lat: 41.8781, lon: -87.6298 },
  'los angeles, ca': { lat: 34.0522, lon: -118.2437 },
  'san francisco, ca': { lat: 37.7749, lon: -122.4194 },
  'phoenix, az': { lat: 33.4484, lon: -112.0740 },
  'las vegas, nv': { lat: 36.1699, lon: -115.1398 },
  'new york, ny': { lat: 40.7128, lon: -74.0060 },
  'columbus, oh': { lat: 39.9612, lon: -82.9988 },
  'denver, co': { lat: 39.7392, lon: -104.9903 },
  'charlotte, nc': { lat: 35.2271, lon: -80.8431 },
  'kansas city, mo': { lat: 39.0997, lon: -94.5786 },
};

const defaultState = {
  isLaunched: false,
  launchedAt: null,
  routeCache: {},
  users: [],
  trucks: [],
  loads: [
    {
      loadCode: 'ZV-784562',
      companyName: 'Lone Star Foods',
      postedByEmail: 'dispatch@lonestarfoods.example',
      postedByRole: 'SHIPPER',
      cargoItem: 'Meat',
      cargoType: 'Meat',
      origin: 'Dallas, TX',
      destination: 'Atlanta, GA',
      pickupDate: '2026-12-06',
      pickupTime: '08:00',
      monthKey: '2026-12',
      weightLbs: 38500,
      equipmentType: '53 ft Refrigerated (Reefer)',
      loadMode: 'Full Load',
      miles: 781,
      kilometers: 1257,
      distanceSource: 'POINT_TO_POINT_BASELINE',
      fuelPricePerGal: CONFIG.liveDieselPrice,
      perMileRate: 2.10,
      freightRateAmount: 1640.10,
      commissionPercent: 7,
      commissionAmount: 114.81,
      totalRateAmount: 1754.91,
      carrierNetPayout: 1640.10,
      rateMessage: 'Dynamic Market Rate Applied',
      status: 'ACTIVE',
      driverRestMode: false,
      trackingCity: 'Birmingham, AL',
      acceptedByCompany: 'Swift Road Carrier',
      acceptedDriverCompany: 'Swift Road Carrier',
      acceptedByEmail: 'driver1@zorviko.example',
      acceptedTruckUnit: 'ZV-1023',
      acceptedDriverName: 'Ahmed Khan',
      acceptedDriverPhone: '+1-555-0192',
      paymentAudit: {
        loadCode: 'ZV-784562',
        route: 'Dallas, TX -> Atlanta, GA',
        companyName: 'Swift Road Carrier',
        driverName: 'Ahmed Khan',
        driverEmail: 'driver1@zorviko.example',
        driverPhone: '+1-555-0192',
        truckUnit: 'ZV-1023',
        payoutAmount: 1640.10,
        recordedAt: new Date().toISOString(),
      },
      matchedDrivers: [],
      createdAt: new Date().toISOString(),
    },
  ],
  supportTickets: [
    {
      ticketCode: 'SUP-1001',
      category: 'COMPLAINT',
      priority: 'HIGH',
      status: 'OPEN',
      reporterName: 'Sample Driver',
      reporterEmail: 'driver1@zorviko.example',
      reporterRole: 'DRIVER',
      relatedLoadCode: 'ZV-784562',
      subject: 'Company reference & receipt verification request',
      description: 'Please verify company reference and load receipt details for ZV-784562.',
      resolutionNote: '',
      resolvedBy: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ],
  notifications: [
    {
      id: 1,
      title: 'ZORVIKO Pre-Launch Mode Active',
      detail: NON_REFUNDABLE_POLICY,
      time: new Date().toLocaleTimeString(),
      playSound: false,
    },
  ],
};

function loadPersistedState() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, JSON.stringify(defaultState, null, 2), 'utf8');
      return structuredClone(defaultState);
    }
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(defaultState),
      ...parsed,
      routeCache: parsed.routeCache || {},
      users: Array.isArray(parsed.users) ? parsed.users : [],
      trucks: Array.isArray(parsed.trucks) ? parsed.trucks : [],
      loads: Array.isArray(parsed.loads) ? parsed.loads : [],
      supportTickets: Array.isArray(parsed.supportTickets) ? parsed.supportTickets : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    };
  } catch (e) {
    console.error('Failed to read DB file, falling back safely:', e.message);
    return structuredClone(defaultState);
  }
}

const state = loadPersistedState();

const indexes = {
  usersByEmail: new Map(),
  usersByRef: new Map(),
  loadsByCode: new Map(),
  trucksByUnit: new Map(),
  trucksByOwnerEmail: new Map(),
  ticketsByCode: new Map(),
  busyDriversByKey: new Set(),
};

function rebuildIndexes() {
  indexes.usersByEmail.clear();
  indexes.usersByRef.clear();
  indexes.loadsByCode.clear();
  indexes.trucksByUnit.clear();
  indexes.trucksByOwnerEmail.clear();
  indexes.ticketsByCode.clear();
  indexes.busyDriversByKey.clear();

  for (const u of state.users) {
    if (u.email) indexes.usersByEmail.set(String(u.email).toLowerCase(), u);
    if (u.referralCode) indexes.usersByRef.set(String(u.referralCode).toUpperCase(), u);
  }

  for (const l of state.loads) {
    if (l.loadCode) indexes.loadsByCode.set(String(l.loadCode), l);
    if (l.status === 'ACTIVE') {
      if (l.acceptedByEmail) indexes.busyDriversByKey.add(`email:${String(l.acceptedByEmail).toLowerCase()}`);
      if (l.acceptedDriverPhone) indexes.busyDriversByKey.add(`phone:${String(l.acceptedDriverPhone).trim()}`);
      if (l.acceptedTruckUnit) indexes.busyDriversByKey.add(`truck:${String(l.acceptedTruckUnit).trim().toLowerCase()}`);
    }
  }

  for (const t of state.trucks) {
    const unitKey = String(t.truckUnit || '').trim().toLowerCase();
    if (unitKey) indexes.trucksByUnit.set(unitKey, t);
    const ownerKey = String(t.ownerEmail || '').trim().toLowerCase();
    if (ownerKey) {
      if (!indexes.trucksByOwnerEmail.has(ownerKey)) indexes.trucksByOwnerEmail.set(ownerKey, []);
      indexes.trucksByOwnerEmail.get(ownerKey).push(t);
    }
  }

  for (const tk of state.supportTickets) {
    if (tk.ticketCode) indexes.ticketsByCode.set(String(tk.ticketCode).toUpperCase(), tk);
  }
}

rebuildIndexes();

let saveTimer = null;
function scheduleSaveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmpFile = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmpFile, DB_FILE);
    } catch (e) {
      console.error('Failed to save DB state:', e.message);
    }
  }, 50);
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function hasValidDriverCompany(companyName) {
  const clean = String(companyName || '').trim();
  if (!clean) return false;
  const blocked = ['none', 'n/a', 'na', 'unassigned', 'no company', 'none assigned', 'logistics partner'];
  return !blocked.includes(clean.toLowerCase());
}

function verifyStaffOrAdmin(bodyOrHeaders, req) {
  const headerEmail = String(req?.headers?.['x-staff-email'] || '').trim().toLowerCase();
  const headerPass = String(req?.headers?.['x-staff-passcode'] || '').trim();
  const email = String(bodyOrHeaders?.email || headerEmail || '').trim().toLowerCase();
  const passcode = String(bodyOrHeaders?.passcode || headerPass || '').trim();

  if (email === CONFIG.adminEmail && passcode === CONFIG.adminPasscode) {
    return { ok: true, staffRole: 'ADMIN', actorLabel: `Admin (${email})` };
  }
  if (email === CONFIG.staffEmail && passcode === CONFIG.staffPasscode) {
    return { ok: true, staffRole: 'SUPPORT_WORKER', actorLabel: `Support Worker (${email})` };
  }
  return { ok: false, error: 'Unauthorized worker/admin credentials.' };
}

function requireRegisteredDriverWithCompany({ email, phone, companyNameOverride }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanDigits = normalizePhone(phone);

  const driver = state.users.find((u) => {
    if (u.role !== 'DRIVER') return false;
    const byEmail = cleanEmail && String(u.email || '').trim().toLowerCase() === cleanEmail;
    const byPhone = cleanDigits && normalizePhone(u.phone) === cleanDigits;
    return byEmail || byPhone;
  });

  if (!driver) {
    return {
      ok: false,
      code: 403,
      error:
        'Only a driver registered via the Driver Portal can view/accept loads or receive load/payment receipts.',
    };
  }

  if (companyNameOverride && hasValidDriverCompany(companyNameOverride)) {
    const prev = driver.companyName || 'None';
    const next = String(companyNameOverride).trim();
    if (prev !== next) {
      driver.companyName = next;
      driver.companyHistory = Array.isArray(driver.companyHistory) ? driver.companyHistory : [];
      driver.companyHistory.push({
        fromCompany: prev,
        toCompany: next,
        changedAt: new Date().toISOString(),
      });
      scheduleSaveState();
    }
  }

  if (!hasValidDriverCompany(driver.companyName)) {
    return {
      ok: false,
      code: 428,
      requiresCompanyReference: true,
      error:
        'Action blocked: Please add/update your Company Reference first. Payments and receipts are tied to your company and name.',
    };
  }

  return {
    ok: true,
    driver,
    companyName: String(driver.companyName).trim(),
  };
}

function isPostLaunchPromoActive(stateObj) {
  if (!stateObj.isLaunched || !stateObj.launchedAt) return false;
  const threeMonthsMs = 90 * 24 * 60 * 60 * 1000;
  return Date.now() - Number(stateObj.launchedAt) <= threeMonthsMs;
}

function getRoleOffer(role, stateObj) {
  const postLaunchPromo = isPostLaunchPromoActive(stateObj);
  const promoEnded = stateObj.isLaunched && !postLaunchPromo;

  if (promoEnded) {
    return '3-month post-launch promotional window ended — Normal System is now active with no offers.';
  }

  const timingNote = stateObj.isLaunched
    ? 'Active for 3 months after launch (LIVE); new pre-launch subscriptions are now closed.'
    : 'Pre-launch subscription & registrations required before launch; runs for 3 months after launch (LIVE).';

  if (role === 'SHIPPER') {
    return `Shipper Offer ($${CONFIG.roleFees.SHIPPER} one-time pre-launch sub): Commission reduced from ${CONFIG.commissions.SHIPPER.base}% to ${CONFIG.commissions.SHIPPER.promo}%, plus 0% commission on 3 loads when you add/refer another Shipper or Broker. ${timingNote} ${NON_REFUNDABLE_POLICY}`;
  }
  if (role === 'BROKER') {
    return `Broker Offer ($${CONFIG.roleFees.BROKER} one-time pre-launch sub): Commission reduced from ${CONFIG.commissions.BROKER.base}% to ${CONFIG.commissions.BROKER.promo}%, plus 0% commission on 3 loads when you add/refer another Shipper or Broker. ${timingNote} ${NON_REFUNDABLE_POLICY}`;
  }
  if (role === 'TRUCK_OWNER') {
    return `Truck Owner Offer ($${CONFIG.roleFees.TRUCK_OWNER} one-time pre-launch sub): Subscription gives your trucks $0 load fee for 3 months. ${timingNote} ${NON_REFUNDABLE_POLICY}`;
  }
  return `Driver Offer ($10,000 Leaderboard): Registrations must be completed BEFORE launch. Top 3 winners: 1st = $5,000, 2nd = $3,000, 3rd = $2,000. ${timingNote}`;
}

function extractStateCode(locationStr, fallbackState) {
  if (fallbackState && /^[A-Za-z]{2}$/.test(String(fallbackState).trim())) {
    return String(fallbackState).trim().toUpperCase();
  }
  const match = String(locationStr || '').match(/\b([A-Za-z]{2})\b(?:\s+\d{5})?$/);
  return match ? match[1].toUpperCase() : 'TX';
}

function calculateFuelSurcharge(currentDieselPrice) {
  if (currentDieselPrice > CONFIG.baseDieselPrice) {
    return Number(((currentDieselPrice - CONFIG.baseDieselPrice) / CONFIG.truckMpg).toFixed(2));
  }
  return 0.0;
}

function getZoneMultiplier(originState, destState) {
  const orig = String(originState || '').toUpperCase().trim();
  const dest = String(destState || '').toUpperCase().trim();
  if (['FL', 'AZ'].includes(dest) && !['FL', 'AZ'].includes(orig)) {
    return 1.15;
  }
  return ZONE_MULTIPLIERS[orig] ?? 1.0;
}

function formatUsDate(dateStr) {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[2]}/${isoMatch[3]}/${isoMatch[1]}`;
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return str;
  return d.toLocaleDateString('en-US', {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function addNotification(title, detail, playSound = false) {
  const nextId = state.notifications.length ? state.notifications[0].id + 1 : 1;
  state.notifications.unshift({
    id: nextId,
    title,
    detail,
    time: new Date().toLocaleTimeString(),
    playSound,
  });
  state.notifications = state.notifications.slice(0, 50);
  scheduleSaveState();
}

function normalizeAddress(addr) {
  return String(addr || '').replace(/\s+/g, ' ').trim();
}

function haversineMiles(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const straightMiles = 2 * R * Math.asin(Math.sqrt(h));
  return Math.max(15, Math.round(straightMiles * 1.18));
}

function findCityCoord(addr) {
  const lower = normalizeAddress(addr).toLowerCase();
  if (CITY_COORDS[lower]) return CITY_COORDS[lower];
  for (const [key, val] of Object.entries(CITY_COORDS)) {
    if (lower.includes(key)) return val;
  }
  return null;
}

async function resolvePointToPointDistance(origin, destination) {
  const origClean = normalizeAddress(origin);
  const destClean = normalizeAddress(destination);
  const cacheKey = `${origClean.toLowerCase()}=>${destClean.toLowerCase()}`;

  if (state.routeCache[cacheKey]) {
    return state.routeCache[cacheKey];
  }

  if (CONFIG.googleMapsApiKey && typeof fetch === 'function') {
    try {
      const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': CONFIG.googleMapsApiKey,
          'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
        },
        body: JSON.stringify({
          origin: { address: origClean },
          destination: { address: destClean },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
        }),
      });

      if (response.ok) {
        const data = await response.json();
        const meters = data?.routes?.[0]?.distanceMeters;
        if (typeof meters === 'number' && meters > 0) {
          const miles = Math.max(1, Math.round(meters / 1609.344));
          const kilometers = Math.round(meters / 1000);
          const result = { miles, kilometers, distanceSource: 'GOOGLE_MAPS_POINT_TO_POINT' };
          state.routeCache[cacheKey] = result;
          scheduleSaveState();
          return result;
        }
      }
    } catch (err) {
      console.error('Google Maps route lookup error (using fallback):', err.message);
    }
  }

  const c1 = findCityCoord(origClean);
  const c2 = findCityCoord(destClean);
  let miles;
  let source;
  if (c1 && c2) {
    miles = origClean.toLowerCase() === destClean.toLowerCase() ? 15 : haversineMiles(c1, c2);
    source = 'CITY_COORDS_FALLBACK';
  } else {
    const hash = crypto.createHash('sha256').update(cacheKey).digest('hex');
    const num = parseInt(hash.slice(0, 6), 16);
    miles = 160 + (num % 1100);
    source = 'ESTIMATED_FALLBACK';
  }

  const kilometers = Math.round(miles * 1.60934);
  const result = { miles, kilometers, distanceSource: source };
  state.routeCache[cacheKey] = result;
  scheduleSaveState();
  return result;
}

function findMatchingDriversForLoad(loadRecord, maxResults = 5) {
  const originCoord = findCityCoord(loadRecord.origin);
  const origState = extractStateCode(loadRecord.origin);
  const destState = extractStateCode(loadRecord.destination);
  const candidates = [];

  for (const u of state.users) {
    if (u.role !== 'DRIVER') continue;
    if (!hasValidDriverCompany(u.companyName)) continue;

    const emailLower = String(u.email || '').trim().toLowerCase();
    const phoneTrim = String(u.phone || '').trim();
    const isBusy =
      Boolean(u.restMode) ||
      (emailLower && indexes.busyDriversByKey.has(`email:${emailLower}`)) ||
      (phoneTrim && indexes.busyDriversByKey.has(`phone:${phoneTrim}`));
    if (isBusy) continue;

    let score = 45;
    const reasons = [`Company: ${u.companyName}`, 'Available', 'Not in Rest Mode'];
    const driverCity = u.currentCity || u.baseCity || '';
    const dCoord = findCityCoord(driverCity);
    const dState = extractStateCode(driverCity || u.preferredRoute || '');

    let distanceToPickupMiles = null;
    if (originCoord && dCoord) {
      distanceToPickupMiles = haversineMiles(dCoord, originCoord);
      if (distanceToPickupMiles <= 100) {
        score += 35;
        reasons.push(`Nearby (${distanceToPickupMiles} mi)`);
      } else if (distanceToPickupMiles <= 300) {
        score += 20;
        reasons.push(`Regional (${distanceToPickupMiles} mi)`);
      }
    } else if (dState && dState === origState) {
      score += 25;
      reasons.push(`Same State (${origState})`);
    }

    const prefRouteLower = String(u.preferredRoute || '').toLowerCase();
    if (
      prefRouteLower &&
      (prefRouteLower.includes(origState.toLowerCase()) ||
        prefRouteLower.includes(destState.toLowerCase()))
    ) {
      score += 20;
      reasons.push('Matches Route');
    }

    candidates.push({
      driverName: u.name,
      companyName: u.companyName,
      driverPhone: u.phone || 'N/A',
      driverEmail: u.email,
      currentCity: driverCity || 'Unset',
      distanceToPickupMiles,
      matchScore: score,
      reasons,
    });
  }

  candidates.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    const dA = a.distanceToPickupMiles ?? 99999;
    const dB = b.distanceToPickupMiles ?? 99999;
    return dA - dB;
  });

  return candidates.slice(0, maxResults);
}

function getEffectiveCommissionPercent(role, posterUser) {
  const cfg = CONFIG.commissions[role] || CONFIG.commissions.SHIPPER;
  const offersActive = !state.isLaunched || isPostLaunchPromoActive(state);

  if (offersActive && posterUser && posterUser.subscriptionActive && posterUser.zeroCommissionLoadsRemaining > 0) {
    return 0;
  }
  if (offersActive && posterUser && posterUser.subscriptionActive) {
    return cfg.promo;
  }
  return cfg.base;
}

async function computeLoadQuote({
  origin,
  destination,
  originState,
  destState,
  cargoItem,
  pickupDate,
  pickupTime,
  weightLbs,
  equipmentType,
  loadMode,
  role,
  posterUser,
}) {
  const { miles, kilometers, distanceSource } = await resolvePointToPointDistance(origin, destination);
  const lbs = Math.max(1, Number(weightLbs || 30000));
  const equip = equipmentType || '53 ft Dry Van';
  const origCode = extractStateCode(origin, originState);
  const destCode = extractStateCode(destination, destState);
  const liveDiesel = CONFIG.liveDieselPrice;

  let freightRateAmount;
  let perMileRate;
  let rateMessage;

  if (miles <= 150) {
    freightRateAmount = Number(CONFIG.shortHaulFlatRate.toFixed(2));
    perMileRate = Number((freightRateAmount / Math.max(1, miles)).toFixed(2));
    rateMessage = 'Short Haul Flat Rate Applied';
  } else {
    const baseRatePerMile = BASE_CPM[equip] ?? 1.70;
    const fuelSurchargePerMile = calculateFuelSurcharge(liveDiesel);
    const multiplier = getZoneMultiplier(origCode, destCode);
    perMileRate = Number(((baseRatePerMile + fuelSurchargePerMile) * multiplier).toFixed(2));
    freightRateAmount = Number((perMileRate * miles).toFixed(2));
    rateMessage = 'Dynamic Market Rate Applied';
  }

  const commissionPercent = getEffectiveCommissionPercent(role, posterUser);
  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));
  const carrierNetPayout = freightRateAmount;

  return {
    origin: normalizeAddress(origin),
    destination: normalizeAddress(destination),
    originState: origCode,
    destState: destCode,
    cargoItem: cargoItem || 'General Freight',
    pickupDate: pickupDate || '',
    pickupTime: pickupTime || '',
    weightLbs: lbs,
    equipmentType: equip,
    loadMode: loadMode || 'Standard',
    miles,
    kilometers,
    distanceSource,
    fuelPricePerGal: liveDiesel,
    perMileRate,
    freightRateAmount,
    commissionPercent,
    commissionAmount,
    totalRateAmount,
    carrierNetPayout,
    rateMessage,
  };
}

function getDriverLeaderboard() {
  const drivers = state.users
    .filter((u) => u.role === 'DRIVER')
    .map((d) => ({
      name: d.name,
      companyName: d.companyName || 'Unassigned',
      email: d.email,
      registrationsCount: Number(d.registrationsCount || 0),
    }))
    .sort((a, b) => b.registrationsCount - a.registrationsCount);

  const prizes = [5000, 3000, 2000];
  return drivers.map((d, idx) => ({
    rank: idx + 1,
    name: d.name,
    companyName: d.companyName,
    email: d.email,
    registrationsCount: d.registrationsCount,
    prizeAmount: idx < 3 ? prizes[idx] : 0,
  }));
}

function filterScopedData({ role, email, phone, page = 1, limit = 50 }) {
  const cleanRole = String(role || '').toUpperCase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(phone || '').trim();
  const cleanDigits = normalizePhone(phone);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const safePage = Math.max(1, Number(page) || 1);
  const startIdx = (safePage - 1) * safeLimit;

  let scopedLoads = state.loads;
  if (cleanEmail || cleanPhone) {
    if (cleanRole === 'SHIPPER' || cleanRole === 'BROKER') {
      scopedLoads = state.loads.filter(
        (l) => String(l.postedByEmail || '').toLowerCase() === cleanEmail
      );
    } else if (cleanRole === 'DRIVER') {
      const regDriver = state.users.find(
        (u) =>
          u.role === 'DRIVER' &&
          ((cleanEmail && String(u.email || '').toLowerCase() === cleanEmail) ||
            (cleanDigits && normalizePhone(u.phone) === cleanDigits))
      );
      if (!regDriver) {
        scopedLoads = [];
      } else {
        scopedLoads = state.loads.filter(
          (l) =>
            String(l.acceptedByEmail || '').toLowerCase() === String(regDriver.email || '').toLowerCase() ||
            (regDriver.phone && normalizePhone(l.acceptedDriverPhone) === normalizePhone(regDriver.phone)) ||
            l.status === 'NEW'
        );
      }
    } else if (cleanRole === 'TRUCK_OWNER') {
      const ownerTrucks = indexes.trucksByOwnerEmail.get(cleanEmail) || [];
      const ownerUnits = new Set(ownerTrucks.map((t) => String(t.truckUnit || '').trim().toLowerCase()));
      scopedLoads = state.loads.filter(
        (l) =>
          String(l.acceptedByEmail || '').toLowerCase() === cleanEmail ||
          ownerUnits.has(String(l.acceptedTruckUnit || '').trim().toLowerCase()) ||
          l.status === 'NEW'
      );
    }
  }

  const scopedTrucks =
    cleanRole === 'TRUCK_OWNER' && cleanEmail
      ? (indexes.trucksByOwnerEmail.get(cleanEmail) || [])
      : state.trucks;

  return {
    loads: scopedLoads.slice(startIdx, startIdx + safeLimit),
    totalScopedLoads: scopedLoads.length,
    trucks: scopedTrucks.slice(startIdx, startIdx + safeLimit),
    totalScopedTrucks: scopedTrucks.length,
    page: safePage,
    limit: safeLimit,
  };
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 10 * 1024 * 1024) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function serveStaticFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  };
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception (kept alive):', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection (kept alive):', reason);
});

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    const receiptMatch = pathname.match(/^\/api\/receipt\/([^/]+)$/);
    if (req.method === 'GET' && receiptMatch) {
      const code = decodeURIComponent(receiptMatch[1]);
      const load = indexes.loadsByCode.get(code) || state.loads.find((l) => l.loadCode === code);
      if (!load) {
        return sendJson(res, 404, { error: 'Receipt / Load not found.' });
      }

      const lockedMiles = Number(load.miles || 0);
      const lockedFreightRate = Number(load.freightRateAmount || 0);
      const lockedCommissionPercent = Number(load.commissionPercent || 0);
      const lockedCommissionAmount = Number(load.commissionAmount || 0);
      const lockedTotalAmount = Number(load.totalRateAmount || 0);
      const lockedCarrierPayout = Number(load.carrierNetPayout ?? lockedFreightRate);
      const formattedPickupDate = formatUsDate(load.pickupDate);
      const resolvedDriverCompany =
        load.acceptedDriverCompany || load.acceptedByCompany || 'Pending Company Reference';

      return sendJson(res, 200, {
        receipt: {
          loadCode: load.loadCode,
          companyName: load.companyName,
          postedByEmail: load.postedByEmail,
          postedByRole: load.postedByRole,
          cargoItem: load.cargoItem || load.cargoType || 'General Freight',
          origin: load.origin,
          destination: load.destination,
          pickupDisplay: `${load.origin} (${lockedMiles} mi)`,
          deliveryDisplay: `${load.destination} (${lockedMiles} mi)`,
          pickupDate: formattedPickupDate,
          pickupDateIso: load.pickupDate,
          pickupDateFormatted: formattedPickupDate,
          pickupTime: load.pickupTime,
          weightLbs: load.weightLbs,
          equipmentType: load.equipmentType,
          loadMode: load.loadMode,
          miles: lockedMiles,
          milesDriven: lockedMiles,
          kilometers: load.kilometers,
          distanceSource: load.distanceSource || 'LOCKED',
          perMileRate: load.perMileRate,
          freightRateAmount: lockedFreightRate,
          loadTransportationRate: lockedFreightRate,
          commissionPercent: lockedCommissionPercent,
          commissionAmount: lockedCommissionAmount,
          totalRateAmount: lockedTotalAmount,
          totalAmount: lockedTotalAmount,
          carrierNetPayout: lockedCarrierPayout,
          status: load.status,
          acceptedByCompany: resolvedDriverCompany,
          acceptedDriverCompany: resolvedDriverCompany,
          acceptedTruckUnit: load.acceptedTruckUnit || '',
          acceptedDriverName: load.acceptedDriverName || '',
          acceptedDriverPhone: load.acceptedDriverPhone || '',
          trackingCity: load.trackingCity || load.origin,
          paymentReference: {
            loadCode: load.loadCode,
            route: `${load.origin} -> ${load.destination}`,
            companyName: resolvedDriverCompany,
            driverName: load.acceptedDriverName || 'Pending Driver',
            driverPhone: load.acceptedDriverPhone || 'Pending Phone',
            truckUnit: load.acceptedTruckUnit || 'Pending Truck',
            payoutAmount: lockedCarrierPayout,
            statementNote: `Payment for Load ${load.loadCode} (${load.origin} -> ${load.destination}) under Company "${resolvedDriverCompany}" and Driver "${load.acceptedDriverName || '—'}".`,
          },
        },
      });
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      const scoped = filterScopedData({
        role: urlObj.searchParams.get('role'),
        email: urlObj.searchParams.get('email'),
        phone: urlObj.searchParams.get('phone'),
        page: urlObj.searchParams.get('page'),
        limit: urlObj.searchParams.get('limit'),
      });

      return sendJson(res, 200, {
        isLaunched: state.isLaunched,
        launchedAt: state.launchedAt,
        promoActive: isPostLaunchPromoActive(state),
        googleMapsConfigured: Boolean(CONFIG.googleMapsApiKey),
        brand: {
          name: BRAND_NAME,
          tagline: BRAND_TAGLINE,
          subtitle: BRAND_SUBTITLE,
          footerSlogan: 'Move More. Earn More.',
        },
        market: {
          baseDieselPrice: CONFIG.baseDieselPrice,
          liveDieselPrice: CONFIG.liveDieselPrice,
          truckMpg: CONFIG.truckMpg,
          zoneMultipliers: ZONE_MULTIPLIERS,
          driverLeaderboard: { first: 5000, second: 3000, third: 2000, totalPool: 10000 },
          truckOwnerFreeMonths: 3,
          promoMonthsAfterLaunch: 3,
          oneTimePreLaunchOnly: true,
          nonRefundablePolicy: NON_REFUNDABLE_POLICY,
        },
        truckSizes: TRUCK_SIZES,
        quotas: CONFIG.roleFees,
        driverLeaderboard: getDriverLeaderboard(),
        loads: scoped.loads,
        trucks: scoped.trucks,
        pagination: {
          page: scoped.page,
          limit: scoped.limit,
          totalScopedLoads: scoped.totalScopedLoads,
          totalScopedTrucks: scoped.totalScopedTrucks,
          totalSystemLoads: state.loads.length,
          totalSystemTrucks: state.trucks.length,
        },
        notifications: state.notifications.slice(0, 25),
      });
    }

    /**
     * Public/Portal Help & Complaint submission endpoint
     */
    if (req.method === 'POST' && pathname === '/api/support/tickets') {
      const body = await parseJsonBody(req);
      const subject = String(body.subject || '').trim();
      const description = String(body.description || '').trim();
      if (!subject || !description) {
        return sendJson(res, 400, { error: 'Subject and issue/complaint description are required.' });
      }

      const ticketCode = `SUP-${Math.floor(1000 + Math.random() * 9000)}`;
      const ticket = {
        ticketCode,
        category: String(body.category || 'HELP').toUpperCase(),
        priority: String(body.priority || 'NORMAL').toUpperCase(),
        status: 'OPEN',
        reporterName: String(body.reporterName || 'Portal User').trim(),
        reporterEmail: String(body.reporterEmail || '').trim().toLowerCase(),
        reporterRole: String(body.reporterRole || 'SHIPPER').toUpperCase(),
        relatedLoadCode: String(body.relatedLoadCode || '').trim().toUpperCase(),
        subject,
        description,
        resolutionNote: '',
        resolvedBy: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      state.supportTickets.unshift(ticket);
      rebuildIndexes();
      scheduleSaveState();
      addNotification(
        `New ${ticket.category} Ticket (${ticket.ticketCode})`,
        `${ticket.subject} • From: ${ticket.reporterEmail || ticket.reporterName}`,
        true
      );

      return sendJson(res, 200, {
        message: `Support ticket ${ticket.ticketCode} submitted. Our support team will review and fix it.`,
        ticket,
      });
    }

    if (req.method === 'GET' && pathname === '/api/support/tickets') {
      const auth = verifyStaffOrAdmin({}, req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error });
      }
      return sendJson(res, 200, {
        staffRole: auth.staffRole,
        tickets: state.supportTickets,
        users: state.users,
        loads: state.loads,
      });
    }

    const ticketResolveMatch = pathname.match(/^\/api\/support\/tickets\/([^/]+)\/resolve$/);
    if (req.method === 'PATCH' && ticketResolveMatch) {
      const body = await parseJsonBody(req);
      const auth = verifyStaffOrAdmin(body, req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error });
      }

      const code = decodeURIComponent(ticketResolveMatch[1]).trim().toUpperCase();
      const ticket = indexes.ticketsByCode.get(code) || state.supportTickets.find((t) => t.ticketCode === code);
      if (!ticket) {
        return sendJson(res, 404, { error: 'Support ticket not found.' });
      }

      ticket.status = String(body.status || 'RESOLVED').toUpperCase();
      ticket.resolutionNote = String(body.resolutionNote || 'Issue verified and fixed by support team.').trim();
      ticket.resolvedBy = auth.actorLabel;
      ticket.updatedAt = new Date().toISOString();

      // Optional direct system fix applied alongside ticket resolution
      if (body.fixDriverEmail && body.fixDriverCompany) {
        const drv = indexes.usersByEmail.get(String(body.fixDriverEmail).trim().toLowerCase());
        if (drv && drv.role === 'DRIVER') {
          drv.companyName = String(body.fixDriverCompany).trim();
        }
      }
      if (body.fixLoadCode) {
        const ld = indexes.loadsByCode.get(String(body.fixLoadCode).trim().toUpperCase());
        if (ld) {
          if (body.fixLoadStatus) ld.status = String(body.fixLoadStatus).trim().toUpperCase();
          if (body.fixTrackingCity) ld.trackingCity = String(body.fixTrackingCity).trim();
          if (body.fixDriverCompany) {
            ld.acceptedDriverCompany = String(body.fixDriverCompany).trim();
            ld.acceptedByCompany = String(body.fixDriverCompany).trim();
          }
        }
      }

      rebuildIndexes();
      scheduleSaveState();
      addNotification(
        `Ticket ${ticket.ticketCode} ${ticket.status}`,
        `${ticket.resolutionNote} (By ${auth.actorLabel})`
      );

      return sendJson(res, 200, {
        message: `Ticket ${ticket.ticketCode} updated to ${ticket.status}.`,
        ticket,
      });
    }

    /**
     * Worker / Admin direct system issue fixer endpoint (Driver company fix, Load status/tracking fix, etc.)
     */
    if (req.method === 'POST' && pathname === '/api/staff/fix-issue') {
      const body = await parseJsonBody(req);
      const auth = verifyStaffOrAdmin(body, req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error });
      }

      const fixType = String(body.fixType || '').toUpperCase();
      if (fixType === 'DRIVER_COMPANY') {
        const email = String(body.driverEmail || '').trim().toLowerCase();
        const companyName = String(body.companyName || '').trim();
        const driver = indexes.usersByEmail.get(email);
        if (!driver || driver.role !== 'DRIVER') {
          return sendJson(res, 404, { error: 'Registered Driver account not found.' });
        }
        if (!companyName) {
          return sendJson(res, 400, { error: 'Company name is required to fix driver company reference.' });
        }
        const prev = driver.companyName || 'UNASSIGNED';
        driver.companyName = companyName;
        driver.companyHistory = Array.isArray(driver.companyHistory) ? driver.companyHistory : [];
        driver.companyHistory.push({
          fromCompany: prev,
          toCompany: companyName,
          fixedBy: auth.actorLabel,
          changedAt: new Date().toISOString(),
        });
        rebuildIndexes();
        scheduleSaveState();
        addNotification(
          `Worker Fix Applied: Driver Company`,
          `${driver.name} (${driver.email}): "${prev}" → "${companyName}" by ${auth.actorLabel}`
        );
        return sendJson(res, 200, {
          message: `Fixed driver company for ${driver.email}: "${prev}" → "${companyName}".`,
          driver,
        });
      }

      if (fixType === 'LOAD_ISSUE') {
        const loadCode = String(body.loadCode || '').trim().toUpperCase();
        const load = indexes.loadsByCode.get(loadCode) || state.loads.find((l) => l.loadCode === loadCode);
        if (!load) {
          return sendJson(res, 404, { error: 'Load not found.' });
        }
        if (body.status) load.status = String(body.status).trim().toUpperCase();
        if (body.trackingCity) {
          load.trackingCity = String(body.trackingCity).trim();
          load.driverRestMode = false;
        }
        if (body.companyName) {
          load.acceptedDriverCompany = String(body.companyName).trim();
          load.acceptedByCompany = String(body.companyName).trim();
          if (load.paymentAudit) load.paymentAudit.companyName = load.acceptedDriverCompany;
        }
        rebuildIndexes();
        scheduleSaveState();
        addNotification(
          `Worker Fix Applied: Load ${load.loadCode}`,
          `Status: ${load.status} • City: ${load.trackingCity} • Fixed by ${auth.actorLabel}`
        );
        return sendJson(res, 200, {
          message: `Fixed load ${load.loadCode} (Status: ${load.status}, City: ${load.trackingCity}).`,
          load,
        });
      }

      return sendJson(res, 400, { error: 'Invalid fixType. Use DRIVER_COMPANY or LOAD_ISSUE.' });
    }

    if (req.method === 'POST' && pathname === '/api/auto-rate') {
      const body = await parseJsonBody(req);
      const role = CONFIG.roleFees[body.role] !== undefined ? body.role : 'SHIPPER';
      const emailKey = String(body.postedByEmail || '').trim().toLowerCase();
      const posterUser = emailKey ? indexes.usersByEmail.get(emailKey) : null;
      const quote = await computeLoadQuote({ ...body, role, posterUser });
      const suggestedDrivers = findMatchingDriversForLoad(quote, 3);
      return sendJson(res, 200, { quote, suggestedDrivers });
    }

    if (req.method === 'POST' && pathname === '/api/auth/account') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email) return sendJson(res, 400, { error: 'Email is required.' });

      if (body.mode === 'LOGIN') {
        const existing = indexes.usersByEmail.get(email);
        if (!existing) return sendJson(res, 404, { error: 'Account not found. Please sign up first.' });
        existing.verificationStatus = 'AUTO_VERIFIED';
        existing.offerSummary = getRoleOffer(existing.role, state);
        if (body.companyName) existing.companyName = String(body.companyName).trim();
        if (body.currentCity) existing.currentCity = String(body.currentCity).trim();
        if (body.preferredRoute) existing.preferredRoute = String(body.preferredRoute).trim();
        if (typeof body.restMode === 'boolean') existing.restMode = body.restMode;
        scheduleSaveState();
        return sendJson(res, 200, {
          message: `Signed in as ${existing.name} (${existing.role}) • Documents Auto-Verified. ${NON_REFUNDABLE_POLICY}`,
          user: existing,
        });
      }

      const role = CONFIG.roleFees[body.role] !== undefined ? body.role : 'SHIPPER';
      const fee = CONFIG.roleFees[role];
      const refCodeInput = String(body.refCode || '').trim().toUpperCase();
      let zeroCommissionLoadsRemaining = 0;

      if (!state.isLaunched && refCodeInput) {
        const referrer = indexes.usersByRef.get(refCodeInput);
        if (referrer) {
          if (referrer.role === 'DRIVER') {
            referrer.registrationsCount = Number(referrer.registrationsCount || 0) + 1;
            addNotification(
              'Driver Pre-Launch Registration Counted',
              `${referrer.name} (${referrer.email}) registered ${email} before launch (Total: ${referrer.registrationsCount}).`
            );
          } else if (
            (referrer.role === 'SHIPPER' || referrer.role === 'BROKER') &&
            (role === 'SHIPPER' || role === 'BROKER')
          ) {
            zeroCommissionLoadsRemaining = 3;
            referrer.zeroCommissionLoadsRemaining = (referrer.zeroCommissionLoadsRemaining || 0) + 3;
            addNotification(
              'Shipper/Broker Referral Applied',
              `${email} joined via ${referrer.email} — 0% commission unlocked for 3 loads.`
            );
          }
        }
      }

      const defaultCompany = role === 'DRIVER' ? 'UNASSIGNED' : 'Logistics Partner';
      const newUser = {
        name: String(body.name || 'ZORVIKO Member').trim(),
        companyName: String(body.companyName || defaultCompany).trim(),
        phone: String(body.phone || '').trim(),
        currentCity: String(body.currentCity || '').trim(),
        preferredRoute: String(body.preferredRoute || '').trim(),
        equipmentType: String(body.equipmentType || '53 ft Dry Van').trim(),
        restMode: Boolean(body.restMode),
        email,
        role,
        verificationStatus: 'AUTO_VERIFIED',
        referralCode: `ZV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        subscriptionFee: state.isLaunched ? 0 : fee,
        subscriptionActive: false,
        freeMonthsRemaining: 0,
        freeMonthsExpiresAt: null,
        zeroCommissionLoadsRemaining,
        registrationsCount: 0,
        offerSummary: getRoleOffer(role, state),
        docs: String(body.docs || 'Auto-Verified Document').trim(),
      };

      const idx = state.users.findIndex((u) => u.email === email);
      if (idx >= 0) state.users[idx] = { ...state.users[idx], ...newUser };
      else state.users.push(newUser);
      rebuildIndexes();
      scheduleSaveState();

      return sendJson(res, 200, {
        message: `Account Auto-Verified for ${newUser.name} (${newUser.role}) — Pre-launch fee: $${newUser.subscriptionFee}. ${NON_REFUNDABLE_POLICY}`,
        user: newUser,
      });
    }

    if (req.method === 'PATCH' && pathname === '/api/driver/company') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const driver = indexes.usersByEmail.get(email);
      if (!driver || driver.role !== 'DRIVER') {
        return sendJson(res, 404, { error: 'Registered Driver account not found.' });
      }

      const previousCompany = driver.companyName || 'UNASSIGNED';
      const nextCompany =
        body.removedFromCompany === true
          ? 'UNASSIGNED'
          : String(body.companyName || '').trim();

      if (!nextCompany) {
        return sendJson(res, 400, { error: 'Company reference name is required.' });
      }

      driver.companyName = nextCompany;
      driver.companyHistory = Array.isArray(driver.companyHistory) ? driver.companyHistory : [];
      driver.companyHistory.push({
        fromCompany: previousCompany,
        toCompany: nextCompany,
        changedAt: new Date().toISOString(),
      });

      rebuildIndexes();
      scheduleSaveState();
      addNotification(
        'Driver Company Reference Updated',
        `${driver.name} (${driver.email}): "${previousCompany}" → "${nextCompany}"`
      );

      return sendJson(res, 200, {
        message: `Driver company updated: "${previousCompany}" → "${nextCompany}".`,
        user: driver,
      });
    }

    if (req.method === 'POST' && pathname === '/api/billing/attach-card') {
      const body = await parseJsonBody(req);
      if (state.isLaunched) {
        return sendJson(res, 400, {
          error: 'One-time pre-launch subscriptions are only available before launch. Normal system is active.',
        });
      }
      const email = String(body.email || '').trim().toLowerCase();
      const user = indexes.usersByEmail.get(email);
      if (!user) return sendJson(res, 404, { error: 'User account not found.' });

      const feeAmount = CONFIG.roleFees[user.role] ?? 0;
      user.cardLast4 = String(body.cardNumber || '').replace(/\D/g, '').slice(-4) || '4242';
      user.subscriptionFee = feeAmount;
      user.subscriptionActive = true;
      if (user.role === 'TRUCK_OWNER') {
        user.freeMonthsRemaining = 3;
        user.freeMonthsExpiresAt = Date.now() + 90 * 24 * 60 * 60 * 1000;
      }
      scheduleSaveState();

      return sendJson(res, 200, {
        message:
          user.role === 'TRUCK_OWNER'
            ? `One-time pre-launch subscription ($${feeAmount}) activated (card ending ${user.cardLast4}) — $0 load fee for 3 months. ${NON_REFUNDABLE_POLICY}`
            : `One-time pre-launch subscription ($${feeAmount}) activated (card ending ${user.cardLast4}). ${NON_REFUNDABLE_POLICY}`,
        user,
      });
    }

    if (req.method === 'POST' && pathname === '/api/loads') {
      const body = await parseJsonBody(req);
      if (!body.agreed) {
        return sendJson(res, 400, { error: 'Please agree to the Load Rate, Commission, and Total Amount.' });
      }
      const role = CONFIG.roleFees[body.postedByRole] !== undefined ? body.postedByRole : 'SHIPPER';
      const posterEmail = String(body.postedByEmail || '').trim().toLowerCase();
      const posterUser = posterEmail ? indexes.usersByEmail.get(posterEmail) : null;

      const quote = await computeLoadQuote({
        ...body,
        cargoItem: body.cargoItem || body.cargoType || 'General Freight',
        role,
        posterUser,
      });

      const offersActive = !state.isLaunched || isPostLaunchPromoActive(state);
      if (offersActive && posterUser && posterUser.subscriptionActive && posterUser.zeroCommissionLoadsRemaining > 0 && quote.commissionPercent === 0) {
        posterUser.zeroCommissionLoadsRemaining -= 1;
      }

      const loadCode = `ZV-${Math.floor(100000 + Math.random() * 900000)}`;
      const pDate = String(body.pickupDate || '').trim();
      const monthKey = pDate ? pDate.slice(0, 7) : new Date().toISOString().slice(0, 7);

      const loadRecord = {
        loadCode,
        companyName: String(body.companyName || (posterUser && posterUser.companyName) || 'Shipper Co.').trim(),
        postedByEmail: posterEmail,
        postedByRole: role,
        cargoItem: quote.cargoItem,
        cargoType: quote.cargoItem,
        origin: quote.origin,
        destination: quote.destination,
        pickupDate: pDate,
        pickupTime: String(body.pickupTime || '').trim(),
        monthKey,
        weightLbs: quote.weightLbs,
        equipmentType: quote.equipmentType,
        loadMode: quote.loadMode,
        miles: quote.miles,
        kilometers: quote.kilometers,
        distanceSource: quote.distanceSource,
        fuelPricePerGal: quote.fuelPricePerGal,
        perMileRate: quote.perMileRate,
        freightRateAmount: quote.freightRateAmount,
        commissionPercent: quote.commissionPercent,
        commissionAmount: quote.commissionAmount,
        totalRateAmount: quote.totalRateAmount,
        carrierNetPayout: quote.carrierNetPayout,
        rateMessage: quote.rateMessage,
        status: 'NEW',
        driverRestMode: false,
        trackingCity: quote.origin,
        matchedDrivers: [],
        createdAt: new Date().toISOString(),
      };

      const matchedDrivers = findMatchingDriversForLoad(loadRecord, 5);
      loadRecord.matchedDrivers = matchedDrivers;

      state.loads.unshift(loadRecord);
      rebuildIndexes();

      const topMatchSummary = matchedDrivers.length
        ? `Top Auto-Match: ${matchedDrivers[0].driverName} (${matchedDrivers[0].companyName}, ${matchedDrivers[0].currentCity}, Score ${matchedDrivers[0].matchScore})`
        : 'Auto-Match scanned available company-linked drivers';

      addNotification(
        `New Load Posted & Auto-Matched (${loadCode})`,
        `${loadRecord.cargoItem} • ${loadRecord.origin} → ${loadRecord.destination} (${loadRecord.miles} mi) • ${topMatchSummary}`,
        true
      );

      return sendJson(res, 200, {
        message: `Load ${loadCode} posted (${loadRecord.miles} mi • Total $${loadRecord.totalRateAmount.toFixed(2)}). ${topMatchSummary}.`,
        load: loadRecord,
        matchedDrivers,
      });
    }

    const acceptMatch = pathname.match(/^\/api\/loads\/([^/]+)\/accept$/);
    if (req.method === 'POST' && acceptMatch) {
      const code = decodeURIComponent(acceptMatch[1]);
      const body = await parseJsonBody(req);
      if (!body.agreed) {
        return sendJson(res, 400, { error: 'Please agree before accepting the load.' });
      }
      const load = indexes.loadsByCode.get(code) || state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      const gate = requireRegisteredDriverWithCompany({
        email: body.acceptedByEmail,
        phone: body.driverPhone,
        companyNameOverride: body.driverCompanyName,
      });

      if (!gate.ok) {
        return sendJson(res, gate.code || 403, {
          error: gate.error,
          requiresCompanyReference: Boolean(gate.requiresCompanyReference),
        });
      }

      const driverPhone = String(body.driverPhone || gate.driver.phone || '').trim();
      if (!driverPhone) {
        return sendJson(res, 400, { error: 'Driver phone number is required so it is sent when order is accepted.' });
      }

      const truckUnit = String(body.truckUnit || 'ZV-1023').trim();
      load.status = 'ACTIVE';
      load.acceptedByCompany = gate.companyName;
      load.acceptedDriverCompany = gate.companyName;
      load.acceptedByEmail = gate.driver.email;
      load.acceptedTruckUnit = truckUnit;
      load.acceptedDriverName = gate.driver.name;
      load.acceptedDriverPhone = driverPhone;
      load.carrierNetPayout = load.freightRateAmount;
      load.paymentAudit = {
        loadCode: load.loadCode,
        route: `${load.origin} -> ${load.destination}`,
        companyName: gate.companyName,
        driverName: gate.driver.name,
        driverEmail: gate.driver.email,
        driverPhone,
        truckUnit,
        payoutAmount: Number(load.carrierNetPayout || 0),
        recordedAt: new Date().toISOString(),
      };

      const matchedTruck = indexes.trucksByUnit.get(truckUnit.toLowerCase());
      if (matchedTruck) {
        matchedTruck.dutyStatus = 'ON_LOAD';
        matchedTruck.activeLoadCode = load.loadCode;
      }

      rebuildIndexes();
      addNotification(
        `Order Accepted • Company & Driver Locked (${load.loadCode})`,
        `Company: ${gate.companyName} • Driver: ${gate.driver.name} (${driverPhone}) • Truck: ${truckUnit} • ${load.origin} → ${load.destination}`,
        true
      );

      return sendJson(res, 200, {
        message: `Order ${load.loadCode} accepted under Company "${gate.companyName}" & Driver "${gate.driver.name}" (${driverPhone}).`,
        driverPhoneSent: driverPhone,
        companyName: gate.companyName,
        load,
      });
    }

    const locMatch = pathname.match(/^\/api\/loads\/([^/]+)\/location$/);
    if (req.method === 'PATCH' && locMatch) {
      const code = decodeURIComponent(locMatch[1]);
      const body = await parseJsonBody(req);
      const load = indexes.loadsByCode.get(code) || state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      if (typeof body.driverRestMode === 'boolean') load.driverRestMode = body.driverRestMode;
      if (body.trackingCity) load.trackingCity = String(body.trackingCity).trim();
      scheduleSaveState();
      return sendJson(res, 200, { message: 'Tracking updated.', load });
    }

    const compMatch = pathname.match(/^\/api\/loads\/([^/]+)\/complete$/);
    if (req.method === 'POST' && compMatch) {
      const code = decodeURIComponent(compMatch[1]);
      const load = indexes.loadsByCode.get(code) || state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      load.status = 'DELIVERED';
      if (load.acceptedTruckUnit) {
        const t = indexes.trucksByUnit.get(String(load.acceptedTruckUnit).trim().toLowerCase());
        if (t) {
          t.dutyStatus = 'AVAILABLE';
          t.activeLoadCode = null;
          if (load.destination) t.currentCity = load.destination;
        }
      }
      rebuildIndexes();
      addNotification(
        `Load Delivered (${load.loadCode})`,
        `${load.cargoItem} delivered to ${load.destination} • Payment Ref: ${load.acceptedDriverCompany || load.acceptedByCompany || '—'} / ${load.acceptedDriverName || '—'}.`
      );
      return sendJson(res, 200, { message: `Load ${load.loadCode} marked as DELIVERED.`, load });
    }

    if (req.method === 'POST' && pathname === '/api/trucks') {
      const body = await parseJsonBody(req);
      const ownerEmail = String(body.ownerEmail || '').trim().toLowerCase();
      const ownerUser = ownerEmail ? indexes.usersByEmail.get(ownerEmail) : null;
      const feeFreeEligible = Boolean(
        ownerUser &&
          ownerUser.role === 'TRUCK_OWNER' &&
          ownerUser.subscriptionActive &&
          (!ownerUser.freeMonthsExpiresAt || Date.now() <= Number(ownerUser.freeMonthsExpiresAt))
      );

      const items = Array.isArray(body.trucks) && body.trucks.length ? body.trucks : [body];
      const addedTrucks = [];

      for (const item of items) {
        const truckUnit = String(item.truckUnit || '').trim();
        const rosterDriverName = String(item.driverName || item.rosterDriverName || '').trim();
        const rosterDriverPhone = String(item.driverPhone || item.rosterDriverPhone || '').trim();
        if (!truckUnit || !rosterDriverName) continue;

        const rosterEntry = {
          ownerCompany: String(item.ownerCompany || body.ownerCompany || (ownerUser && ownerUser.companyName) || 'Fleet Owner').trim(),
          ownerEmail,
          truckUnit,
          equipmentType: String(item.equipmentType || body.equipmentType || '53 ft Dry Van').trim(),
          rosterDriverName,
          rosterDriverPhone,
          driverName: rosterDriverName,
          driverPhone: rosterDriverPhone,
          currentCity: String(item.currentCity || '').trim(),
          preferredRoute: String(item.preferredRoute || '').trim(),
          restMode: Boolean(item.restMode),
          dutyStatus: String(item.dutyStatus || (item.restMode ? 'RESTING' : 'AVAILABLE')).toUpperCase(),
          activeLoadCode: null,
          feeFree3Months: feeFreeEligible,
          rosterOnlyReference: true,
          updatedAt: new Date().toISOString(),
        };

        const existingIdx = state.trucks.findIndex(
          (t) => String(t.truckUnit || '').trim().toLowerCase() === truckUnit.toLowerCase()
        );
        if (existingIdx >= 0) state.trucks[existingIdx] = { ...state.trucks[existingIdx], ...rosterEntry };
        else state.trucks.push(rosterEntry);
        addedTrucks.push(rosterEntry);
      }

      if (!addedTrucks.length) {
        return sendJson(res, 400, { error: 'Truck Unit and Driver Name are required.' });
      }

      rebuildIndexes();
      scheduleSaveState();

      return sendJson(res, 200, {
        message:
          addedTrucks.length > 1
            ? `${addedTrucks.length} fleet roster entries saved for your own portal view.`
            : `Fleet roster entry ${addedTrucks[0].truckUnit} (${addedTrucks[0].rosterDriverName}) saved for your own portal view.`,
        trucks: addedTrucks,
      });
    }

    const fleetStatusMatch = pathname.match(/^\/api\/trucks\/([^/]+)\/status$/);
    if (req.method === 'PATCH' && fleetStatusMatch) {
      const unitParam = decodeURIComponent(fleetStatusMatch[1]).trim().toLowerCase();
      const body = await parseJsonBody(req);
      const truck = indexes.trucksByUnit.get(unitParam) || state.trucks.find(
        (t) => String(t.truckUnit || '').trim().toLowerCase() === unitParam
      );
      if (!truck) return sendJson(res, 404, { error: 'Truck not found.' });

      if (typeof body.restMode === 'boolean') {
        truck.restMode = body.restMode;
        if (truck.dutyStatus !== 'ON_LOAD') {
          truck.dutyStatus = body.restMode ? 'RESTING' : 'AVAILABLE';
        }
      }
      if (body.dutyStatus) truck.dutyStatus = String(body.dutyStatus).toUpperCase();
      if (body.currentCity !== undefined) truck.currentCity = String(body.currentCity).trim();
      if (body.preferredRoute !== undefined) truck.preferredRoute = String(body.preferredRoute).trim();
      if (body.driverName) {
        truck.driverName = String(body.driverName).trim();
        truck.rosterDriverName = truck.driverName;
      }
      if (body.driverPhone) {
        truck.driverPhone = String(body.driverPhone).trim();
        truck.rosterDriverPhone = truck.driverPhone;
      }
      truck.updatedAt = new Date().toISOString();

      rebuildIndexes();
      scheduleSaveState();
      return sendJson(res, 200, { message: `Fleet status updated for ${truck.truckUnit}.`, truck });
    }

    /**
     * Supports both Admin login AND Staff/Support Worker login
     */
    if (req.method === 'POST' && pathname === '/api/admin/login') {
      const body = await parseJsonBody(req);
      const auth = verifyStaffOrAdmin(body, req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error });
      }
      return sendJson(res, 200, {
        ok: true,
        staffRole: auth.staffRole,
        actorLabel: auth.actorLabel,
        message: `${auth.actorLabel} unlocked.`,
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/launch') {
      const body = await parseJsonBody(req);
      const auth = verifyStaffOrAdmin(body, req);
      if (!auth.ok || auth.staffRole !== 'ADMIN') {
        return sendJson(res, 401, { error: 'Admin access required for launch status changes.' });
      }
      state.isLaunched = Boolean(body.isLaunched);
      state.launchedAt = state.isLaunched ? Date.now() : null;
      state.users.forEach((u) => {
        u.offerSummary = getRoleOffer(u.role, state);
      });
      addNotification(
        'Launch Status Changed',
        state.isLaunched
          ? 'Platform is now LIVE — new subscriptions & pre-launch driver registrations closed; 3-month offer window active.'
          : `Platform returned to Pre-Launch / HOLD. ${NON_REFUNDABLE_POLICY}`
      );
      return sendJson(res, 200, {
        message: state.isLaunched
          ? 'Platform status set to LIVE (New subscriptions closed; 3-month offer window active).'
          : 'Platform status set to Pre-Launch / HOLD.',
        isLaunched: state.isLaunched,
      });
    }

    if (req.method === 'GET' && pathname === '/zorviko-media.css') {
      const primary = path.join(PUBLIC_DIR, 'zorviko-media.css');
      const fallback = path.join(PUBLIC_DIR, 'truckgo-media.css');
      return serveStaticFile(res, fs.existsSync(primary) ? primary : fallback);
    }

    const routeMap = {
      '/': 'index.html',
      '/index.html': 'index.html',
      '/app.html': 'app.html',
      '/receipt.html': 'receipt.html',
      '/admin.html': 'admin.html',
    };

    if (req.method === 'GET' && routeMap[pathname]) {
      return serveStaticFile(res, path.join(PUBLIC_DIR, routeMap[pathname]));
    }

    if (req.method === 'GET') {
      const decodedPathname = decodeURIComponent(pathname);
      const safeRelPath = path.normalize(decodedPathname).replace(/^(\.\.[/\\])+/, '');
      const candidatePath = path.join(PUBLIC_DIR, safeRelPath);
      if (
        candidatePath.startsWith(PUBLIC_DIR) &&
        fs.existsSync(candidatePath) &&
        fs.statSync(candidatePath).isFile()
      ) {
        return serveStaticFile(res, candidatePath);
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (err) {
    console.error('Request error:', err);
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, () => {
  console.log(`${BRAND_NAME} server running on http://localhost:${PORT}`);
});
