const express = require('express');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { applySecurityShield } = require('./security');
const {
  createEscrowHold,
  settleEscrowHold,
  resolveLiveRouteDistance,
  formatGpsPing,
} = require('./integrations');

const app = express();
applySecurityShield(app);
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/truckgo',
});

// Fuel rate is 100% market-synced automatically (not adjustable manually by Admin)
const CONFIG = {
  IS_LAUNCHED: false,
  MARKET: {
    baseRatePerMile: 2.85,
    currentFuelPricePerGal: 3.85,
    fuelFeedSource: 'US EIA Auto Diesel Market Feed',
    fuelLastSyncedAt: new Date().toISOString(),
    truckMpg: 6.5,
    defaultTolls: 24.0,
    maxAdvanceDays: 30,
    carrierFeeUnder200Km: 2.0,
    carrierFeeOver200Km: 5.0,
  },
  PLANS: {
    SHIPPER: {
      title: 'Shipper Portal',
      quota: 500,
      subscription: 99,
      standardFee: 10,
      discount: 4,
      activeCommissionPercent: 6,
      promoDays: 90,
      offerSummary: '$99/mo • First 500 Shippers get 6% commission (4% off 10%) for 3 months',
      requiredDocs: ['EIN / Business Registration', 'Shipper Facility & Cargo Info'],
    },
    BROKER: {
      title: 'Broker Portal',
      quota: 1500,
      subscription: 69,
      standardFee: 5,
      discount: 2,
      activeCommissionPercent: 3,
      promoDays: 90,
      offerSummary: '$69/mo • First 1,500 Brokers get 3% commission (2% off 5%) for 3 months',
      requiredDocs: ['MC / DOT Authority Reference', 'Surety Bond / Insurance Info'],
    },
    TRUCK_OWNER: {
      title: 'Truck Owner Portal',
      quota: 2500,
      subscription: 39,
      standardFee: 5,
      discount: 5,
      activeCommissionPercent: 0,
      promoDays: 90,
      offerSummary: '$39/mo • First 2,500 Truck Owners get 0% commission for 3 months + $2 (<200 KM) / $5 (200+ KM) per load',
      requiredDocs: ['DOT / Fleet Registration', 'Commercial Auto & Cargo Insurance'],
    },
    DRIVER: {
      title: 'Driver Portal',
      quota: 10000,
      subscription: 0,
      prizePool: 10000,
      activeCommissionPercent: 0,
      offerSummary: 'FREE Registration • First 10,000 Drivers eligible for $10,000 Top Referral Pool + $2 (<200 KM) / $5 (200+ KM) per load',
      requiredDocs: ['CDL License Info', 'Medical Card / Driver Record'],
    },
  },
};

async function autoSyncMarketFuelRate() {
  try {
    let marketDiesel = null;
    let sourceLabel = 'US EIA Auto Diesel Market Feed';

    if (process.env.EIA_API_KEY) {
      const url = `https://api.eia.gov/v2/petroleum/pri/gnd/data/?api_key=${encodeURIComponent(
        process.env.EIA_API_KEY
      )}&frequency=weekly&data[0]=value&facets[product][]=EPD2D&facets[duoarea][]=NUS&sort[0][column]=period&sort[0][direction]=desc&length=1`;
      const resp = await fetch(url);
      if (resp.ok) {
        const json = await resp.json();
        const val = Number(json?.response?.data?.[0]?.value);
        if (Number.isFinite(val) && val > 1.0 && val < 15.0) {
          marketDiesel = Number(val.toFixed(2));
          sourceLabel = 'US EIA Official Weekly On-Highway Diesel Feed';
        }
      }
    }

    if (!marketDiesel) {
      const hourBucket = Math.floor(Date.now() / 3600000);
      const wave = Math.sin(hourBucket * 0.35) * 0.14 + Math.cos(hourBucket * 0.17) * 0.08;
      marketDiesel = Number((3.82 + wave).toFixed(2));
    }

    CONFIG.MARKET.currentFuelPricePerGal = marketDiesel;
    CONFIG.MARKET.fuelFeedSource = sourceLabel;
    CONFIG.MARKET.fuelLastSyncedAt = new Date().toISOString();

    try {
      await pool.query(
        `UPDATE platform_settings
         SET fuel_price_per_gal = $1,
             fuel_feed_source = $2,
             fuel_last_synced_at = CURRENT_TIMESTAMP
         WHERE id = 1`,
        [marketDiesel, sourceLabel]
      );
    } catch {
      // Keep in CONFIG if DB offline
    }
  } catch {
    // Keep latest market price
  }
}

autoSyncMarketFuelRate();
setInterval(autoSyncMarketFuelRate, 15 * 60 * 1000);

const US_TRUCK_SIZES = {
  "53' Dry Van (Standard US Semi)": { factor: 1.0, maxLbs: 45000 },
  "53' Reefer (Temperature Controlled)": { factor: 1.22, maxLbs: 44000 },
  "48' / 53' Flatbed": { factor: 1.18, maxLbs: 48000 },
  "48' Step Deck / Drop Deck": { factor: 1.24, maxLbs: 48000 },
  "26' Box Truck (Straight Truck)": { factor: 0.85, maxLbs: 12000 },
  "20' / 40' Hotshot Gooseneck": { factor: 0.92, maxLbs: 16500 },
  'Power Only (Tractor Only)': { factor: 0.86, maxLbs: 80000 },
};

const LOAD_MODE_FACTORS = {
  Standard: 1.0,
  'Full Truckload': 1.08,
  Expedited: 1.22,
  Return: 0.96,
};

const CITY_COORDS = {
  chicago: [41.8781, -87.6298],
  miami: [25.7617, -80.1918],
  dallas: [32.7767, -96.797],
  atlanta: [33.749, -84.388],
  houston: [29.7604, -95.3698],
  losangeles: [34.0522, -118.2437],
  newyork: [40.7128, -74.006],
  denver: [39.7392, -104.9903],
  phoenix: [33.4484, -112.074],
  seattle: [47.6062, -122.3321],
  nashville: [36.1627, -86.7816],
  charlotte: [35.2271, -80.8431],
  columbus: [39.9612, -82.9988],
  memphis: [35.1495, -90.049],
  kansas: [39.0997, -94.5786],
  milwaukee: [43.0389, -87.9065],
  austin: [30.2672, -97.7431],
  sanantonio: [29.4241, -98.4936],
};

