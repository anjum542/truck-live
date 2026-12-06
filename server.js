const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const users = [];
const paymentMethods = {};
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
    driverRestMode: false,
  },
];

const trucks = [];
const notifications = [];

const truckSizes = [
  'Box Truck (26 ft)',
  '48 ft Flatbed',
  'Step Deck',
  '53 ft Dry Van',
  '53 ft Refrigerated (Reefer)',
];

const equipmentMultipliers = {
  'Box Truck (26 ft)': { basePerMile: 1.55, backhaulBoost: 1.0, label: 'Box Truck (26 ft)' },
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

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim().toLowerCase());
}

function getCommissionPercentByRole(role) {
  return String(role || '').trim().toUpperCase() === 'BROKER' ? 3 : 7;
}

function computeQuote(origin, destination, role, weightLbs, equipmentType = '53 ft Dry Van', loadMode = 'Full Load', dieselPrice = 3.9) {
  const cleanO = String(origin || '').trim();
  const cleanD = String(destination || '').trim();
  const lowerO = cleanO.toLowerCase();
  const lowerD = cleanD.toLowerCase();

  const baseHash = Math.abs(
    (cleanO + '|' + cleanD)
      .split('')
      .reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) % 900) + 100, 17)
  );
  const miles = Math.max(120, Math.min(2800, baseHash));
  const kilometers = Math.round(miles * 1.60934);

  const eqCfg = equipmentMultipliers[equipmentType] || equipmentMultipliers['53 ft Dry Van'];
  const mpgByEquip = {
    'Box Truck (26 ft)': 11,
    '53 ft Dry Van': 6.5,
    '48 ft Flatbed': 6.0,
    'Step Deck': 5.8,
    '53 ft Refrigerated (Reefer)': 5.6,
  };
  const mpg = mpgByEquip[equipmentType] || 6.5;
  const fuelCostPerMile = Number(dieselPrice || 3.9) / mpg;

  let returnLoadMultiplier = 1.0;
  let laneReason = 'Standard return-load availability';
  if (lowReturnDestinations.some((k) => lowerD.includes(k))) {
    returnLoadMultiplier += 0.18;
    laneReason = 'Low return-load area (extra return/deadhead rate added)';
  }
  if (highOutboundOrigins.some((k) => lowerO.includes(k)) && !lowReturnDestinations.some((k) => lowerD.includes(k))) {
    returnLoadMultiplier -= 0.04;
    laneReason = 'High outbound volume lane';
  }

  const weightNum = Number(weightLbs || 32000);
  const weightMultiplier = weightNum > 42000 ? 1.12 : weightNum > 25000 ? 1.05 : 0.96;

  const modeMultiplier =
    loadMode === 'Expedited' ? 1.2 :
    loadMode === 'Return' ? 1.08 :
    1.0;

  const perMileRate = Number(
    ((eqCfg.basePerMile + fuelCostPerMile * 0.35) * eqCfg.backhaulBoost * returnLoadMultiplier * weightMultiplier * modeMultiplier).toFixed(2)
  );

  const freightRateAmount = Number((miles * perMileRate).toFixed(2));
  const commissionPercent = getCommissionPercentByRole(role);
  const commissionAmount = Number(((freightRateAmount * commissionPercent) / 100).toFixed(2));
  const totalRateAmount = Number((freightRateAmount + commissionAmount).toFixed(2));
  const carrierNetPayout = freightRateAmount;

  return {
    origin: cleanO,
    destination: cleanD,
    miles,
    kilometers,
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
    laneReason,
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

  const existing = users.find(
    (u) => u.email.toLowerCase() === normEmail && u.role === normRole
  );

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
    phone: String(phone || '').trim(),
    currentCity: String(currentCity || '').trim(),
    preferredRoute: String(preferredRoute || '').trim(),
    email: normEmail,
    password: cleanPass,
    role: normRole,
    docs: String(docs || `${normRole}-VERIFIED`).trim(),
    docsVerified: true,
  };
  users.push(created);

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
});

