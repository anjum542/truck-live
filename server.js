const express = require('express');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

// ==========================================
// 1. MASTER CONFIG (HOLD UNTIL LAUNCH)
// ==========================================
const CONFIG = {
  IS_LAUNCHED: false, // لانچ تک ہولڈ؛ سبسکرپشن اور ریفرل فعال
  PLANS: {
    SHIPPER: {
      title: 'Shipper',
      quota: 500,
      subscription: 99,
      standardFee: 10,
      discount: 4, // 6% فیس پہلے 3 ماہ کے لیے
      promoDays: 90,
      badge: '$99/mo • 4% discount (6% fee) for 3 mos',
    },
    BROKER: {
      title: 'Broker',
      quota: 1500,
      subscription: 69,
      standardFee: 5,
      discount: 2, // 3% فیس پہلے 3 ماہ کے لیے
      promoDays: 90,
      badge: '$69/mo • 2% discount (3% fee) for 3 mos',
    },
    TRUCK_OWNER: {
      title: 'Truck Owner',
      quota: 2500,
      subscription: 39,
      standardFee: 5,
      discount: 5, // 0% فیس (فری) پہلے 3 ماہ کے لیے
      promoDays: 90,
      badge: '$39/mo • 0% (FREE) order fee for 3 mos',
    },
    DRIVER: {
      title: 'Driver',
      quota: 10000,
      subscription: 0,
      prizePool: 10000, // سب سے زیادہ ریفرلز لانے والوں کے لیے
      badge: 'FREE • $10,000 Top Referral Pool',
    },
  },
  UPCOMING_FEATURES: [
    { title: 'Live Freight Load Board', status: 'HOLD', desc: 'Unlocks when official launch is turned ON.' },
    { title: 'BOL & POD Documents', status: 'HOLD', desc: 'Digital delivery proof & load paperwork.' },
    { title: 'Broker Authority & Settlement', status: 'HOLD', desc: 'Activates after license & compliance readiness.' },
    { title: 'Dual Invoices (Freight + Fee)', status: 'HOLD', desc: 'Separate freight and fee records with role privacy.' },
  ],
};

const EQUIPMENT_FACTORS = {
  'Dry Van': 1.0,
  'Reefer': 1.18,
  'Flatbed': 1.15,
  'Power Only': 0.85,
};

function getWeightMultiplier(weightLbs) {
  const lbs = Number(weightLbs);
  if (!Number.isFinite(lbs) || lbs <= 0) {
    throw new Error('Enter a valid weight greater than 0 lbs.');
  }
  if (lbs > 80000) {
    throw new Error('Standard weight limit is up to 80,000 lbs.');
  }
  if (lbs <= 20000) return 0.95;
  if (lbs <= 40000) return 1.0;
  return 1.12;
}

// STAFF ACCOUNTS (Founder vs Team)
const STAFF = [
  { id: 1, name: 'Founder', email: 'founder@truckgo.local', password: 'founder123', role: 'FOUNDER' },
  { id: 2, name: 'Team Member', email: 'team@truckgo.local', password: 'team123', role: 'TEAM' },
];

const subscribers = [];
const auditLogs = [];

function addAudit(actor, action, details = {}) {
  auditLogs.unshift({
    id: auditLogs.length + 1,
    actorEmail: actor ? actor.email : 'system',
    actorRole: actor ? actor.role : 'SYSTEM',
    action,
    details,
    time: new Date().toLocaleString(),
  });
}

function getStaffFromHeader(req) {
  const token = req.headers['x-staff-token'];
  if (!token) return null;
  try {
    const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
    return STAFF.find((s) => s.id === decoded.id && s.role === decoded.role) || null;
  } catch {
    return null;
  }
}

// ==========================================
// 2. ROUTES
// ==========================================
app.get('/api/overview', (req, res) => {
  const quotas = {};
  for (const key of Object.keys(CONFIG.PLANS)) {
    const claimed = subscribers.filter((u) => u.role === key).length;
    const limit = CONFIG.PLANS[key].quota;
    quotas[key] = {
      ...CONFIG.PLANS[key],
      claimed,
      remaining: Math.max(0, limit - claimed),
    };
  }

  const topDrivers = subscribers
    .filter((u) => u.role === 'DRIVER')
    .sort((a, b) => b.referrals - a.referrals)
    .slice(0, 10);

  res.json({
    isLaunched: CONFIG.IS_LAUNCHED,
    quotas,
    topDrivers,
    upcomingFeatures: CONFIG.UPCOMING_FEATURES,
  });
});