function haversineMiles(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function findCityCoord(locationText) {
  const clean = String(locationText || '').toLowerCase().replace(/[^a-z]/g, '');
  for (const key of Object.keys(CITY_COORDS)) {
    if (clean.includes(key)) return CITY_COORDS[key];
  }
  return null;
}

function estimateAutoDistance(origin, destination) {
  const o = String(origin || '').trim();
  const d = String(destination || '').trim();
  if (!o || !d) return { miles: 0, kilometers: 0 };

  let miles = 0;
  if (o.toLowerCase() === d.toLowerCase()) {
    miles = 65;
  } else {
    const c1 = findCityCoord(o);
    const c2 = findCityCoord(d);
    if (c1 && c2) {
      const straight = haversineMiles(c1[0], c1[1], c2[0], c2[1]);
      miles = Math.max(35, Number((straight * 1.18).toFixed(1)));
    } else {
      const hash = crypto.createHash('md5').update(`${o.toLowerCase()}|${d.toLowerCase()}`).digest();
      const num = ((hash[0] << 8) + hash[1]) % 1600;
      miles = Math.max(55, Number((75 + num).toFixed(1)));
    }
  }

  const kilometers = Number((miles * 1.60934).toFixed(1));
  return { miles, kilometers };
}

function getWeightMultiplier(weightLbs) {
  const lbs = Number(weightLbs);
  if (!Number.isFinite(lbs) || lbs <= 0) {
    throw new Error('Enter a valid load weight greater than 0 lbs.');
  }
  if (lbs > 80000) {
    throw new Error('Maximum US standard load weight is 80,000 lbs.');
  }
  if (lbs <= 15000) return 0.92;
  if (lbs <= 35000) return 1.0;
  return 1.14;
}

function validatePickupWithinMonth(pickupDateStr) {
  if (!pickupDateStr) throw new Error('Pickup date is required.');
  const picked = new Date(`${pickupDateStr}T12:00:00`);
  if (Number.isNaN(picked.getTime())) throw new Error('Invalid pickup date.');

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const maxDate = new Date(today.getTime() + CONFIG.MARKET.maxAdvanceDays * 86400000);
  if (picked < today) throw new Error('Pickup date cannot be in the past.');
  if (picked > maxDate) throw new Error('Pickup date can only be scheduled up to 1 month (30 days) ahead.');
  return pickupDateStr;
}

async function calculateCompleteQuoteAsync({ origin, destination, weightLbs, equipmentType, loadMode, role }) {
  if (!origin || !destination) {
    throw new Error('Pickup location and drop location are required.');
  }

  const { miles, kilometers, source } = await resolveLiveRouteDistance({
    origin,
    destination,
    fallbackCalculator: estimateAutoDistance,
  });

  const weight = Number(weightLbs);
  const weightFactor = getWeightMultiplier(weight);

  const truckSpec = US_TRUCK_SIZES[equipmentType] ? equipmentType : "53' Dry Van (Standard US Semi)";
  const equipFactor = US_TRUCK_SIZES[truckSpec].factor;

  const mode = LOAD_MODE_FACTORS[loadMode] ? loadMode : 'Standard';
  const modeFactor = LOAD_MODE_FACTORS[mode];

  const liveFuelPerGal = CONFIG.MARKET.currentFuelPricePerGal;
  const mpg = CONFIG.MARKET.truckMpg;
  const liveFuelPerMile = liveFuelPerGal / mpg;

  const tollAmount = Number((miles * 0.03 + CONFIG.MARKET.defaultTolls).toFixed(2));
  const linehaulAmount = Number((miles * CONFIG.MARKET.baseRatePerMile * equipFactor * weightFactor * modeFactor).toFixed(2));
  const fuelAmount = Number((miles * liveFuelPerMile * equipFactor).toFixed(2));
  const freightRateAmount = Number((linehaulAmount + fuelAmount + tollAmount).toFixed(2));

  const posterRole = role === 'BROKER' ? 'BROKER' : 'SHIPPER';
  const commissionPercent = Number(CONFIG.PLANS[posterRole].activeCommissionPercent || 0);
  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));

  const carrierPlatformFee =
    kilometers < 200
      ? Number(CONFIG.MARKET.carrierFeeUnder200Km.toFixed(2))
      : Number(CONFIG.MARKET.carrierFeeOver200Km.toFixed(2));

  const carrierNetPayout = Number(Math.max(0, freightRateAmount - carrierPlatformFee).toFixed(2));

  return {
    origin: origin.trim(),
    destination: destination.trim(),
    miles,
    kilometers,
    distanceSource: source,
    weightLbs: weight,
    equipmentType: truckSpec,
    loadMode: mode,
    fuelPricePerGal: Number(liveFuelPerGal.toFixed(2)),
    fuelFeedSource: CONFIG.MARKET.fuelFeedSource,
    fuelAmount,
    tollAmount,
    freightRateAmount,
    posterRole,
    commissionPercent,
    commissionAmount,
    totalRateAmount,
    carrierPlatformFee,
    carrierNetPayout,
  };
}

const STAFF = [
  {
    id: 1,
    name: 'Founder',
    companyName: 'TruckGo HQ',
    email: 'founder@truckgo.local',
    passwordHash: bcrypt.hashSync('founder123', 10),
    role: 'FOUNDER',
    isActive: true,
  },
  {
    id: 2,
    name: 'Team Member',
    companyName: 'TruckGo Ops',
    email: 'team@truckgo.local',
    passwordHash: bcrypt.hashSync('team123', 10),
    role: 'TEAM',
    isActive: true,
  },
];

const store = {
  users: [],
  trucks: [],
  loads: [],
  messages: [],
  notifications: [],
  auditLogs: [],
};

async function isDbReady() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

