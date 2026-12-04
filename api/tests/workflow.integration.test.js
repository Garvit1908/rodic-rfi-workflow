import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const { Pool } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const ADMIN_DB_URL =
  process.env.TEST_ADMIN_DATABASE_URL ||
  'postgres://rfi_user:rfi_pass@localhost:5432/postgres';
const TEST_DB_NAME = 'rfi_test';
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  `postgres://rfi_user:rfi_pass@localhost:5432/${TEST_DB_NAME}`;

async function resetTestDatabase() {
  const adminPool = new Pool({ connectionString: ADMIN_DB_URL });
  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TEST_DB_NAME]
    );
    await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME}`);
    await adminPool.query(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await adminPool.end();
  }

  const testPool = new Pool({ connectionString: TEST_DB_URL });
  const schemaSql = await fs.readFile(path.join(ROOT_DIR, 'db/schema.sql'), 'utf8');
  const seedSql = await fs.readFile(path.join(ROOT_DIR, 'db/seed.sql'), 'utf8');
  await testPool.query(schemaSql);
  await testPool.query(seedSql);
  return testPool;
}

describe('RFI Workflow HTTP Integration Tests', () => {
  let pool;
  let app;
  let tokens = {};
  let pkg1;
  let pkg2;
  let layersByCode = {};

  beforeAll(async () => {
    pool = await resetTestDatabase();
    app = createApp({ pool });

    const credentials = [
      ['admin', 'admin@highway-rfi.local'],
      ['contractor', 'contractor@highway-rfi.local'],
      ['engineer', 'engineer@highway-rfi.local'],
      ['engineer2', 'engineer2@highway-rfi.local'],
      ['pm', 'pm@highway-rfi.local']
    ];

    for (const [key, email] of credentials) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'Demo@1234' });
      expect(res.status).toBe(200);
      expect(res.body.token).toBeTruthy();
      tokens[key] = res.body.token;
    }

    const pkgRes = await request(app)
      .get('/api/packages')
      .set('Authorization', `Bearer ${tokens.contractor}`);
    expect(pkgRes.status).toBe(200);
    pkg1 = pkgRes.body.packages.find((p) => p.code === 'PKG-1');
    pkg2 = pkgRes.body.packages.find((p) => p.code === 'PKG-2');
    expect(pkg1).toBeTruthy();
    expect(pkg2).toBeTruthy();

    const layerRes = await request(app)
      .get('/api/layers')
      .set('Authorization', `Bearer ${tokens.contractor}`);
    expect(layerRes.status).toBe(200);
    for (const l of layerRes.body.layers) {
      layersByCode[l.code] = l;
    }
  }, 20000);

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('authenticates users via JWT and verifies /api/me and RBAC', async () => {
    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'contractor@highway-rfi.local', password: 'WrongPassword' });
    expect(badLogin.status).toBe(401);

    const meRes = await request(app)
      .get('/api/me')
      .set('Authorization', `Bearer ${tokens.engineer}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toMatchObject({
      email: 'engineer@highway-rfi.local',
      role: 'engineer'
    });

    const unauth = await request(app).get('/api/packages');
    expect(unauth.status).toBe(401);

    const forbiddenUsers = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${tokens.contractor}`);
    expect(forbiddenUsers.status).toBe(403);

    const adminUsers = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${tokens.admin}`);
    expect(adminUsers.status).toBe(200);
    expect(adminUsers.body.users.length).toBeGreaterThanOrEqual(5);
    expect(adminUsers.body.users[0].password_hash).toBeUndefined();
  });

  it('executes the exact panel scenario: lower-layer gap refusal, partial approval split, and WMM km_done === 0.3', async () => {
    // Initial WMM km_done on PKG-1 must be 0.0
    const initialProgress = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(initialProgress.status).toBe(200);
    const initialWmm = initialProgress.body.layers.find((l) => l.layer_code === 'WMM');
    expect(initialWmm.km_done).toBe(0);

    // 1. Raise WMM RFI for 10+000 to 11+000 -> refused naming 10+500 to 10+700
    const gapRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.WMM.id,
        from_m: '10+000',
        to_m: '11+000',
        description: 'WMM across GSB gap'
      });
    expect(gapRes.status).toBe(400);
    expect(gapRes.body.error).toBe('GSB not approved on 10+500 to 10+700');

    // 2. Raise WMM RFI for 10+000 to 10+500 -> succeeds in Submitted status
    const createRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.WMM.id,
        from_m: 10000,
        to_m: 10500,
        description: 'WMM 10+000 to 10+500 panel test'
      });
    expect(createRes.status).toBe(201);
    const createdRfi = createRes.body.rfi;
    expect(createdRfi.status).toBe('Submitted');
    expect(createdRfi.version).toBe(1);
    expect(createdRfi.from_chainage).toBe('10+000');
    expect(createdRfi.to_chainage).toBe('10+500');

    // Wrong role (403) & invalid transition (400) checks
    const contractorSchedule = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ target_status: 'Scheduled', expectedVersion: 1 });
    expect(contractorSchedule.status).toBe(403);

    const skipTransition = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Approved', expectedVersion: 1 });
    expect(skipTransition.status).toBe(400);

    // 3. Schedule -> Inspect -> Partly approve (10+000 to 10+300)
    const schedRes = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Scheduled', expectedVersion: 1 });
    expect(schedRes.status).toBe(200);
    expect(schedRes.body.rfi.version).toBe(2);

    const inspRes = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({
        target_status: 'Inspected',
        expectedVersion: 2,
        inspection_notes: 'First 300m compacted properly; tail 200m needs re-rolling.'
      });
    expect(inspRes.status).toBe(200);
    expect(inspRes.body.rfi.version).toBe(3);

    // Contractor attempting Inspected -> Approved must return 403
    const contractorApprove = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ target_status: 'Approved', expectedVersion: 3 });
    expect(contractorApprove.status).toBe(403);

    const partialRes = await request(app)
      .post(`/api/rfis/${createdRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({
        target_status: 'Partly approved',
        expectedVersion: 3,
        approvedRanges: [{ from_m: 10000, to_m: 10300 }],
        rejection_reason: 'Edge moisture high from 10+300 to 10+500'
      });
    expect(partialRes.status).toBe(200);
    expect(partialRes.body.rfi.status).toBe('Partly approved');
    expect(partialRes.body.approved_stretches).toHaveLength(1);
    expect(partialRes.body.approved_stretches[0]).toMatchObject({
      from_m: 10000,
      to_m: 10300,
      length_km: 0.3
    });
    expect(partialRes.body.rejected_revisions).toHaveLength(1);
    const splitChild = partialRes.body.rejected_revisions[0];
    expect(splitChild.display_number).toBe(`${createdRfi.base_rfi_number}/R1`);
    expect(splitChild.status).toBe('Rejected');
    expect(splitChild.from_m).toBe(10300);
    expect(splitChild.to_m).toBe(10500);

    // 4. Verify WMM km_done === 0.3
    const afterPartialProgress = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(afterPartialProgress.status).toBe(200);
    const updatedWmm = afterPartialProgress.body.layers.find(
      (l) => l.layer_code === 'WMM'
    );
    expect(updatedWmm.km_done).toBe(0.3);

    // 5. Resubmitting the split rejected revision (10+300..10+500) succeeds without false overlap
    const resubmitRes = await request(app)
      .post(`/api/rfis/${splitChild.id}/resubmit`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ description: 'Re-rolled and dried 10+300 to 10+500' });
    expect(resubmitRes.status).toBe(201);
    const r2 = resubmitRes.body.rfi;
    expect(r2.display_number).toBe(`${createdRfi.base_rfi_number}/R2`);
    expect(r2.revision).toBe(2);
    expect(r2.status).toBe('Submitted');
    expect(r2.parent_rfi_id).toBe(splitChild.id);

    // Overlapping request on 10+300..10+500 must now fail (409) against open R2
    const overlapRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.WMM.id,
        from_m: 10300,
        to_m: 10500
      });
    expect(overlapRes.status).toBe(409);
    expect(overlapRes.body.error).toContain(r2.display_number);

    // Audit trail on parent RFI captures every transition
    const auditRes = await request(app)
      .get(`/api/rfis/${createdRfi.id}/audit`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.audit_logs.map((a) => a.action);
    expect(actions).toEqual([
      'RFI_CREATED_AND_SUBMITTED',
      'RFI_SCHEDULED',
      'RFI_INSPECTED',
      'RFI_PARTLY_APPROVED'
    ]);
  });

  it('prevents concurrent double approval when two engineers approve at the same moment', async () => {
    const listRes = await request(app)
      .get('/api/rfis')
      .query({ package_id: pkg1.id, status: 'Inspected' })
      .set('Authorization', `Bearer ${tokens.engineer}`);
    expect(listRes.status).toBe(200);
    const target = listRes.body.rfis.find(
      (r) => r.display_number === 'PKG-1/GSB/0003'
    );
    expect(target).toBeTruthy();

    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/rfis/${target.id}/transition`)
        .set('Authorization', `Bearer ${tokens.engineer}`)
        .send({ target_status: 'Approved', expectedVersion: target.version }),
      request(app)
        .post(`/api/rfis/${target.id}/transition`)
        .set('Authorization', `Bearer ${tokens.engineer2}`)
        .send({ target_status: 'Approved', expectedVersion: target.version })
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const conflictRes = res1.status === 409 ? res1 : res2;
    expect(conflictRes.body.error).toBe(
      'This RFI was already updated by another engineer. Please refresh.'
    );

    const stretchCountRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM rfi_approved_stretches WHERE rfi_id = $1',
      [target.id]
    );
    expect(stretchCountRes.rows[0].cnt).toBe(1);
  });

  it('enforces Variant A curing time on freshly approved GSB (5+000 to 5+500)', async () => {
    const res = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.WMM.id,
        from_m: 5000,
        to_m: 5500,
        description: 'Attempt WMM before 24h GSB curing finishes'
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Curing time not complete for GSB');
    expect(res.body.error).toContain('5+000 to 5+500');
    expect(res.body.error).toMatch(/remaining/);
  });

  it('serves strip view, past-date progress, monthly plan uploads, planned-vs-actual, stuck stretches, and immutable audit_logs', async () => {
    // Past date progress (2 days ago -> today's WMM 0.3 approval not counted yet)
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    const pastProgress = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .query({ asOf: twoDaysAgo })
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(pastProgress.status).toBe(200);
    expect(
      pastProgress.body.layers.find((l) => l.layer_code === 'WMM').km_done
    ).toBe(0);

    // Strip view covers full physical 0 to 20150 contiguously per layer on PKG-1
    const stripRes = await request(app)
      .get(`/api/packages/${pkg1.id}/strip-view`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(stripRes.status).toBe(200);
    expect(stripRes.body.package.realignment).toMatchObject({
      back_chainage: '14+600',
      ahead_chainage: '14+450',
      offset_m: 150,
      jump_phys_m: 14600
    });
    expect(stripRes.body.package.total_physical_m).toBe(20150);
    const wmmStrip = stripRes.body.layers.find((l) => l.layer_code === 'WMM');
    expect(wmmStrip.segments[0].phys_from_m).toBe(0);
    expect(wmmStrip.segments[wmmStrip.segments.length - 1].phys_to_m).toBe(20150);
    for (let i = 1; i < wmmStrip.segments.length; i += 1) {
      expect(wmmStrip.segments[i].phys_from_m).toBe(wmmStrip.segments[i - 1].phys_to_m);
    }

    // Monthly plan CSV upload (PM allowed, contractor forbidden)
    const forbiddenPlan = await request(app)
      .post(`/api/packages/${pkg1.id}/plans`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ plans: [{ layer_code: 'WMM', month_date: '2026-12', planned_km: 4 }] });
    expect(forbiddenPlan.status).toBe(403);

    const csvPlanRes = await request(app)
      .post(`/api/packages/${pkg1.id}/plans`)
      .set('Authorization', `Bearer ${tokens.pm}`)
      .send({
        csv: 'layer_code,month_date,planned_km\nWMM,2026-12-01,3.5\nDBM,2026-12-01,3.0'
      });
    expect(csvPlanRes.status).toBe(200);
    expect(csvPlanRes.body.upserted_count).toBe(2);

    // Planned vs actual
    const pvaRes = await request(app)
      .get(`/api/packages/${pkg1.id}/planned-vs-actual`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(pvaRes.status).toBe(200);
    const pvaWmm = pvaRes.body.layers.find((l) => l.layer_code === 'WMM');
    expect(pvaWmm.actual_km).toBe(0.3);
    expect(typeof pvaWmm.days_behind).toBe('number');
    expect(pvaWmm.days_behind).toBeGreaterThan(0);

    // Stuck stretches
    const stuckRes = await request(app)
      .get(`/api/packages/${pkg1.id}/stuck-stretches`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(stuckRes.status).toBe(200);
    expect(stuckRes.body.unstarted_next_layer.length).toBeGreaterThanOrEqual(1);
    expect(
      stuckRes.body.unstarted_next_layer.some(
        (s) => s.layer_code === 'EMB' && s.days_since_approval > 35
      )
    ).toBe(true);
    expect(stuckRes.body.waiting_inspection.length).toBeGreaterThanOrEqual(1);
    expect(
      stuckRes.body.waiting_inspection.some((r) => r.waiting_hours > 72)
    ).toBe(true);

    // DB-level audit_logs immutability check
    await expect(
      pool.query("UPDATE audit_logs SET action = 'TAMPERED' WHERE id = 1")
    ).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_logs WHERE id = 1')).rejects.toThrow(
      /append-only/
    );
  });

  it('supports Draft -> Submitted validation, touching boundaries, Rejected reason requirement, GET /api/rfis/:id, and admin mutations', async () => {
    // Touching boundary WMM 10+700..11+000 (GSB approved on 10+700..11+000) in Draft -> Submitted
    const draftRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.WMM.id,
        from_m: '10+700',
        to_m: '11+000',
        status: 'Draft',
        description: 'Draft WMM touching boundary'
      });
    expect(draftRes.status).toBe(201);
    const draftRfi = draftRes.body.rfi;
    expect(draftRfi.status).toBe('Draft');

    const submitDraftRes = await request(app)
      .post(`/api/rfis/${draftRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ target_status: 'Submitted' });
    expect(submitDraftRes.status).toBe(200);
    expect(submitDraftRes.body.rfi.status).toBe('Submitted');

    // Move to Inspected and test Rejected without vs with rejection_reason
    const sched = await request(app)
      .post(`/api/rfis/${draftRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Scheduled', expectedVersion: submitDraftRes.body.rfi.version });
    expect(sched.status).toBe(200);

    const insp = await request(app)
      .post(`/api/rfis/${draftRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Inspected', expectedVersion: sched.body.rfi.version });
    expect(insp.status).toBe(200);

    const missingReason = await request(app)
      .post(`/api/rfis/${draftRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Rejected', expectedVersion: insp.body.rfi.version });
    expect(missingReason.status).toBe(400);

    const rejected = await request(app)
      .post(`/api/rfis/${draftRfi.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({
        target_status: 'Rejected',
        expectedVersion: insp.body.rfi.version,
        rejection_reason: 'Gradation out of spec'
      });
    expect(rejected.status).toBe(200);

    // GET /api/rfis/:id returns full details + audit logs
    const detailRes = await request(app)
      .get(`/api/rfis/${draftRfi.id}`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.rfi.status).toBe('Rejected');
    expect(detailRes.body.audit_logs.length).toBe(5);

    // Admin package create/patch, layer patch, and user creation
    const newPkgRes = await request(app)
      .post('/api/admin/packages')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ code: 'PKG-3', name: 'Package 3 - Bypass', start_m: '0+000', end_m: '10+000' });
    expect(newPkgRes.status).toBe(201);
    expect(newPkgRes.body.package.length_km).toBe(10);

    const patchPkgRes = await request(app)
      .patch(`/api/admin/packages/${newPkgRes.body.package.id}`)
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ end_m: '12+500' });
    expect(patchPkgRes.status).toBe(200);
    expect(patchPkgRes.body.package.end_chainage).toBe('12+500');

    const patchLayerRes = await request(app)
      .patch(`/api/admin/layers/${layersByCode.WMM.id}`)
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ curing_hours: 12 });
    expect(patchLayerRes.status).toBe(200);
    expect(patchLayerRes.body.layer.curing_hours).toBe(12);

    const newUserRes = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({
        name: 'New Site Engineer',
        email: 'engineer3@highway-rfi.local',
        password: 'Password@123',
        role: 'engineer'
      });
    expect(newUserRes.status).toBe(201);
    expect(newUserRes.body.user.password_hash).toBeUndefined();
  });

  it('enforces Variant C realignment chainage math across 14+600 -> 14+450 jump', async () => {
    // Package metadata includes realignment & total_physical_m = 20150
    expect(pkg1.realignment).toMatchObject({
      back_station_m: 14600,
      ahead_station_m: 14450,
      offset_m: 150,
      jump_phys_m: 14600,
      back_chainage: '14+600',
      ahead_chainage: '14+450'
    });
    expect(pkg1.total_physical_m).toBe(20150);

    // Strip view shows Pre & Post Embankment stretches distinctly without overlap
    const stripRes = await request(app)
      .get(`/api/packages/${pkg1.id}/strip-view`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(stripRes.status).toBe(200);
    const embStrip = stripRes.body.layers.find((l) => l.layer_code === 'EMB');
    const preSeg = embStrip.segments.find((s) => s.phys_from_m === 14450 && s.phys_to_m === 14600);
    const postSeg = embStrip.segments.find((s) => s.phys_from_m === 14600 && s.phys_to_m === 14750);
    expect(preSeg).toMatchObject({
      status: 'approved',
      length_m: 150,
      from_chainage: '14+450 (Pre)',
      to_chainage: '14+600 (Pre)'
    });
    expect(postSeg).toMatchObject({
      status: 'approved',
      length_m: 150,
      from_chainage: '14+450 (Post)',
      to_chainage: '14+600 (Post)'
    });

    // Cross-jump Subgrade RFI: 14+500 Pre to 14+550 Post = 200 m (0.2 km)
    const beforeSubProg = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    const subBeforeKm = beforeSubProg.body.layers.find((l) => l.layer_code === 'SUB').km_done;

    const subCrossRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.SUB.id,
        from_m: '14+500',
        to_m: '14+550',
        from_section: 0,
        to_section: 1,
        description: 'Subgrade across realignment jump 14+500 Pre to 14+550 Post'
      });
    expect(subCrossRes.status).toBe(201);
    const subCross = subCrossRes.body.rfi;
    expect(subCross.phys_from_m).toBe(14500);
    expect(subCross.phys_to_m).toBe(14700);
    expect(subCross.length_m).toBe(200);
    expect(subCross.length_km).toBe(0.2);
    expect(subCross.from_chainage).toBe('14+500 (Pre)');
    expect(subCross.to_chainage).toBe('14+550 (Post)');

    // Approve Subgrade cross-jump RFI and verify SUB km_done increases by exactly 0.2 km
    const s1 = await request(app)
      .post(`/api/rfis/${subCross.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Scheduled', expectedVersion: 1 });
    expect(s1.status).toBe(200);
    const s2 = await request(app)
      .post(`/api/rfis/${subCross.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Inspected', expectedVersion: 2 });
    expect(s2.status).toBe(200);
    const s3 = await request(app)
      .post(`/api/rfis/${subCross.id}/transition`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ target_status: 'Approved', expectedVersion: 3 });
    expect(s3.status).toBe(200);

    const afterSubProg = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    const subAfterKm = afterSubProg.body.layers.find((l) => l.layer_code === 'SUB').km_done;
    expect(Number((subAfterKm - subBeforeKm).toFixed(3))).toBe(0.2);

    // GSB cross-jump RFI with smart section inference (omitting sections): 14+550 -> 14+500 = 100 m (0.1 km)
    const gsbCrossRes = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg1.id,
        layer_id: layersByCode.GSB.id,
        from_m: '14+550',
        to_m: '14+500',
        description: 'GSB across jump with inferred sections'
      });
    expect(gsbCrossRes.status).toBe(201);
    expect(gsbCrossRes.body.rfi).toMatchObject({
      from_section: 0,
      to_section: 1,
      phys_from_m: 14550,
      phys_to_m: 14650,
      length_m: 100,
      length_km: 0.1,
      from_chainage: '14+550 (Pre)',
      to_chainage: '14+500 (Post)'
    });
  });

  it('enforces Variant D minimum 100m length with bounded <100m gap-fill exception', async () => {
    // Standalone 60 m RFI on PKG-2 Embankment (12+500 to 12+560) must be rejected
    const standaloneShort = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg2.id,
        layer_id: layersByCode.EMB.id,
        from_m: '12+500',
        to_m: '12+560',
        description: 'Too short standalone stretch'
      });
    expect(standaloneShort.status).toBe(400);
    expect(standaloneShort.body.error).toBe(
      'RFI length must be at least 100 m (got 60 m), unless filling a gap shorter than 100 m between approved stretches.'
    );

    // Partial 40 m fill inside the 60 m gap (2+500 to 2+540) must also be rejected
    const partialGap = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg2.id,
        layer_id: layersByCode.EMB.id,
        from_m: '2+500',
        to_m: '2+540',
        description: 'Partial gap fill (40m of 60m gap)'
      });
    expect(partialGap.status).toBe(400);
    expect(partialGap.body.error).toContain('at least 100 m (got 40 m)');

    // Exact 60 m gap fill between approved stretches (2+000..2+500 and 2+560..3+000) succeeds!
    const exactGapFill = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg2.id,
        layer_id: layersByCode.EMB.id,
        from_m: '2+500',
        to_m: '2+560',
        description: 'Culvert backfill gap (60m between approved stretches)'
      });
    expect(exactGapFill.status).toBe(201);
    expect(exactGapFill.body.rfi.length_m).toBe(60);

    // Exact 100 m standalone RFI succeeds
    const exactMin = await request(app)
      .post('/api/rfis')
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({
        package_id: pkg2.id,
        layer_id: layersByCode.EMB.id,
        from_m: '13+000',
        to_m: '13+100',
        description: 'Exact 100 m minimum stretch'
      });
    expect(exactMin.status).toBe(201);
    expect(exactMin.body.rfi.length_m).toBe(100);
  });

  it('handles Variant B revocation: drops km_done immediately, cascades at_risk only to overlapping upper RFIs, and logs audits', async () => {
    // PKG-1/GSB/0001 covers 0+000..2+500; upper WMM/0001 (0..1000) & WMM/0002 (1000..2000) overlap it,
    // while WMM/0003 (2500..3200) does NOT overlap it.
    const listGsbRes = await request(app)
      .get('/api/rfis')
      .query({ package_id: pkg1.id, layer_id: layersByCode.GSB.id })
      .set('Authorization', `Bearer ${tokens.engineer}`);
    const gsb1 = listGsbRes.body.rfis.find((r) => r.display_number === 'PKG-1/GSB/0001');
    expect(gsb1).toBeTruthy();

    const progBefore = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    const gsbKmBefore = progBefore.body.layers.find((l) => l.layer_code === 'GSB').km_done;

    // Contractor cannot revoke (403)
    const forbiddenRevoke = await request(app)
      .post(`/api/rfis/${gsb1.id}/revoke`)
      .set('Authorization', `Bearer ${tokens.contractor}`)
      .send({ expectedVersion: gsb1.version, reason: 'Unauthorized attempt' });
    expect(forbiddenRevoke.status).toBe(403);

    // Stale version fails with 409
    const staleRevoke = await request(app)
      .post(`/api/rfis/${gsb1.id}/revoke`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({ expectedVersion: 99, reason: 'Stale version' });
    expect(staleRevoke.status).toBe(409);

    // Engineer revokes PKG-1/GSB/0001
    const revokeRes = await request(app)
      .post(`/api/rfis/${gsb1.id}/revoke`)
      .set('Authorization', `Bearer ${tokens.engineer}`)
      .send({
        expectedVersion: gsb1.version,
        reason: 'Lab dry density retest failed at 0+800'
      });
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.rfi.status).toBe('Revoked');
    expect(revokeRes.body.rfi.version).toBe(gsb1.version + 1);
    expect(revokeRes.body.revoked_stretches).toHaveLength(1);

    const flaggedNumbers = revokeRes.body.flagged_at_risk_rfis.map((r) => r.display_number);
    expect(flaggedNumbers).toContain('PKG-1/WMM/0001');
    expect(flaggedNumbers).toContain('PKG-1/WMM/0002');
    expect(flaggedNumbers).not.toContain('PKG-1/WMM/0003');

    // Progress drops immediately by 2.5 km
    const progAfter = await request(app)
      .get(`/api/packages/${pkg1.id}/progress`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    const gsbKmAfter = progAfter.body.layers.find((l) => l.layer_code === 'GSB').km_done;
    expect(Number((gsbKmBefore - gsbKmAfter).toFixed(3))).toBe(2.5);

    // Upper-layer RFIs reflect at_risk and at_risk_reason
    const wmmListRes = await request(app)
      .get('/api/rfis')
      .query({ package_id: pkg1.id, layer_id: layersByCode.WMM.id })
      .set('Authorization', `Bearer ${tokens.pm}`);
    const wmm1 = wmmListRes.body.rfis.find((r) => r.display_number === 'PKG-1/WMM/0001');
    const wmm3 = wmmListRes.body.rfis.find((r) => r.display_number === 'PKG-1/WMM/0003');
    expect(wmm1.at_risk).toBe(true);
    expect(wmm1.at_risk_reason).toContain('Lower layer GSB approval revoked');
    expect(wmm1.at_risk_reason).toContain('Lab dry density retest failed at 0+800');
    expect(wmm3.at_risk).toBe(false);
    expect(wmm3.at_risk_reason).toBeNull();

    // Audit trail captures revocation and at-risk cascade
    const revAudit = await request(app)
      .get(`/api/rfis/${gsb1.id}/audit`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(revAudit.body.audit_logs.map((a) => a.action)).toContain(
      'RFI_APPROVAL_REVOKED'
    );

    const riskAudit = await request(app)
      .get(`/api/rfis/${wmm1.id}/audit`)
      .set('Authorization', `Bearer ${tokens.pm}`);
    expect(riskAudit.body.audit_logs.map((a) => a.action)).toContain(
      'RFI_FLAGGED_AT_RISK'
    );
  });
});
