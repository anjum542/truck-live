const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@zorviko.com';
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'ZorvikoAdmin2026';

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

const BASE_DIESEL_PRICE = 3.00;
const TRUCK_MPG = 6.0;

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

const ROLE_CONFIG = {
  SHIPPER: {
    subscriptionFee: 99,
    baseCommissionPercent: 10,
    promoCommissionPercent: 7,
  },
  BROKER: {
    subscriptionFee: 79,
    baseCommissionPercent: 5,
    promoCommissionPercent: 3,
  },
  TRUCK_OWNER: {
    subscriptionFee: 49,
    baseCommissionPercent: 10,
    promoCommissionPercent: 7,
    freeMonthsAfterSub: 3,
  },
  DRIVER: {
    subscriptionFee: 0,
    baseCommissionPercent: 10,
    promoCommissionPercent: 7,
    leaderboard: { first: 5000, second: 3000, third: 2000, totalPool: 10000 },
  },
};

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
    return `Shipper Offer ($99 one-time pre-launch sub): Commission reduced from 10% to 7% (3% off), plus 0% commission on 3 loads when you add/refer another Shipper or Broker. ${timingNote} All subscription fees are non-refundable once activated.`;
  }
  if (role === 'BROKER') {
    return `Broker Offer ($79 one-time pre-launch sub): Commission reduced from 5% to 3% (2% off), plus 0% commission on 3 loads when you add/refer another Shipper or Broker. ${timingNote} All subscription fees are non-refundable once activated.`;
  }
  if (role === 'TRUCK_OWNER') {
    return `Truck Owner Offer ($49 one-time pre-launch sub): Subscription gives your trucks $0 load fee for 3 months. ${timingNote} All subscription fees are non-refundable once activated.`;
  }
  return `Driver Offer ($10,000 Leaderboard): Registrations must be completed BEFORE launch. Top 3 winners: 1st = $5,000, 2nd = $3,000, 3rd = $2,000. ${timingNote} Non-refundable subscription rules apply where relevant.`;
}

function extractStateCode(locationStr, fallbackState) {
  if (fallbackState && /^[A-Za-z]{2}$/.test(String(fallbackState).trim())) {
    return String(fallbackState).trim().toUpperCase();
  }
  const match = String(locationStr || '').match(/,\s*([A-Za-z]{2})\b/);
  return match ? match[1].toUpperCase() : 'TX';
}

function getLiveDieselPrice() {
  return 3.90;
}