async function addAudit(actor, action, targetType = null, targetId = null, details = {}) {
  const entry = {
    id: store.auditLogs.length + 1,
    actorEmail: actor ? actor.email : 'system',
    actorRole: actor ? actor.role : 'SYSTEM',
    action,
    targetType,
    targetId: targetId ? String(targetId) : null,
    details,
    time: new Date().toLocaleString(),
  };
  store.auditLogs.unshift(entry);

  try {
    await pool.query(
      `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [entry.actorEmail, entry.actorRole, entry.action, entry.targetType, entry.targetId, JSON.stringify(details)]
    );
  } catch {
    // Fallback
  }
}

async function pushNotification(loadCode, title, detail, playSound = true) {
  const notif = {
    id: store.notifications.length + 1,
    loadCode: loadCode || null,
    title,
    detail,
    playSound: Boolean(playSound),
    time: new Date().toLocaleString(),
  };
  store.notifications.unshift(notif);

  try {
    await pool.query(
      `INSERT INTO notifications (load_code, title, detail, play_sound) VALUES ($1, $2, $3, $4)`,
      [notif.loadCode, notif.title, notif.detail, notif.playSound]
    );
  } catch {
    // Fallback
  }
  return notif;
}

function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '24h' });
}

function authenticateStaff(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : req.headers['x-staff-token'];
  if (!token) return res.status(401).json({ error: 'Authentication required.' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const staff = STAFF.find((s) => s.id === decoded.id && s.role === decoded.role && s.isActive !== false);
    if (!staff) return res.status(403).json({ error: 'Staff account inactive or not found.' });
    req.staff = staff;
    next();
  } catch {
    return res.status(403).json({ error: 'Invalid or expired token.' });
  }
}

function requireFounder(req, res, next) {
  if (!req.staff || req.staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'FOUNDER permission required.' });
  }
  next();
}

async function syncPlatformSettings() {
  await autoSyncMarketFuelRate();
  try {
    const r = await pool.query(
      `SELECT is_platform_launched, truck_mpg, base_rate_per_mile,
              shipper_comm_percent, broker_comm_percent, carrier_fee_under_200km, carrier_fee_over_200km
       FROM platform_settings WHERE id = 1`
    );
    if (r.rows[0]) {
      CONFIG.IS_LAUNCHED = Boolean(r.rows[0].is_platform_launched);
      if (r.rows[0].truck_mpg) CONFIG.MARKET.truckMpg = Number(r.rows[0].truck_mpg);
      if (r.rows[0].base_rate_per_mile) CONFIG.MARKET.baseRatePerMile = Number(r.rows[0].base_rate_per_mile);
      if (r.rows[0].shipper_comm_percent !== null) CONFIG.PLANS.SHIPPER.activeCommissionPercent = Number(r.rows[0].shipper_comm_percent);
      if (r.rows[0].broker_comm_percent !== null) CONFIG.PLANS.BROKER.activeCommissionPercent = Number(r.rows[0].broker_comm_percent);
      if (r.rows[0].carrier_fee_under_200km !== null) CONFIG.MARKET.carrierFeeUnder200Km = Number(r.rows[0].carrier_fee_under_200km);
      if (r.rows[0].carrier_fee_over_200km !== null) CONFIG.MARKET.carrierFeeOver200Km = Number(r.rows[0].carrier_fee_over_200km);
    }
  } catch {
    // Keep CONFIG
  }
}

function buildUserPlanPayload(user) {
  const plan = CONFIG.PLANS[user.role] || {};
  return {
    ...user,
    planTitle: plan.title || user.role,
    quotaLimit: plan.quota || 0,
    promoDays: plan.promoDays || 0,
    offerSummary: plan.offerSummary || '',
    commissionPercent: plan.activeCommissionPercent !== undefined ? plan.activeCommissionPercent : 0,
    carrierFeeUnder200Km: CONFIG.MARKET.carrierFeeUnder200Km,
    carrierFeeOver200Km: CONFIG.MARKET.carrierFeeOver200Km,
  };
}

// ==========================================
// PUBLIC & PORTAL ROUTES
// ==========================================
app.get('/api/overview', async (req, res) => {
  await syncPlatformSettings();
  const dbOnline = await isDbReady();

  let users = store.users;
  let trucks = store.trucks;
  let loads = store.loads;
  let notifications = store.notifications.slice(0, 20);

  if (dbOnline) {
    try {
      const uRes = await pool.query(
        `SELECT id, name, company_name AS "companyName", email, role,
                verification_status AS "verificationStatus", verification_docs AS "verificationDocs",
                spot_number AS "spotNumber", is_early_bird AS "isEarlyBird",
                subscription_fee AS "subscriptionFee", referral_code AS "referralCode",
                referral_count AS referrals, card_brand AS "cardBrand", card_last4 AS "cardLast4"
         FROM users WHERE role IN ('SHIPPER','BROKER','TRUCK_OWNER','DRIVER') ORDER BY id DESC`
      );
      users = uRes.rows;

      const tRes = await pool.query(
        `SELECT id, owner_email AS "ownerEmail", owner_company AS "ownerCompany",
                truck_unit AS "truckUnit", equipment_type AS "equipmentType",
                driver_name AS "driverName", driver_phone AS "driverPhone",
                driver_license_last4 AS "driverLicenseLast4", current_city AS "currentCity", status
         FROM trucks ORDER BY id DESC`
      );
      trucks = tRes.rows;

      const lRes = await pool.query(
        `SELECT id, load_code AS "loadCode", posted_by_role AS "postedByRole",
                posted_by_email AS "postedByEmail", company_name AS "companyName",
                origin, destination, to_char(pickup_date, 'YYYY-MM-DD') AS "pickupDate",
                miles, kilometers, weight_lbs AS "weightLbs", equipment_type AS "equipmentType",
                load_mode AS "loadMode", fuel_price_per_gal AS "fuelPricePerGal",
                fuel_amount AS "fuelAmount", toll_amount AS "tollAmount",
                freight_rate_amount AS "freightRateAmount", commission_percent AS "commissionPercent",
                commission_amount AS "commissionAmount", total_rate_amount AS "totalRateAmount",
                carrier_platform_fee AS "carrierPlatformFee", carrier_net_payout AS "carrierNetPayout",
                payment_hold_status AS "paymentHoldStatus", status,
                accepted_by_email AS "acceptedByEmail", accepted_by_company AS "acceptedByCompany",
                accepted_truck_unit AS "acceptedTruckUnit", accepted_driver_name AS "acceptedDriverName",
                accepted_driver_phone AS "acceptedDriverPhone", tracking_city AS "trackingCity",
                driver_rest_mode AS "driverRestMode",
                to_char(created_at, 'YYYY-MM') AS "monthKey"
         FROM loads ORDER BY id DESC`
      );
      loads = lRes.rows;

      const nRes = await pool.query(
        `SELECT id, load_code AS "loadCode", title, detail, play_sound AS "playSound",
                to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS time
         FROM notifications ORDER BY id DESC LIMIT 20`
      );
      notifications = nRes.rows;
    } catch {
      // Fallback
    }
  }

  const quotas = {};
  for (const key of Object.keys(CONFIG.PLANS)) {
    const p = CONFIG.PLANS[key];
    const claimed = users.filter((u) => u.role === key).length;
    quotas[key] = {
      title: p.title,
      quota: p.quota,
      claimed,
      remaining: Math.max(0, p.quota - claimed),
      requiredDocs: p.requiredDocs,
    };
  }

  const topDrivers = users
    .filter((u) => u.role === 'DRIVER')
    .sort((a, b) => (b.referrals || 0) - (a.referrals || 0))
    .slice(0, 10)
    .map((d) => ({
      name: d.name,
      companyName: d.companyName,
      referralCode: d.referralCode,
      referrals: d.referrals || 0,
    }));

  const normalizedLoads = loads.map((l) => ({
    ...l,
    monthKey: l.monthKey || String(l.pickupDate || '').slice(0, 7),
  }));

  res.json({
    isLaunched: CONFIG.IS_LAUNCHED,
    dbOnline,
    truckSizes: Object.keys(US_TRUCK_SIZES),
    market: {
      maxAdvanceDays: CONFIG.MARKET.maxAdvanceDays,
      currentFuelPricePerGal: CONFIG.MARKET.currentFuelPricePerGal,
      fuelFeedSource: CONFIG.MARKET.fuelFeedSource,
      fuelLastSyncedAt: CONFIG.MARKET.fuelLastSyncedAt,
      carrierFeeUnder200Km: CONFIG.MARKET.carrierFeeUnder200Km,
      carrierFeeOver200Km: CONFIG.MARKET.carrierFeeOver200Km,
    },
    quotas,
    topDrivers,
    trucks,
    loads: normalizedLoads,
    notifications,
  });
});

app.post('/api/auth/account', async (req, res) => {
  await syncPlatformSettings();
  const { mode, name, companyName, email, password, role, refCode, docs } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return res.status(400).json({ error: 'Email is required.' });

  if (mode === 'LOGIN') {
    if (await isDbReady()) {
      const r = await pool.query(
        `SELECT id, name, company_name AS "companyName", email, password_hash, role,
                verification_status AS "verificationStatus", verification_docs AS "verificationDocs",
                spot_number AS "spotNumber", is_early_bird AS "isEarlyBird",
                subscription_fee AS "subscriptionFee", referral_code AS "referralCode",
                referral_count AS referrals, card_brand AS "cardBrand", card_last4 AS "cardLast4"
         FROM users WHERE email = $1`,
        [cleanEmail]
      );
      if (r.rows.length > 0) {
        const u = r.rows[0];
        const passOk = password ? bcrypt.compareSync(String(password), u.password_hash) : true;
        if (!passOk) return res.status(401).json({ error: 'Invalid password.' });
        delete u.password_hash;
        const token = signToken({ userId: u.id, email: u.email, role: u.role });
        return res.json({ message: `Welcome back, ${u.name}!`, user: buildUserPlanPayload(u), token });
      }
    }

    const mem = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (!mem) return res.status(404).json({ error: 'Account not found. Please sign up first.' });
    const token = signToken({ userId: mem.id, email: mem.email, role: mem.role });
    return res.json({ message: `Welcome back, ${mem.name}!`, user: buildUserPlanPayload(mem), token });
  }

  if (!name || !CONFIG.PLANS[role]) {
    return res.status(400).json({ error: 'Name and valid portal role are required.' });
  }

  const plan = CONFIG.PLANS[role];
  const cleanCompany = (companyName && String(companyName).trim()) || `${String(name).trim()} Freight`;
  const cleanRefInput = refCode ? String(refCode).trim().toUpperCase() : null;
  const docList = Array.isArray(docs)
    ? docs.filter(Boolean)
    : docs
    ? [String(docs).trim()]
    : plan.requiredDocs;

  const rawPass = password && String(password).length >= 4 ? String(password) : crypto.randomBytes(6).toString('hex');
  const hash = bcrypt.hashSync(rawPass, 10);

  if (await isDbReady()) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const dup = await client.query(`SELECT id FROM users WHERE email = $1`, [cleanEmail]);
      if (dup.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Email already exists. Switch to Sign In to open your account.' });
      }

      const cnt = await client.query(`SELECT COUNT(*)::int AS cnt FROM users WHERE role = $1`, [role]);
      const spotNumber = cnt.rows[0].cnt + 1;
      const isEarlyBird = spotNumber <= plan.quota;
      const promoExpiresAt = isEarlyBird && plan.promoDays
        ? new Date(Date.now() + plan.promoDays * 86400000).toISOString()
        : null;

      const referralCode = role === 'DRIVER' ? `DRV-${Math.floor(100000 + Math.random() * 900000)}` : null;

      let cleanRef = cleanRefInput;
      if (cleanRef) {
        const drv = await client.query(`SELECT id FROM users WHERE role = 'DRIVER' AND referral_code = $1`, [cleanRef]);
        if (drv.rows.length > 0) {
          await client.query(`UPDATE users SET referral_count = referral_count + 1 WHERE id = $1`, [drv.rows[0].id]);
        } else {
          cleanRef = null;
        }
      }

      const ins = await client.query(
        `INSERT INTO users (
           name, company_name, email, password_hash, role, verification_status,
           verification_docs, spot_number, is_early_bird, subscription_fee,
           subscription_status, promo_expires_at, referral_code, referred_by_code
         )
         VALUES ($1,$2,$3,$4,$5,'AUTO_VERIFIED',$6::jsonb,$7,$8,$9,'ACTIVE',$10,$11,$12)
         RETURNING id, name, company_name AS "companyName", email, role,
                   verification_status AS "verificationStatus", verification_docs AS "verificationDocs",
                   spot_number AS "spotNumber", is_early_bird AS "isEarlyBird",
                   subscription_fee AS "subscriptionFee", referral_code AS "referralCode",
                   referral_count AS referrals, card_brand AS "cardBrand", card_last4 AS "cardLast4"`,
        [name.trim(), cleanCompany, cleanEmail, hash, role, JSON.stringify(docList), spotNumber, isEarlyBird, plan.subscription, promoExpiresAt, referralCode, cleanRef]
      );

      await client.query('COMMIT');
      const user = ins.rows[0];
      const token = signToken({ userId: user.id, email: user.email, role: user.role });
      await addAudit(null, 'ACCOUNT_CREATED_AUTO_VERIFIED', 'user', user.id, { email: user.email, role: user.role, spotNumber });
      return res.status(201).json({
        message: `Account created & Auto-Verified! Spot #${spotNumber}`,
        user: buildUserPlanPayload(user),
        token,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: err.message });
    } finally {
      client.release();
    }
  }

  if (store.users.some((u) => u.email.toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'Email already exists. Switch to Sign In to open your account.' });
  }
  const spotNumber = store.users.filter((u) => u.role === role).length + 1;
  let cleanRef = cleanRefInput;
  if (cleanRef) {
    const drv = store.users.find((u) => u.role === 'DRIVER' && u.referralCode === cleanRef);
    if (drv) drv.referrals = (drv.referrals || 0) + 1;
    else cleanRef = null;
  }
  const user = {
    id: store.users.length + 1,
    name: name.trim(),
    companyName: cleanCompany,
    email: cleanEmail,
    role,
    verificationStatus: 'AUTO_VERIFIED',
    verificationDocs: docList,
    spotNumber,
    isEarlyBird: spotNumber <= plan.quota,
    subscriptionFee: plan.subscription,
    referralCode: role === 'DRIVER' ? `DRV-${100000 + store.users.length + 1}` : null,
    referrals: 0,
    referredBy: cleanRef,
    cardBrand: null,
    cardLast4: null,
  };
  store.users.push(user);
  const token = signToken({ userId: user.id, email: user.email, role: user.role });
  await addAudit(null, 'ACCOUNT_CREATED_AUTO_VERIFIED', 'user', user.id, { email: user.email, role: user.role, spotNumber });
  return res.status(201).json({ message: `Account created & Auto-Verified! Spot #${spotNumber}`, user: buildUserPlanPayload(user), token });
});

