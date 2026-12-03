PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MERCHANT', 'RIDER')),
  company_name TEXT NOT NULL DEFAULT '',
  hub_name TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  wallet_balance REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pincode_zones (
  pincode TEXT PRIMARY KEY,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  zone TEXT NOT NULL CHECK (zone IN ('LOCAL', 'REGIONAL', 'METRO', 'REMOTE')),
  serviceable INTEGER NOT NULL DEFAULT 1 CHECK (serviceable IN (0, 1)),
  cod_allowed INTEGER NOT NULL DEFAULT 1 CHECK (cod_allowed IN (0, 1)),
  sla_days INTEGER NOT NULL DEFAULT 3
);

CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  awb_number TEXT NOT NULL UNIQUE,
  merchant_id INTEGER NOT NULL REFERENCES users(id),
  rider_id INTEGER REFERENCES users(id),
  origin_pincode TEXT NOT NULL REFERENCES pincode_zones(pincode),
  dest_pincode TEXT NOT NULL REFERENCES pincode_zones(pincode),
  zone TEXT NOT NULL CHECK (zone IN ('LOCAL', 'REGIONAL', 'METRO', 'REMOTE')),
  receiver_name TEXT NOT NULL,
  receiver_phone TEXT NOT NULL,
  receiver_address TEXT NOT NULL,
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('PREPAID', 'COD')),
  cod_amount REAL NOT NULL DEFAULT 0,
  declared_value REAL NOT NULL DEFAULT 0,
  actual_weight_kg REAL NOT NULL,
  length_cm REAL NOT NULL,
  width_cm REAL NOT NULL,
  height_cm REAL NOT NULL,
  volumetric_weight_kg REAL NOT NULL,
  chargeable_weight_kg REAL NOT NULL,
  base_freight REAL NOT NULL,
  fuel_surcharge REAL NOT NULL,
  cod_fee REAL NOT NULL DEFAULT 0,
  gst_amount REAL NOT NULL,
  total_charge REAL NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'BOOKED',
      'PICKED_UP',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'NDR',
      'RTO_INITIATED',
      'RTO_DELIVERED',
      'CANCELLED'
    )
  ),
  delivery_otp TEXT NOT NULL,
  ndr_attempts INTEGER NOT NULL DEFAULT 0,
  promised_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tracking_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  location TEXT NOT NULL,
  remarks TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES users(id),
  awb_number TEXT,
  tx_type TEXT NOT NULL CHECK (
    tx_type IN (
      'RECHARGE',
      'SHIPMENT_DEBIT',
      'CANCEL_REFUND',
      'RTO_DEBIT',
      'COD_REMITTANCE',
      'CLAIM_PAYOUT'
    )
  ),
  amount REAL NOT NULL,
  balance_after REAL NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cod_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_code TEXT NOT NULL UNIQUE,
  merchant_id INTEGER NOT NULL REFERENCES users(id),
  shipment_count INTEGER NOT NULL DEFAULT 0,
  total_cod_amount REAL NOT NULL DEFAULT 0,
  remitted_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'REMITTED')),
  remitted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  awb_number TEXT NOT NULL,
  merchant_id INTEGER NOT NULL REFERENCES users(id),
  claim_type TEXT NOT NULL CHECK (claim_type IN ('DAMAGED', 'LOST', 'SHORT_DELIVERY')),
  claim_amount REAL NOT NULL,
  approved_amount REAL NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPROVED', 'REJECTED', 'PAID')),
  resolved_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_shipments_merchant ON shipments(merchant_id);
CREATE INDEX IF NOT EXISTS idx_shipments_status ON shipments(status);
CREATE INDEX IF NOT EXISTS idx_tracking_shipment ON tracking_events(shipment_id);
CREATE INDEX IF NOT EXISTS idx_wallet_merchant ON wallet_transactions(merchant_id);
