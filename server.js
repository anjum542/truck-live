const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@truckgo.com';
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'TruckGoAdmin2026';

const NON_REFUNDABLE_POLICY =
  'All subscription fees are non-refundable once activated. You may cancel future renewals at any time before the next billing cycle.';

const TRUCK_SIZES = [
  '53 ft Dry Van',
  '53 ft Refrigerated (Reefer)',
  '48 ft Flatbed',
  '26 ft Box Truck',
  'Hotshot / Gooseneck',
];

const ROLE_CONFIG = {
  SHIPPER: {
    offerSummary: `Refer another Shipper or Broker and get 0% commission on 3 loads. ${NON_REFUNDABLE_POLICY}`,
    subscriptionFee: 49,
    commissionPercent: 10,
    carrierFeeUnder200Km: 0,
    carrierFeeOver200Km: 0,
    requiredDocs: ['Business Registration / EIN', 'Facility Pickup Contact'],
  },
  BROKER: {
    offerSummary: `Refer another Shipper or Broker and get 0% commission on 3 loads. ${NON_REFUNDABLE_POLICY}`,
    subscriptionFee: 79,
    commissionPercent: 10,
    carrierFeeUnder200Km: 0,
    carrierFeeOver200Km: 0,
    requiredDocs: ['FMCSA / MC Authority Info', 'Surety Bond / Dispatch Details'],
  },
  TRUCK_OWNER: {
    offerSummary: `Fee-free load benefit applies once your subscription is active. ${NON_REFUNDABLE_POLICY}`,
    subscriptionFee: 39,
    commissionPercent: 0,
    carrierFeeUnder200Km: 2,
    carrierFeeOver200Km: 5,
    requiredDocs: ['DOT / Fleet Registration', 'Commercial Insurance Proof'],
  },
  DRIVER: {
    offerSummary: `Your driver portal offer is shown here. ${NON_REFUNDABLE_POLICY}`,
    subscriptionFee: 0,
    commissionPercent: 0,
    carrierFeeUnder200Km: 2,
    carrierFeeOver200Km: 5,
    requiredDocs: ['CDL License', 'Assigned Truck / Fleet Link'],
  },
};

