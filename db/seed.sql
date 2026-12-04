-- Seed data for Highway RFI Workflow & Layer-Wise Progress Monitoring
-- Shared password for all demo accounts: Demo@1234

BEGIN;

-- ============================================================================
-- 1. Demo Users (all 4 roles; password: Demo@1234)
-- ============================================================================

INSERT INTO users (name, email, password_hash, role)
VALUES
  (
    'Admin User',
    'admin@highway-rfi.local',
    '$2a$10$kd2YyS1yV7QEanSXbb40VOuMeZXgCMceYx5/hwIe9mbSNn42rz4T6',
    'admin'
  ),
  (
    'Apex Road Contractors',
    'contractor@highway-rfi.local',
    '$2a$10$kd2YyS1yV7QEanSXbb40VOuMeZXgCMceYx5/hwIe9mbSNn42rz4T6',
    'contractor'
  ),
  (
    'Priya Sharma (Site Engineer)',
    'engineer@highway-rfi.local',
    '$2a$10$kd2YyS1yV7QEanSXbb40VOuMeZXgCMceYx5/hwIe9mbSNn42rz4T6',
    'engineer'
  ),
  (
    'Rahul Verma (Senior Engineer)',
    'engineer2@highway-rfi.local',
    '$2a$10$kd2YyS1yV7QEanSXbb40VOuMeZXgCMceYx5/hwIe9mbSNn42rz4T6',
    'engineer'
  ),
  (
    'Vikram Mehta (Project Manager)',
    'pm@highway-rfi.local',
    '$2a$10$kd2YyS1yV7QEanSXbb40VOuMeZXgCMceYx5/hwIe9mbSNn42rz4T6',
    'project_manager'
  )
ON CONFLICT (email) DO NOTHING;

-- ============================================================================
-- 2. Packages & Realignments (Variant C: 14+600 -> 14+450 on PKG-1)
-- ============================================================================

INSERT INTO packages (code, name, start_m, end_m)
VALUES
  ('PKG-1', 'Package 1 - North Corridor (0+000 to 20+000)', 0, 20000),
  ('PKG-2', 'Package 2 - South Corridor (0+000 to 20+000)', 0, 20000)
ON CONFLICT (code) DO NOTHING;

INSERT INTO package_realignments (package_id, back_station_m, ahead_station_m, note)
SELECT
  id,
  14600,
  14450,
  'Realignment jump back at 14+600 to 14+450 (+150 m physical chainage offset)'
FROM packages
WHERE code = 'PKG-1'
ON CONFLICT (package_id) DO NOTHING;

-- ============================================================================
-- 3. Layers (bottom-to-top sequence 1..6; Variant A curing times on GSB=24h, DBM=72h)
-- ============================================================================

INSERT INTO layers (code, name, sequence_order, curing_hours)
VALUES
  ('EMB', 'Embankment', 1, 0),
  ('SUB', 'Subgrade', 2, 0),
  ('GSB', 'GSB', 3, 24),
  ('WMM', 'WMM', 4, 0),
  ('DBM', 'DBM', 5, 72),
  ('BC', 'BC', 6, 0)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- 4. Monthly Plans (6-month window centered around current month, 20.0 km/layer)
-- ============================================================================

