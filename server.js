require('dotenv').config();
const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const VALHALLA_URL = process.env.VALHALLA_URL || 'http://localhost:8002/route';
const OSRM_URL = process.env.OSRM_URL || 'https://router.project-osrm.org/route/v1/driving';
const GOOGLE_MAPS_API_KEY = process.env.GOOGLE_MAPS_API_KEY || '';
const OPENWEATHER_API_KEY = process.env.OPENWEATHER_API_KEY || process.env.WEATHER_API_KEY || '';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.PGSSL === 'true' ||
    (process.env.NODE_ENV === 'production' && !String(process.env.DATABASE_URL || '').includes('localhost'))
      ? { rejectUnauthorized: false }
      : false,
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Live tracking memory cache (synced with load data_json)
const liveTrackingCache = new Map();

const defaultInitialLoad = {
  loadCode: 'ZV-784562',
  companyName: 'Apex Cold Chain',
  postedByEmail: 'shipper@apexcold.com',
  postedByRole: 'SHIPPER',
  cargoItem: 'Meat',
  cargoType: 'Meat',
  origin: '450 Market St, Dallas, TX 75202',
  destination: '120 Peachtree St, Atlanta, GA 30303',
  pickupDate: '2026-12-07',
  pickupDateIso: '2026-12-07',
  pickupDateFormatted: '12/07/2026',
  pickupTime: '08:00',
  weightLbs: 38500,
  equipmentType: '53 ft Refrigerated (Reefer)',
  loadMode: 'Full Load',
  miles: 781,
  kilometers: 1257,
  tollsUsd: 24.0,
  weatherCondition: 'Clear / Normal',
  seasonCondition: 'Q4 Holiday Peak',
  backhaulCondition: 'Strong Outbound Hub',
  corridorCondition: 'Standard Interstate',
  dieselPricePerGal: 3.9,
  perMileRate: 2.65,
  freightRateAmount: 2069.65,
  commissionPercent: 7,
  commissionAmount: 144.88,
  commissionRecipient: 'ZORVIKO_PLATFORM',
  totalRateAmount: 2214.53,
  carrierNetPayout: 2069.65,
  laneReason: 'Balanced southern corridor • Reefer cooling factor applied',
  status: 'NEW',
  acceptedByEmail: '',
  acceptedDriverCompany: '',
  acceptedByCompany: '',
  acceptedDriverName: '',
  acceptedDriverPhone: '',
  acceptedTruckUnit: '',
  trackingCity: '450 Market St, Dallas, TX 75202',
  driverLocation: null,
  remainingMiles: 781,
  etaMins: 720,
  lastTrackingUpdate: null,
  driverRestMode: false,
};

