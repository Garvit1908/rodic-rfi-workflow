-- Highway RFI Workflow & Layer-Wise Progress Monitoring Schema
-- All chainages are stored internally as integer metres (e.g., 12+300 = 12300).
-- Supports:
--   Variant A: Curing time (layers.curing_hours)
--   Variant B: Revoked approvals + at-risk upper-layer cascade
--   Variant C: Realignment chainage equations (package_realignments + phys_from_m/phys_to_m)
--   Variant D: Minimum 100m RFI length with bounded gap-fill exception

BEGIN;

-- ============================================================================
-- Helper trigger functions
-- ============================================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 1. Users
-- ============================================================================

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(32) NOT NULL CHECK (role IN ('admin', 'contractor', 'engineer', 'project_manager')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_role ON users (role);

CREATE TRIGGER trg_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

-- ============================================================================
-- 2. Packages & Realignments (chainage equations)
-- ============================================================================

CREATE TABLE packages (
  id SERIAL PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  start_m INTEGER NOT NULL DEFAULT 0 CHECK (start_m >= 0),
  end_m INTEGER NOT NULL DEFAULT 20000 CHECK (end_m > start_m),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_packages_updated_at
BEFORE UPDATE ON packages
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE TABLE package_realignments (
  id SERIAL PRIMARY KEY,
  package_id INTEGER NOT NULL UNIQUE REFERENCES packages(id) ON DELETE CASCADE,
  back_station_m INTEGER NOT NULL CHECK (back_station_m >= 0),
  ahead_station_m INTEGER NOT NULL CHECK (ahead_station_m >= 0),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (back_station_m > ahead_station_m)
);

-- ============================================================================
-- 3. Layers (bottom-to-top sequence: 1 Embankment .. 6 BC)
-- ============================================================================

CREATE TABLE layers (
  id SERIAL PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL UNIQUE,
  sequence_order INTEGER NOT NULL UNIQUE CHECK (sequence_order >= 1),
  curing_hours INTEGER NOT NULL DEFAULT 0 CHECK (curing_hours >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 4. RFIs (Requests for Inspection)
-- ============================================================================

CREATE TABLE rfis (
  id SERIAL PRIMARY KEY,
  base_rfi_number VARCHAR(64) NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  display_number VARCHAR(80) NOT NULL UNIQUE,
  parent_rfi_id INTEGER REFERENCES rfis(id) ON DELETE SET NULL,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE RESTRICT,
  layer_id INTEGER NOT NULL REFERENCES layers(id) ON DELETE RESTRICT,
  from_m INTEGER NOT NULL CHECK (from_m >= 0),
  to_m INTEGER NOT NULL CHECK (to_m >= 0),
  from_section INTEGER NOT NULL DEFAULT 0 CHECK (from_section IN (0, 1)),
  to_section INTEGER NOT NULL DEFAULT 0 CHECK (to_section IN (0, 1)),
  phys_from_m INTEGER NOT NULL CHECK (phys_from_m >= 0),
  phys_to_m INTEGER NOT NULL CHECK (phys_to_m > phys_from_m),
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT 'Draft' CHECK (
    status IN (
      'Draft',
      'Submitted',
      'Scheduled',
      'Inspected',
      'Approved',
      'Rejected',
      'Partly approved',
      'Revoked'
    )
  ),
  at_risk BOOLEAN NOT NULL DEFAULT FALSE,
  at_risk_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  assigned_engineer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ,
  scheduled_at TIMESTAMPTZ,
  scheduled_for TIMESTAMPTZ,
  inspected_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  inspection_notes TEXT,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_rfis_base_revision UNIQUE (base_rfi_number, revision),
  CONSTRAINT chk_rfis_display_number CHECK (
    (revision = 0 AND display_number = base_rfi_number)
    OR (revision > 0 AND display_number = base_rfi_number || '/R' || revision)
  )
);

CREATE INDEX idx_rfis_pkg_layer_status ON rfis (package_id, layer_id, status);
CREATE INDEX idx_rfis_pkg_layer_phys_range ON rfis (package_id, layer_id, phys_from_m, phys_to_m);
CREATE INDEX idx_rfis_assigned_engineer ON rfis (assigned_engineer_id, status);
CREATE INDEX idx_rfis_created_by ON rfis (created_by);
CREATE INDEX idx_rfis_parent ON rfis (parent_rfi_id);

CREATE TRIGGER trg_rfis_updated_at
BEFORE UPDATE ON rfis
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

-- ============================================================================
-- 5. Approved Stretches (single source of truth for progress computation)
-- ============================================================================

CREATE TABLE rfi_approved_stretches (
  id SERIAL PRIMARY KEY,
  rfi_id INTEGER NOT NULL REFERENCES rfis(id) ON DELETE RESTRICT,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE RESTRICT,
  layer_id INTEGER NOT NULL REFERENCES layers(id) ON DELETE RESTRICT,
  from_m INTEGER NOT NULL CHECK (from_m >= 0),
  to_m INTEGER NOT NULL CHECK (to_m >= 0),
  from_section INTEGER NOT NULL DEFAULT 0 CHECK (from_section IN (0, 1)),
  to_section INTEGER NOT NULL DEFAULT 0 CHECK (to_section IN (0, 1)),
  phys_from_m INTEGER NOT NULL CHECK (phys_from_m >= 0),
  phys_to_m INTEGER NOT NULL CHECK (phys_to_m > phys_from_m),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_at TIMESTAMPTZ,
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revocation_reason TEXT
);

CREATE INDEX idx_approved_stretches_pkg_layer_active
  ON rfi_approved_stretches (package_id, layer_id, phys_from_m, phys_to_m)
  WHERE is_revoked = FALSE;
CREATE INDEX idx_approved_stretches_rfi
  ON rfi_approved_stretches (rfi_id);
CREATE INDEX idx_approved_stretches_approved_at
  ON rfi_approved_stretches (approved_at);

-- ============================================================================
-- 6. Monthly Plans (planned km per package, layer, and month)
-- ============================================================================

CREATE TABLE monthly_plans (
  id SERIAL PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE RESTRICT,
  layer_id INTEGER NOT NULL REFERENCES layers(id) ON DELETE RESTRICT,
  month_date DATE NOT NULL,
  planned_km NUMERIC(10, 3) NOT NULL CHECK (planned_km >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_plans_pkg_layer_month UNIQUE (package_id, layer_id, month_date)
);

CREATE INDEX idx_monthly_plans_pkg_layer_month
  ON monthly_plans (package_id, layer_id, month_date);

CREATE TRIGGER trg_monthly_plans_updated_at
BEFORE UPDATE ON monthly_plans
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

-- ============================================================================
-- 7. Audit Logs (strictly append-only; updates and deletes blocked by trigger)
-- ============================================================================

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  entity_type VARCHAR(64) NOT NULL,
  entity_id BIGINT NOT NULL,
  actor_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  action VARCHAR(64) NOT NULL,
  old_value JSONB,
  new_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor ON audit_logs (actor_id, created_at DESC);

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();

COMMIT;
