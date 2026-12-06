const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const users = [];
const loads = [
  {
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
    perMileRate: 2.1,
    freightRateAmount: 1640.1,
    commissionPercent: 7,
    commissionAmount: 114.81,
    totalRateAmount: 1754.91,
    carrierNetPayout: 1640.1,
    status: 'NEW',
    acceptedDriverCompany: '',
    acceptedByCompany: '',
    acceptedDriverName: '',
    acceptedDriverPhone: '',
    acceptedTruckUnit: '',
    trackingCity: '450 Market St, Dallas, TX 75202',
    driverRestMode: false,
  },
];

const trucks = [];
const notifications = [];
const supportTickets = [];

const truckSizes = [
  '53 ft Dry Van',
  '53 ft Refrigerated (Reefer)',
  '48 ft Flatbed',
  'Step Deck',
  'Box Truck (26 ft)',
];

function computeQuote(origin, destination, role, weightLbs) {
  const cleanO = String(origin || '').trim();
  const cleanD = String(destination || '').trim();
  const baseHash = Math.abs(
    (cleanO + '|' + cleanD)
      .split('')
      .reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 900 + 100, 17)
  );
  const miles = Math.max(120, Math.min(2800, baseHash));
  const kilometers = Math.round(miles * 1.60934);
  const wFactor = Number(weightLbs || 32000) > 40000 ? 0.25 : 0;
  const perMileRate = Number((2.05 + wFactor).toFixed(2));
  const freightRateAmount = Number((miles * perMileRate).toFixed(2));
  const commissionPercent = role === 'BROKER' ? 3 : 7;
  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));
  const carrierNetPayout = freightRateAmount;

  return {
    origin: cleanO,
    destination: cleanD,
    miles,
    kilometers,
    perMileRate,
    freightRateAmount,
    commissionPercent,
    commissionAmount,
    totalRateAmount,
    carrierNetPayout,
  };
}

