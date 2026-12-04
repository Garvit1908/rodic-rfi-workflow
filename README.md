# Highway RFI Workflow & Layer-Wise Progress Monitoring

Full-stack web system for **Assignment 4: RFI Workflow with Layer-Wise Progress Monitoring**. Progress is computed strictly from active approved RFIs, and all layer-sequencing, overlap, curing-time, realignment, minimum-length, partial-split, and concurrency rules are enforced on the server inside PostgreSQL transactions.

---

## Tech Stack & Why We Chose It

- **Backend (`api/`): Node.js + Express + PostgreSQL (`pg`) + Zod + Vitest**
  - PostgreSQL transactions give us `SELECT ... FOR UPDATE` row locks for two-engineer concurrency safety and `pg_advisory_xact_lock(package_id, layer_id)` to serialize overlapping chainage checks without deadlocks.
  - Database triggers (`trg_audit_logs_immutable`) make `audit_logs` strictly append-only at the engine level.
  - Zod validates HTTP payloads cleanly while Vitest + Supertest run both fast unit tests and live-PostgreSQL integration tests.
- **Frontend (`web/`): React (Vite) + Tailwind CSS + Recharts + Lucide React**
  - Enables an interactive SVG corridor strip view (with PNG export), Recharts cumulative Planned vs Actual curves, role-gated RFI modals, and clean split/conflict feedback.
- **Internal Chainage Representation**: Every station and physical chainage is stored in PostgreSQL as **integer metres** (e.g., `12+300` = `12300`) so interval intersections, merges, splits, and `km_done` totals never suffer from floating-point rounding drift.

---

postgresql://neondb_owner:npg_ywhCI6JpY0KL@ep-dry-lab-bdmbub96-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require

postgresql://neondb_owner:npg_ywhCI6JpY0KL@ep-dry-lab-bdmbub96.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require

## One-Command Quick Start

```bash
docker compose up --build
```

Postgres initializes automatically from `db/schema.sql` and `db/seed.sql` on first boot.

| Service | Default URL | Notes |
| --- | --- | --- |
| **Web UI (Nginx)** | `http://localhost:5173` | Serves React SPA and proxies `/api/*` to `api:4000` |
| **API Health** | `http://localhost:4000/api/health` | Override host port via `API_PORT` in `.env` if port `4000` is occupied |
| **PostgreSQL 16** | `localhost:5432` | Pre-loaded with `db/schema.sql` and `db/seed.sql` |

### Demo Accounts (Shared Password: `Demo@1234`)

| Role | Email | Capabilities |
| --- | --- | --- |
| **Admin** | `admin@highway-rfi.local` | Manage packages, layer order/curing hours, and users |
| **Contractor** | `contractor@highway-rfi.local` | Raise RFIs (`Draft` / `Submitted`), submit drafts, resubmit `Rejected` RFIs |
| **Engineer 1** | `engineer@highway-rfi.local` | Schedule, inspect, approve, reject, partly approve, and revoke approvals |
| **Engineer 2** | `engineer2@highway-rfi.local` | Second engineer account for two-browser concurrency demos |
| **Project Manager** | `pm@highway-rfi.local` | Upload monthly plans (JSON/CSV), monitor Planned vs Actual & Stuck Stretches |

*(One-click login buttons for all 5 accounts are available directly on the Login screen.)*

---

## Architecture & Data Model

```text
+-------------------+       /api/* proxy       +--------------------+      pg Pool       +----------------------+
| React + Tailwind  | -----------------------> |  Express REST API  | -----------------> |   PostgreSQL 16      |
| (Vite / Nginx :80)|                          |  (:4000)           |                    |  - schema.sql        |
|  - Strip View SVG |                          |  - stateMachine.js |                    |  - seed.sql          |
|  - Recharts PVA   |                          |  - chainageInterv. |                    |  - Row & Xact Locks  |
+-------------------+                          +--------------------+                    +----------------------+
```

### Core Tables (`db/schema.sql`)

- **`users`**: User accounts and RBAC roles (`admin`, `contractor`, `engineer`, `project_manager`).
- **`packages` & `package_realignments`**: Highway packages (`PKG-1`, `PKG-2`, `0+000`–`20+000`) and optional chainage equation jumps (`back_station_m`, `ahead_station_m`).
- **`layers`**: Road pavement layers ordered bottom-to-top (`1 Embankment`, `2 Subgrade`, `3 GSB`, `4 WMM`, `5 DBM`, `6 BC`) with `curing_hours`.
- **`rfis`**: Tracks `base_rfi_number` (e.g., `PKG-1/GSB/0042`), `revision`, `display_number` (enforced `.../R<n>` check constraint), `parent_rfi_id`, station + section (`from_m`, `to_m`, `from_section`, `to_section`), monotonic physical coordinates (`phys_from_m`, `phys_to_m`), `status`, `version` (optimistic locking), and Variant B `at_risk` / `at_risk_reason`.
- **`rfi_approved_stretches`**: Single source of truth for progress. Stores every approved sub-range (`phys_from_m`, `phys_to_m`, `approved_at`, `is_revoked`). Progress (`km_done`) merges overlapping intervals so each approved metre counts once and only non-revoked rows count.
- **`monthly_plans`**: Monthly `planned_km` targets per `(package_id, layer_id, month_date)`.
- **`audit_logs`**: Trigger-protected append-only trail (`BEFORE UPDATE OR DELETE` raises an exception) capturing every create, transition, partial split, resubmission, revocation, at-risk flag, plan upload, and admin change.