async function initPostgres() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      data_json JSONB NOT NULL,
      UNIQUE(email, role)
    );

    CREATE TABLE IF NOT EXISTS loads (
      load_code TEXT PRIMARY KEY,
      seq_id BIGSERIAL,
      posted_by_email TEXT NOT NULL DEFAULT '',
      posted_by_role TEXT NOT NULL DEFAULT 'SHIPPER',
      status TEXT NOT NULL DEFAULT 'NEW',
      origin TEXT NOT NULL DEFAULT '',
      destination TEXT NOT NULL DEFAULT '',
      cargo_item TEXT NOT NULL DEFAULT '',
      company_name TEXT NOT NULL DEFAULT '',
      equipment_type TEXT NOT NULL DEFAULT '',
      load_mode TEXT NOT NULL DEFAULT 'Full Load',
      pickup_date_iso TEXT NOT NULL DEFAULT '',
      weight_lbs NUMERIC(12, 2) NOT NULL DEFAULT 0,
      miles NUMERIC(10, 2) NOT NULL DEFAULT 0,
      total_rate_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      accepted_by_email TEXT NOT NULL DEFAULT '',
      accepted_driver_company TEXT NOT NULL DEFAULT '',
      accepted_driver_phone TEXT NOT NULL DEFAULT '',
      accepted_driver_name TEXT NOT NULL DEFAULT '',
      accepted_truck_unit TEXT NOT NULL DEFAULT '',
      data_json JSONB NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_loads_seq_id ON loads (seq_id DESC);
    CREATE INDEX IF NOT EXISTS idx_loads_status ON loads (status);
    CREATE INDEX IF NOT EXISTS idx_loads_posted_by ON loads (LOWER(posted_by_email), posted_by_role);
    CREATE INDEX IF NOT EXISTS idx_loads_equipment ON loads (equipment_type);
    CREATE INDEX IF NOT EXISTS idx_loads_pickup_date ON loads (pickup_date_iso);
    CREATE INDEX IF NOT EXISTS idx_loads_total_rate ON loads (total_rate_amount);
    CREATE INDEX IF NOT EXISTS idx_loads_search_gin ON loads USING GIN (
      to_tsvector('simple', COALESCE(load_code, '') || ' ' || COALESCE(origin, '') || ' ' || COALESCE(destination, '') || ' ' || COALESCE(cargo_item, '') || ' ' || COALESCE(company_name, ''))
    );

    CREATE TABLE IF NOT EXISTS trucks (
      id SERIAL PRIMARY KEY,
      data_json JSONB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      owner_email TEXT NOT NULL,
      data_json JSONB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_methods (
      account_key TEXT PRIMARY KEY,
      data_json JSONB NOT NULL
    );
  `);

  const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM loads');
  if ((countRes.rows[0]?.cnt || 0) === 0) {
    await upsertLoadPg(defaultInitialLoad);
  }
}

async function findUserPg(email, role) {
  const res = await pool.query(
    'SELECT data_json FROM users WHERE LOWER(email) = LOWER($1) AND UPPER(role) = UPPER($2) LIMIT 1',
    [String(email || '').trim(), String(role || '').trim()]
  );
  return res.rows[0]?.data_json || null;
}

async function upsertUserPg(userObj) {
  await pool.query(
    `INSERT INTO users (email, role, data_json)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (email, role) DO UPDATE SET data_json = EXCLUDED.data_json`,
    [String(userObj.email).trim().toLowerCase(), String(userObj.role).trim().toUpperCase(), JSON.stringify(userObj)]
  );
}

async function findLoadByCodePg(code) {
  const res = await pool.query(
    'SELECT data_json FROM loads WHERE UPPER(load_code) = UPPER($1) LIMIT 1',
    [String(code || '').trim()]
  );
  return res.rows[0]?.data_json || null;
}

async function upsertLoadPg(loadObj) {
  await pool.query(
    `INSERT INTO loads (
      load_code, posted_by_email, posted_by_role, status,
      origin, destination, cargo_item, company_name,
      equipment_type, load_mode, pickup_date_iso,
      weight_lbs, miles, total_rate_amount,
      accepted_by_email, accepted_driver_company, accepted_driver_phone,
      accepted_driver_name, accepted_truck_unit, data_json
    )
    VALUES (
      $1, $2, $3, $4,
      $5, $6, $7, $8,
      $9, $10, $11,
      $12, $13, $14,
      $15, $16, $17,
      $18, $19, $20::jsonb
    )
    ON CONFLICT (load_code) DO UPDATE SET
      posted_by_email = EXCLUDED.posted_by_email,
      posted_by_role = EXCLUDED.posted_by_role,
      status = EXCLUDED.status,
      origin = EXCLUDED.origin,
      destination = EXCLUDED.destination,
      cargo_item = EXCLUDED.cargo_item,
      company_name = EXCLUDED.company_name,
      equipment_type = EXCLUDED.equipment_type,
      load_mode = EXCLUDED.load_mode,
      pickup_date_iso = EXCLUDED.pickup_date_iso,
      weight_lbs = EXCLUDED.weight_lbs,
      miles = EXCLUDED.miles,
      total_rate_amount = EXCLUDED.total_rate_amount,
      accepted_by_email = EXCLUDED.accepted_by_email,
      accepted_driver_company = EXCLUDED.accepted_driver_company,
      accepted_driver_phone = EXCLUDED.accepted_driver_phone,
      accepted_driver_name = EXCLUDED.accepted_driver_name,
      accepted_truck_unit = EXCLUDED.accepted_truck_unit,
      data_json = EXCLUDED.data_json`,
    [
      String(loadObj.loadCode || '').trim(),
      String(loadObj.postedByEmail || '').trim().toLowerCase(),
      String(loadObj.postedByRole || 'SHIPPER').trim().toUpperCase(),
      String(loadObj.status || 'NEW').trim().toUpperCase(),
      String(loadObj.origin || '').trim(),
      String(loadObj.destination || '').trim(),
      String(loadObj.cargoItem || loadObj.cargoType || '').trim(),
      String(loadObj.companyName || '').trim(),
      String(loadObj.equipmentType || '').trim(),
      String(loadObj.loadMode || 'Full Load').trim(),
      String(loadObj.pickupDateIso || loadObj.pickupDate || '').trim(),
      Number(loadObj.weightLbs || 0),
      Number(loadObj.miles || 0),
      Number(loadObj.totalRateAmount || loadObj.freightRateAmount || 0),
      String(loadObj.acceptedByEmail || '').trim().toLowerCase(),
      String(loadObj.acceptedDriverCompany || '').trim(),
      String(loadObj.acceptedDriverPhone || '').trim(),
      String(loadObj.acceptedDriverName || '').trim(),
      String(loadObj.acceptedTruckUnit || '').trim(),
      JSON.stringify(loadObj),
    ]
  );
}

async function searchLoadsPg(filters = {}) {
  const {
    role = '',
    email = '',
    accountCompany = '',
    accountPhone = '',
    ownedUnits = new Set(),
    ownedDrivers = new Set(),
    q = '',
    origin = '',
    destination = '',
    status = '',
    equipmentType = '',
    minRate = '',
    maxRate = '',
    pickupDate = '',
    sortBy = 'newest',
  } = filters;

  const where = [];
  const params = [];
  const addParam = (val) => {
    params.push(val);
    return `$${params.length}`;
  };

  const normRole = String(role || '').trim().toUpperCase();
  const normEmail = String(email || '').trim().toLowerCase();

  if (normRole === 'SHIPPER' || normRole === 'BROKER') {
    where.push(`LOWER(posted_by_email) = ${addParam(normEmail)} AND posted_by_role = ${addParam(normRole)}`);
  } else if (normRole === 'DRIVER') {
    const conds = [
      `status = 'NEW'`,
      `LOWER(accepted_by_email) = ${addParam(normEmail)}`,
    ];
    if (accountCompany) {
      conds.push(`LOWER(accepted_driver_company) = ${addParam(String(accountCompany).trim().toLowerCase())}`);
    }
    if (accountPhone) {
      conds.push(`accepted_driver_phone = ${addParam(String(accountPhone).trim())}`);
    }
    where.push(`(${conds.join(' OR ')})`);
  } else if (normRole === 'TRUCK_OWNER') {
    const conds = [`status = 'NEW'`];
    if (ownedUnits.size > 0) {
      conds.push(`LOWER(accepted_truck_unit) = ANY(${addParam([...ownedUnits])})`);
    }
    if (ownedDrivers.size > 0) {
      conds.push(`LOWER(accepted_driver_name) = ANY(${addParam([...ownedDrivers])})`);
    }
    if (accountCompany) {
      conds.push(`LOWER(accepted_driver_company) = ${addParam(String(accountCompany).trim().toLowerCase())}`);
    }
    where.push(`(${conds.join(' OR ')})`);
  }

  if (String(status || '').trim() && String(status).toUpperCase() !== 'ALL') {
    where.push(`status = ${addParam(String(status).trim().toUpperCase())}`);
  }

  if (String(equipmentType || '').trim() && equipmentType !== 'ALL') {
    where.push(`equipment_type = ${addParam(String(equipmentType).trim())}`);
  }

  if (String(origin || '').trim()) {
    where.push(`origin ILIKE ${addParam(`%${String(origin).trim()}%`)}`);
  }

  if (String(destination || '').trim()) {
    where.push(`destination ILIKE ${addParam(`%${String(destination).trim()}%`)}`);
  }

  if (String(pickupDate || '').trim()) {
    where.push(`pickup_date_iso = ${addParam(String(pickupDate).trim())}`);
  }

  if (minRate !== '' && minRate !== null && !Number.isNaN(Number(minRate))) {
    where.push(`total_rate_amount >= ${addParam(Number(minRate))}`);
  }

  if (maxRate !== '' && maxRate !== null && !Number.isNaN(Number(maxRate))) {
    where.push(`total_rate_amount <= ${addParam(Number(maxRate))}`);
  }

  if (String(q || '').trim()) {
    const likeTerm = `%${String(q).trim()}%`;
    const p1 = addParam(likeTerm);
    const p2 = addParam(likeTerm);
    const p3 = addParam(likeTerm);
    const p4 = addParam(likeTerm);
    const p5 = addParam(likeTerm);
    where.push(`(
      load_code ILIKE ${p1} OR
      origin ILIKE ${p2} OR
      destination ILIKE ${p3} OR
      cargo_item ILIKE ${p4} OR
      company_name ILIKE ${p5}
    )`);
  }

  const orderMap = {
    newest: 'seq_id DESC',
    rate_desc: 'total_rate_amount DESC, seq_id DESC',
    rate_asc: 'total_rate_amount ASC, seq_id DESC',
    miles_desc: 'miles DESC, seq_id DESC',
    miles_asc: 'miles ASC, seq_id DESC',
  };
  const orderBy = orderMap[sortBy] || 'seq_id DESC';

  const sql = `
    SELECT data_json
    FROM loads
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${orderBy}
    LIMIT 200
  `;

  const res = await pool.query(sql, params);
  return res.rows.map((r) => r.data_json);
}

async function insertTruckPg(truckObj) {
  await pool.query(
    'INSERT INTO trucks (data_json) VALUES ($1::jsonb)',
    [JSON.stringify(truckObj)]
  );
}

async function getTrucksByOwnerPg(ownerEmail) {
  const res = await pool.query(
    `SELECT data_json FROM trucks
     WHERE LOWER(COALESCE(data_json->>'ownerEmail', '')) = LOWER($1)
     ORDER BY id DESC`,
    [String(ownerEmail || '').trim()]
  );
  return res.rows.map((r) => r.data_json);
}

async function insertNotificationPg(notifObj) {
  await pool.query(
    'INSERT INTO notifications (owner_email, data_json) VALUES ($1, $2::jsonb)',
    [String(notifObj.ownerEmail || '').trim().toLowerCase(), JSON.stringify(notifObj)]
  );
}

async function getNotificationsByOwnerPg(ownerEmail) {
  const res = await pool.query(
    `SELECT data_json FROM notifications
     WHERE LOWER(owner_email) = LOWER($1)
     ORDER BY id DESC LIMIT 25`,
    [String(ownerEmail || '').trim()]
  );
  return res.rows.map((r) => r.data_json);
}

async function upsertPaymentMethodPg(accountKey, cardObj) {
  await pool.query(
    `INSERT INTO payment_methods (account_key, data_json)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (account_key) DO UPDATE SET data_json = EXCLUDED.data_json`,
    [accountKey, JSON.stringify(cardObj)]
  );
}

async function getPaymentMethodPg(accountKey) {
  const res = await pool.query(
    'SELECT data_json FROM payment_methods WHERE account_key = $1 LIMIT 1',
    [accountKey]
  );
  return res.rows[0]?.data_json || null;
}

const truckSizes = [
  'Box Truck (26 ft)',
  'Heavy Equipment',
  '48 ft Flatbed',
  'Step Deck',
  '53 ft Dry Van',
  '53 ft Refrigerated (Reefer)',
];

const USA_TRUCK_PRESETS = {
  'Box Truck (26 ft)': { heightFt: 12.5, widthFt: 8.0, lengthFt: 26, emptyWeightLbs: 13000, maxWeightLbs: 26000, axleCount: 2 },
  'Heavy Equipment': { heightFt: 14.5, widthFt: 10.5, lengthFt: 65, emptyWeightLbs: 45000, maxWeightLbs: 120000, axleCount: 7 },
  '48 ft Flatbed': { heightFt: 13.6, widthFt: 8.5, lengthFt: 48, emptyWeightLbs: 32000, maxWeightLbs: 80000, axleCount: 5 },
  'Step Deck': { heightFt: 13.6, widthFt: 8.5, lengthFt: 53, emptyWeightLbs: 33000, maxWeightLbs: 80000, axleCount: 5 },
  '53 ft Dry Van': { heightFt: 13.6, widthFt: 8.5, lengthFt: 53, emptyWeightLbs: 35000, maxWeightLbs: 80000, axleCount: 5 },
  '53 ft Refrigerated (Reefer)': { heightFt: 13.6, widthFt: 8.5, lengthFt: 53, emptyWeightLbs: 38000, maxWeightLbs: 80000, axleCount: 5 },
};

const equipmentMultipliers = {
  'Box Truck (26 ft)': { basePerMile: 1.55, backhaulBoost: 1.0, label: 'Box Truck (26 ft)' },
  'Heavy Equipment': { basePerMile: 2.75, backhaulBoost: 1.12, label: 'Heavy Equipment' },
  '53 ft Dry Van': { basePerMile: 2.05, backhaulBoost: 1.04, label: '53 ft Dry Van' },
  '48 ft Flatbed': { basePerMile: 2.35, backhaulBoost: 1.08, label: '48 ft Flatbed' },
  'Step Deck': { basePerMile: 2.5, backhaulBoost: 1.1, label: 'Step Deck' },
  '53 ft Refrigerated (Reefer)': { basePerMile: 2.65, backhaulBoost: 1.12, label: '53 ft Refrigerated (Reefer)' },
};

const lowReturnDestinations = [
  'miami', 'florida', 'fl', 'key west', 'las vegas', 'nv', 'phoenix', 'az',
  'albuquerque', 'nm', 'denver', 'co', 'billings', 'mt', 'fargo', 'nd',
];

const highOutboundOrigins = [
  'chicago', 'il', 'dallas', 'tx', 'houston', 'tx', 'los angeles', 'ca',
  'atlanta', 'ga', 'newark', 'nj', 'columbus', 'oh',
];

const mountainStatesOrCities = ['denver', 'co', 'colorado', 'billings', 'mt', 'montana', 'cheyenne', 'wy', 'wyoming', 'salt lake', 'ut'];
const northeastStatesOrCities = ['new york', 'nyc', 'ny', 'newark', 'jersey city', 'nj', 'boston', 'ma', 'hartford', 'ct', 'philadelphia', 'pa'];

const stateCoords = {
  al: [32.806671, -86.79113],
  az: [34.048928, -111.093731],
  ar: [34.969704, -92.373123],
  ca: [36.778261, -119.417932],
  co: [39.550051, -105.782067],
  ct: [41.603221, -73.087749],
  de: [38.910832, -75.52767],
  fl: [27.664827, -81.515754],
  ga: [32.157435, -82.907123],
  il: [40.633125, -89.398528],
  in: [40.267194, -86.134902],
  ks: [39.011902, -98.484246],
  ky: [37.839333, -84.270018],
  la: [30.984298, -91.962333],
  ma: [42.407211, -71.382437],
  md: [39.045755, -76.641271],
  mi: [44.314844, -85.602364],
  mn: [46.729553, -94.6859],
  mo: [37.964253, -91.831834],
  ms: [32.354668, -89.398528],
  mt: [46.879682, -110.362566],
  nc: [35.759573, -79.0193],
  nd: [47.551493, -101.002012],
  ne: [41.492537, -99.901813],
  nh: [43.193852, -71.572395],
  nj: [40.058324, -74.405661],
  nm: [34.97273, -105.032363],
  nv: [38.80261, -116.419389],
  ny: [40.712776, -74.005974],
  oh: [40.417287, -82.907123],
  ok: [35.007752, -97.092877],
  or: [43.804133, -120.554201],
  pa: [41.203322, -77.194525],
  sc: [33.836081, -81.163725],
  sd: [43.969515, -99.901813],
  tn: [35.517491, -86.580447],
  tx: [31.968599, -99.901813],
  ut: [39.32098, -111.093731],
  va: [37.431573, -78.656894],
  wa: [47.751074, -120.740139],
  wi: [43.78444, -88.787868],
};

const cityCoords = {
  'new york': [40.7128, -74.006],
  'nyc': [40.7128, -74.006],
  'newark': [40.7357, -74.1724],
  'jersey city': [40.7178, -74.0431],
  'new jersey': [40.0583, -74.4057],
  'florida': [27.6648, -81.5158],
  'miami': [25.7617, -80.1918],
  'orlando': [28.5383, -81.3792],
  'jacksonville': [30.3322, -81.6557],
  'dallas': [32.7767, -96.797],
  'houston': [29.7604, -95.3698],
  'atlanta': [33.749, -84.388],
  'chicago': [41.8781, -87.6298],
  'los angeles': [34.0522, -118.2437],
  'phoenix': [33.4484, -112.074],
  'las vegas': [36.1699, -115.1398],
  'denver': [39.7392, -104.9903],
};

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim().toLowerCase());
}

function formatUsPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length !== 10) return null;
  return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
}

function getCommissionPercentByRole(_role) {
  return 7;
}

function haversineMiles(a, b, roadFactor = 1.22) {
  const toRad = (x) => (x * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return Math.max(5, Number((2 * R * Math.asin(Math.sqrt(h)) * roadFactor).toFixed(1)));
}

function resolveCoords(placeText) {
  const s = String(placeText || '').trim().toLowerCase();
  for (const [city, coords] of Object.entries(cityCoords)) {
    if (s.includes(city)) return coords;
  }
  const codeMatch = s.match(/(?:,\s*|\b)([a-z]{2})(?:\s+\d{5})?\b$/);
  if (codeMatch && stateCoords[codeMatch[1]]) {
    return stateCoords[codeMatch[1]];
  }
  for (const [st, coords] of Object.entries(stateCoords)) {
    if (s === st || s.includes(`, ${st}`)) return coords;
  }
  return null;
}

function estimateMiles(origin, destination) {
  const cleanO = String(origin || '').trim();
  const cleanD = String(destination || '').trim();
  const coordsO = resolveCoords(cleanO);
  const coordsD = resolveCoords(cleanD);
  if (coordsO && coordsD) {
    return haversineMiles(coordsO, coordsD, 1.22);
  }
  return 650;
}

function estimateTollsUsd(origin, destination, miles) {
  const s = `${origin || ''} ${destination || ''}`.toLowerCase();
  const tollCorridor = ['ny', 'new york', 'nj', 'new jersey', 'pa', 'pennsylvania', 'il', 'chicago', 'oh', 'fl', 'florida', 'ma'];
  const ratePerMile = tollCorridor.some((k) => s.includes(k)) ? 0.11 : 0.025;
  return Number((Number(miles || 0) * ratePerMile).toFixed(2));
}

const geocodeCache = new Map();

// US Census Geocoder سے مکمل اسٹریٹ ایڈریس یا زپ کوڈ نکالنا
async function geocodeViaCensus(addressStr) {
  try {
    const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(addressStr)}&benchmark=Public_AR_Current&format=json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json();
    const match = data?.result?.addressMatches?.[0];
    if (match?.coordinates?.y && match?.coordinates?.x) {
      return {
        lat: Number(match.coordinates.y),
        lng: Number(match.coordinates.x),
        label: match.matchedAddress || addressStr,
        exact: true,
      };
    }
    return null;
  } catch (_) {
    return null;
  }
}

// مکمل اسٹریٹ ایڈریس یا زپ کوڈ سے Lat/Lon نکالنا
async function geocodeUsPoint(placeOrCoords) {
  if (Array.isArray(placeOrCoords) && placeOrCoords.length === 2) {
    return {
      lat: Number(placeOrCoords[0]),
      lng: Number(placeOrCoords[1]),
      label: `${placeOrCoords[0]}, ${placeOrCoords[1]}`,
      exact: true,
    };
  }
  const str = String(placeOrCoords || '').trim();
  if (!str) return null;

  const coordMatch = str.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coordMatch) {
    return {
      lat: Number(coordMatch[1]),
      lng: Number(coordMatch[2]),
      label: str,
      exact: true,
    };
  }

  const cacheKey = str.toLowerCase().replace(/\s+/g, ' ');
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  // پہلے Nominatim آزمائیں
  try {
    const q = /usa|united states/i.test(str) ? str : `${str}, USA`;
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&countrycodes=us&addressdetails=1&format=json&limit=1`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'ZorvikoTruckRouting/1.0 (dispatch@zorviko.local)',
        'Accept-Language': 'en',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const items = await resp.json();
      if (Array.isArray(items) && items[0]?.lat && items[0]?.lon) {
        const result = {
          lat: Number(items[0].lat),
          lng: Number(items[0].lon),
          label: items[0].display_name || str,
          exact: true,
        };
        geocodeCache.set(cacheKey, result);
        return result;
      }
    }
  } catch (_) {
    // Fallback to US Census Geocoder
  }

  // پھر US Census Geocoder آزمائیں
  const censusHit = await geocodeViaCensus(str);
  if (censusHit) {
    geocodeCache.set(cacheKey, censusHit);
    return censusHit;
  }

  const fallback = resolveCoords(str);
  if (fallback) {
    return { lat: fallback[0], lng: fallback[1], label: str, exact: false };
  }
  return null;
}