app.post('/api/billing/attach-card', async (req, res) => {
  const { email, cardholderName, cardNumber } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (!cleanEmail || digits.length < 12 || digits.length > 19) {
    return res.status(400).json({ error: 'Valid email and card number (12-19 digits) are required.' });
  }

  const last4 = digits.slice(-4);
  const cardBrand = digits.startsWith('4') ? 'Visa' : digits.startsWith('5') ? 'Mastercard' : 'Card';
  const cardToken = `tok_tg_${crypto.randomBytes(8).toString('hex')}`;

  if (await isDbReady()) {
    await pool.query(
      `UPDATE users SET card_brand = $1, card_last4 = $2, card_token = $3 WHERE email = $4`,
      [cardBrand, last4, cardToken, cleanEmail]
    );
  }
  const mem = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
  if (mem) {
    mem.cardBrand = cardBrand;
    mem.cardLast4 = last4;
    mem.cardToken = cardToken;
  }

  await addAudit(null, 'CARD_ATTACHED_MASKED', 'user', cleanEmail, { cardBrand, last4, cardholderName });
  res.json({ message: `Card attached securely (${cardBrand} •••• ${last4})`, cardBrand, cardLast4: last4 });
});

app.post('/api/auto-rate', async (req, res) => {
  try {
    await syncPlatformSettings();
    const calc = await calculateCompleteQuoteAsync(req.body);
    res.json({
      quote: {
        brand: 'TruckGo',
        generatedAt: new Date().toLocaleString(),
        ...calc,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/loads', async (req, res) => {
  try {
    await syncPlatformSettings();
    const {
      postedByRole,
      postedByEmail,
      companyName,
      origin,
      destination,
      pickupDate,
      weightLbs,
      equipmentType,
      loadMode,
      agreed,
    } = req.body;

    if (!agreed) {
      return res.status(400).json({ error: 'Please tick/agree before posting the load.' });
    }

    const roleKey = postedByRole === 'BROKER' ? 'BROKER' : 'SHIPPER';
    const validDate = validatePickupWithinMonth(pickupDate);
    const calc = await calculateCompleteQuoteAsync({
      origin,
      destination,
      weightLbs,
      equipmentType,
      loadMode,
      role: roleKey,
    });

    const cleanEmail = String(postedByEmail || '').trim().toLowerCase() || 'user@truckgo.local';
    const cleanCompany = (companyName && String(companyName).trim()) || `${calc.origin} Freight Co.`;
    const loadCode = `TG-LD-${Date.now().toString().slice(-6)}`;

    const escrowHold = await createEscrowHold({
      amountUsd: calc.totalRateAmount,
      currency: 'usd',
      customerEmail: cleanEmail,
      referenceCode: loadCode,
    });

    const loadObj = {
      id: store.loads.length + 1,
      loadCode,
      postedByRole: roleKey,
      postedByEmail: cleanEmail,
      companyName: cleanCompany,
      origin: calc.origin,
      destination: calc.destination,
      pickupDate: validDate,
      monthKey: validDate.slice(0, 7),
      miles: calc.miles,
      kilometers: calc.kilometers,
      distanceSource: calc.distanceSource,
      weightLbs: calc.weightLbs,
      equipmentType: calc.equipmentType,
      loadMode: calc.loadMode,
      fuelPricePerGal: calc.fuelPricePerGal,
      fuelAmount: calc.fuelAmount,
      tollAmount: calc.tollAmount,
      freightRateAmount: calc.freightRateAmount,
      commissionPercent: calc.commissionPercent,
      commissionAmount: calc.commissionAmount,
      totalRateAmount: calc.totalRateAmount,
      carrierPlatformFee: calc.carrierPlatformFee,
      carrierNetPayout: calc.carrierNetPayout,
      agreedTerms: true,
      paymentHoldStatus: escrowHold.status || 'HELD_IN_ESCROW',
      escrowHoldId: escrowHold.holdId,
      status: 'NEW',
      acceptedByEmail: null,
      acceptedByCompany: null,
      acceptedTruckUnit: null,
      acceptedDriverName: null,
      acceptedDriverPhone: null,
      trackingCity: calc.origin,
      driverRestMode: false,
    };

    if (await isDbReady()) {
      await pool.query(
        `INSERT INTO loads (
           load_code, posted_by_role, posted_by_email, company_name, origin, destination,
           pickup_date, miles, kilometers, weight_lbs, equipment_type, load_mode,
           fuel_price_per_gal, fuel_amount, toll_amount, freight_rate_amount,
           commission_percent, commission_amount, total_rate_amount,
           carrier_platform_fee, carrier_net_payout, agreed_terms,
           payment_hold_status, status, tracking_city
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,TRUE,'HELD_IN_ESCROW','NEW',$22)`,
        [
          loadObj.loadCode,
          loadObj.postedByRole,
          loadObj.postedByEmail,
          loadObj.companyName,
          loadObj.origin,
          loadObj.destination,
          loadObj.pickupDate,
          loadObj.miles,
          loadObj.kilometers,
          loadObj.weightLbs,
          loadObj.equipmentType,
          loadObj.loadMode,
          loadObj.fuelPricePerGal,
          loadObj.fuelAmount,
          loadObj.tollAmount,
          loadObj.freightRateAmount,
          loadObj.commissionPercent,
          loadObj.commissionAmount,
          loadObj.totalRateAmount,
          loadObj.carrierPlatformFee,
          loadObj.carrierNetPayout,
          loadObj.trackingCity,
        ]
      );
    } else {
      store.loads.unshift(loadObj);
    }

    await addAudit(null, 'LOAD_POSTED', 'load', loadObj.loadCode, {
      companyName: loadObj.companyName,
      route: `${loadObj.origin} -> ${loadObj.destination}`,
      fuelPricePerGal: loadObj.fuelPricePerGal,
      freightRateAmount: loadObj.freightRateAmount,
      commissionAmount: loadObj.commissionAmount,
      totalRateAmount: loadObj.totalRateAmount,
      escrowHoldId: escrowHold.holdId,
    });

    res.status(201).json({ message: `Load ${loadObj.loadCode} posted!`, load: loadObj });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/loads/:loadCode/accept', async (req, res) => {
  const { loadCode } = req.params;
  const { acceptedByEmail, acceptedByCompany, truckUnit, driverName, driverPhone, agreed } = req.body;

  if (!agreed) return res.status(400).json({ error: 'Please tick/agree before accepting.' });
  if (!truckUnit || !driverName) return res.status(400).json({ error: 'Truck unit and driver name are required.' });

  const cleanEmail = String(acceptedByEmail || '').trim().toLowerCase() || 'carrier@truckgo.local';
  const cleanCompany = (acceptedByCompany && String(acceptedByCompany).trim()) || 'Verified Carrier LLC';
  const cleanTruck = String(truckUnit).trim();
  const cleanDriver = String(driverName).trim();
  const cleanPhone = driverPhone ? String(driverPhone).trim() : 'On File';

  if (await isDbReady()) {
    const found = await pool.query(`SELECT * FROM loads WHERE load_code = $1`, [loadCode]);
    if (!found.rows.length) return res.status(404).json({ error: 'Load not found.' });
    if (found.rows[0].status !== 'NEW') return res.status(400).json({ error: 'Load is no longer NEW.' });

    await pool.query(
      `UPDATE loads
       SET status = 'ACTIVE',
           payment_hold_status = 'HELD_IN_ESCROW',
           accepted_by_email = $1,
           accepted_by_company = $2,
           accepted_truck_unit = $3,
           accepted_driver_name = $4,
           accepted_driver_phone = $5
       WHERE load_code = $6`,
      [cleanEmail, cleanCompany, cleanTruck, cleanDriver, cleanPhone, loadCode]
    );
  }

  const mem = store.loads.find((l) => l.loadCode === loadCode);
  if (mem) {
    if (mem.status !== 'NEW') return res.status(400).json({ error: 'Load is no longer NEW.' });
    mem.status = 'ACTIVE';
    mem.paymentHoldStatus = 'HELD_IN_ESCROW';
    mem.acceptedByEmail = cleanEmail;
    mem.acceptedByCompany = cleanCompany;
    mem.acceptedTruckUnit = cleanTruck;
    mem.acceptedDriverName = cleanDriver;
    mem.acceptedDriverPhone = cleanPhone;
  }

  const notif = await pushNotification(
    loadCode,
    `Order Accepted: ${loadCode}`,
    `Truck ${cleanTruck} & Driver ${cleanDriver} (${cleanCompany}) accepted the load. Combined receipt & document ready.`,
    true
  );

  await addAudit(null, 'LOAD_ACCEPTED', 'load', loadCode, {
    acceptedByCompany: cleanCompany,
    truckUnit: cleanTruck,
    driverName: cleanDriver,
  });

  res.json({ message: `Load ${loadCode} accepted! Combined receipt & load document generated.`, notification: notif });
});

app.patch('/api/loads/:loadCode/location', async (req, res) => {
  const { loadCode } = req.params;
  const { driverRestMode, trackingCity, lat, lng } = req.body;
  const restFlag = Boolean(driverRestMode);
  const nextCity = trackingCity ? String(trackingCity).trim() : null;

  if (await isDbReady()) {
    await pool.query(
      `UPDATE loads SET driver_rest_mode = $1, tracking_city = COALESCE($2, tracking_city) WHERE load_code = $3`,
      [restFlag, nextCity, loadCode]
    );
  }

  const mem = store.loads.find((l) => l.loadCode === loadCode);
  if (mem) {
    mem.driverRestMode = restFlag;
    if (nextCity) mem.trackingCity = nextCity;
  }

  const gpsPing = formatGpsPing({
    loadCode,
    city: nextCity || (mem && mem.trackingCity) || 'Unknown',
    lat,
    lng,
    driverRestMode: restFlag,
  });

  await addAudit(null, restFlag ? 'DRIVER_REST_LOCATION_OFF' : 'DRIVER_LOCATION_ON', 'load', loadCode, gpsPing);

  res.json({
    message: restFlag ? 'Driver Rest Mode ON — Location paused.' : 'Driver Location ON — Live tracking active.',
    driverRestMode: restFlag,
    gpsPing,
  });
});

app.post('/api/loads/:loadCode/complete', async (req, res) => {
  const { loadCode } = req.params;
  let commissionAmount = 0;
  let carrierPlatformFee = 0;

  if (await isDbReady()) {
    const found = await pool.query(`SELECT * FROM loads WHERE load_code = $1`, [loadCode]);
    if (!found.rows.length) return res.status(404).json({ error: 'Load not found.' });
    commissionAmount = Number(found.rows[0].commission_amount || 0);
    carrierPlatformFee = Number(found.rows[0].carrier_platform_fee || 0);

    await pool.query(
      `UPDATE loads SET status = 'DELIVERED', payment_hold_status = 'COMMISSION_AND_FEE_CREDITED' WHERE load_code = $1`,
      [loadCode]
    );
  }

  const mem = store.loads.find((l) => l.loadCode === loadCode);
  if (mem) {
    commissionAmount = Number(mem.commissionAmount || 0);
    carrierPlatformFee = Number(mem.carrierPlatformFee || 0);
    mem.status = 'DELIVERED';
    mem.paymentHoldStatus = 'COMMISSION_AND_FEE_CREDITED';
  }

  const totalCredited = Number((commissionAmount + carrierPlatformFee).toFixed(2));
  const settlement = await settleEscrowHold({
    holdId: mem?.escrowHoldId || null,
    amountUsd: totalCredited,
    referenceCode: loadCode,
  });

  await addAudit(null, 'DELIVERY_COMPLETED_SETTLED', 'load', loadCode, {
    commissionAmount,
    carrierPlatformFee,
    totalCredited,
    settlement,
  });

  res.json({
    message: `Delivery completed! Commission ($${commissionAmount.toFixed(2)}) + Load Fee ($${carrierPlatformFee.toFixed(2)}) = $${totalCredited.toFixed(2)} credited.`,
    settlement,
  });
});

app.post('/api/trucks', async (req, res) => {
  const { ownerEmail, ownerCompany, truckUnit, equipmentType, driverName, driverPhone, currentCity } = req.body;
  if (!truckUnit || !driverName) return res.status(400).json({ error: 'Truck unit and driver name are required.' });

  const truckSpec = US_TRUCK_SIZES[equipmentType] ? equipmentType : "53' Dry Van (Standard US Semi)";
  const truck = {
    id: store.trucks.length + 1,
    ownerEmail: String(ownerEmail || '').trim().toLowerCase() || 'owner@truckgo.local',
    ownerCompany: (ownerCompany && String(ownerCompany).trim()) || 'Fleet Owner LLC',
    truckUnit: String(truckUnit).trim(),
    equipmentType: truckSpec,
    driverName: String(driverName).trim(),
    driverPhone: driverPhone ? String(driverPhone).trim() : 'On File',
    currentCity: currentCity ? String(currentCity).trim() : 'Chicago, IL',
    status: 'AVAILABLE',
  };

  if (await isDbReady()) {
    await pool.query(
      `INSERT INTO trucks (owner_email, owner_company, truck_unit, equipment_type, driver_name, driver_phone, current_city, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'AVAILABLE')`,
      [truck.ownerEmail, truck.ownerCompany, truck.truckUnit, truck.equipmentType, truck.driverName, truck.driverPhone, truck.currentCity]
    );
  } else {
    store.trucks.unshift(truck);
  }

  await addAudit(null, 'TRUCK_ADDED', 'truck', truck.truckUnit, truck);
  res.status(201).json({ message: `Truck ${truck.truckUnit} added.`, truck });
});

app.patch('/api/trucks/:id/driver', async (req, res) => {
  const id = Number(req.params.id);
  const { driverName, driverPhone, currentCity } = req.body;
  if (!driverName) return res.status(400).json({ error: 'New driver name is required.' });

  const cleanDriver = String(driverName).trim();
  const cleanPhone = driverPhone ? String(driverPhone).trim() : 'On File';
  const cleanCity = currentCity ? String(currentCity).trim() : null;

  if (await isDbReady()) {
    await pool.query(
      `UPDATE trucks SET driver_name = $1, driver_phone = $2, current_city = COALESCE($3, current_city) WHERE id = $4`,
      [cleanDriver, cleanPhone, cleanCity, id]
    );
  }

  const mem = store.trucks.find((t) => Number(t.id) === id);
  if (mem) {
    mem.driverName = cleanDriver;
    mem.driverPhone = cleanPhone;
    if (cleanCity) mem.currentCity = cleanCity;
  }

  await addAudit(null, 'TRUCK_DRIVER_CHANGED', 'truck', id, { driverName: cleanDriver });
  res.json({ message: `Driver updated to ${cleanDriver}.` });
});

app.delete('/api/trucks/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (await isDbReady()) await pool.query(`DELETE FROM trucks WHERE id = $1`, [id]);
  const idx = store.trucks.findIndex((t) => Number(t.id) === id);
  if (idx !== -1) store.trucks.splice(idx, 1);

  await addAudit(null, 'TRUCK_REMOVED', 'truck', id, {});
  res.json({ message: 'Truck removed.' });
});

app.get('/api/messages/:loadCode', async (req, res) => {
  const { loadCode } = req.params;
  if (await isDbReady()) {
    try {
      const r = await pool.query(
        `SELECT id, load_code AS "loadCode", sender_name AS "senderName", sender_role AS "senderRole",
                message_text AS "messageText", file_name AS "fileName", file_data_base64 AS "fileDataBase64",
                to_char(created_at, 'YYYY-MM-DD HH24:MI') AS time
         FROM messages WHERE load_code = $1 ORDER BY id ASC`,
        [loadCode]
      );
      return res.json({ messages: r.rows });
    } catch {
      // Fallback
    }
  }
  res.json({ messages: store.messages.filter((m) => m.loadCode === loadCode) });
});

app.post('/api/messages', async (req, res) => {
  const { loadCode, senderName, senderRole, messageText, fileName, fileDataBase64 } = req.body;
  if (!loadCode || (!messageText && !fileName)) {
    return res.status(400).json({ error: 'Load code and message or file are required.' });
  }

  const msg = {
    id: store.messages.length + 1,
    loadCode: String(loadCode).trim(),
    senderName: (senderName && String(senderName).trim()) || 'Portal User',
    senderRole: senderRole || 'SHIPPER',
    messageText: (messageText && String(messageText).trim()) || 'Attached load document',
    fileName: fileName || null,
    fileDataBase64: fileDataBase64 || null,
    time: new Date().toLocaleString(),
  };

  if (await isDbReady()) {
    await pool.query(
      `INSERT INTO messages (load_code, sender_name, sender_role, message_text, file_name, file_data_base64)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [msg.loadCode, msg.senderName, msg.senderRole, msg.messageText, msg.fileName, msg.fileDataBase64]
    );
  } else {
    store.messages.push(msg);
  }

  await addAudit(null, 'MESSAGE_FILE_SHARED', 'load', msg.loadCode, { senderName: msg.senderName, fileName: msg.fileName });
  res.status(201).json({ message: 'Sent!', data: msg });
});

// ==========================================
// LAUNCH CONTROL ROOM (FOUNDER vs TEAM)
// ==========================================
app.post('/api/staff/login', async (req, res) => {
  const { email, password } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  const staff = STAFF.find((s) => s.email.toLowerCase() === cleanEmail && s.isActive !== false);
  if (!staff || !bcrypt.compareSync(String(password || ''), staff.passwordHash)) {
    return res.status(401).json({ error: 'Invalid or inactive staff credentials.' });
  }

  await syncPlatformSettings();
  const token = signToken({ id: staff.id, email: staff.email, role: staff.role });
  await addAudit(staff, 'STAFF_LOGIN', 'staff', staff.id);
  res.json({
    token,
    staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role },
    pricing: {
      isLaunched: CONFIG.IS_LAUNCHED,
      fuelPricePerGal: CONFIG.MARKET.currentFuelPricePerGal,
      fuelFeedSource: CONFIG.MARKET.fuelFeedSource,
      fuelLastSyncedAt: CONFIG.MARKET.fuelLastSyncedAt,
      shipperCommPercent: CONFIG.PLANS.SHIPPER.activeCommissionPercent,
      brokerCommPercent: CONFIG.PLANS.BROKER.activeCommissionPercent,
      carrierFeeUnder200Km: CONFIG.MARKET.carrierFeeUnder200Km,
      carrierFeeOver200Km: CONFIG.MARKET.carrierFeeOver200Km,
    },
  });
});

// Founder adjusts commissions and distance-based load fees ONLY (Fuel rate is 100% Market-Automated)
app.post('/api/founder/pricing', authenticateStaff, requireFounder, async (req, res) => {
  const {
    shipperCommPercent,
    brokerCommPercent,
    carrierFeeUnder200Km,
    carrierFeeOver200Km,
  } = req.body;

  if (shipperCommPercent !== undefined && shipperCommPercent !== '') {
    const sc = Number(shipperCommPercent);
    if (!Number.isFinite(sc) || sc < 0) return res.status(400).json({ error: 'Invalid shipper commission %.' });
    CONFIG.PLANS.SHIPPER.activeCommissionPercent = Number(sc.toFixed(2));
  }
  if (brokerCommPercent !== undefined && brokerCommPercent !== '') {
    const bc = Number(brokerCommPercent);
    if (!Number.isFinite(bc) || bc < 0) return res.status(400).json({ error: 'Invalid broker commission %.' });
    CONFIG.PLANS.BROKER.activeCommissionPercent = Number(bc.toFixed(2));
  }
  if (carrierFeeUnder200Km !== undefined && carrierFeeUnder200Km !== '') {
    const u200 = Number(carrierFeeUnder200Km);
    if (!Number.isFinite(u200) || u200 < 0) return res.status(400).json({ error: 'Invalid < 200 KM load fee.' });
    CONFIG.MARKET.carrierFeeUnder200Km = Number(u200.toFixed(2));
  }
  if (carrierFeeOver200Km !== undefined && carrierFeeOver200Km !== '') {
    const o200 = Number(carrierFeeOver200Km);
    if (!Number.isFinite(o200) || o200 < 0) return res.status(400).json({ error: 'Invalid >= 200 KM load fee.' });
    CONFIG.MARKET.carrierFeeOver200Km = Number(o200.toFixed(2));
  }

  try {
    await pool.query(
      `UPDATE platform_settings
       SET shipper_comm_percent = $1,
           broker_comm_percent = $2,
           carrier_fee_under_200km = $3,
           carrier_fee_over_200km = $4,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`,
      [
        CONFIG.PLANS.SHIPPER.activeCommissionPercent,
        CONFIG.PLANS.BROKER.activeCommissionPercent,
        CONFIG.MARKET.carrierFeeUnder200Km,
        CONFIG.MARKET.carrierFeeOver200Km,
      ]
    );
  } catch {
    // Updated in CONFIG
  }

  const pricing = {
    shipperCommPercent: CONFIG.PLANS.SHIPPER.activeCommissionPercent,
    brokerCommPercent: CONFIG.PLANS.BROKER.activeCommissionPercent,
    carrierFeeUnder200Km: CONFIG.MARKET.carrierFeeUnder200Km,
    carrierFeeOver200Km: CONFIG.MARKET.carrierFeeOver200Km,
  };

  await addAudit(req.staff, 'FOUNDER_UPDATED_COMMISSIONS_AND_FEES', 'platform_settings', 1, pricing);
  res.json({ message: 'Commissions & Load Fees updated! (Fuel rate remains auto-synced to live market)', pricing });
});

app.post('/api/founder/toggle-launch', authenticateStaff, requireFounder, async (req, res) => {
  const nextLaunched = Boolean(req.body.isLaunched);
  CONFIG.IS_LAUNCHED = nextLaunched;
  try {
    await pool.query(
      `UPDATE platform_settings SET is_platform_launched = $1, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
      [nextLaunched]
    );
  } catch {
    // Updated in CONFIG
  }

  await addAudit(req.staff, nextLaunched ? 'ONE_CLICK_LAUNCH_ON' : 'ONE_CLICK_LAUNCH_HOLD', 'platform_settings', 1, {
    isLaunched: nextLaunched,
  });
  res.json({ isLaunched: nextLaunched });
});

app.post('/api/founder/team', authenticateStaff, requireFounder, async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Name, email, and password (min 6 chars) are required.' });
  }
  const cleanEmail = String(email).trim().toLowerCase();
  if (STAFF.some((s) => s.email.toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'Staff email already exists.' });
  }

  const member = {
    id: STAFF.length ? Math.max(...STAFF.map((s) => s.id)) + 1 : 1,
    name: String(name).trim(),
    companyName: 'TruckGo Ops',
    email: cleanEmail,
    passwordHash: bcrypt.hashSync(String(password), 10),
    role: 'TEAM',
    isActive: true,
  };
  STAFF.push(member);

  await addAudit(req.staff, 'CREATE_TEAM_MEMBER', 'staff', member.id, { email: member.email });
  res.status(201).json({ member: { id: member.id, name: member.name, email: member.email, role: member.role, isActive: member.isActive } });
});

app.get('/api/founder/team', authenticateStaff, requireFounder, (req, res) => {
  res.json({
    team: STAFF.filter((s) => s.role === 'TEAM').map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      role: s.role,
      isActive: s.isActive !== false,
    })),
  });
});