app.post('/api/auth/reset-password', (req, res) => {
  const {
    email = '',
    role = 'SHIPPER',
    newPassword = '',
    name = '',
    companyName = '',
    phone = '',
    docs = '',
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

  let account = users.find(
    (u) => u.email.toLowerCase() === normEmail && u.role === normRole
  );

  if (!account) {
    account = {
      name: String(name || normEmail.split('@')[0]).trim(),
      companyName: String(companyName || '').trim(),
      phone: String(phone || '').trim(),
      currentCity: '',
      preferredRoute: '',
      email: normEmail,
      password: nextPass,
      role: normRole,
      docs: String(docs || `${normRole}-RESET-VERIFIED`).trim(),
      docsVerified: true,
    };
    users.push(account);
  } else {
    account.password = nextPass;
    if (name && String(name).trim()) account.name = String(name).trim();
    if (companyName && String(companyName).trim()) account.companyName = String(companyName).trim();
    if (phone && String(phone).trim()) account.phone = String(phone).trim();
  }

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
});

app.post('/api/stripe/demo-card', (req, res) => {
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
  paymentMethods[key] = {
    provider: 'STRIPE_DEMO',
    role: normRole,
    email: normEmail,
    cardholderName: cleanHolder,
    last4,
    updatedAt: new Date().toISOString(),
  };

  return res.json({
    message: `Demo card ending in ${last4} attached to ${normRole}.`,
    card: paymentMethods[key],
  });
});

app.get('/api/overview', (req, res) => {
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

  const account = users.find(
    (u) => u.email.toLowerCase() === email && u.role === role
  );
  if (!account) {
    return res.status(403).json({
      error: 'Account not found for this portal.',
      loads: [],
      trucks: [],
      notifications: [],
      truckSizes,
    });
  }

  const scopedLoads = loads.filter((l) => {
    if (role === 'SHIPPER' || role === 'BROKER') {
      return (
        String(l.postedByEmail || '').toLowerCase() === email &&
        l.postedByRole === role
      );
    }
    if (role === 'DRIVER') {
      return (
        l.status === 'NEW' ||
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
        l.status === 'NEW' ||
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
    truckSizes,
    market: { liveDieselPrice: 3.9 },
    loads: scopedLoads,
    trucks: scopedTrucks,
    notifications: scopedNotifs,
    demoCard: paymentMethods[`${role}:${email}`] || null,
  });
});

app.post('/api/auto-rate', (req, res) => {
  const {
    origin,
    destination,
    role = 'SHIPPER',
    weightLbs = 32000,
    equipmentType = '53 ft Dry Van',
    loadMode = 'Full Load',
    dieselPrice = 3.9,
  } = req.body || {};
  if (!origin || !destination) {
    return res.status(400).json({ error: 'Origin and destination are required.' });
  }
  return res.json({
    quote: computeQuote(origin, destination, role, weightLbs, equipmentType, loadMode, dieselPrice),
  });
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
    return res.status(400).json({ error: 'Please confirm the load checkbox first.' });
  }
  if (!isValidEmail(normEmail) || !origin || !destination) {
    return res.status(400).json({ error: 'Valid email, origin, and destination are required.' });
  }

  const q = computeQuote(origin, destination, normRole, weightLbs, equipmentType, loadMode, 3.9);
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
    driverRestMode: false,
  };

  loads.unshift(newLoad);
  notifications.unshift({
    ownerEmail: normEmail,
    title: `Load ${loadCode} Created`,
    detail: `${newLoad.origin} → ${newLoad.destination} (${newLoad.equipmentType})`,
    time: new Date().toLocaleTimeString(),
  });

  return res.json({
    message: `Load ${loadCode} posted.`,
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
      detail: `${target.acceptedDriverName} (${target.acceptedDriverCompany}, Truck: ${target.acceptedTruckUnit}, Phone: ${target.acceptedDriverPhone})`,
      time: new Date().toLocaleTimeString(),
    });
  }
  if (target.acceptedByEmail) {
    notifications.unshift({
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
  if (!isValidEmail(normEmail) || !truckUnit || !driverName) {
    return res.status(400).json({ error: 'Valid owner email, truck #, and driver name are required.' });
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
    message: `Truck ${entry.truckUnit} saved.`,
    truck: entry,
  });
});

app.get('/api/receipt/:code', (req, res) => {
  const code = String(req.params.code || '').trim();
  const role = String(req.query.role || '').trim().toUpperCase();
  const found = loads.find((l) => l.loadCode.toUpperCase() === code.toUpperCase());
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
});

app.listen(PORT, () => {
  console.log(`ZORVIKO server running on http://localhost:${PORT}`);
});