// OSRM روٹنگ fallback اگر Valhalla چل نہ رہا ہو
async function getOsrmRouteData(p1, p2) {
  try {
    const url = `${OSRM_URL}/${p1.lng},${p1.lat};${p2.lng},${p2.lat}?overview=false`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json();
    const route = data?.routes?.[0];
    if (!route || typeof route.distance !== 'number' || route.distance <= 0) return null;
    const miles = Math.max(1, Number((route.distance / 1609.344).toFixed(1)));
    return {
      source: 'osrm',
      miles,
      durationMins: Math.round((route.duration || 0) / 60),
    };
  } catch (_) {
    return null;
  }
}

// مکمل ایڈریس / زپ کوڈ سے ٹرک روٹ اور فاصلہ نکالنا
async function getValhallaTruckRouteData(origin, destination, truckType = '53 ft Dry Van', weightLbs = 40000, axles = 5, options = {}) {
  try {
    const [p1, p2] = await Promise.all([
      geocodeUsPoint(origin),
      geocodeUsPoint(destination),
    ]);
    if (!p1 || !p2) return null;

    const preset = USA_TRUCK_PRESETS[truckType] || USA_TRUCK_PRESETS['53 ft Dry Van'];
    const heightFt = options.customHeightFt ? Number(options.customHeightFt) : preset.heightFt;
    const widthFt = options.customWidthFt ? Number(options.customWidthFt) : preset.widthFt;
    const lengthFt = options.customLengthFt ? Number(options.customLengthFt) : preset.lengthFt;
    const grossWeightLbs = Number(weightLbs || 40000) > preset.emptyWeightLbs
      ? Number(weightLbs)
      : preset.emptyWeightLbs + Number(weightLbs || 0);
    const axleCount = Number(axles) || preset.axleCount || 5;
    const axleLoadLbs = grossWeightLbs / axleCount;

    const payload = {
      locations: [
        { lat: Number(p1.lat), lon: Number(p1.lng) },
        { lat: Number(p2.lat), lon: Number(p2.lng) },
      ],
      costing: 'truck',
      costing_options: {
        truck: {
          height: Number((heightFt * 0.3048).toFixed(2)),
          width: Number((widthFt * 0.3048).toFixed(2)),
          length: Number((lengthFt * 0.3048).toFixed(2)),
          weight: Number((grossWeightLbs * 0.000453592).toFixed(2)),
          axle_load: Number((axleLoadLbs * 0.000453592).toFixed(2)),
          hazmat: Boolean(options.isHazmat),
        },
      },
      units: 'miles',
    };

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(VALHALLA_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (resp.ok) {
        const data = await resp.json();
        const summary = data?.trip?.summary;
        if (summary && typeof summary.length === 'number' && summary.length > 0) {
          const miles = Math.max(1, Number(summary.length.toFixed(1)));
          return {
            source: 'valhalla',
            miles,
            durationMins: Math.round((summary.time || 0) / 60),
            tollsUsd: estimateTollsUsd(origin, destination, miles),
            start: [p1.lat, p1.lng],
            end: [p2.lat, p2.lng],
            originLabel: p1.label,
            destinationLabel: p2.label,
            shape: data?.trip?.legs?.[0]?.shape || null,
          };
        }
      }
    } catch (_) {
      // Valhalla unreachable; try OSRM next
    }

    // OSRM سے مکمل کوآرڈینیٹس پر فاصلہ نکالیں
    const osrmData = await getOsrmRouteData(p1, p2);
    if (osrmData) {
      return {
        ...osrmData,
        tollsUsd: estimateTollsUsd(origin, destination, osrmData.miles),
        start: [p1.lat, p1.lng],
        end: [p2.lat, p2.lng],
        originLabel: p1.label,
        destinationLabel: p2.label,
        shape: null,
      };
    }

    // اگر Valhalla اور OSRM دونوں نہ ملیں تو جیوکوڈ شدہ lat/lng سے فاصلہ نکالیں
    const coordMiles = haversineMiles([p1.lat, p1.lng], [p2.lat, p2.lng], 1.22);
    return {
      source: 'coords_haversine',
      miles: coordMiles,
      durationMins: Math.round((coordMiles / 55) * 60),
      tollsUsd: estimateTollsUsd(origin, destination, coordMiles),
      start: [p1.lat, p1.lng],
      end: [p2.lat, p2.lng],
      originLabel: p1.label,
      destinationLabel: p2.label,
      shape: null,
    };
  } catch (_) {
    return null;
  }
}