function calculateFuelSurcharge(currentDieselPrice) {
  if (currentDieselPrice > BASE_DIESEL_PRICE) {
    return Number(((currentDieselPrice - BASE_DIESEL_PRICE) / TRUCK_MPG).toFixed(2));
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

const state = {
  isLaunched: false,
  launchedAt: null,
  brand: {
    name: BRAND_NAME,
    tagline: BRAND_TAGLINE,
    subtitle: BRAND_SUBTITLE,
    footerSlogan: 'Move More. Earn More.',
  },
  market: {
    baseDieselPrice: BASE_DIESEL_PRICE,
    truckMpg: TRUCK_MPG,
    zoneMultipliers: ZONE_MULTIPLIERS,
    driverLeaderboard: { first: 5000, second: 3000, third: 2000, totalPool: 10000 },
    truckOwnerFreeMonths: 3,
    promoMonthsAfterLaunch: 3,
    oneTimePreLaunchOnly: true,
    nonRefundablePolicy: NON_REFUNDABLE_POLICY,
  },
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
      miles: 887,
      kilometers: 1427,
      fuelPricePerGal: 3.90,
      perMileRate: 2.10,
      freightRateAmount: 1862.70,
      commissionPercent: 7,
      commissionAmount: 130.39,
      totalRateAmount: 1993.09,
      carrierNetPayout: 1862.70,
      rateMessage: 'Dynamic Market Rate Applied',
      status: 'ACTIVE',
      driverRestMode: false,
      trackingCity: 'Birmingham, AL',
      acceptedTruckUnit: 'ZV-1023',
      acceptedDriverName: 'Ahmed Khan',
      acceptedDriverPhone: '+1-555-0192',
      createdAt: new Date().toISOString(),
    },
    {
      loadCode: 'ZV-784599',
      companyName: 'Delta Grain Co.',
      postedByEmail: 'orders@deltagrain.example',
      postedByRole: 'BROKER',
      cargoItem: 'Rice',
      cargoType: 'Rice',
      origin: 'Houston, TX',
      destination: 'Memphis, TN',
      pickupDate: '2026-12-07',
      pickupTime: '10:30',
      monthKey: '2026-12',
      weightLbs: 42000,
      equipmentType: '53 ft Dry Van',
      loadMode: 'Standard',
      miles: 586,
      kilometers: 943,
      fuelPricePerGal: 3.90,
      perMileRate: 1.85,
      freightRateAmount: 1084.10,
      commissionPercent: 3,
      commissionAmount: 32.52,
      totalRateAmount: 1116.62,
      carrierNetPayout: 1084.10,
      rateMessage: 'Dynamic Market Rate Applied',
      status: 'NEW',
      driverRestMode: false,
      trackingCity: 'Houston, TX',
      createdAt: new Date().toISOString(),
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

function addNotification(title, detail, playSound = false) {
  const nextId = state.notifications.length ? state.notifications[0].id + 1 : 1;
  state.notifications.unshift({
    id: nextId,
    title,
    detail,
    time: new Date().toLocaleTimeString(),
    playSound,
  });
  state.notifications = state.notifications.slice(0, 30);
}

function estimateRouteMetrics(origin, destination) {
  const hash = crypto.createHash('sha256').update(`${origin}|${destination}`).digest('hex');
  const num = parseInt(hash.slice(0, 6), 16);
  const miles = 120 + (num % 1480);
  const kilometers = Math.round(miles * 1.60934);
  return { miles, kilometers };
}

function isTruckOwnerFeeFree(ownerUser) {
  if (!ownerUser || ownerUser.role !== 'TRUCK_OWNER' || !ownerUser.subscriptionActive) {
    return false;
  }
  if (!ownerUser.freeMonthsExpiresAt) return true;
  return Date.now() <= Number(ownerUser.freeMonthsExpiresAt);
}

function getEffectiveCommissionPercent(role, posterUser) {
  const cfg = ROLE_CONFIG[role] || ROLE_CONFIG.SHIPPER;
  const offersActive = !state.isLaunched || isPostLaunchPromoActive(state);

  if (offersActive && posterUser && posterUser.subscriptionActive && posterUser.zeroCommissionLoadsRemaining > 0) {
    return 0;
  }
  if (offersActive && posterUser && posterUser.subscriptionActive) {
    return cfg.promoCommissionPercent;
  }
  return cfg.baseCommissionPercent;
}

function computeLoadQuote({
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
  const { miles, kilometers } = estimateRouteMetrics(origin, destination);
  const lbs = Math.max(1, Number(weightLbs || 30000));
  const equip = equipmentType || '53 ft Dry Van';
  const origCode = extractStateCode(origin, originState);
  const destCode = extractStateCode(destination, destState);
  const liveDiesel = getLiveDieselPrice();

  let freightRateAmount;
  let perMileRate;
  let rateMessage;

  if (miles <= 150) {
    freightRateAmount = 400.00;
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
    origin,
    destination,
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
      email: d.email,
      registrationsCount: Number(d.registrationsCount || 0),
    }))
    .sort((a, b) => b.registrationsCount - a.registrationsCount);

  const prizes = [5000, 3000, 2000];
  return drivers.map((d, idx) => ({
    rank: idx + 1,
    name: d.name,
    email: d.email,
    registrationsCount: d.registrationsCount,
    prizeAmount: idx < 3 ? prizes[idx] : 0,
  }));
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

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/overview') {
      return sendJson(res, 200, {
        isLaunched: state.isLaunched,
        launchedAt: state.launchedAt,
        promoActive: isPostLaunchPromoActive(state),
        brand: state.brand,
        market: state.market,
        truckSizes: TRUCK_SIZES,
        quotas: ROLE_CONFIG,
        driverLeaderboard: getDriverLeaderboard(),
        loads: state.loads,
        trucks: state.trucks,
        notifications: state.notifications,
        users: state.users.map((u) => ({
          name: u.name,
          email: u.email,
          phone: u.phone || '',
          companyName: u.companyName,
          role: u.role,
          verificationStatus: u.verificationStatus,
          referralCode: u.referralCode,
          subscriptionFee: u.subscriptionFee,
          subscriptionActive: u.subscriptionActive,
          freeMonthsRemaining: u.freeMonthsRemaining || 0,
          zeroCommissionLoadsRemaining: u.zeroCommissionLoadsRemaining || 0,
          registrationsCount: u.registrationsCount || 0,
        })),
      });
    }

    if (req.method === 'POST' && pathname === '/api/auto-rate') {
      const body = await parseJsonBody(req);
      const role = ROLE_CONFIG[body.role] ? body.role : 'SHIPPER';
      const posterUser = state.users.find(
        (u) => u.email && body.postedByEmail && u.email.toLowerCase() === String(body.postedByEmail).toLowerCase()
      );
      const quote = computeLoadQuote({ ...body, role, posterUser });
      return sendJson(res, 200, { quote });
    }

    if (req.method === 'POST' && pathname === '/api/auth/account') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email) return sendJson(res, 400, { error: 'Email is required.' });

      if (body.mode === 'LOGIN') {
        const existing = state.users.find((u) => u.email === email);
        if (!existing) return sendJson(res, 404, { error: 'Account not found. Please sign up first.' });
        existing.verificationStatus = 'AUTO_VERIFIED';
        existing.offerSummary = getRoleOffer(existing.role, state);
        return sendJson(res, 200, {
          message: `Signed in as ${existing.name} (${existing.role}) • Documents Auto-Verified. ${NON_REFUNDABLE_POLICY}`,
          user: existing,
        });
      }

      const role = ROLE_CONFIG[body.role] ? body.role : 'SHIPPER';
      const cfg = ROLE_CONFIG[role];
      const refCodeInput = String(body.refCode || '').trim().toUpperCase();
      let zeroCommissionLoadsRemaining = 0;

      if (!state.isLaunched && refCodeInput) {
        const referrer = state.users.find((u) => u.referralCode === refCodeInput);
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

      const newUser = {
        name: String(body.name || 'ZORVIKO Member').trim(),
        companyName: String(body.companyName || 'Logistics Partner').trim(),
        phone: String(body.phone || '').trim(),
        email,
        role,
        verificationStatus: 'AUTO_VERIFIED',
        referralCode: `ZV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        subscriptionFee: state.isLaunched ? 0 : cfg.subscriptionFee,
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

      return sendJson(res, 200, {
        message: `Account Auto-Verified for ${newUser.name} (${newUser.role}) — Pre-launch fee: $${newUser.subscriptionFee}. ${NON_REFUNDABLE_POLICY}`,
        user: newUser,
      });
    }

    if (req.method === 'POST' && pathname === '/api/driver/log-registration') {
      const body = await parseJsonBody(req);
      if (state.isLaunched) {
        return sendJson(res, 400, {
          error: 'Pre-launch registration competition closed once the platform launched (LIVE).',
        });
      }
      const driverEmail = String(body.driverEmail || '').trim().toLowerCase();
      const driver = state.users.find((u) => u.email === driverEmail && u.role === 'DRIVER');
      if (!driver) return sendJson(res, 404, { error: 'Driver account not found.' });

      driver.registrationsCount = Number(driver.registrationsCount || 0) + 1;
      addNotification(
        'Driver Registration Logged',
        `${driver.name} now has ${driver.registrationsCount} pre-launch registration(s).`
      );
      return sendJson(res, 200, {
        message: `Pre-launch registration counted for ${driver.name} (Total: ${driver.registrationsCount}).`,
        user: driver,
        leaderboard: getDriverLeaderboard(),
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
      const user = state.users.find((u) => u.email === email);
      if (!user) return sendJson(res, 404, { error: 'User account not found.' });

      const feeAmount = ROLE_CONFIG[user.role] ? ROLE_CONFIG[user.role].subscriptionFee : 0;
      user.cardLast4 = String(body.cardNumber || '').replace(/\D/g, '').slice(-4) || '4242';
      user.subscriptionFee = feeAmount;
      user.subscriptionActive = true;
      if (user.role === 'TRUCK_OWNER') {
        user.freeMonthsRemaining = 3;
        user.freeMonthsExpiresAt = Date.now() + 90 * 24 * 60 * 60 * 1000;
      }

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
      const role = ROLE_CONFIG[body.postedByRole] ? body.postedByRole : 'SHIPPER';
      const posterEmail = String(body.postedByEmail || '').trim().toLowerCase();
      const posterUser = state.users.find((u) => u.email === posterEmail);

      const quote = computeLoadQuote({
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
        origin: String(body.origin).trim(),
        destination: String(body.destination).trim(),
        pickupDate: pDate,
        pickupTime: String(body.pickupTime || '').trim(),
        monthKey,
        weightLbs: quote.weightLbs,
        equipmentType: quote.equipmentType,
        loadMode: quote.loadMode,
        miles: quote.miles,
        kilometers: quote.kilometers,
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
        trackingCity: String(body.origin).trim(),
        createdAt: new Date().toISOString(),
      };

      state.loads.unshift(loadRecord);
      addNotification(
        `New Load Posted (${loadCode})`,
        `${loadRecord.cargoItem} • ${loadRecord.origin} → ${loadRecord.destination} • Pickup ${loadRecord.pickupDate} ${loadRecord.pickupTime}`,
        true
      );

      return sendJson(res, 200, {
        message: `Load ${loadCode} posted (${loadRecord.cargoItem} • Total $${loadRecord.totalRateAmount.toFixed(2)}).`,
        load: loadRecord,
      });
    }

    const acceptMatch = pathname.match(/^\/api\/loads\/([^/]+)\/accept$/);
    if (req.method === 'POST' && acceptMatch) {
      const code = decodeURIComponent(acceptMatch[1]);
      const body = await parseJsonBody(req);
      if (!body.agreed) {
        return sendJson(res, 400, { error: 'Please agree before accepting the load.' });
      }
      const load = state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      const carrierEmail = String(body.acceptedByEmail || '').trim().toLowerCase();
      const carrierUser = state.users.find((u) => u.email === carrierEmail);
      const driverPhone = String(body.driverPhone || (carrierUser && carrierUser.phone) || '').trim();
      if (!driverPhone) {
        return sendJson(res, 400, { error: 'Driver phone number is required so it is sent when order is accepted.' });
      }

      load.status = 'ACTIVE';
      load.acceptedByCompany = String(body.acceptedByCompany || (carrierUser && carrierUser.companyName) || 'Carrier Fleet').trim();
      load.acceptedByEmail = carrierEmail;
      load.acceptedTruckUnit = String(body.truckUnit || 'ZV-1023').trim();
      load.acceptedDriverName = String(body.driverName || (carrierUser && carrierUser.name) || 'Assigned Driver').trim();
      load.acceptedDriverPhone = driverPhone;
      load.carrierNetPayout = load.freightRateAmount;

      addNotification(
        `Order Accepted • Driver Phone Sent (${load.loadCode})`,
        `${load.acceptedDriverName} (${load.acceptedTruckUnit}) • Driver Phone: ${load.acceptedDriverPhone} • ${load.origin} → ${load.destination}`,
        true
      );

      return sendJson(res, 200, {
        message: `Order ${load.loadCode} accepted. Driver phone ${load.acceptedDriverPhone} sent with Truck ${load.acceptedTruckUnit} & Driver ${load.acceptedDriverName}.`,
        driverPhoneSent: load.acceptedDriverPhone,
        load,
      });
    }

    const locMatch = pathname.match(/^\/api\/loads\/([^/]+)\/location$/);
    if (req.method === 'PATCH' && locMatch) {
      const code = decodeURIComponent(locMatch[1]);
      const body = await parseJsonBody(req);
      const load = state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      if (typeof body.driverRestMode === 'boolean') load.driverRestMode = body.driverRestMode;
      if (body.trackingCity) load.trackingCity = String(body.trackingCity).trim();
      return sendJson(res, 200, { message: 'Tracking updated.', load });
    }

    const compMatch = pathname.match(/^\/api\/loads\/([^/]+)\/complete$/);
    if (req.method === 'POST' && compMatch) {
      const code = decodeURIComponent(compMatch[1]);
      const load = state.loads.find((l) => l.loadCode === code);
      if (!load) return sendJson(res, 404, { error: 'Load not found.' });

      load.status = 'DELIVERED';
      addNotification(`Load Delivered (${load.loadCode})`, `${load.cargoItem} delivered to ${load.destination}.`);
      return sendJson(res, 200, { message: `Load ${load.loadCode} marked as DELIVERED.`, load });
    }

    if (req.method === 'POST' && pathname === '/api/trucks') {
      const body = await parseJsonBody(req);
      const ownerEmail = String(body.ownerEmail || '').trim().toLowerCase();
      const ownerUser = state.users.find((u) => u.email === ownerEmail);
      const feeFreeEligible = isTruckOwnerFeeFree(ownerUser);

      const truck = {
        ownerCompany: String(body.ownerCompany).trim(),
        ownerEmail,
        truckUnit: String(body.truckUnit).trim(),
        equipmentType: String(body.equipmentType || '53 ft Dry Van').trim(),
        driverName: String(body.driverName).trim(),
        driverPhone: String(body.driverPhone || '').trim(),
        currentCity: String(body.currentCity || '').trim(),
        feeFree3Months: feeFreeEligible,
      };
      state.trucks.push(truck);
      return sendJson(res, 200, {
        message: feeFreeEligible
          ? `Truck ${truck.truckUnit} added with $0 load fee for 3 months (subscribed Truck Owner).`
          : `Truck ${truck.truckUnit} added.`,
        truck,
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/login') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const passcode = String(body.passcode || '').trim();
      if (email !== ADMIN_EMAIL.toLowerCase() || passcode !== ADMIN_PASSCODE) {
        return sendJson(res, 401, { error: 'Invalid admin email or access code.' });
      }
      return sendJson(res, 200, { ok: true, message: 'Admin unlocked.' });
    }

    if (req.method === 'POST' && pathname === '/api/admin/launch') {
      const body = await parseJsonBody(req);
      if (String(body.passcode || '').trim() !== ADMIN_PASSCODE) {
        return sendJson(res, 401, { error: 'Unauthorized.' });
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
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, () => {
  console.log(`${BRAND_NAME} server running on http://localhost:${PORT}`);
});