---

## Implemented Variants (A–D)

1. **Variant A — Curing Time (`layers.curing_hours`)**
   - Seeded curing waits: `GSB = 24h`, `DBM = 72h` (editable by Admin).
   - **Quick demo**: Logged in as Contractor on `PKG-1`, raise a `WMM` RFI on `5+000` to `5+500` (where GSB was approved 2 hours ago) — the API rejects it with the remaining curing wait hours. (`10+000`–`11+000` GSB stretches were approved 9–10 days ago so the panel scenario is unblocked.)

2. **Variant B — Revoked Approval & At-Risk Cascade**
   - Engineers can revoke an approved RFI (or sub-range) via `POST /api/rfis/:id/revoke` with `expectedVersion` and a mandatory reason.
   - Marks `rfi_approved_stretches.is_revoked = true` (immediately dropping layer `km_done`), updates the RFI to `Revoked` if no active stretches remain, and automatically flags overlapping upper-layer RFIs as `at_risk = true` with `at_risk_reason` (visible in the RFI table and diagonal red hatch on the Strip View).

3. **Variant C — Realignment (`14+600 → 14+450` on `PKG-1`)**
   - Converts station + section (`0` = Pre, `1` = Post) into monotonic physical metres (`offset = +150 m`, total physical length `20.150 km`) so interval math, overlaps, and cross-jump RFIs (e.g., `14+550 Pre` to `14+500 Post` = `100 m` / `0.100 km`) stay exact.
   - Strip View displays a dashed **Realignment Jump** marker and `(Pre)` / `(Post)` labels inside `[14+450, 14+600]`.

4. **Variant D — Minimum Length (`100 m`) with Bounded Gap-Fill Exception**
   - RFIs shorter than `100 m` are refused unless they fill an exact uncovered gap bounded on both sides by active approved stretches on the same package and layer.
   - **Quick demo**: On `PKG-2` Embankment, `12+500` to `12+560` (`60 m` standalone) is rejected (`400`), while `2+500` to `2+560` (bounded by approved `2+000`–`2+500` and `2+560`–`3+000`) is accepted.

---

## Running Tests & Panel Verification

### Unit + Live-PostgreSQL Integration Tests (`api/`)

Ensure PostgreSQL is running (e.g., `docker compose up -d db --wait`), then:

```bash
cd api
npm test
```

Runs 4 test suites (38 tests) covering chainage parsing/realignment math, interval merging/gaps/overlaps/partial splits/gap-fills, state machine rules, and end-to-end HTTP workflows against a dedicated `rfi_test` database.

### Live End-to-End Panel & Variants Script

With the Docker Compose stack running on `http://localhost:5173`:

```bash
node scripts/verify_panel_scenario.mjs
```

Exercises the live Nginx proxy (`http://localhost:5173/api`) through the entire panel scenario (`10+000`–`11+000` gap refusal, `10+000`–`10+300` partial split & `WMM km_done === 0.3`, `/R2` resubmission, concurrent two-engineer `409 Conflict`) plus Variants A, B, C, D and the immutable audit trail.

---

## Assumptions & Trade-Offs

- **All 4 Variants Implemented Together**: Because no single variant was pre-assigned in the specification, Variants A, B, C, and D were all implemented cohesively while ensuring `PKG-1` starts with `WMM km_done = 0.000` and aged `10+000`–`11+000` GSB approvals so the core panel scenario passes unaltered.
- **Half-Open Chainage Intervals `[phys_from_m, phys_to_m)`**: Adjacent stretches sharing a boundary (e.g., `10+000`–`10+500` and `10+500`–`11+000`) are treated as contiguous and non-overlapping.
- **Partial Approval Split Lifecycle**: Approving part of an `Inspected` RFI transitions the parent RFI to `Partly approved` (recording only the approved sub-range in `rfi_approved_stretches`) and automatically creates `Rejected` child revision(s) (`/R1`, `/R2`, ...) for the rejected remainder(s); overlap checks ignore `Rejected` rows and the unapproved portion of `Partly approved` RFIs so child revisions can be resubmitted cleanly.
- **Days Behind Calculation**: Computed in `GET /api/packages/:id/planned-vs-actual` by interpolating `actual_km` onto the piecewise-linear cumulative monthly plan timeline as of the current database date (`0` when actual meets or exceeds planned-to-date).