WITH plan_template (layer_code, month_offset, planned_km) AS (
  VALUES
    -- Embankment
    ('EMB', -3, 3.000), ('EMB', -2, 3.500), ('EMB', -1, 3.500),
    ('EMB',  0, 3.500), ('EMB',  1, 3.500), ('EMB',  2, 3.000),
    -- Subgrade
    ('SUB', -3, 2.000), ('SUB', -2, 3.000), ('SUB', -1, 3.500),
    ('SUB',  0, 3.500), ('SUB',  1, 4.000), ('SUB',  2, 4.000),
    -- GSB
    ('GSB', -3, 1.500), ('GSB', -2, 2.500), ('GSB', -1, 3.000),
    ('GSB',  0, 3.500), ('GSB',  1, 4.500), ('GSB',  2, 5.000),
    -- WMM
    ('WMM', -3, 0.500), ('WMM', -2, 1.500), ('WMM', -1, 2.500),
    ('WMM',  0, 3.500), ('WMM',  1, 5.500), ('WMM',  2, 6.500),
    -- DBM
    ('DBM', -3, 0.000), ('DBM', -2, 1.000), ('DBM', -1, 2.000),
    ('DBM',  0, 3.000), ('DBM',  1, 6.000), ('DBM',  2, 8.000),
    -- BC
    ('BC',  -3, 0.000), ('BC',  -2, 0.500), ('BC',  -1, 1.000),
    ('BC',   0, 2.500), ('BC',   1, 7.000), ('BC',   2, 9.000)
)
INSERT INTO monthly_plans (package_id, layer_id, month_date, planned_km)
SELECT
  p.id,
  l.id,
  (date_trunc('month', CURRENT_DATE) + (pt.month_offset || ' months')::interval)::date,
  pt.planned_km
FROM packages p
CROSS JOIN plan_template pt
JOIN layers l ON l.code = pt.layer_code
ON CONFLICT (package_id, layer_id, month_date) DO NOTHING;

-- ============================================================================
-- 5. Realistic RFIs (Root / Revision 0 RFIs)
--    - PKG-1 WMM has 0.0 km approved initially for the 10+000..11+000 panel test.
--    - PKG-1 GSB 5+000..5+500 approved 2 hours ago for Variant A (Curing Time).
--    - PKG-1 EMB 14+450..14+600 (Pre) & (Post) approved for Variant C (Realignment).
--    - PKG-2 EMB 2+000..2+500 & 2+560..3+000 approved leaving 60 m gap for Variant D.
-- ============================================================================

INSERT INTO rfis (
  base_rfi_number,
  revision,
  display_number,
  parent_rfi_id,
  package_id,
  layer_id,
  from_m,
  to_m,
  from_section,
  to_section,
  phys_from_m,
  phys_to_m,
  description,
  status,
  version,
  created_by,
  assigned_engineer_id,
  submitted_at,
  scheduled_at,
  scheduled_for,
  inspected_at,
  decided_at,
  decided_by,
  inspection_notes,
  rejection_reason
)
SELECT
  v.base_rfi_number,
  0,
  v.base_rfi_number,
  NULL,
  p.id,
  l.id,
  v.from_m,
  v.to_m,
  v.from_section,
  v.to_section,
  v.phys_from_m,
  v.phys_to_m,
  v.description,
  v.status,
  1,
  contractor.id,
  CASE WHEN v.assigned_email IS NOT NULL THEN eng.id ELSE NULL END,
  v.submitted_at,
  v.scheduled_at,
  v.scheduled_for,
  v.inspected_at,
  v.decided_at,
  CASE WHEN v.decided_at IS NOT NULL THEN eng.id ELSE NULL END,
  v.inspection_notes,
  v.rejection_reason
