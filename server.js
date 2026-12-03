const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/truckgo',
});

// ==========================================
// 1. MASTER CONFIG (HOLD UNTIL LAUNCH)
// ==========================================
const CONFIG = {
  IS_LAUNCHED: false,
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
  { id: 1, name: 'Founder', email: 'founder@truckgo.local', password: 'founder123', role: 'FOUNDER', isActive: true },
  { id: 2, name: 'Team Member', email: 'team@truckgo.local', password: 'team123', role: 'TEAM', isActive: true },
];

async function addAudit(actor, action, targetType = null, targetId = null, details = {}) {
  try {
    await pool.query(
      `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        actor ? actor.email : 'system',
        actor ? actor.role : 'SYSTEM',
        action,
        targetType,
        targetId ? String(targetId) : null,
        JSON.stringify(details),
      ]
    );
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

function getStaffFromHeader(req) {
  const token = req.headers['x-staff-token'];
  if (!token) return null;
  try {
    const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
    return STAFF.find((s) => s.id === decoded.id && s.role === decoded.role && s.isActive !== false) || null;
  } catch {
    return null;
  }
}

// ==========================================
// 2. ROUTES
// ==========================================
app.get('/api/overview', async (req, res) => {
  try {
    const settingsRes = await pool.query(`SELECT is_platform_launched FROM platform_settings WHERE id = 1`);
    const isLaunched = settingsRes.rows[0] ? Boolean(settingsRes.rows[0].is_platform_launched) : CONFIG.IS_LAUNCHED;

    const countsRes = await pool.query(
      `SELECT role, COUNT(*)::int AS cnt FROM users WHERE role IN ('SHIPPER','BROKER','TRUCK_OWNER','DRIVER') GROUP BY role`
    );
    const countMap = {};
    for (const row of countsRes.rows) countMap[row.role] = row.cnt;

    const quotas = {};
    for (const key of Object.keys(CONFIG.PLANS)) {
      const claimed = countMap[key] || 0;
      const limit = CONFIG.PLANS[key].quota;
      quotas[key] = {
        ...CONFIG.PLANS[key],
        claimed,
        remaining: Math.max(0, limit - claimed),
      };
    }

    const driversRes = await pool.query(
      `SELECT name, referral_code AS "referralCode", referral_count AS referrals
       FROM users WHERE role = 'DRIVER' AND is_active = TRUE
       ORDER BY referral_count DESC, id ASC LIMIT 10`
    );

    res.json({
      isLaunched,
      quotas,
      topDrivers: driversRes.rows,
      upcomingFeatures: CONFIG.UPCOMING_FEATURES,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/subscribe', async (req, res) => {
  const client = await pool.connect();
  try {
    const { name, email, role, refCode } = req.body;
    if (!name || !email || !CONFIG.PLANS[role]) {
      return res.status(400).json({ error: 'Name, email, and valid role are required.' });
    }

    await client.query('BEGIN');

    const dupRes = await client.query(`SELECT id FROM users WHERE email = $1`, [email.trim().toLowerCase()]);
    if (dupRes.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Email already registered.' });
    }

    const countRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM users WHERE role = $1`, [role]);
    const spotNumber = countRes.rows[0].cnt + 1;
    const plan = CONFIG.PLANS[role];
    const isEarlyBird = spotNumber <= plan.quota;
    const promoExpiresAt = isEarlyBird && plan.promoDays
      ? new Date(Date.now() + plan.promoDays * 86400000).toISOString()
      : null;

    const referralCode = role === 'DRIVER'
      ? `DRV-${Math.floor(100000 + Math.random() * 900000)}`
      : null;

    let cleanRef = refCode ? String(refCode).trim().toUpperCase() : null;
    if (cleanRef) {
      const driverRes = await client.query(
        `SELECT id FROM users WHERE role = 'DRIVER' AND referral_code = $1`,
        [cleanRef]
      );
      if (driverRes.rows.length > 0) {
        await client.query(`UPDATE users SET referral_count = referral_count + 1 WHERE id = $1`, [driverRes.rows[0].id]);
      } else {
        cleanRef = null;
      }
    }

    const insertRes = await client.query(
      `INSERT INTO users (
         name, email, password_hash, role, spot_number, is_early_bird,
         subscription_fee, subscription_status, promo_expires_at, referral_code, referred_by_code
       )
       VALUES ($1, $2, 'PRELAUNCH_NO_PASS', $3, $4, $5, $6, 'ACTIVE', $7, $8, $9)
       RETURNING id, name, email, role, spot_number AS "spotNumber", is_early_bird AS "isEarlyBird",
                 subscription_fee AS "subscriptionFee", referral_code AS "referralCode", referral_count AS referrals`,
      [name.trim(), email.trim().toLowerCase(), role, spotNumber, isEarlyBird, plan.subscription, promoExpiresAt, referralCode, cleanRef]
    );

    await client.query('COMMIT');

    const user = insertRes.rows[0];
    await addAudit(null, 'NEW_SUBSCRIBER', 'user', user.id, { email: user.email, role: user.role, spotNumber });
    res.status(201).json({ message: `Subscribed! Spot #${spotNumber}`, user });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/auto-rate', async (req, res) => {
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

    let standardFeePercent = 0;
    let discountPercent = 0;
    let feePercent = 0;
    let feeAmount = 0;
    let feeHidden = false;

    if (activeRole === 'DRIVER') {
      feeHidden = true;
    } else {
      const p = CONFIG.PLANS[activeRole];
      standardFeePercent = p.standardFee || 0;
      discountPercent = p.discount || 0;
      feePercent = Math.max(0, standardFeePercent - discountPercent);
      feeAmount = Number(((freightAmount * feePercent) / 100).toFixed(2));
    }

    const receiptNo = `TG-${Date.now().toString().slice(-6)}`;
    const date = new Date().toLocaleString();

    await pool.query(
      `INSERT INTO rate_receipts (
         receipt_no, brand_name, origin, destination, miles, role_context,
         freight_amount, fee_hidden, fee_percent, fee_amount
       )
       VALUES ($1, 'TruckGo', $2, $3, $4, $5, $6, $7, $8, $9)`,
      [receiptNo, origin.trim(), destination.trim(), dist, activeRole, freightAmount, feeHidden, feePercent, feeAmount]
    );

    const receipt = {
      brand: 'TruckGo',
      receiptNo,
      date,
      origin: origin.trim(),
      destination: destination.trim(),
      miles: dist,
      equipmentType: equip,
      weightLbs: weight,
      role: activeRole,
      freightAmount,
      feeHidden,
      standardFeePercent,
      discountPercent,
      feePercent,
      feeAmount,
    };

    res.json({ receipt });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/staff/login', async (req, res) => {
  const { email, password } = req.body;
  const staff = STAFF.find(
    (s) => s.email.toLowerCase() === String(email || '').trim().toLowerCase() && s.password === password && s.isActive !== false
  );
  if (!staff) {
    return res.status(401).json({ error: 'Invalid or inactive staff login.' });
  }
  const token = Buffer.from(JSON.stringify({ id: staff.id, role: staff.role })).toString('base64');
  await addAudit(staff, 'STAFF_LOGIN', 'staff', staff.id);
  res.json({ token, staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role } });
});

