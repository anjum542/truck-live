CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(30) NOT NULL CHECK (role IN ('FOUNDER', 'TEAM', 'SHIPPER', 'BROKER', 'TRUCK_OWNER', 'DRIVER')),
  spot_number INT,
  is_early_bird BOOLEAN DEFAULT FALSE,
  subscription_fee NUMERIC(10, 2) DEFAULT 0,
  subscription_status VARCHAR(30) DEFAULT 'ACTIVE',
  promo_expires_at TIMESTAMP NULL,
  referral_code VARCHAR(30) UNIQUE,
  referred_by_code VARCHAR(30),
  referral_count INT DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS platform_settings (
  id INT PRIMARY KEY DEFAULT 1,
  is_platform_launched BOOLEAN DEFAULT FALSE,
  enable_broker_escrow BOOLEAN DEFAULT FALSE,
  launch_target_label VARCHAR(150) DEFAULT 'On Hold Until Official Launch',
  base_rate_per_mile NUMERIC(10, 2) DEFAULT 2.45,
  fuel_surcharge_per_mile NUMERIC(10, 2) DEFAULT 0.55,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO platform_settings (
  id,
  is_platform_launched,
  enable_broker_escrow,
  launch_target_label,
  base_rate_per_mile,
  fuel_surcharge_per_mile
)
VALUES (
  1,
  FALSE,
  FALSE,
  'On Hold Until Official Launch',
  2.45,
  0.55
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS rate_receipts (
  id SERIAL PRIMARY KEY,
  receipt_no VARCHAR(40) UNIQUE NOT NULL,
  brand_name VARCHAR(50) DEFAULT 'TruckGo',
  origin VARCHAR(120) NOT NULL,
  destination VARCHAR(120) NOT NULL,
  miles NUMERIC(10, 2) NOT NULL,
  role_context VARCHAR(30) NOT NULL,
  freight_amount NUMERIC(12, 2) NOT NULL,
  fee_hidden BOOLEAN DEFAULT FALSE,
  fee_percent NUMERIC(5, 2) DEFAULT 0,
  fee_amount NUMERIC(12, 2) DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  actor_email VARCHAR(150),
  actor_role VARCHAR(30) NOT NULL,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(60),
  target_id VARCHAR(60),
  details JSONB,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