FROM (
  VALUES
    -- PKG-1: Embankment
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0001', 0, 3000, 0, 0, 0, 3000,
      'Embankment layers 1-5 compaction and MDD test (0+000 to 3+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '78 days', NOW() - INTERVAL '77 days', NOW() - INTERVAL '76 days',
      NOW() - INTERVAL '76 days', NOW() - INTERVAL '75 days',
      'Compaction >= 97% MDD achieved across all test pits.', NULL
    ),
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0002', 3000, 6000, 0, 0, 3000, 6000,
      'Embankment filling and rolling (3+000 to 6+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '48 days', NOW() - INTERVAL '47 days', NOW() - INTERVAL '46 days',
      NOW() - INTERVAL '46 days', NOW() - INTERVAL '45 days',
      'Levels and side slopes verified within tolerance.', NULL
    ),
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0003', 10000, 12000, 0, 0, 10000, 12000,
      'Embankment preparation for northern section (10+000 to 12+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '53 days', NOW() - INTERVAL '52 days', NOW() - INTERVAL '51 days',
      NOW() - INTERVAL '51 days', NOW() - INTERVAL '50 days',
      'Approved after moisture content and density checks.', NULL
    ),
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0004', 6000, 7000, 0, 0, 6000, 7000,
      'Embankment stretch awaiting site inspection (6+000 to 7+000)',
      'Submitted', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '60 hours', NULL, NULL,
      NULL, NULL,
      NULL, NULL
    ),
    -- Variant C Realignment Demo on PKG-1 Embankment (two distinct 150 m stretches)
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0005', 14450, 14600, 0, 0, 14450, 14600,
      'Embankment pre-realignment zone (14+450 Pre to 14+600 Pre)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '17 days', NOW() - INTERVAL '16 days', NOW() - INTERVAL '15 days',
      NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days',
      'Pre-realignment stretch up to jump station 14+600 approved.', NULL
    ),
    (
      'PKG-1', 'EMB', 'PKG-1/EMB/0006', 14450, 14600, 1, 1, 14600, 14750,
      'Embankment post-realignment zone (14+450 Post to 14+600 Post)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days', NOW() - INTERVAL '13 days',
      NOW() - INTERVAL '13 days', NOW() - INTERVAL '12 days',
      'Post-realignment stretch starting at ahead station 14+450 approved.', NULL
    ),

    -- PKG-1: Subgrade
    (
      'PKG-1', 'SUB', 'PKG-1/SUB/0001', 0, 3000, 0, 0, 0, 3000,
      'Subgrade 500mm select soil compaction and CBR verification (0+000 to 3+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '63 days', NOW() - INTERVAL '62 days', NOW() - INTERVAL '61 days',
      NOW() - INTERVAL '61 days', NOW() - INTERVAL '60 days',
      'CBR > 8% and surface camber checked.', NULL
    ),
    (
      'PKG-1', 'SUB', 'PKG-1/SUB/0002', 3000, 5000, 0, 0, 3000, 5000,
      'Subgrade preparation and proof rolling (3+000 to 5+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '41 days', NOW() - INTERVAL '40 days', NOW() - INTERVAL '39 days',
      NOW() - INTERVAL '39 days', NOW() - INTERVAL '38 days',
      'No rutting observed during 8T roller pass.', NULL
    ),
    (
      'PKG-1', 'SUB', 'PKG-1/SUB/0003', 10000, 11500, 0, 0, 10000, 11500,
      'Subgrade finished level and compaction check (10+000 to 11+500)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '43 days', NOW() - INTERVAL '42 days', NOW() - INTERVAL '41 days',
      NOW() - INTERVAL '41 days', NOW() - INTERVAL '40 days',
      'All core cutter densities pass specification.', NULL
    ),
    (
      'PKG-1', 'SUB', 'PKG-1/SUB/0004', 11500, 12000, 0, 0, 11500, 12000,
      'Subgrade finishing and dressing draft request (11+500 to 12+000)',
      'Draft', NULL,
      NULL, NULL, NULL,
      NULL, NULL,
      NULL, NULL
    ),
    (
      'PKG-1', 'SUB', 'PKG-1/SUB/0005', 5000, 5500, 0, 0, 5000, 5500,
      'Subgrade compaction and CBR verification (5+000 to 5+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '18 days', NOW() - INTERVAL '17 days', NOW() - INTERVAL '16 days',
      NOW() - INTERVAL '16 days', NOW() - INTERVAL '15 days',
      'Subgrade CBR and compaction approved ahead of GSB.', NULL
    ),

    -- PKG-1: GSB (10+000..10+500 & 10+700..11+000 Approved >4d ago; 5+000..5+500 Approved 2h ago)
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0001', 0, 2500, 0, 0, 0, 2500,
      'Granular Sub-Base Grading-I laying and compaction (0+000 to 2+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '38 days', NOW() - INTERVAL '37 days', NOW() - INTERVAL '36 days',
      NOW() - INTERVAL '36 days', NOW() - INTERVAL '35 days',
      'Gradation and FDD meet MoRTH Table 400-1.', NULL
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0002', 2500, 4000, 0, 0, 2500, 4000,
      'Granular Sub-Base drainage layer compaction (2+500 to 4+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '23 days', NOW() - INTERVAL '22 days', NOW() - INTERVAL '21 days',
      NOW() - INTERVAL '21 days', NOW() - INTERVAL '20 days',
      'Layer thickness 200mm verified.', NULL
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0003', 4000, 4500, 0, 0, 4000, 4500,
      'GSB stretch inspected and ready for sign-off (4+000 to 4+500)',
      'Inspected', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '3 days', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day',
      NOW() - INTERVAL '1 day', NULL,
      'Site FDD and level readings recorded; ready for approval.', NULL
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0004', 5000, 5500, 0, 0, 5000, 5500,
      'Freshly approved GSB stretch for curing-time check (5+000 to 5+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', NOW() - INTERVAL '12 hours',
      NOW() - INTERVAL '6 hours', NOW() - INTERVAL '2 hours',
      'Approved 2 hours ago; 24-hour curing wait applies before WMM request.', NULL
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0042', 10000, 10500, 0, 0, 10000, 10500,
      'GSB compaction and level check (10+000 to 10+500)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '13 days', NOW() - INTERVAL '12 days', NOW() - INTERVAL '11 days',
      NOW() - INTERVAL '11 days', NOW() - INTERVAL '10 days',
      'Approved across full 500m stretch.', NULL
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0043', 10500, 10700, 0, 0, 10500, 10700,
      'GSB stretch around culvert approach (10+500 to 10+700)',
      'Rejected', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '11 days', NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days',
      NOW() - INTERVAL '9 days', NOW() - INTERVAL '8 days',
      'Two test pits failed field dry density check.',
      'Field dry density (95.4% MDD) below 98% requirement; re-compact and retest.'
    ),
    (
      'PKG-1', 'GSB', 'PKG-1/GSB/0044', 10700, 11000, 0, 0, 10700, 11000,
      'GSB compaction and gradation check (10+700 to 11+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '12 days', NOW() - INTERVAL '11 days', NOW() - INTERVAL '10 days',
      NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days',
      'Approved across 10+700 to 11+000.', NULL
    ),

    -- PKG-1: WMM (0.0 km approved initially so panel test approval of 0.3 km yields 0.3)
    (
      'PKG-1', 'WMM', 'PKG-1/WMM/0001', 0, 1000, 0, 0, 0, 1000,
      'Wet Mix Macadam laying and rolling awaiting inspection (0+000 to 1+000)',
      'Submitted', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '80 hours', NULL, NULL,
      NULL, NULL,
      NULL, NULL
    ),
    (
      'PKG-1', 'WMM', 'PKG-1/WMM/0002', 1000, 2000, 0, 0, 1000, 2000,
      'WMM 250mm compacted stretch inspected on site (1+000 to 2+000)',
      'Inspected', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '4 days', NOW() - INTERVAL '3 days', NOW() - INTERVAL '12 hours',
      NOW() - INTERVAL '12 hours', NULL,
      'Surface finish and density tests completed; awaiting final decision.', NULL
    ),
    (
      'PKG-1', 'WMM', 'PKG-1/WMM/0003', 2500, 3200, 0, 0, 2500, 3200,
      'WMM placement scheduled for joint inspection (2+500 to 3+200)',
      'Scheduled', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', NOW() + INTERVAL '6 hours',
      NULL, NULL,
      NULL, NULL
    ),

    -- PKG-2: Embankment (includes Variant D 60 m gap fixture: 2+000..2+500 & 2+560..3+000)
    (
      'PKG-2', 'EMB', 'PKG-2/EMB/0001', 2000, 2500, 0, 0, 2000, 2500,
      'Package 2 embankment west of culvert gap (2+000 to 2+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '83 days', NOW() - INTERVAL '82 days', NOW() - INTERVAL '81 days',
      NOW() - INTERVAL '81 days', NOW() - INTERVAL '80 days',
      'Compaction and geometry compliant.', NULL
    ),
    (
      'PKG-2', 'EMB', 'PKG-2/EMB/0002', 2560, 3000, 0, 0, 2560, 3000,
      'Package 2 embankment east of 60m culvert gap (2+560 to 3+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '82 days', NOW() - INTERVAL '81 days', NOW() - INTERVAL '80 days',
      NOW() - INTERVAL '80 days', NOW() - INTERVAL '79 days',
      'Compaction and geometry compliant; 2+500 to 2+560 left for box-culvert backfill.', NULL
    ),
    (
      'PKG-2', 'EMB', 'PKG-2/EMB/0003', 3000, 6000, 0, 0, 3000, 6000,
      'Package 2 initial corridor embankment (3+000 to 6+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '73 days', NOW() - INTERVAL '72 days', NOW() - INTERVAL '71 days',
      NOW() - INTERVAL '71 days', NOW() - INTERVAL '70 days',
      'Approved.', NULL
    ),
    (
      'PKG-2', 'EMB', 'PKG-2/EMB/0004', 6000, 10000, 0, 0, 6000, 10000,
      'Package 2 mid-corridor embankment (6+000 to 10+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '58 days', NOW() - INTERVAL '57 days', NOW() - INTERVAL '56 days',
      NOW() - INTERVAL '56 days', NOW() - INTERVAL '55 days',
      'Approved.', NULL
    ),
    (
      'PKG-2', 'EMB', 'PKG-2/EMB/0005', 10000, 12000, 0, 0, 10000, 12000,
      'Package 2 embankment inspection completed (10+000 to 12+000)',
      'Inspected', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '3 days', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day',
      NOW() - INTERVAL '8 hours', NULL,
      'Density results logged.', NULL
    ),

    -- PKG-2: Subgrade (strictly inside EMB 3+000..10+000)
    (
      'PKG-2', 'SUB', 'PKG-2/SUB/0001', 3000, 6000, 0, 0, 3000, 6000,
      'Package 2 subgrade compaction (3+000 to 6+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '68 days', NOW() - INTERVAL '67 days', NOW() - INTERVAL '66 days',
      NOW() - INTERVAL '66 days', NOW() - INTERVAL '65 days',
      'Approved.', NULL
    ),
    (
      'PKG-2', 'SUB', 'PKG-2/SUB/0002', 6000, 8000, 0, 0, 6000, 8000,
      'Package 2 subgrade preparation (6+000 to 8+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '45 days', NOW() - INTERVAL '44 days', NOW() - INTERVAL '43 days',
      NOW() - INTERVAL '43 days', NOW() - INTERVAL '42 days',
      'Approved.', NULL
    ),

    -- PKG-2: GSB (includes a Partly approved RFI)
    (
      'PKG-2', 'GSB', 'PKG-2/GSB/0001', 3000, 5000, 0, 0, 3000, 5000,
      'Package 2 GSB first stretch (3+000 to 5+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '53 days', NOW() - INTERVAL '52 days', NOW() - INTERVAL '51 days',
      NOW() - INTERVAL '51 days', NOW() - INTERVAL '50 days',
      'Approved.', NULL
    ),
    (
      'PKG-2', 'GSB', 'PKG-2/GSB/0002', 5000, 7000, 0, 0, 5000, 7000,
      'Package 2 GSB continuous stretch (5+000 to 7+000)',
      'Partly approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '35 days', NOW() - INTERVAL '34 days', NOW() - INTERVAL '33 days',
      NOW() - INTERVAL '33 days', NOW() - INTERVAL '32 days',
      'Approved 5+000 to 6+000; 6+000 to 7+000 failed surface tolerance.',
      'Edge undulations beyond +/-10mm on 6+000 to 7+000.'
    ),

    -- PKG-2: WMM
    (
      'PKG-2', 'WMM', 'PKG-2/WMM/0001', 3000, 4500, 0, 0, 3000, 4500,
      'Package 2 WMM base course (3+000 to 4+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '43 days', NOW() - INTERVAL '42 days', NOW() - INTERVAL '41 days',
      NOW() - INTERVAL '41 days', NOW() - INTERVAL '40 days',
      'Approved.', NULL
    ),
    (
      'PKG-2', 'WMM', 'PKG-2/WMM/0002', 4500, 6000, 0, 0, 4500, 6000,
      'Package 2 WMM base course (4+500 to 6+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '23 days', NOW() - INTERVAL '22 days', NOW() - INTERVAL '21 days',
      NOW() - INTERVAL '21 days', NOW() - INTERVAL '20 days',
      'Approved.', NULL
    ),

    -- PKG-2: DBM
    (
      'PKG-2', 'DBM', 'PKG-2/DBM/0001', 3000, 4500, 0, 0, 3000, 4500,
      'Dense Bituminous Macadam binder course (3+000 to 4+500)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '31 days', NOW() - INTERVAL '30 days', NOW() - INTERVAL '29 days',
      NOW() - INTERVAL '29 days', NOW() - INTERVAL '28 days',
      'Core density >= 98% and Marshall stability verified.', NULL
    ),
    (
      'PKG-2', 'DBM', 'PKG-2/DBM/0002', 4500, 5500, 0, 0, 4500, 5500,
      'Dense Bituminous Macadam stretch waiting inspection (4+500 to 5+500)',
      'Submitted', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '78 hours', NULL, NULL,
      NULL, NULL,
      NULL, NULL
    ),

    -- PKG-2: BC
    (
      'PKG-2', 'BC', 'PKG-2/BC/0001', 3000, 4000, 0, 0, 3000, 4000,
      'Bituminous Concrete wearing course (3+000 to 4+000)',
      'Approved', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days', NOW() - INTERVAL '13 days',
      NOW() - INTERVAL '13 days', NOW() - INTERVAL '12 days',
      'Riding quality and binder content compliant.', NULL
    ),
    (
      'PKG-2', 'BC', 'PKG-2/BC/0002', 4000, 4500, 0, 0, 4000, 4500,
      'Bituminous Concrete wearing course (4+000 to 4+500)',
      'Rejected', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '8 days', NOW() - INTERVAL '7 days', NOW() - INTERVAL '6 days',
      NOW() - INTERVAL '6 days', NOW() - INTERVAL '5 days',
      'Extraction test indicates low binder percentage.',
      'Bitumen content outside tolerance; mill, remix and re-lay.'
    )
) AS v (
  pkg_code, layer_code, base_rfi_number,
  from_m, to_m, from_section, to_section, phys_from_m, phys_to_m,
  description, status, assigned_email,
  submitted_at, scheduled_at, scheduled_for, inspected_at, decided_at,
  inspection_notes, rejection_reason
)
JOIN packages p ON p.code = v.pkg_code
JOIN layers l ON l.code = v.layer_code
JOIN users contractor ON contractor.email = 'contractor@highway-rfi.local'
LEFT JOIN users eng ON eng.email = v.assigned_email
ON CONFLICT (display_number) DO NOTHING;