app.get('/api/staff/subscribers', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff) return res.status(403).json({ error: 'Staff access required.' });
  try {
    const rows = await pool.query(
      `SELECT id, name, email, role, spot_number AS "spotNumber", referral_code AS "referralCode", referral_count AS referrals
       FROM users WHERE role IN ('SHIPPER','BROKER','TRUCK_OWNER','DRIVER') ORDER BY id DESC LIMIT 100`
    );
    res.json({ subscribers: rows.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FOUNDER ONLY: Create a limited TEAM account
app.post('/api/founder/team', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can create TEAM accounts.' });
  }
  const { name, email, password } = req.body;
  if (!name || !email || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Name, email, and password (min 6 chars) are required.' });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  if (STAFF.some((s) => s.email.toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'Staff email already exists.' });
  }

  const newTeam = {
    id: STAFF.length ? Math.max(...STAFF.map((s) => s.id)) + 1 : 1,
    name: String(name).trim(),
    email: cleanEmail,
    password: String(password),
    role: 'TEAM',
    isActive: true,
  };
  STAFF.push(newTeam);

  await addAudit(staff, 'CREATE_TEAM_MEMBER', 'staff', newTeam.id, { email: newTeam.email, role: 'TEAM' });
  res.status(201).json({
    member: { id: newTeam.id, name: newTeam.name, email: newTeam.email, role: newTeam.role, isActive: newTeam.isActive },
  });
});

// FOUNDER ONLY: List TEAM members & toggle active state
app.get('/api/founder/team', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can manage TEAM accounts.' });
  }
  const teamList = STAFF
    .filter((s) => s.role === 'TEAM')
    .map((s) => ({ id: s.id, name: s.name, email: s.email, role: s.role, isActive: s.isActive !== false }));
  res.json({ team: teamList });
});

app.patch('/api/founder/team/:id/status', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can change TEAM status.' });
  }
  const targetId = Number(req.params.id);
  const target = STAFF.find((s) => s.id === targetId && s.role === 'TEAM');
  if (!target) {
    return res.status(404).json({ error: 'TEAM member not found.' });
  }
  target.isActive = Boolean(req.body.isActive);
  await addAudit(staff, 'TOGGLE_TEAM_STATUS', 'staff', target.id, { email: target.email, isActive: target.isActive });
  res.json({ member: { id: target.id, name: target.name, email: target.email, role: target.role, isActive: target.isActive } });
});

// Founder Only: Toggle Launch Hold
app.post('/api/founder/toggle-launch', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can change launch status.' });
  }
  try {
    const nextLaunched = Boolean(req.body.isLaunched);
    await pool.query(
      `UPDATE platform_settings SET is_platform_launched = $1, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
      [nextLaunched]
    );
    await addAudit(staff, 'TOGGLE_LAUNCH', 'platform_settings', 1, { isLaunched: nextLaunched });
    res.json({ isLaunched: nextLaunched });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Founder Only: View Audit Log
app.get('/api/founder/audit-logs', async (req, res) => {
  const staff = getStaffFromHeader(req);
  if (!staff || staff.role !== 'FOUNDER') {
    return res.status(403).json({ error: 'Only FOUNDER can view audit logs.' });
  }
  try {
    const rows = await pool.query(
      `SELECT id, actor_email AS "actorEmail", actor_role AS "actorRole", action, details,
              to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS time
       FROM audit_logs ORDER BY id DESC LIMIT 100`
    );
    res.json({ auditLogs: rows.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => console.log(`TruckGo PostgreSQL server running at http://localhost:${PORT}`));