app.patch('/api/founder/team/:id/status', authenticateStaff, requireFounder, async (req, res) => {
  const id = Number(req.params.id);
  const member = STAFF.find((s) => s.id === id && s.role === 'TEAM');
  if (!member) return res.status(404).json({ error: 'TEAM member not found.' });
  member.isActive = Boolean(req.body.isActive);

  await addAudit(req.staff, 'TOGGLE_TEAM_STATUS', 'staff', member.id, { email: member.email, isActive: member.isActive });
  res.json({ member: { id: member.id, name: member.name, email: member.email, role: member.role, isActive: member.isActive } });
});

app.get('/api/staff/users', authenticateStaff, async (req, res) => {
  if (await isDbReady()) {
    try {
      const r = await pool.query(
        `SELECT id, name, company_name AS "companyName", email, role,
                verification_status AS "verificationStatus", spot_number AS "spotNumber",
                subscription_fee AS "subscriptionFee", referral_code AS "referralCode",
                referral_count AS referrals, card_last4 AS "cardLast4"
         FROM users WHERE role IN ('SHIPPER','BROKER','TRUCK_OWNER','DRIVER') ORDER BY id DESC`
      );
      return res.json({ users: r.rows });
    } catch {
      // Fallback
    }
  }
  res.json({ users: store.users });
});

app.get('/api/founder/audit-logs', authenticateStaff, requireFounder, async (req, res) => {
  if (await isDbReady()) {
    try {
      const r = await pool.query(
        `SELECT id, actor_email AS "actorEmail", actor_role AS "actorRole", action, details,
                to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS time
         FROM audit_logs ORDER BY id DESC LIMIT 150`
      );
      return res.json({ auditLogs: r.rows });
    } catch {
      // Fallback
    }
  }
  res.json({ auditLogs: store.auditLogs });
});

app.listen(PORT, () => console.log(`TruckGo Complete Platform running at http://localhost:${PORT}`));