// سبسکرپشن رجسٹریشن (ابھی سے لائیو)
app.post('/api/subscribe', (req, res) => {
  const { name, email, role, refCode } = req.body;
  if (!name || !email || !CONFIG.PLANS[role]) {
    return res.status(400).json({ error: 'Name, email, and valid role are required.' });
  }

  const plan = CONFIG.PLANS[role];
  const spotNumber = subscribers.filter((u) => u.role === role).length + 1;
  const isEarlyBird = spotNumber <= plan.quota;

  let cleanRef = refCode ? String(refCode).trim().toUpperCase() : null;
  if (cleanRef) {
    const driver = subscribers.find((u) => u.role === 'DRIVER' && u.referralCode === cleanRef);
    if (driver) {
      driver.referrals += 1;
    } else {
      cleanRef = null;
    }
  }

  const user = {
    id: subscribers.length + 1,
    name: name.trim(),
    email: email.trim(),
    role,
    spotNumber,
    isEarlyBird,
    subscriptionFee: plan.subscription,
    promoDays: isEarlyBird && plan.promoDays ? plan.promoDays : 0,
    referralCode: role === 'DRIVER' ? `DRV-${1000 + subscribers.length + 1}` : null,
    referrals: 0,
    referredBy: cleanRef,
    active: true,
  };

  subscribers.push(user);
  addAudit(null, 'NEW_SUBSCRIBER', { email: user.email, role: user.role, spotNumber });
  res.status(201).json({ message: `Subscribed! Spot #${spotNumber}`, user });
});

// Auto Rate + Equipment + Weight + TruckGo Receipt Data
app.post('/api/auto-rate', (req, res) => {
  try {
    const { origin, destination, miles, role, equipmentType, weightLbs } = req.body;
    const dist = Number(miles);
    const weight = Number(weightLbs);

    if (!origin || !destination || !Number.isFinite(dist) || dist <= 0) {
      return res.status(400).json({ error: 'Enter origin, destination, and valid miles (> 0).' });
    }

    const equip = EQUIPMENT_FACTORS[equipmentType] ? equipmentType : 'Dry Van';
    const equipFactor = EQUIPMENT_FACTORS[equip];
    const weightFactor = getWeightMultiplier(weight);

    const activeRole = CONFIG.PLANS[role] ? role : 'SHIPPER';
    const baseRatePerMile = 3.0;
    const freightAmount = Number((dist * baseRatePerMile * equipFactor * weightFactor).toFixed(2));

    let feePercent = 0;
    let feeAmount = 0;
    let feeHidden = false;

    if (activeRole === 'DRIVER') {
      feeHidden = true;
    } else {
      const p = CONFIG.PLANS[activeRole];
      feePercent = Math.max(0, (p.standardFee || 0) - (p.discount || 0));
      feeAmount = Number(((freightAmount * feePercent) / 100).toFixed(2));
    }

    const receipt = {
      brand: 'TruckGo',
      receiptNo: `TG-${Date.now().toString().slice(-6)}`,
      date: new Date().toLocaleString(),
      origin: origin.trim(),
      destination: destination.trim(),
      miles: dist,
      equipmentType: equip,
      weightLbs: weight,
      role: activeRole,
      freightAmount,
      feeHidden,
      feePercent,
      feeAmount,
    };

    res.json({ receipt });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Staff Login (Founder vs Team)
app.post('/api/staff/login', (req, res) => {
  const { email, password } = req.body;
  const staff = STAFF.find(
    (s) => s.email.toLowerCase() === String(email || '').trim().toLowerCase() && s.password === password
  );
  if (!staff) {
    return res.status(401).json({ error: 'Invalid staff login.' });
  }
  const token = Buffer.from(JSON.stringify({ id: staff.id, role: staff.role })).toString('base64');
  addAudit(staff, 'STAFF_LOGIN');
  res.json({ token, staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role } });
});

// Team + Founder: View subscribers
app.get('/api/staff/subscribers', (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff) return res.status(403).json({ error: 'Staff access required.' });
  res.json({ subscribers });
});

// Founder Only: Toggle Launch Hold
app.post('/api/founder/toggle-launch', (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can change launch status.' });
  }
  CONFIG.IS_LAUNCHED = Boolean(req.body.isLaunched);
  addAudit(staff, 'TOGGLE_LAUNCH', { isLaunched: CONFIG.IS_LAUNCHED });
  res.json({ isLaunched: CONFIG.IS_LAUNCHED });
});

// Founder Only: View Audit Log
app.get('/api/founder/audit-logs', (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can view audit logs.' });
  }
  res.json({ auditLogs });
});

app.listen(PORT, () => console.log(`TruckGo Step 0 running at http://localhost:${PORT}`));