-- ============================================================================
-- 6. Revision /R1 RFIs (linked to Partly approved and Rejected parents)
-- ============================================================================

INSERT INTO rfis (
  base_rfi_number,
  revision,
  display_number,
  parent_rfi_id,
  package_id,
  layer_id,
  from_m,
  to_m,
  from_section,
  to_section,
  phys_from_m,
  phys_to_m,
  description,
  status,
  version,
  created_by,
  assigned_engineer_id,
  submitted_at,
  scheduled_at,
  scheduled_for,
  inspected_at,
  decided_at,
  decided_by,
  inspection_notes,
  rejection_reason
)
SELECT
  parent.base_rfi_number,
  1,
  parent.base_rfi_number || '/R1',
  parent.id,
  parent.package_id,
  parent.layer_id,
  rv.from_m,
  rv.to_m,
  0,
  0,
  rv.from_m,
  rv.to_m,
  rv.description,
  rv.status,
  1,
  contractor.id,
  eng.id,
  rv.submitted_at,
  rv.scheduled_at,
  rv.scheduled_for,
  rv.inspected_at,
  rv.decided_at,
  CASE WHEN rv.decided_at IS NOT NULL THEN eng.id ELSE NULL END,
  rv.inspection_notes,
  NULL
FROM (
  VALUES
    (
      'PKG-2/GSB/0002', 6000, 7000,
      'Re-graded and re-compacted GSB on rejected tail stretch (6+000 to 7+000)',
      'Approved', 'engineer2@highway-rfi.local',
      NOW() - INTERVAL '28 days', NOW() - INTERVAL '27 days', NOW() - INTERVAL '26 days',
      NOW() - INTERVAL '26 days', NOW() - INTERVAL '25 days',
      'Surface tolerance within +/-6mm after rectification.'
    ),
    (
      'PKG-2/BC/0002', 4000, 4500,
      'Resubmitted BC wearing course after mix rectification (4+000 to 4+500)',
      'Scheduled', 'engineer@highway-rfi.local',
      NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', NOW() + INTERVAL '4 hours',
      NULL, NULL,
      NULL
    )
) AS rv (
  parent_display_number, from_m, to_m, description, status, assigned_email,
  submitted_at, scheduled_at, scheduled_for, inspected_at, decided_at, inspection_notes
)
JOIN rfis parent ON parent.display_number = rv.parent_display_number
JOIN users contractor ON contractor.email = 'contractor@highway-rfi.local'
JOIN users eng ON eng.email = rv.assigned_email
ON CONFLICT (display_number) DO NOTHING;