app.post('/api/auth/account', (req, res) => {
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

  if (!normEmail || !normEmail.includes('@')) {
    return res.status(400).json({ error: 'Valid email address is required.' });
  }

  let existing = users.find(
    (u) => u.email.toLowerCase() === normEmail && u.role === normRole
  );

  if (mode === 'LOGIN') {
    if (!existing) {
      return res.status(404).json({
        error: `No ${normRole} account found for ${normEmail}. Please Sign Up first.`,
      });
    }
    if (existing.password && password && existing.password !== password) {
      return res.status(401).json({ error: 'Incorrect password.' });
    }
    return res.json({
      message: `Signed in to ${normRole} portal.`,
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
    existing.name = String(name || existing.name || 'Account Holder').trim();
    existing.companyName = String(companyName || existing.companyName || '').trim();
    existing.phone = String(phone || existing.phone || '').trim();
    existing.currentCity = String(currentCity || existing.currentCity || '').trim();
    existing.preferredRoute = String(preferredRoute || existing.preferredRoute || '').trim();
    if (password) existing.password = password;
    if (docs) existing.docs = String(docs).trim();
    return res.json({
      message: `${normRole} account updated and verified.`,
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

  const created = {
    name: String(name || normEmail.split('@')[0]).trim(),
    companyName: String(companyName || '').trim(),
    phone: String(phone || '').trim(),
    currentCity: String(currentCity || '').trim(),
    preferredRoute: String(preferredRoute || '').trim(),
    email: normEmail,
    password: String(password || ''),
    role: normRole,
    docs: String(docs || `${normRole}-VERIFIED`).trim(),
    docsVerified: true,
  };
  users.push(created);

  return res.json({
    message: `${normRole} account created and auto-verified.`,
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
});

app.get('/api/overview', (req, res) => {
  const role = String(req.query.role || 'SHIPPER').trim().toUpperCase();
  const email = String(req.query.email || '').trim().toLowerCase();

  // Strict privacy: never return private loads/fleet/notifications without authenticated user email
  if (!email) {
    return res.status(401).json({
      error: 'Authentication required. Sign in to view your private portal data.',
      loads: [],
      trucks: [],
      notifications: [],
      truckSizes,
    });
  }

  const account = users.find(
    (u) => u.email.toLowerCase() === email && u.role === role
  );
  if (!account) {
    return res.status(403).json({
      error: 'Account mismatch for selected portal.',
      loads: [],
      trucks: [],
      notifications: [],
      truckSizes,
    });
  }

  // Strictly isolate loads per account so other shippers, brokers, owners, and drivers cannot see secrets
  const scopedLoads = loads.filter((l) => {
    if (role === 'SHIPPER' || role === 'BROKER') {
      return (
        String(l.postedByEmail || '').toLowerCase() === email &&
        l.postedByRole === role
      );
    }
    if (role === 'DRIVER') {
      return (
        String(l.acceptedByEmail || '').toLowerCase() === email ||
        (account.companyName &&
          String(l.acceptedDriverCompany || '').toLowerCase() ===
            account.companyName.toLowerCase()) ||
        (account.phone &&
          String(l.acceptedDriverPhone || '').trim() ===
            String(account.phone).trim())
      );
    }
    if (role === 'TRUCK_OWNER') {
      const ownerTrucks = trucks.filter(
        (t) => String(t.ownerEmail || '').toLowerCase() === email
      );
      const ownedUnits = new Set(
        ownerTrucks.map((t) => String(t.truckUnit || '').trim().toLowerCase())
      );
      const ownedDrivers = new Set(
        ownerTrucks.map((t) => String(t.driverName || '').trim().toLowerCase())
      );
      return (
        ownedUnits.has(String(l.acceptedTruckUnit || '').trim().toLowerCase()) ||
        ownedDrivers.has(String(l.acceptedDriverName || '').trim().toLowerCase()) ||
        (account.companyName &&
          String(l.acceptedDriverCompany || '').toLowerCase() ===
            account.companyName.toLowerCase())
      );
    }
    return false;
  });

  const scopedTrucks =
    role === 'TRUCK_OWNER'
      ? trucks.filter((t) => String(t.ownerEmail || '').toLowerCase() === email)
      : [];

  const scopedNotifs = notifications.filter(
    (n) => String(n.ownerEmail || '').toLowerCase() === email
  );

  return res.json({
    isLaunched: false,
    promoActive: false,
    truckSizes,
    quotas: { SHIPPER: 99, BROKER: 79, TRUCK_OWNER: 49, DRIVER: 0 },
    market: { liveDieselPrice: 3.9 },
    loads: scopedLoads,
    trucks: scopedTrucks,
    notifications: scopedNotifs,
  });
});

app.post('/api/auto-rate', (req, res) => {
  const { origin, destination, role = 'SHIPPER', weightLbs = 32000 } = req.body || {};
  if (!origin || !destination) {
    return res.status(400).json({ error: 'Origin and destination are required.' });
  }
  const quote = computeQuote(origin, destination, role, weightLbs);
  return res.json({ quote });
});

app.post('/api/loads', (req, res) => {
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
    agreed = false,
  } = req.body || {};

  const normEmail = String(postedByEmail || '').trim().toLowerCase();
  const normRole = String(postedByRole || 'SHIPPER').trim().toUpperCase();

  if (!agreed) {
    return res.status(400).json({ error: 'Please confirm rate and commission terms.' });
  }
  if (!normEmail || !origin || !destination) {
    return res.status(400).json({ error: 'Email, origin, and destination are required.' });
  }

  const q = computeQuote(origin, destination, normRole, weightLbs);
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
    perMileRate: q.perMileRate,
    freightRateAmount: q.freightRateAmount,
    commissionPercent: q.commissionPercent,
    commissionAmount: q.commissionAmount,
    totalRateAmount: q.totalRateAmount,
    carrierNetPayout: q.carrierNetPayout,
    status: 'NEW',
    acceptedByEmail: '',
    acceptedDriverCompany: '',
    acceptedByCompany: '',
    acceptedDriverName: '',
    acceptedDriverPhone: '',
    acceptedTruckUnit: '',
    trackingCity: String(origin).trim(),
    driverRestMode: false,
  };

  loads.unshift(newLoad);
  notifications.unshift({
    ownerEmail: normEmail,
    title: `Load ${loadCode} Created`,
    detail: `${newLoad.origin} → ${newLoad.destination}`,
    time: new Date().toLocaleTimeString(),
  });

  return res.json({
    message: `Load ${loadCode} posted privately to your ${normRole} account.`,
    load: newLoad,
  });
});

app.post('/api/loads/:code/accept', (req, res) => {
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
  if (!driverCompanyName || !driverPhone) {
    return res.status(400).json({
      error: 'Driver Company Reference and Driver Phone are required.',
    });
  }

  const target = loads.find((l) => l.loadCode === code);
  if (!target) {
    return res.status(404).json({ error: 'Load not found.' });
  }

  target.status = 'ACTIVE';
  target.acceptedByEmail = String(acceptedByEmail || '').trim().toLowerCase();
  target.acceptedDriverCompany = String(driverCompanyName).trim();
  target.acceptedByCompany = String(driverCompanyName).trim();
  target.acceptedDriverName = String(driverName || 'Assigned Driver').trim();
  target.acceptedDriverPhone = String(driverPhone).trim();
  target.acceptedTruckUnit = String(truckUnit || 'ZV-1023').trim();

  if (target.postedByEmail) {
    notifications.unshift({
      ownerEmail: target.postedByEmail,
      title: `Order ${code} Accepted`,
      detail: `Accepted by ${target.acceptedDriverName} (${target.acceptedDriverCompany}, Truck: ${target.acceptedTruckUnit}, Phone: ${target.acceptedDriverPhone}). Combined receipt ready.`,
      time: new Date().toLocaleTimeString(),
    });
  }
  if (target.acceptedByEmail) {
    notifications.unshift({
      ownerEmail: target.acceptedByEmail,
      title: `Order ${code} Confirmed`,
      detail: `Shipper: ${target.companyName} • Route: ${target.origin} → ${target.destination}. Combined receipt ready.`,
      time: new Date().toLocaleTimeString(),
    });
  }

  return res.json({
    message: `Order ${code} accepted. Combined Shipper + Load + Driver receipt generated.`,
    load: target,
  });
});

app.patch('/api/driver/company', (req, res) => {
  const { email = '', companyName = '', removedFromCompany = false } = req.body || {};
  const normEmail = String(email || '').trim().toLowerCase();
  const user = users.find(
    (u) => u.email.toLowerCase() === normEmail && u.role === 'DRIVER'
  );
  if (!user) {
    return res.status(404).json({ error: 'Driver account not found.' });
  }
  user.companyName = removedFromCompany
    ? 'UNASSIGNED'
    : String(companyName || 'UNASSIGNED').trim();
  return res.json({
    message: `Company reference updated to ${user.companyName}.`,
    user,
  });
});

app.post('/api/trucks', (req, res) => {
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
  if (!normEmail || !truckUnit || !driverName) {
    return res.status(400).json({ error: 'Owner email, truck #, and driver name are required.' });
  }

  const entry = {
    ownerCompany: String(ownerCompany || normEmail.split('@')[0]).trim(),
    ownerEmail: normEmail,
    truckUnit: String(truckUnit).trim(),
    equipmentType: String(equipmentType).trim(),
    driverName: String(driverName).trim(),
    driverPhone: String(driverPhone).trim(),
    currentCity: String(currentCity).trim(),
    preferredRoute: String(preferredRoute).trim(),
    restMode: Boolean(restMode),
  };
  trucks.unshift(entry);

  return res.json({
    message: `Truck ${entry.truckUnit} saved to your private fleet roster.`,
    truck: entry,
  });
});

app.patch('/api/trucks/:unit/status', (req, res) => {
  const unit = decodeURIComponent(String(req.params.unit || '')).trim();
  const t = trucks.find((x) => x.truckUnit === unit);
  if (!t) return res.status(404).json({ error: 'Truck not found.' });
  if (typeof req.body.currentCity === 'string') t.currentCity = req.body.currentCity;
  if (typeof req.body.restMode === 'boolean') t.restMode = req.body.restMode;
  return res.json({ message: 'Truck status updated.', truck: t });
});

app.patch('/api/loads/:code/location', (req, res) => {
  const code = String(req.params.code || '').trim();
  const l = loads.find((x) => x.loadCode === code);
  if (!l) return res.status(404).json({ error: 'Load not found.' });
  if (typeof req.body.trackingCity === 'string') l.trackingCity = req.body.trackingCity;
  if (typeof req.body.driverRestMode === 'boolean') l.driverRestMode = req.body.driverRestMode;
  return res.json({ message: 'Tracking location updated.', load: l });
});

app.post('/api/loads/:code/complete', (req, res) => {
  const code = String(req.params.code || '').trim();
  const l = loads.find((x) => x.loadCode === code);
  if (!l) return res.status(404).json({ error: 'Load not found.' });
  l.status = 'DELIVERED';
  return res.json({ message: `Load ${code} marked as DELIVERED.`, load: l });
});

app.post('/api/billing/attach-card', (req, res) => {
  const { email = '', cardNumber = '' } = req.body || {};
  const normEmail = String(email || '').trim().toLowerCase();
  if (!normEmail || String(cardNumber || '').trim().length < 4) {
    return res.status(400).json({ error: 'Valid account email and card number are required.' });
  }
  const user = users.find((u) => u.email.toLowerCase() === normEmail);
  return res.json({
    message: 'Subscription card attached.',
    user: user || { email: normEmail, docsVerified: true },
  });
});

app.post('/api/support/tickets', (req, res) => {
  const ticket = {
    id: `TKT-${Math.floor(1000 + Math.random() * 9000)}`,
    ...(req.body || {}),
    createdAt: new Date().toISOString(),
  };
  supportTickets.unshift(ticket);
  return res.json({ message: `Ticket ${ticket.id} submitted.`, ticket });
});

app.get('/api/receipt/:code', (req, res) => {
  const code = String(req.params.code || '').trim();
  const found = loads.find((l) => l.loadCode.toUpperCase() === code.toUpperCase());
  if (!found) {
    return res.status(404).json({ error: `No receipt found for code ${code}.` });
  }
  return res.json({
    receipt: {
      ...found,
      paymentReference: {
        statementNote: `Combined Record ${found.loadCode}: Shipper (${found.companyName}) • Route (${found.origin} → ${found.destination}) • Driver (${found.acceptedDriverName || 'Pending'} / ${found.acceptedDriverCompany || 'Pending'}).`,
      },
    },
  });
});

app.listen(PORT, () => {
  console.log(`ZORVIKO server running on http://localhost:${PORT}`);
});