async function getGoogleDistanceMiles(origin, destination) {
  if (GOOGLE_MAPS_API_KEY) {
    try {
      const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${encodeURIComponent(origin)}&destinations=${encodeURIComponent(destination)}&units=imperial&key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      const meters = data?.rows?.[0]?.elements?.[0]?.distance?.value;
      if (typeof meters === 'number' && meters > 0) {
        return Math.max(1, Number((meters / 1609.344).toFixed(1)));
      }
    } catch (_) {
      // Fallback to Valhalla/OSRM/estimate
    }
  }

  const routeData = await getValhallaTruckRouteData(origin, destination);
  if (routeData && typeof routeData.miles === 'number' && routeData.miles > 0) {
    return routeData.miles;
  }

  return null;
}

async function getLiveWeatherForDestination(destination) {
  if (!OPENWEATHER_API_KEY) {
    return { code: 'clear', label: 'Clear / Normal' };
  }
  try {
    const q = encodeURIComponent(String(destination || '').includes(',') ? destination : `${destination},US`);
    const url = `https://api.openweathermap.org/data/2.5/weather?q=${q}&appid=${encodeURIComponent(OPENWEATHER_API_KEY)}&units=imperial`;
    const resp = await fetch(url);
    if (!resp.ok) return { code: 'clear', label: 'Clear / Normal' };
    const data = await resp.json();
    const main = String(data?.weather?.[0]?.main || '').toLowerCase();
    const desc = String(data?.weather?.[0]?.description || '').toLowerCase();
    const tempF = data?.main?.temp;

    if (main.includes('snow') || desc.includes('blizzard') || desc.includes('ice')) {
      const severe = desc.includes('heavy') || desc.includes('blizzard') || main.includes('ice');
      return {
        code: severe ? 'blizzard' : 'snow',
        label: `${severe ? 'Severe Blizzard' : 'Snow / Ice'} (${desc}, ${Math.round(tempF)}°F)`,
      };
    }
    if (main.includes('rain') || main.includes('drizzle') || main.includes('thunderstorm')) {
      return {
        code: 'rain',
        label: `Rain / Wet Roads (${desc}, ${Math.round(tempF)}°F)`,
      };
    }
    return {
      code: 'clear',
      label: `Clear (${desc || 'Normal'}, ${Math.round(tempF)}°F)`,
    };
  } catch (_) {
    return { code: 'clear', label: 'Clear / Normal' };
  }
}

function getSeasonMultiplierFromDate(pickupDate) {
  const dt = pickupDate ? new Date(`${pickupDate}T12:00:00`) : new Date();
  const month = Number.isNaN(dt.getMonth()) ? new Date().getMonth() + 1 : dt.getMonth() + 1;
  if (month === 11 || month === 12) return { mult: 1.16, label: 'Q4 Holiday Peak' };
  if (month >= 5 && month <= 7) return { mult: 1.10, label: 'Summer / Produce Peak' };
  if (month === 1 || month === 2) return { mult: 0.94, label: 'Q1 Slow Season' };
  return { mult: 1.02, label: 'Standard Season' };
}

