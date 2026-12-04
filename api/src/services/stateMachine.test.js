import { describe, expect, it } from 'vitest';
import {
  RFI_STATUSES,
  StateMachineError,
  USER_ROLES,
  assertResubmission,
  assertTransition,
  formatRevisionDisplayNumber,
  getAllowedTransitions,
  validateResubmission,
  validateTransition
} from './stateMachine.js';

describe('RFI stateMachine transitions & roles', () => {
  it('allows every valid status transition for the exact authorized role', () => {
    const validCases = [
      ['Draft', 'Submitted', 'contractor'],
      ['Submitted', 'Scheduled', 'engineer'],
      ['Scheduled', 'Inspected', 'engineer'],
      ['Inspected', 'Approved', 'engineer'],
      ['Inspected', 'Rejected', 'engineer'],
      ['Inspected', 'Partly approved', 'engineer']
    ];

    for (const [from, to, role] of validCases) {
      expect(validateTransition(from, to, role)).toEqual({
        valid: true,
        from,
        to,
        allowedRoles: [role]
      });
      expect(assertTransition(from, to, role)).toEqual({
        from,
        to,
        allowedRoles: [role]
      });
    }
  });

  it('returns 403 for every valid transition attempted by an unauthorized role', () => {
    const roleCases = [
      ['Draft', 'Submitted', 'engineer'],
      ['Draft', 'Submitted', 'admin'],
      ['Draft', 'Submitted', 'project_manager'],
      ['Submitted', 'Scheduled', 'contractor'],
      ['Submitted', 'Scheduled', 'admin'],
      ['Submitted', 'Scheduled', 'project_manager'],
      ['Scheduled', 'Inspected', 'contractor'],
      ['Scheduled', 'Inspected', 'admin'],
      ['Inspected', 'Approved', 'contractor'],
      ['Inspected', 'Rejected', 'contractor'],
      ['Inspected', 'Partly approved', 'project_manager'],
      ['Inspected', 'Approved', 'unknown_role']
    ];

    for (const [from, to, role] of roleCases) {
      const res = validateTransition(from, to, role);
      expect(res.valid).toBe(false);
      expect(res.status).toBe(403);
      expect(res.reason).toContain(role);

      expect(() => assertTransition(from, to, role)).toThrow(StateMachineError);
      try {
        assertTransition(from, to, role);
      } catch (err) {
        expect(err.statusCode).toBe(403);
      }
    }
  });

  it('returns 400 for invalid/skipped/backward/terminal status transitions regardless of role', () => {
    const invalidTransitions = [
      ['Draft', 'Scheduled'],
      ['Draft', 'Inspected'],
      ['Draft', 'Approved'],
      ['Draft', 'Rejected'],
      ['Submitted', 'Inspected'],
      ['Submitted', 'Approved'],
      ['Submitted', 'Draft'],
      ['Scheduled', 'Submitted'],
      ['Scheduled', 'Approved'],
      ['Scheduled', 'Rejected'],
      ['Inspected', 'Scheduled'],
      ['Inspected', 'Draft'],
      ['Approved', 'Rejected'],
      ['Approved', 'Inspected'],
      ['Partly approved', 'Approved'],
      ['Rejected', 'Submitted'],
      ['Rejected', 'Approved'],
      ['Draft', 'Draft'],
      ['Unknown', 'Submitted'],
      ['Draft', 'Unknown']
    ];

    for (const [from, to] of invalidTransitions) {
      for (const role of USER_ROLES) {
        const res = validateTransition(from, to, role);
        expect(res.valid).toBe(false);
        expect(res.status).toBe(400);
        expect(res.reason).toBeTruthy();

        try {
          assertTransition(from, to, role);
          expect.unreachable('Expected StateMachineError');
        } catch (err) {
          expect(err).toBeInstanceOf(StateMachineError);
          expect(err.statusCode).toBe(400);
        }
      }
    }
  });

  it('handles resubmission from Rejected creating /R1, /R2 in Submitted status for contractor only', () => {
    const rejectedRfi = {
      id: 42,
      base_rfi_number: 'PKG-1/GSB/0042',
      revision: 0,
      display_number: 'PKG-1/GSB/0042',
      status: 'Rejected'
    };

    const r1 = assertResubmission(rejectedRfi, 'contractor');
    expect(r1).toEqual({
      base_rfi_number: 'PKG-1/GSB/0042',
      revision: 1,
      display_number: 'PKG-1/GSB/0042/R1',
      parent_rfi_id: 42,
      status: 'Submitted'
    });

    const rejectedR1 = {
      id: 43,
      base_rfi_number: 'PKG-1/GSB/0042',
      revision: 1,
      display_number: 'PKG-1/GSB/0042/R1',
      status: 'Rejected'
    };
    const r2 = assertResubmission(rejectedR1, 'contractor');
    expect(r2).toEqual({
      base_rfi_number: 'PKG-1/GSB/0042',
      revision: 2,
      display_number: 'PKG-1/GSB/0042/R2',
      parent_rfi_id: 43,
      status: 'Submitted'
    });

    // Wrong role -> 403
    for (const nonContractor of ['engineer', 'admin', 'project_manager']) {
      const res = validateResubmission(rejectedRfi, nonContractor);
      expect(res.valid).toBe(false);
      expect(res.status).toBe(403);
    }

    // Non-Rejected status -> 400
    for (const status of RFI_STATUSES.filter((s) => s !== 'Rejected')) {
      const res = validateResubmission({ ...rejectedRfi, status }, 'contractor');
      expect(res.valid).toBe(false);
      expect(res.status).toBe(400);
    }
  });

  it('formats display_number matching chk_rfis_display_number and lists allowed transitions', () => {
    expect(formatRevisionDisplayNumber('PKG-1/GSB/0042', 0)).toBe('PKG-1/GSB/0042');
    expect(formatRevisionDisplayNumber('PKG-1/GSB/0042', 1)).toBe(
      'PKG-1/GSB/0042/R1'
    );
    expect(formatRevisionDisplayNumber('PKG-1/GSB/0042/R1', 2)).toBe(
      'PKG-1/GSB/0042/R2'
    );

    expect(getAllowedTransitions('Draft', 'contractor')).toEqual(['Submitted']);
    expect(getAllowedTransitions('Draft', 'engineer')).toEqual([]);
    expect(getAllowedTransitions('Inspected', 'engineer')).toEqual([
      'Approved',
      'Rejected',
      'Partly approved'
    ]);
    expect(getAllowedTransitions('Approved')).toEqual([]);
  });
});
