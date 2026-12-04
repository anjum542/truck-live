CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  company_name VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(30) NOT NULL CHECK (role IN ('FOUNDER', 'TEAM', 'SHIPPER', 'BROKER', 'TRUCK_OWNER', 'DRIVER')),
  verification_status VARCHAR(30) DEFAULT 'AUTO_VERIFIED',
  verification_docs JSONB DEFAULT '[]'::jsonb,
  spot_number INT,
  is_early_bird BOOLEAN DEFAULT FALSE,
  subscription_fee NUMERIC(10, 2) DEFAULT 0,
  subscription_status VARCHAR(30) DEFAULT 'ACTIVE',
  promo_expires_at TIMESTAMP NULL,
  referral_code VARCHAR(30) UNIQUE,
  referred_by_code VARCHAR(30),
  referral_count INT DEFAULT 0,
  card_brand VARCHAR(30),
  card_last4 VARCHAR(4),
  card_token VARCHAR(100),
  location_tracking_active BOOLEAN DEFAULT TRUE,
  current_city VARCHAR(120) DEFAULT 'Chicago, IL',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS platform_settings (
  id INT PRIMARY KEY DEFAULT 1,
  is_platform_launched BOOLEAN DEFAULT FALSE,
  enable_broker_escrow BOOLEAN DEFAULT FALSE,
  launch_target_label VARCHAR(150) DEFAULT 'On Hold Until Official Launch',
  base_rate_per_mile NUMERIC(10, 2) DEFAULT 2.85,
  fuel_price_per_gal NUMERIC(10, 2) DEFAULT 3.85,
  fuel_feed_source VARCHAR(120) DEFAULT 'US EIA Auto Diesel Market Feed',
  fuel_last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  truck_mpg NUMERIC(6, 2) DEFAULT 6.50,
  shipper_comm_percent NUMERIC(5, 2) DEFAULT 6.00,
  broker_comm_percent NUMERIC(5, 2) DEFAULT 3.00,
  carrier_fee_under_200km NUMERIC(10, 2) DEFAULT 2.00,
  carrier_fee_over_200km NUMERIC(10, 2) DEFAULT 5.00,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO platform_settings (
  id, is_platform_launched, enable_broker_escrow, launch_target_label,
  base_rate_per_mile, fuel_price_per_gal, fuel_feed_source, truck_mpg,
  shipper_comm_percent, broker_comm_percent, carrier_fee_under_200km, carrier_fee_over_200km
)
VALUES (
  1, FALSE, FALSE, 'On Hold Until Official Launch',
  2.85, 3.85, 'US EIA Auto Diesel Market Feed', 6.50,
  6.00, 3.00, 2.00, 5.00
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS trucks (
  id SERIAL PRIMARY KEY,
  owner_email VARCHAR(150) NOT NULL,
  owner_company VARCHAR(150) NOT NULL,
  truck_unit VARCHAR(60) NOT NULL,
  equipment_type VARCHAR(80) NOT NULL,
  driver_name VARCHAR(150) NOT NULL,
  driver_phone VARCHAR(40),
  driver_license_last4 VARCHAR(10),
  current_city VARCHAR(120),
  location_active BOOLEAN DEFAULT TRUE,
  status VARCHAR(30) DEFAULT 'AVAILABLE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS loads (
  id SERIAL PRIMARY KEY,
  load_code VARCHAR(40) UNIQUE NOT NULL,
  posted_by_role VARCHAR(30) NOT NULL,
  posted_by_email VARCHAR(150) NOT NULL,
  company_name VARCHAR(150) NOT NULL,
  origin VARCHAR(120) NOT NULL,
  destination VARCHAR(120) NOT NULL,
  pickup_date DATE NOT NULL,
  miles NUMERIC(10, 2) NOT NULL,
  kilometers NUMERIC(10, 2) NOT NULL,
  weight_lbs NUMERIC(10, 2) NOT NULL,
  equipment_type VARCHAR(80) NOT NULL,
  load_mode VARCHAR(40) DEFAULT 'Standard',
  fuel_price_per_gal NUMERIC(10, 2) NOT NULL,
  fuel_amount NUMERIC(12, 2) NOT NULL,
  toll_amount NUMERIC(10, 2) DEFAULT 24.00,
  freight_rate_amount NUMERIC(12, 2) NOT NULL,
  commission_percent NUMERIC(5, 2) DEFAULT 0,
  commission_amount NUMERIC(12, 2) DEFAULT 0,
  total_rate_amount NUMERIC(12, 2) NOT NULL,
  carrier_platform_fee NUMERIC(10, 2) DEFAULT 2.00,
  carrier_net_payout NUMERIC(12, 2) NOT NULL,
  agreed_terms BOOLEAN DEFAULT TRUE,
  payment_hold_status VARCHAR(30) DEFAULT 'HELD_IN_ESCROW',
  status VARCHAR(30) DEFAULT 'NEW',
  accepted_by_email VARCHAR(150),
  accepted_by_company VARCHAR(150),
  accepted_truck_unit VARCHAR(60),
  accepted_driver_name VARCHAR(150),
  accepted_driver_phone VARCHAR(40),
  tracking_city VARCHAR(120),
  driver_rest_mode BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  load_code VARCHAR(40) NOT NULL,
  sender_name VARCHAR(150) NOT NULL,
  sender_role VARCHAR(30) NOT NULL,
  message_text TEXT NOT NULL,
  file_name VARCHAR(255),
  file_data_base64 TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  load_code VARCHAR(40),
  title VARCHAR(160) NOT NULL,
  detail TEXT NOT NULL,
  play_sound BOOLEAN DEFAULT TRUE,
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