function computeQuote(
  origin,
  destination,
  role,
  weightLbs,
  equipmentType = '53 ft Dry Van',
  loadMode = 'Full Load',
  dieselPrice = 3.9,
  exactMiles = null,
  options = {}
) {
  const cleanO = String(origin || '').trim();
  const cleanD = String(destination || '').trim();
  const lowerO = cleanO.toLowerCase();
  const lowerD = cleanD.toLowerCase();

  const miles = typeof exactMiles === 'number' && exactMiles > 0
    ? Number(exactMiles.toFixed(1))
    : estimateMiles(cleanO, cleanD);
  const kilometers = Math.round(miles * 1.60934);

  const eqCfg = equipmentMultipliers[equipmentType] || equipmentMultipliers['53 ft Dry Van'];
  const mpgByEquip = {
    'Box Truck (26 ft)': 11,
    'Heavy Equipment': 5.4,
    '53 ft Dry Van': 6.5,
    '48 ft Flatbed': 6.0,
    'Step Deck': 5.8,
    '53 ft Refrigerated (Reefer)': 5.6,
  };
  const mpg = mpgByEquip[equipmentType] || 6.5;
  const fuelCostPerMile = Number(dieselPrice || 3.9) / mpg;

  const backhaulState = String(options.backhaulState || 'auto').toLowerCase();
  let returnLoadMultiplier = 1.0;
  let backhaulLabel = 'Balanced Return Load';
  if (backhaulState === 'low') {
    returnLoadMultiplier += 0.22;
    backhaulLabel = 'Low Return Load / Deadhead Risk';
  } else if (backhaulState === 'high') {
    returnLoadMultiplier -= 0.05;
    backhaulLabel = 'Strong Return Hub';
  } else if (backhaulState === 'balanced') {
    backhaulLabel = 'Balanced Return Load';
  } else {
    if (lowReturnDestinations.some((k) => lowerD.includes(k))) {
      returnLoadMultiplier += 0.18;
      backhaulLabel = 'Low Return Load Area';
    } else if (highOutboundOrigins.some((k) => lowerO.includes(k))) {
      returnLoadMultiplier -= 0.04;
      backhaulLabel = 'High Outbound Volume Lane';
    }
  }

  const corridorType = String(options.corridorType || 'auto').toLowerCase();
  let corridorMult = 1.0;
  let corridorLabel = 'Low-Bridge Safe Truck Route';
  const combinedRoute = `${lowerO} ${lowerD}`;
  if (corridorType === 'mountain' || (corridorType === 'auto' && mountainStatesOrCities.some((k) => combinedRoute.includes(k)))) {
    corridorMult = 1.12;
    corridorLabel = 'Mountain / Snow-Chain Truck Corridor';
  } else if (corridorType === 'northeast' || (corridorType === 'auto' && northeastStatesOrCities.some((k) => combinedRoute.includes(k)))) {
    corridorMult = 1.14;
    corridorLabel = 'Northeast / Metro Low-Bridge Safe Route';
  }

  const weatherCode = String(options.weatherCode || 'clear').toLowerCase();
  const weatherMult =
    weatherCode === 'blizzard' ? 1.42 :
    weatherCode === 'snow' ? 1.26 :
    weatherCode === 'rain' ? 1.05 :
    1.0;
  const weatherLabel =
    weatherCode === 'blizzard' ? 'Severe Blizzard / Storm' :
    weatherCode === 'snow' ? 'Snow / Winter Ice' :
    weatherCode === 'rain' ? 'Rain / Wet Roads' :
    'Clear / Normal';

  const seasonInfo = getSeasonMultiplierFromDate(options.pickupDate);

  const weightNum = Number(weightLbs || 32000);
  const isBoxTruck = String(equipmentType || '').includes('Box Truck');
  const isHeavyEquipment = String(equipmentType || '').includes('Heavy Equipment');
  const isOverweightForDryVan =
    String(equipmentType || '').includes('53 ft Dry Van') && weightNum > 45000;

  const weightMultiplier =
    weightNum > 45000 ? 1.22 :
    weightNum > 42000 ? 1.12 :
    weightNum > 25000 ? 1.05 :
    0.96;

  const modeMultiplier =
    loadMode === 'Expedited' ? 1.25 :
    loadMode === 'Return' ? 1.08 :
    1.0;

  const tollsUsd =
    options.tollsUsd !== undefined && options.tollsUsd !== null && options.tollsUsd !== ''
      ? Math.max(0, Number(options.tollsUsd))
      : estimateTollsUsd(cleanO, cleanD, miles);

  const perMileRate = Number(
    (
      (eqCfg.basePerMile + fuelCostPerMile * 0.45) *
      eqCfg.backhaulBoost *
      returnLoadMultiplier *
      corridorMult *
      weatherMult *
      seasonInfo.mult *
      weightMultiplier *
      modeMultiplier
    ).toFixed(2)
  );

  const rawFreight = miles * perMileRate + tollsUsd;
  let minFreight = miles <= 120 ? 450 : 650;
  if (isBoxTruck) {
    minFreight = weightNum <= 10000 ? 275 : 350;
  } else if (isHeavyEquipment) {
    minFreight = miles <= 200 ? 450 : 650;
  }
  const freightRateAmount = Number(Math.max(rawFreight, minFreight).toFixed(2));

  const commissionPercent = getCommissionPercentByRole(role);
  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));
  const carrierNetPayout = freightRateAmount;

  const overloadNote = isOverweightForDryVan
    ? ' ⚠️ Over 45,000 lbs standard 53 ft Dry Van payload limit — verify weight/equipment.'
    : '';

  return {
    origin: cleanO,
    destination: cleanD,
    miles,
    kilometers,
    tollsUsd,
    equipmentType: eqCfg.label,
    loadMode,
    dieselPrice: Number(dieselPrice || 3.9),
    perMileRate,
    freightRateAmount,
    commissionPercent,
    commissionAmount,
    commissionRecipient: 'ZORVIKO_PLATFORM',
    totalRateAmount,
    carrierNetPayout,
    isOverweightForDryVan,
    weatherLabel,
    seasonLabel: seasonInfo.label,
    backhaulLabel,
    corridorLabel,
    laneReason: `${seasonInfo.label} • ${backhaulLabel} • ${weatherLabel} • ${corridorLabel} • Tolls $${tollsUsd.toFixed(2)}${overloadNote}`,
  };
}

app.post('/api/valhalla-truck-distance', async (req, res) => {
  try {
    const {
      origin = '',
      destination = '',
      truckType = '53 ft Dry Van',
      cargoWeightLbs = 0,
      customHeightFt = '',
      isHazmat = false,
    } = req.body || {};

    if (!String(origin).trim() || !String(destination).trim()) {
      return res.status(400).json({ success: false, message: 'Origin اور Destination درکار ہیں۔' });
    }

    const preset = USA_TRUCK_PRESETS[truckType] || USA_TRUCK_PRESETS['53 ft Dry Van'];
    const totalWeightLbs = preset.emptyWeightLbs + Number(cargoWeightLbs || 0);

    const routeData = await getValhallaTruckRouteData(
      origin,
      destination,
      truckType,
      totalWeightLbs,
      preset.axleCount,
      { customHeightFt, isHazmat }
    );

    const miles = routeData?.miles || estimateMiles(origin, destination);
    const durationHours = routeData?.durationMins
      ? Number((routeData.durationMins / 60).toFixed(2))
      : Number((miles / 55).toFixed(2));

    return res.json({
      success: true,
      source: routeData?.source || 'estimate',
      truckName: truckType,
      distanceMiles: miles,
      durationHours,
      totalWeightLbs,
      warning: totalWeightLbs > preset.maxWeightLbs
        ? `خبردار: کل وزن (${totalWeightLbs} lbs) قانونی حد (${preset.maxWeightLbs} lbs) سے زیادہ ہے!`
        : 'وزن قانونی حد کے اندر ہے',
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'فاصلہ نکالنے میں مسئلہ آیا: ' + err.message });
  }
});

