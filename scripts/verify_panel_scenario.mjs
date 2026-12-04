import assert from 'node:assert/strict';

const WEB_BASE = (process.env.WEB_BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const API_BASE = (process.env.API_BASE_URL || `${WEB_BASE}/api`).replace(/\/$/, '');

async function requestJson(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, data };
}

async function login(email, password = 'Demo@1234') {
  const res = await requestJson('/auth/login', {
    method: 'POST',
    body: { email, password }
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
  assert.ok(res.data?.token, `Missing JWT for ${email}`);
  return res.data.token;
}

async function main() {
  console.log(`Verifying live stack via ${WEB_BASE} (API: ${API_BASE})...\n`);

  // 0. Verify Nginx serves React app & proxies /api/health
  const htmlRes = await fetch(`${WEB_BASE}/`);
  assert.equal(htmlRes.status, 200, 'Expected GET / on Nginx to return 200');
  const html = await htmlRes.text();
  assert.ok(html.includes('<div id="root"></div>'), 'Expected React root element in index.html');

  const healthRes = await requestJson('/health');
  assert.equal(healthRes.status, 200, 'Expected /api/health via Nginx proxy to return 200');
  assert.equal(healthRes.data?.ok, true);
  assert.equal(healthRes.data?.service, 'rfi-workflow-api');
  console.log('✓ 0. Nginx root HTML & /api/health proxy verified');

  // Login demo accounts
  const contractorToken = await login('contractor@highway-rfi.local');
  const eng1Token = await login('engineer@highway-rfi.local');
  const eng2Token = await login('engineer2@highway-rfi.local');
  const pmToken = await login('pm@highway-rfi.local');

  const pkgRes = await requestJson('/packages', { token: contractorToken });
  assert.equal(pkgRes.status, 200);
  const pkg1 = pkgRes.data.packages.find((p) => p.code === 'PKG-1');
  const pkg2 = pkgRes.data.packages.find((p) => p.code === 'PKG-2');
  assert.ok(pkg1 && pkg2, 'Expected PKG-1 and PKG-2 in packages');

  const layerRes = await requestJson('/layers', { token: contractorToken });
  assert.equal(layerRes.status, 200);
  const layers = Object.fromEntries(layerRes.data.layers.map((l) => [l.code, l]));

  // a) Panel Scenario — Lower-layer gap
  const gapRes = await requestJson('/rfis', {
    method: 'POST',
    token: contractorToken,
    body: {
      package_id: pkg1.id,
      layer_id: layers.WMM.id,
      from_m: '10+000',
      to_m: '11+000',
      description: 'Panel gap check'
    }
  });
  assert.equal(gapRes.status, 400);
  assert.equal(gapRes.data?.error, 'GSB not approved on 10+500 to 10+700');
  console.log('✓ a. Lower-layer gap refused cleanly: "GSB not approved on 10+500 to 10+700"');

  // b) Panel Scenario — Partial approval & exact progress (0.3 km)
  const wmmCreateRes = await requestJson('/rfis', {
    method: 'POST',
    token: contractorToken,
    body: {
      package_id: pkg1.id,
      layer_id: layers.WMM.id,
      from_m: '10+000',
      to_m: '10+500',
      status: 'Submitted',
      description: 'Panel partial approval check'
    }
  });
  assert.equal(wmmCreateRes.status, 201);
  const wmmParent = wmmCreateRes.data.rfi;

  const schedRes = await requestJson(`/rfis/${wmmParent.id}/transition`, {
    method: 'POST',
    token: eng1Token,
    body: { target_status: 'Scheduled', expectedVersion: wmmParent.version }
  });
  assert.equal(schedRes.status, 200);

  const inspRes = await requestJson(`/rfis/${wmmParent.id}/transition`, {
    method: 'POST',
    token: eng1Token,
    body: { target_status: 'Inspected', expectedVersion: schedRes.data.rfi.version }
  });
  assert.equal(inspRes.status, 200);

  const partialRes = await requestJson(`/rfis/${wmmParent.id}/transition`, {
    method: 'POST',
    token: eng1Token,
    body: {
      target_status: 'Partly approved',
      expectedVersion: inspRes.data.rfi.version,
      approvedRanges: [{ from_m: '10+000', to_m: '10+300' }],
      rejection_reason: 'Edge moisture high on 10+300 to 10+500'
    }
  });
  assert.equal(partialRes.status, 200);
  assert.equal(partialRes.data.rfi.status, 'Partly approved');
  assert.equal(partialRes.data.rejected_revisions.length, 1);
  const r1Split = partialRes.data.rejected_revisions[0];
  assert.equal(r1Split.display_number, `${wmmParent.base_rfi_number}/R1`);
  assert.equal(r1Split.status, 'Rejected');
  assert.equal(r1Split.from_m, 10300);
  assert.equal(r1Split.to_m, 10500);

  const progAfterPartial = await requestJson(`/packages/${pkg1.id}/progress`, {
    token: pmToken
  });
  assert.equal(progAfterPartial.status, 200);
  const wmmProg = progAfterPartial.data.layers.find((l) => l.layer_code === 'WMM');
  assert.equal(wmmProg.km_done, 0.3, `Expected WMM km_done === 0.3, got ${wmmProg.km_done}`);
  console.log(`✓ b. Partial approval split ${r1Split.display_number} (10+300..10+500) & WMM km_done === 0.3`);

  // c) Panel Scenario — Two engineers at once
  const resubmitRes = await requestJson(`/rfis/${r1Split.id}/resubmit`, {
    method: 'POST',
    token: contractorToken,
    body: { description: 'Re-rolled 10+300 to 10+500' }
  });
  assert.equal(resubmitRes.status, 201);
  const r2 = resubmitRes.data.rfi;
  assert.equal(r2.display_number, `${wmmParent.base_rfi_number}/R2`);

  const r2Sched = await requestJson(`/rfis/${r2.id}/transition`, {
    method: 'POST',
    token: eng1Token,
    body: { target_status: 'Scheduled', expectedVersion: r2.version }
  });
  assert.equal(r2Sched.status, 200);

  const r2Insp = await requestJson(`/rfis/${r2.id}/transition`, {
    method: 'POST',
    token: eng1Token,
    body: { target_status: 'Inspected', expectedVersion: r2Sched.data.rfi.version }
  });
  assert.equal(r2Insp.status, 200);

  const [conc1, conc2] = await Promise.all([
    requestJson(`/rfis/${r2.id}/transition`, {
      method: 'POST',
      token: eng1Token,
      body: { target_status: 'Approved', expectedVersion: r2Insp.data.rfi.version }
    }),
    requestJson(`/rfis/${r2.id}/transition`, {
      method: 'POST',
      token: eng2Token,
      body: { target_status: 'Approved', expectedVersion: r2Insp.data.rfi.version }
    })
  ]);
  const concStatuses = [conc1.status, conc2.status].sort((a, b) => a - b);
  assert.deepEqual(concStatuses, [200, 409]);
  const conflictBody = conc1.status === 409 ? conc1.data : conc2.data;
  assert.equal(
    conflictBody.error,
    'This RFI was already updated by another engineer. Please refresh.'
  );
  console.log('✓ c. Concurrent approval race resolved cleanly: [200, 409 Conflict]');

  // d) Variant A (Curing time)
  const curingRes = await requestJson('/rfis', {
    method: 'POST',
    token: contractorToken,
    body: {
      package_id: pkg1.id,
      layer_id: layers.WMM.id,
      from_m: '5+000',
      to_m: '5+500',
      description: 'Attempt WMM on uncured GSB'
    }
  });
  assert.equal(curingRes.status, 400);
  assert.ok(curingRes.data?.error?.includes('Curing time not complete for GSB'));
  assert.ok(curingRes.data?.error?.includes('remaining'));
  console.log(`✓ d. Variant A curing time enforced: "${curingRes.data.error}"`);

  // e) Variant B (Revoked approval)
  const rfisPkg1Res = await requestJson(`/rfis?package_id=${pkg1.id}&layer_id=${layers.GSB.id}`, {
    token: eng1Token
  });
  assert.equal(rfisPkg1Res.status, 200);
  const gsb0042 = rfisPkg1Res.data.rfis.find((r) => r.display_number === 'PKG-1/GSB/0042');
  assert.ok(gsb0042, 'Expected seeded PKG-1/GSB/0042');

  const progBeforeRevoke = await requestJson(`/packages/${pkg1.id}/progress`, { token: pmToken });
  const gsbBeforeKm = progBeforeRevoke.data.layers.find((l) => l.layer_code === 'GSB').km_done;

  const revokeRes = await requestJson(`/rfis/${gsb0042.id}/revoke`, {
    method: 'POST',
    token: eng1Token,
    body: {
      expectedVersion: gsb0042.version,
      reason: 'Lab dry density test failed on 10+000 to 10+500'
    }
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.rfi.status, 'Revoked');

  const progAfterRevoke = await requestJson(`/packages/${pkg1.id}/progress`, { token: pmToken });
  const gsbAfterKm = progAfterRevoke.data.layers.find((l) => l.layer_code === 'GSB').km_done;
  assert.equal(Number((gsbBeforeKm - gsbAfterKm).toFixed(3)), 0.5);

  const flaggedIds = revokeRes.data.flagged_at_risk_rfis.map((r) => r.id);
  assert.ok(flaggedIds.includes(wmmParent.id), 'Expected partly-approved WMM parent to be flagged at_risk');
  assert.ok(flaggedIds.includes(r2.id), 'Expected approved WMM R2 to be flagged at_risk');

  const r2Check = await requestJson(`/rfis/${r2.id}`, { token: pmToken });
  assert.equal(r2Check.data.rfi.at_risk, true);
  console.log('✓ e. Variant B revocation dropped GSB by 0.5 km and flagged overlapping WMM RFIs at_risk');

  // f) Variant C (Realignment 14+600 -> 14+450)
  const stripRes = await requestJson(`/packages/${pkg1.id}/strip-view`, { token: pmToken });
  assert.equal(stripRes.status, 200);
  assert.equal(stripRes.data.package.total_physical_m, 20150);
  assert.equal(stripRes.data.package.realignment?.jump_phys_m, 14600);
  const embStrip = stripRes.data.layers.find((l) => l.layer_code === 'EMB');
  const preSeg = embStrip.segments.find((s) => s.phys_from_m === 14450 && s.phys_to_m === 14600);
  const postSeg = embStrip.segments.find((s) => s.phys_from_m === 14600 && s.phys_to_m === 14750);
  assert.equal(preSeg?.from_chainage, '14+450 (Pre)');
  assert.equal(preSeg?.to_chainage, '14+600 (Pre)');
  assert.equal(postSeg?.from_chainage, '14+450 (Post)');
  assert.equal(postSeg?.to_chainage, '14+600 (Post)');
  console.log('✓ f. Variant C realignment metadata (20150 m, jump 14600) and Pre/Post segments verified');

  // g) Variant D (Min 100 m + gap-fill)
  const shortStandalone = await requestJson('/rfis', {
    method: 'POST',
    token: contractorToken,
    body: {
      package_id: pkg2.id,
      layer_id: layers.EMB.id,
      from_m: '12+500',
      to_m: '12+560',
      description: 'Standalone 60m test'
    }
  });
  assert.equal(shortStandalone.status, 400);
  assert.ok(shortStandalone.data?.error?.includes('at least 100 m (got 60 m)'));

  const shortGapFill = await requestJson('/rfis', {
    method: 'POST',
    token: contractorToken,
    body: {
      package_id: pkg2.id,
      layer_id: layers.EMB.id,
      from_m: '2+500',
      to_m: '2+560',
      description: 'Bounded 60m culvert backfill gap-fill'
    }
  });
  assert.equal(shortGapFill.status, 201);
  assert.equal(shortGapFill.data.rfi.length_m, 60);
  console.log('✓ g. Variant D rejected standalone 60m RFI and accepted bounded 60m gap-fill');

  // h) Audit Trail
  const parentAudit = await requestJson(`/rfis/${wmmParent.id}/audit`, { token: pmToken });
  assert.equal(parentAudit.status, 200);
  assert.deepEqual(
    parentAudit.data.audit_logs.map((a) => a.action),
    [
      'RFI_CREATED_AND_SUBMITTED',
      'RFI_SCHEDULED',
      'RFI_INSPECTED',
      'RFI_PARTLY_APPROVED',
      'RFI_FLAGGED_AT_RISK'
    ]
  );

  const gsbAudit = await requestJson(`/rfis/${gsb0042.id}/audit`, { token: pmToken });
  assert.equal(gsbAudit.status, 200);
  assert.ok(
    gsbAudit.data.audit_logs.some((a) => a.action === 'RFI_APPROVAL_REVOKED'),
    'Expected RFI_APPROVAL_REVOKED in GSB audit trail'
  );
  console.log('✓ h. Immutable audit trail verified in chronological order');

  console.log('\nALL E2E PANEL & VARIANT CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\nVerification failed:', err);
  process.exit(1);
});