-- ============================================================================
-- 7. Approved Stretches (populated strictly from Approved / Partly approved RFIs)
-- ============================================================================

INSERT INTO rfi_approved_stretches (
  rfi_id,
  package_id,
  layer_id,
  from_m,
  to_m,
  from_section,
  to_section,
  phys_from_m,
  phys_to_m,
  approved_at
)
SELECT
  r.id,
  r.package_id,
  r.layer_id,
  r.from_m,
  CASE
    WHEN r.display_number = 'PKG-2/GSB/0002' THEN 6000
    ELSE r.to_m
  END,
  r.from_section,
  r.to_section,
  r.phys_from_m,
  CASE
    WHEN r.display_number = 'PKG-2/GSB/0002' THEN 6000
    ELSE r.phys_to_m
  END,
  COALESCE(r.decided_at, NOW())
FROM rfis r
WHERE r.status IN ('Approved', 'Partly approved')
  AND NOT EXISTS (
    SELECT 1 FROM rfi_approved_stretches s WHERE s.rfi_id = r.id
  );

-- ============================================================================
-- 8. Initial Audit Logs (append-only baseline entries for seeded RFIs)
-- ============================================================================

INSERT INTO audit_logs (entity_type, entity_id, actor_id, action, old_value, new_value, created_at)
SELECT
  'rfi',
  r.id,
  COALESCE(r.decided_by, r.assigned_engineer_id, r.created_by),
  CASE r.status
    WHEN 'Draft' THEN 'RFI_CREATED'
    WHEN 'Submitted' THEN 'RFI_SUBMITTED'
    WHEN 'Scheduled' THEN 'RFI_SCHEDULED'
    WHEN 'Inspected' THEN 'RFI_INSPECTED'
    WHEN 'Approved' THEN 'RFI_APPROVED'
    WHEN 'Rejected' THEN 'RFI_REJECTED'
    WHEN 'Partly approved' THEN 'RFI_PARTLY_APPROVED'
    WHEN 'Revoked' THEN 'RFI_APPROVAL_REVOKED'
  END,
  NULL,
  jsonb_build_object(
    'display_number', r.display_number,
    'status', r.status,
    'from_m', r.from_m,
    'to_m', r.to_m,
    'from_section', r.from_section,
    'to_section', r.to_section,
    'phys_from_m', r.phys_from_m,
    'phys_to_m', r.phys_to_m,
    'revision', r.revision
  ),
  COALESCE(r.decided_at, r.inspected_at, r.scheduled_at, r.submitted_at, r.created_at)
FROM rfis r
WHERE NOT EXISTS (
  SELECT 1
  FROM audit_logs a
  WHERE a.entity_type = 'rfi' AND a.entity_id = r.id
);

COMMIT;