app.get('/api/us-address-suggest', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) return res.json([]);
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=39.8283&lon=-98.5795&limit=6`;
    const resp = await fetch(url);
    const data = await resp.json();
    const suggestions = (data?.features || [])
      .filter((f) => f?.properties?.countrycode === 'US')
      .map((f) => {
        const p = f.properties;
        return [p.name, p.street, p.city, p.state, p.postcode].filter(Boolean).join(', ');
      })
      .filter(Boolean);
    return res.json(suggestions);
  } catch (_) {
    return res.json([]);
  }
});

app.post('/api/truck-route', async (req, res) => {
  const { origin = '', destination = '', truckType = '53 ft Dry Van', axles = 5, weightLbs = 40000 } = req.body || {};
  if (!String(origin).trim() || !String(destination).trim()) {
    return res.status(400).json({ error: 'Origin and destination are required.' });
  }

  const weather = await getLiveWeatherForDestination(destination);
  const valhallaData = await getValhallaTruckRouteData(origin, destination, truckType, weightLbs, axles);

  let miles = valhallaData?.miles ?? null;
  let tollsUsd = valhallaData?.tollsUsd ?? null;

  if (miles === null) {
    const gMiles = await getGoogleDistanceMiles(origin, destination);
    miles = gMiles || estimateMiles(origin, destination);
  }
  if (tollsUsd === null) {
    tollsUsd = estimateTollsUsd(origin, destination, miles);
  }

  return res.json({
    miles,
    tollsUsd,
    durationMins: valhallaData?.durationMins ?? null,
    start: valhallaData?.start ?? null,
    end: valhallaData?.end ?? null,
    originLabel: valhallaData?.originLabel ?? origin,
    destinationLabel: valhallaData?.destinationLabel ?? destination,
    weather,
    truckType,
  });
});

app.post('/api/tracking/update', async (req, res) => {
  try {
    const {
      loadCode = '',
      lat,
      lng,
      trackingCity = '',
      status = 'ACTIVE',
      driverRestMode = false,
    } = req.body || {};

    const cleanCode = String(loadCode || '').trim().toUpperCase();
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!cleanCode || Number.isNaN(numLat) || Number.isNaN(numLng)) {
      return res.status(400).json({ error: 'loadCode, lat, and lng are required.' });
    }

    const load = await findLoadByCodePg(cleanCode);
    if (!load) {
      return res.status(404).json({ error: 'Load not found.' });
    }

    let remainingMiles = load.remainingMiles ?? load.miles;
    let etaMins = load.etaMins ?? null;
    const remData = await getValhallaTruckRouteData(
      `${numLat},${numLng}`,
      load.destination,
      load.equipmentType,
      load.weightLbs
    );
    if (remData) {
      remainingMiles = remData.miles;
      etaMins = remData.durationMins;
    }

    const nowIso = new Date().toISOString();
    load.driverLocation = [numLat, numLng];
    load.remainingMiles = remainingMiles;
    load.etaMins = etaMins;
    load.lastTrackingUpdate = nowIso;
    load.driverRestMode = Boolean(driverRestMode);
    if (String(trackingCity || '').trim()) {
      load.trackingCity = String(trackingCity).trim();
    } else {
      load.trackingCity = `${numLat.toFixed(4)}, ${numLng.toFixed(4)}`;
    }
    if (String(status || '').trim()) {
      load.status = String(status).trim().toUpperCase();
    }

    await upsertLoadPg(load);
    liveTrackingCache.set(cleanCode, load);

    return res.json({
      ok: true,
      loadCode: cleanCode,
      driverLocation: load.driverLocation,
      trackingCity: load.trackingCity,
      remainingMiles: load.remainingMiles,
      etaMins: load.etaMins,
      status: load.status,
      lastTrackingUpdate: load.lastTrackingUpdate,
    });
  } catch (err) {
    console.error('Tracking update error:', err);
    return res.status(500).json({ error: 'Failed to update live tracking.' });
  }
});

app.get('/api/tracking/:code', async (req, res) => {
  try {
    const cleanCode = String(req.params.code || '').trim().toUpperCase();
    const cached = liveTrackingCache.get(cleanCode);
    const load = cached || (await findLoadByCodePg(cleanCode));
    if (!load) {
      return res.status(404).json({ error: 'Load not found.' });
    }
    return res.json({
      loadCode: load.loadCode,
      origin: load.origin,
      destination: load.destination,
      equipmentType: load.equipmentType,
      status: load.status,
      miles: load.miles,
      remainingMiles: load.remainingMiles ?? load.miles,
      etaMins: load.etaMins ?? null,
      driverLocation: load.driverLocation || null,
      trackingCity: load.trackingCity || load.origin,
      acceptedDriverName: load.acceptedDriverName || '',
      acceptedDriverCompany: load.acceptedDriverCompany || '',
      acceptedTruckUnit: load.acceptedTruckUnit || '',
      lastTrackingUpdate: load.lastTrackingUpdate || null,
    });
  } catch (err) {
    console.error('Tracking fetch error:', err);
    return res.status(500).json({ error: 'Failed to load live tracking.' });
  }
});

app.post('/api/auth/account', async (req, res) => {
  try {
    const {
      mode = 'LOGIN',
      name = '',
      companyName = '',
      phone = '',
      currentCity = '',
      preferredRoute = '',
      email = '',
      password = '',
      role = 'SHIPPER',
      docs = '',
    } = req.body || {};

    const normEmail = String(email || '').trim().toLowerCase();
    const normRole = String(role || 'SHIPPER').trim().toUpperCase();
    const cleanPass = String(password || '').trim();

    if (!isValidEmail(normEmail)) {
      return res.status(400).json({
        error: 'Please enter a complete, valid email address (for example: name@example.com).',
      });
    }

    if (!cleanPass || cleanPass.length < 4) {
      return res.status(400).json({
        error: 'Password is required (minimum 4 characters).',
      });
    }

    let formattedPhone = '';
    if (String(phone || '').trim()) {
      formattedPhone = formatUsPhone(phone);
      if (!formattedPhone) {
        return res.status(400).json({
          error: 'Please enter a valid 10-digit US phone number, e.g. (555) 123-4567.',
        });
      }
    }

    const existing = await findUserPg(normEmail, normRole);

    if (mode === 'LOGIN') {
      if (!existing) {
        return res.status(404).json({
          error: `No ${normRole} account found for ${normEmail}. Click Sign Up or Reset Password.`,
        });
      }
      if (existing.password !== cleanPass) {
        return res.status(401).json({
          error: 'Incorrect password for this account. Click "Reset Password" below to set a new password.',
        });
      }
      return res.json({
        message: `Signed in to ${normRole}.`,
        user: {
          name: existing.name,
          companyName: existing.companyName,
          phone: existing.phone,
          email: existing.email,
          role: existing.role,
          docs: existing.docs,
          docsVerified: true,
        },
      });
    }

    if (existing) {
      return res.status(409).json({
        error: `An account with ${normEmail} already exists in ${normRole}. Please click Login or Reset Password.`,
      });
    }

    const created = {
      name: String(name || normEmail.split('@')[0]).trim(),
      companyName: String(companyName || '').trim(),
      phone: formattedPhone,
      currentCity: String(currentCity || '').trim(),
      preferredRoute: String(preferredRoute || '').trim(),
      email: normEmail,
      password: cleanPass,
      role: normRole,
      docs: String(docs || `${normRole}-VERIFIED`).trim(),
      docsVerified: true,
    };
    await upsertUserPg(created);

    return res.json({
      message: `${normRole} account created.`,
      user: {
        name: created.name,
        companyName: created.companyName,
        phone: created.phone,
        email: created.email,
        role: created.role,
        docs: created.docs,
        docsVerified: true,
      },
    });
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({ error: 'Database error during authentication.' });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const {
      email = '',
      role = 'SHIPPER',
      newPassword = '',
      name = '',
      companyName = '',
      phone = '',
    } = req.body || {};

    const normEmail = String(email || '').trim().toLowerCase();
    const normRole = String(role || 'SHIPPER').trim().toUpperCase();
    const nextPass = String(newPassword || '').trim();

    if (!isValidEmail(normEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (!nextPass || nextPass.length < 4) {
      return res.status(400).json({ error: 'New password must be at least 4 characters.' });
    }

    const account = await findUserPg(normEmail, normRole);
    if (!account) {
      return res.status(404).json({
        error: `No ${normRole} account found for ${normEmail}. Please create an account first.`,
      });
    }

    account.password = nextPass;
    if (name && String(name).trim()) account.name = String(name).trim();
    if (companyName && String(companyName).trim()) account.companyName = String(companyName).trim();
    if (phone && String(phone).trim()) {
      const p = formatUsPhone(phone);
      if (p) account.phone = p;
    }
    await upsertUserPg(account);

    return res.json({
      message: `Password reset successfully for ${normEmail} (${normRole}).`,
      user: {
        name: account.name,
        companyName: account.companyName,
        phone: account.phone,
        email: account.email,
        role: account.role,
        docs: account.docs,
        docsVerified: true,
      },
    });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Database error while resetting password.' });
  }
});

app.get('/api/stripe/demo-card', (_req, res) => {
  return res.json({
    ok: true,
    provider: 'STRIPE_DEMO',
    message: 'Use POST /api/stripe/demo-card with email, cardholderName, and cardInput to attach a demo card.',
  });
});

app.post('/api/stripe/demo-card', async (req, res) => {
  try {
    const {
      email = '',
      role = 'SHIPPER',
      cardholderName = '',
      cardInput = '',
    } = req.body || {};

    const normEmail = String(email || '').trim().toLowerCase();
    const normRole = String(role || 'SHIPPER').trim().toUpperCase();
    const cleanHolder = String(cardholderName || '').trim();
    const digits = String(cardInput || '').replace(/\D/g, '');

    if (!isValidEmail(normEmail)) {
      return res.status(400).json({ error: 'Valid account email is required.' });
    }
    if (!cleanHolder || digits.length < 4) {
      return res.status(400).json({
        error: 'Please enter cardholder name and at least 4 digits of a demo card.',
      });
    }

    const last4 = digits.slice(-4);
    const key = `${normRole}:${normEmail}`;
    const cardRecord = {
      provider: 'STRIPE_DEMO',
      role: normRole,
      email: normEmail,
      cardholderName: cleanHolder,
      last4,
      updatedAt: new Date().toISOString(),
    };
    await upsertPaymentMethodPg(key, cardRecord);

    return res.json({
      message: `Demo card ending in ${last4} attached to ${normRole}.`,
      card: cardRecord,
    });
  } catch (err) {
    console.error('Demo card error:', err);
    return res.status(500).json({ error: 'Database error saving demo card.' });
  }
});

app.get('/api/loads/search', async (req, res) => {
  try {
    const {
      role = '',
      email = '',
      q = '',
      origin = '',
      destination = '',
      status = '',
      equipmentType = '',
      minRate = '',
      maxRate = '',
      pickupDate = '',
      sortBy = 'newest',
    } = req.query || {};

    let account = null;
    let ownedUnits = new Set();
    let ownedDrivers = new Set();

    const normRole = String(role || '').trim().toUpperCase();
    const normEmail = String(email || '').trim().toLowerCase();

    if (normRole && normEmail && isValidEmail(normEmail)) {
      account = await findUserPg(normEmail, normRole);
      if (normRole === 'TRUCK_OWNER') {
        const ownerTrucks = await getTrucksByOwnerPg(normEmail);
        ownedUnits = new Set(ownerTrucks.map((t) => String(t.truckUnit || '').trim().toLowerCase()));
        ownedDrivers = new Set(ownerTrucks.map((t) => String(t.driverName || '').trim().toLowerCase()));
      }
    }

    const results = await searchLoadsPg({
      role: normRole,
      email: normEmail,
      accountCompany: account?.companyName || '',
      accountPhone: account?.phone || '',
      ownedUnits,
      ownedDrivers,
      q,
      origin,
      destination,
      status,
      equipmentType,
      minRate,
      maxRate,
      pickupDate,
      sortBy,
    });

    return res.json({
      count: results.length,
      loads: results,
    });
  } catch (err) {
    console.error('Search loads error:', err);
    return res.status(500).json({ error: 'Database error searching loads.' });
  }
});

app.get('/api/overview', async (req, res) => {
  try {
    const role = String(req.query.role || 'SHIPPER').trim().toUpperCase();
    const email = String(req.query.email || '').trim().toLowerCase();

    if (!isValidEmail(email)) {
      return res.status(401).json({
        error: 'Valid authenticated email is required.',
        loads: [],
        trucks: [],
        notifications: [],
        truckSizes,
      });
    }

    const account = await findUserPg(email, role);
    if (!account) {
      return res.status(403).json({
        error: 'Account not found for this portal.',
        loads: [],
        trucks: [],
        notifications: [],
        truckSizes,
      });
    }

    const ownerTrucks = role === 'TRUCK_OWNER' ? await getTrucksByOwnerPg(email) : [];
    const ownedUnits = new Set(
      ownerTrucks.map((t) => String(t.truckUnit || '').trim().toLowerCase())
    );
    const ownedDrivers = new Set(
      ownerTrucks.map((t) => String(t.driverName || '').trim().toLowerCase())
    );

    const scopedLoads = await searchLoadsPg({
      role,
      email,
      accountCompany: account.companyName || '',
      accountPhone: account.phone || '',
      ownedUnits,
      ownedDrivers,
      q: req.query.q || '',
      origin: req.query.origin || '',
      destination: req.query.destination || '',
      status: req.query.status || '',
      equipmentType: req.query.equipmentType || '',
      minRate: req.query.minRate || '',
      maxRate: req.query.maxRate || '',
      pickupDate: req.query.pickupDate || '',
      sortBy: req.query.sortBy || 'newest',
    });

    const scopedNotifs = await getNotificationsByOwnerPg(email);
    const demoCard = await getPaymentMethodPg(`${role}:${email}`);

    return res.json({
      truckSizes,
      market: { liveDieselPrice: 3.9 },
      loads: scopedLoads,
      trucks: ownerTrucks,
      notifications: scopedNotifs,
      demoCard,
    });
  } catch (err) {
    console.error('Overview error:', err);
    return res.status(500).json({ error: 'Database error loading overview.' });
  }
});

app.post('/api/auto-rate', async (req, res) => {
  const {
    origin,
    destination,
    role = 'SHIPPER',
    weightLbs = 32000,
    equipmentType = '53 ft Dry Van',
    loadMode = 'Full Load',
    dieselPrice = 3.9,
    miles: inputMiles = null,
    recalculateDistance = true,
    tollsUsd = null,
    weatherCode = 'clear',
    backhaulState = 'auto',
    corridorType = 'auto',
    pickupDate = '',
  } = req.body || {};
  if (!origin || !destination) {
    return res.status(400).json({ error: 'Origin and destination are required.' });
  }

  const routeData = await getValhallaTruckRouteData(origin, destination, equipmentType, weightLbs);
  const apiMiles =
    recalculateDistance !== false
      ? (routeData?.miles ?? (await getGoogleDistanceMiles(origin, destination)))
      : (Number(inputMiles) > 0 ? Number(inputMiles) : (routeData?.miles ?? (await getGoogleDistanceMiles(origin, destination))));

  return res.json({
    quote: computeQuote(origin, destination, role, weightLbs, equipmentType, loadMode, dieselPrice, apiMiles, {
      tollsUsd,
      weatherCode,
      backhaulState,
      corridorType,
      pickupDate,
    }),
  });
});

app.post('/api/loads', async (req, res) => {
  try {
    const {
      companyName = '',
      postedByEmail = '',
      postedByRole = 'SHIPPER',
      cargoItem = '',
      cargoType = '',
      origin = '',
      destination = '',
      pickupDate = '',
      pickupTime = '',
      weightLbs = 32000,
      equipmentType = '53 ft Dry Van',
      loadMode = 'Full Load',
      miles: inputMiles = null,
      recalculateDistance = true,
      tollsUsd = null,
      dieselPrice = 3.9,
      weatherCode = 'clear',
      backhaulState = 'auto',
      corridorType = 'auto',
      agreed = false,
    } = req.body || {};

    const normEmail = String(postedByEmail || '').trim().toLowerCase();
    const normRole = String(postedByRole || 'SHIPPER').trim().toUpperCase();

    if (!agreed) {
      return res.status(400).json({ error: 'Please confirm the load checkbox first.' });
    }
    if (!isValidEmail(normEmail) || !origin || !destination) {
      return res.status(400).json({ error: 'Valid email, origin, and destination are required.' });
    }

    const routeData = await getValhallaTruckRouteData(origin, destination, equipmentType, weightLbs);
    const apiMiles =
      recalculateDistance !== false
        ? (routeData?.miles ?? (await getGoogleDistanceMiles(origin, destination)))
        : (Number(inputMiles) > 0 ? Number(inputMiles) : (routeData?.miles ?? (await getGoogleDistanceMiles(origin, destination))));

    const q = computeQuote(origin, destination, normRole, weightLbs, equipmentType, loadMode, dieselPrice, apiMiles, {
      tollsUsd,
      weatherCode,
      backhaulState,
      corridorType,
      pickupDate,
    });
    const codeNum = Math.floor(100000 + Math.random() * 900000);
    const loadCode = `ZV-${codeNum}`;

    const isoDate = pickupDate || '2026-12-08';
    const parts = String(isoDate).split('-');
    const formattedDate =
      parts.length === 3 ? `${parts[1]}/${parts[2]}/${parts[0]}` : isoDate;

    const newLoad = {
      loadCode,
      companyName: String(companyName || normEmail.split('@')[0]).trim(),
      postedByEmail: normEmail,
      postedByRole: normRole,
      cargoItem: String(cargoItem || cargoType || 'General Freight').trim(),
      cargoType: String(cargoType || cargoItem || 'General Freight').trim(),
      origin: String(origin).trim(),
      destination: String(destination).trim(),
      pickupDate: isoDate,
      pickupDateIso: isoDate,
      pickupDateFormatted: formattedDate,
      pickupTime: String(pickupTime || '09:00').trim(),
      weightLbs: Number(weightLbs || 32000),
      equipmentType: String(equipmentType || '53 ft Dry Van').trim(),
      loadMode: String(loadMode || 'Full Load').trim(),
      miles: q.miles,
      kilometers: q.kilometers,
      tollsUsd: q.tollsUsd,
      weatherCondition: q.weatherLabel,
      seasonCondition: q.seasonLabel,
      backhaulCondition: q.backhaulLabel,
      corridorCondition: q.corridorLabel,
      dieselPricePerGal: q.dieselPrice,
      perMileRate: q.perMileRate,
      freightRateAmount: q.freightRateAmount,
      commissionPercent: q.commissionPercent,
      commissionAmount: q.commissionAmount,
      commissionRecipient: 'ZORVIKO_PLATFORM',
      totalRateAmount: q.totalRateAmount,
      carrierNetPayout: q.carrierNetPayout,
      laneReason: q.laneReason,
      status: 'NEW',
      acceptedByEmail: '',
      acceptedDriverCompany: '',
      acceptedByCompany: '',
      acceptedDriverName: '',
      acceptedDriverPhone: '',
      acceptedTruckUnit: '',
      trackingCity: String(origin).trim(),
      driverLocation: null,
      remainingMiles: q.miles,
      etaMins: routeData?.durationMins ?? null,
      lastTrackingUpdate: null,
      driverRestMode: false,
    };

    await upsertLoadPg(newLoad);
    liveTrackingCache.set(loadCode, newLoad);
    await insertNotificationPg({
      ownerEmail: normEmail,
      title: `Load ${loadCode} Created`,
      detail: `${newLoad.origin} → ${newLoad.destination} (${newLoad.equipmentType})`,
      time: new Date().toLocaleTimeString(),
    });

    return res.json({
      message: `Load ${loadCode} posted.`,
      load: newLoad,
    });
  } catch (err) {
    console.error('Create load error:', err);
    return res.status(500).json({ error: 'Database error creating load.' });
  }
});

app.post('/api/loads/:code/accept', async (req, res) => {
  try {
    const code = String(req.params.code || '').trim();
    const {
      driverCompanyName = '',
      acceptedByEmail = '',
      truckUnit = '',
      driverName = '',
      driverPhone = '',
      agreed = false,
    } = req.body || {};

    if (!agreed) {
      return res.status(400).json({ error: 'Please accept agreement terms.' });
    }
    const formattedPhone = formatUsPhone(driverPhone);
    if (!driverCompanyName || !formattedPhone) {
      return res.status(400).json({
        error: 'Driver Company Reference and a valid 10-digit US Driver Phone (e.g. (555) 123-4567) are required.',
      });
    }

    const target = await findLoadByCodePg(code);
    if (!target) {
      return res.status(404).json({ error: 'Load not found.' });
    }

    target.status = 'ACTIVE';
    target.acceptedByEmail = String(acceptedByEmail || '').trim().toLowerCase();
    target.acceptedDriverCompany = String(driverCompanyName).trim();
    target.acceptedByCompany = String(driverCompanyName).trim();
    target.acceptedDriverName = String(driverName || 'Assigned Driver').trim();
    target.acceptedDriverPhone = formattedPhone;
    target.acceptedTruckUnit = String(truckUnit || 'ZV-1023').trim();

    await upsertLoadPg(target);
    liveTrackingCache.set(String(target.loadCode || code).toUpperCase(), target);

    if (target.postedByEmail) {
      await insertNotificationPg({
        ownerEmail: target.postedByEmail,
        title: `Order ${code} Accepted`,
        detail: `${target.acceptedDriverName} (${target.acceptedDriverCompany}, Truck: ${target.acceptedTruckUnit}, Phone: ${target.acceptedDriverPhone})`,
        time: new Date().toLocaleTimeString(),
      });
    }
    if (target.acceptedByEmail) {
      await insertNotificationPg({
        ownerEmail: target.acceptedByEmail,
        title: `Order ${code} Confirmed`,
        detail: `${target.companyName} • ${target.origin} → ${target.destination}`,
        time: new Date().toLocaleTimeString(),
      });
    }

    return res.json({
      message: `Order ${code} accepted.`,
      load: target,
    });
  } catch (err) {
    console.error('Accept load error:', err);
    return res.status(500).json({ error: 'Database error accepting load.' });
  }
});

app.patch('/api/driver/company', async (req, res) => {
  try {
    const { email = '', companyName = '', removedFromCompany = false } = req.body || {};
    const normEmail = String(email || '').trim().toLowerCase();
    const user = await findUserPg(normEmail, 'DRIVER');
    if (!user) {
      return res.status(404).json({ error: 'Driver account not found.' });
    }
    user.companyName = removedFromCompany
      ? 'UNASSIGNED'
      : String(companyName || 'UNASSIGNED').trim();
    await upsertUserPg(user);

    return res.json({
      message: `Company reference updated to ${user.companyName}.`,
      user,
    });
  } catch (err) {
    console.error('Update driver company error:', err);
    return res.status(500).json({ error: 'Database error updating driver company.' });
  }
});

app.post('/api/trucks', async (req, res) => {
  try {
    const {
      ownerCompany = '',
      ownerEmail = '',
      truckUnit = '',
      equipmentType = '53 ft Dry Van',
      driverName = '',
      driverPhone = '',
      currentCity = '',
      preferredRoute = '',
      restMode = false,
    } = req.body || {};

    const normEmail = String(ownerEmail || '').trim().toLowerCase();
    const formattedPhone = driverPhone ? formatUsPhone(driverPhone) : '';
    if (driverPhone && !formattedPhone) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit US driver phone number.' });
    }
    if (!isValidEmail(normEmail) || !truckUnit || !driverName) {
      return res.status(400).json({ error: 'Valid owner email, truck #, and driver name are required.' });
    }

    const entry = {
      ownerCompany: String(ownerCompany || normEmail.split('@')[0]).trim(),
      ownerEmail: normEmail,
      truckUnit: String(truckUnit).trim(),
      equipmentType: String(equipmentType).trim(),
      driverName: String(driverName).trim(),
      driverPhone: formattedPhone || '',
      currentCity: String(currentCity).trim(),
      preferredRoute: String(preferredRoute).trim(),
      restMode: Boolean(restMode),
    };
    await insertTruckPg(entry);

    return res.json({
      message: `Truck ${entry.truckUnit} saved.`,
      truck: entry,
    });
  } catch (err) {
    console.error('Save truck error:', err);
    return res.status(500).json({ error: 'Database error saving truck.' });
  }
});

app.get('/api/receipt/:code', async (req, res) => {
  try {
    const code = String(req.params.code || '').trim();
    const role = String(req.query.role || '').trim().toUpperCase();
    const found = await findLoadByCodePg(code);
    if (!found) {
      return res.status(404).json({ error: `No receipt found for code ${code}.` });
    }

    const baseFreight = Number(found.carrierNetPayout || found.freightRateAmount || 0);
    const effectiveRole = role || String(found.postedByRole || 'SHIPPER').toUpperCase();
    const isCarrierSide = effectiveRole === 'DRIVER' || effectiveRole === 'TRUCK_OWNER';

    const commissionPercent = isCarrierSide ? 0 : getCommissionPercentByRole(effectiveRole);
    const commissionAmount = isCarrierSide
      ? 0
      : Number(((baseFreight * commissionPercent) / 100).toFixed(2));
    const totalRateAmount = isCarrierSide
      ? baseFreight
      : Number((baseFreight + commissionAmount).toFixed(2));

    return res.json({
      receipt: {
        loadCode: found.loadCode,
        companyName: found.companyName,
        postedByEmail: found.postedByEmail,
        postedByRole: found.postedByRole,
        cargoItem: found.cargoItem,
        origin: found.origin,
        destination: found.destination,
        pickupDateFormatted: found.pickupDateFormatted,
        pickupTime: found.pickupTime,
        weightLbs: found.weightLbs,
        equipmentType: found.equipmentType,
        loadMode: found.loadMode,
        miles: found.miles,
        kilometers: found.kilometers,
        status: found.status,
        acceptedDriverName: found.acceptedDriverName,
        acceptedDriverCompany: found.acceptedDriverCompany,
        acceptedDriverPhone: found.acceptedDriverPhone,
        acceptedTruckUnit: found.acceptedTruckUnit,
        freightRateAmount: baseFreight,
        carrierNetPayout: baseFreight,
        commissionPercent,
        commissionAmount,
        commissionRecipient: 'ZORVIKO_PLATFORM',
        totalRateAmount,
        paymentReference: {
          statementNote: `${found.loadCode}: Shipper (${found.companyName}) • Route (${found.origin} → ${found.destination}) • Driver (${found.acceptedDriverName || 'Pending'} / ${found.acceptedDriverCompany || 'Pending'}).`,
        },
      },
    });
  } catch (err) {
    console.error('Receipt error:', err);
    return res.status(500).json({ error: 'Database error fetching receipt.' });
  }
});

initPostgres()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`ZORVIKO server running on http://localhost:${PORT} (PostgreSQL connected)`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize PostgreSQL:', err);
    process.exit(1);
  });