const state = {
  isLaunched: false,
  market: {
    maxAdvanceDays: 30,
    carrierFeeUnder200Km: 2,
    carrierFeeOver200Km: 5,
    nonRefundablePolicy: NON_REFUNDABLE_POLICY,
  },
  users: [],
  trucks: [],
  loads: [
    {
      loadCode: 'TG-784562',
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
      fuelPricePerGal: 3.62,
      freightRateAmount: 2800,
      commissionPercent: 10,
      commissionAmount: 280,
      totalRateAmount: 3080,
      carrierPlatformFee: 0,
      carrierNetPayout: 2800,
      status: 'ACTIVE',
      driverRestMode: false,
      trackingCity: 'Birmingham, AL',
      acceptedTruckUnit: 'TG-1023',
      acceptedDriverName: 'Ahmed Khan',
      acceptedDriverPhone: '555-0192',
      createdAt: new Date().toISOString(),
    },
    {
      loadCode: 'TG-784599',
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
      fuelPricePerGal: 3.58,
      freightRateAmount: 1950,
      commissionPercent: 10,
      commissionAmount: 195,
      totalRateAmount: 2145,
      carrierPlatformFee: 0,
      carrierNetPayout: 1950,
      status: 'NEW',
      driverRestMode: false,
      trackingCity: 'Houston, TX',
      createdAt: new Date().toISOString(),
    },
  ],
  messages: {},
  notifications: [
    {
      id: 1,
      title: 'Launch Mode Active',
      detail: `Platform is in Launch Mode. ${NON_REFUNDABLE_POLICY}`,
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
  const miles = 220 + (num % 1450);
  const kilometers = Math.round(miles * 1.60934);
  return { miles, kilometers };
}

function computeLoadQuote({
  origin,
  destination,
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
  const baseRatePerMile = equipmentType && equipmentType.includes('Refrigerated') ? 3.25 : 2.85;
  const modeMultiplier = loadMode === 'Expedited' ? 1.15 : loadMode === 'Return' ? 0.92 : 1.0;
  const freightRateAmount = Number((miles * baseRatePerMile * modeMultiplier).toFixed(2));

  let commissionPercent = (ROLE_CONFIG[role] && ROLE_CONFIG[role].commissionPercent) ?? 10;
  if (posterUser && posterUser.zeroCommissionLoadsRemaining > 0) {
    commissionPercent = 0;
  }

  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));

  let carrierPlatformFee = 0;
  if (!posterUser || !posterUser.subscriptionActive) {
    carrierPlatformFee = kilometers < 200 ? 2 : 5;
  }
  const carrierNetPayout = Number(Math.max(0, freightRateAmount - carrierPlatformFee).toFixed(2));

  return {
    origin,
    destination,
    cargoItem: cargoItem || 'General Freight',
    pickupDate: pickupDate || '',
    pickupTime: pickupTime || '',
    weightLbs: lbs,
    equipmentType: equipmentType || '53 ft Dry Van',
    loadMode: loadMode || 'Standard',
    miles,
    kilometers,
    fuelPricePerGal: 3.62,
    freightRateAmount,
    commissionPercent,
    commissionAmount,
    totalRateAmount,
    carrierPlatformFee,
    carrierNetPayout,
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
        market: state.market,
        truckSizes: TRUCK_SIZES,
        quotas: ROLE_CONFIG,
        loads: state.loads,
        trucks: state.trucks,
        notifications: state.notifications,
        users: state.users.map((u) => ({
          name: u.name,
          email: u.email,
          companyName: u.companyName,
          role: u.role,
          referralCode: u.referralCode,
          subscriptionActive: u.subscriptionActive,
          zeroCommissionLoadsRemaining: u.zeroCommissionLoadsRemaining,
          driverBonusEarned: u.driverBonusEarned,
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
        return sendJson(res, 200, {
          message: `Signed in as ${existing.name} (${existing.role}). ${NON_REFUNDABLE_POLICY}`,
          user: existing,
        });
      }

      const role = ROLE_CONFIG[body.role] ? body.role : 'SHIPPER';
      const cfg = ROLE_CONFIG[role];
      const refCodeInput = String(body.refCode || '').trim().toUpperCase();
      let zeroCommissionLoadsRemaining = 0;

      if (refCodeInput && (role === 'SHIPPER' || role === 'BROKER')) {
        const referrer = state.users.find(
          (u) => u.referralCode === refCodeInput && (u.role === 'SHIPPER' || u.role === 'BROKER')
        );
        if (referrer) {
          zeroCommissionLoadsRemaining = 3;
          referrer.zeroCommissionLoadsRemaining = (referrer.zeroCommissionLoadsRemaining || 0) + 3;
          addNotification(
            'Shipper/Broker Referral Applied',
            `${email} joined via ${referrer.email} — 0% commission unlocked for 3 loads.`
          );
        }
      }

      const newUser = {
        name: String(body.name || 'TruckGo Member').trim(),
        companyName: String(body.companyName || 'Logistics Partner').trim(),
        email,
        role,
        verificationStatus: 'VERIFIED',
        referralCode: `TG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        subscriptionFee: cfg.subscriptionFee,
        subscriptionActive: false,
        commissionPercent: cfg.commissionPercent,
        carrierFeeUnder200Km: cfg.carrierFeeUnder200Km,
        carrierFeeOver200Km: cfg.carrierFeeOver200Km,
        zeroCommissionLoadsRemaining,
        driverBonusEarned: 0,
        offerSummary: cfg.offerSummary,
        docs: String(body.docs || '').trim(),
      };

      const idx = state.users.findIndex((u) => u.email === email);
      if (idx >= 0) state.users[idx] = { ...state.users[idx], ...newUser };
      else state.users.push(newUser);

      return sendJson(res, 200, {
        message: `Account ready for ${newUser.name} (${newUser.role}). ${NON_REFUNDABLE_POLICY}`,
        user: newUser,
      });
    }

    if (req.method === 'POST' && pathname === '/api/billing/attach-card') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const user = state.users.find((u) => u.email === email);
      if (!user) return sendJson(res, 404, { error: 'User account not found.' });

      user.cardLast4 = String(body.cardNumber || '').replace(/\D/g, '').slice(-4) || '4242';
      user.subscriptionActive = true;
      return sendJson(res, 200, {
        message: `Card ending in ${user.cardLast4} attached & subscription activated. ${NON_REFUNDABLE_POLICY}`,
        user,
      });
    }

    if (req.method === 'POST' && pathname === '/api/loads') {
      const body = await parseJsonBody(req);
      if (!body.agreed) {
        return sendJson(res, 400, { error: 'Please agree to the Freight Rate, Commission, and Total Amount.' });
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

      if (posterUser && posterUser.zeroCommissionLoadsRemaining > 0 && quote.commissionPercent === 0) {
        posterUser.zeroCommissionLoadsRemaining -= 1;
      }

      const loadCode = `TG-${Math.floor(100000 + Math.random() * 900000)}`;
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
        freightRateAmount: quote.freightRateAmount,
        commissionPercent: quote.commissionPercent,
        commissionAmount: quote.commissionAmount,
        totalRateAmount: quote.totalRateAmount,
        carrierPlatformFee: quote.carrierPlatformFee,
        carrierNetPayout: quote.carrierNetPayout,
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

      load.status = 'ACTIVE';
      load.acceptedByCompany = String(body.acceptedByCompany || 'Carrier Fleet').trim();
      load.acceptedTruckUnit = String(body.truckUnit || 'TG-1023').trim();
      load.acceptedDriverName = String(body.driverName || 'Assigned Driver').trim();
      load.acceptedDriverPhone = String(body.driverPhone || 'On File').trim();

      addNotification(
        `Load Accepted (${load.loadCode})`,
        `${load.acceptedDriverName} (${load.acceptedTruckUnit}) accepted ${load.cargoItem} (${load.origin} → ${load.destination}).`,
        true
      );

      return sendJson(res, 200, {
        message: `Load ${load.loadCode} accepted. Truck ${load.acceptedTruckUnit} & Driver ${load.acceptedDriverName} assigned.`,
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
      const truck = {
        ownerCompany: String(body.ownerCompany).trim(),
        ownerEmail: String(body.ownerEmail).trim().toLowerCase(),
        truckUnit: String(body.truckUnit).trim(),
        equipmentType: String(body.equipmentType || '53 ft Dry Van').trim(),
        driverName: String(body.driverName).trim(),
        currentCity: String(body.currentCity || '').trim(),
      };
      state.trucks.push(truck);
      return sendJson(res, 200, { message: `Truck ${truck.truckUnit} added.`, truck });
    }

    if (req.method === 'POST' && pathname === '/api/messages') {
      const body = await parseJsonBody(req);
      const code = String(body.loadCode || '').trim().toUpperCase();
      if (!code || !body.messageText) {
        return sendJson(res, 400, { error: 'Load code and message text are required.' });
      }
      if (!state.messages[code]) state.messages[code] = [];
      state.messages[code].push({
        senderName: String(body.senderName || 'User').trim(),
        senderRole: String(body.senderRole || 'USER').trim(),
        messageText: String(body.messageText).trim(),
        time: new Date().toLocaleTimeString(),
      });
      return sendJson(res, 200, { message: 'Message sent.' });
    }

    const msgGetMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
    if (req.method === 'GET' && msgGetMatch) {
      const code = decodeURIComponent(msgGetMatch[1]).trim().toUpperCase();
      return sendJson(res, 200, { messages: state.messages[code] || [] });
    }

    if (req.method === 'POST' && pathname === '/api/admin/login') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const passcode = String(body.passcode || '').trim();
      if (email !== ADMIN_EMAIL.toLowerCase() || passcode !== ADMIN_PASSCODE) {
        return sendJson(res, 401, { error: 'Invalid admin email or passcode.' });
      }
      return sendJson(res, 200, { ok: true, message: 'Admin unlocked.' });
    }

    if (req.method === 'POST' && pathname === '/api/admin/launch') {
      const body = await parseJsonBody(req);
      if (String(body.passcode || '').trim() !== ADMIN_PASSCODE) {
        return sendJson(res, 401, { error: 'Unauthorized.' });
      }
      state.isLaunched = Boolean(body.isLaunched);
      addNotification(
        'Launch Status Changed',
        `Platform is now ${state.isLaunched ? 'LIVE' : 'in Launch Mode / HOLD'}.`
      );
      return sendJson(res, 200, {
        message: `Platform status set to ${state.isLaunched ? 'LIVE' : 'HOLD'}.`,
        isLaunched: state.isLaunched,
      });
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

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, () => {
  console.log(`TruckGo server running on http://localhost:${PORT}`);
});
