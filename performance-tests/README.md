# RideMesh Performance & Concurrency Test Suite

Isolated Grafana k6 performance, load, and concurrency correctness suite for RideMesh (`location-service` on `:3001`, `ride-service` on `:3002`, `match-service` on `:3003`).

## Prerequisites

1. **RideMesh stack running locally**:
   - PostgreSQL (`location_db` and `ride_db` on `localhost:5432`)
   - Redis (`localhost:6379`)
   - `location-service` (`http://localhost:3001`)
   - `ride-service` (`http://localhost:3002`)
   - `match-service` (`http://localhost:3003`)
2. **Grafana k6** installed locally (`k6 version`).
3. **Node.js** dependencies installed in `performance-tests/`:
   ```powershell
   cd performance-tests
   npm install
   ```

## Data Safety, Geographic Isolation & Cleanup

- **Isolated Geographic Test Area**: All test drivers and test rides are placed in a dedicated South Atlantic test zone centered at `(-60.0, 0.0)` (within `±0.004°`), well over 9,000 km away from Mumbai and within the match service's `3000 m` search radius.
- **Fail-Closed Preflight Guard**: `scripts/seed.mjs` queries Redis `drivers:geo` within `50000 m` (`50 km`) of `(-60.0, 0.0)` before writing anything. If any existing GEO member is found—or if Redis is unreachable—seeding aborts immediately.
- **Unique Run Manifest**: Every test run is identified by a unique `RUN_ID` and deterministic `runPrefix15` stored in `performance-tests/.runs/<RUN_ID>.json`.
- **Database URL Fallbacks**: When `LOCATION_DATABASE_URL`, `RIDE_DATABASE_URL`, or `REDIS_URL` are not explicitly set in the shell, `scripts/env-loader.mjs` safely falls back to `location-service/.env` and `ride-service/.env` (without printing credentials), and refuses non-local hosts unless `ALLOW_REMOTE=true`.
- **Scoped Cleanup**: `scripts/cleanup.mjs` **never** runs unrestricted `DELETE`, `TRUNCATE`, `FLUSHDB`, or `DEL drivers:geo`. It only removes rows/members belonging to `--run-id <RUN_ID>`. Always preview with `--dry-run` first.

### Known Limitations
- **Shared `pg.Pool` & Outbox Worker**: Performance tests share the running Express services, PostgreSQL connection pools (`max: 10`), and 5-second outbox worker with any concurrent manual activity.
- **Pre-existing Drivers in Test Zone**: If a driver is manually placed within 50 km of `(-60.0, 0.0)` *after* `seed.mjs` runs, `POST /matches/:rideId` could see that driver.

## Step 1: Seed Scoped Test Data

```powershell
# For performance tests (e.g., 20 drivers)
node scripts/seed.mjs --drivers 20
```

Note the printed `RUN_ID` and set it in your shell:

```powershell
$env:RUN_ID="<RUN_ID>"
```

## Step 2: Run Progressive Load Tests (`1 -> 5 -> 10 -> 20` VUs)

Run each scenario starting at `VUS=1`, then `5`, `10`, `20`:

```powershell
k6 run -e VUS=1 -e DURATION=30s -e RUN_ID=$env:RUN_ID scenarios/perf/01-location-updates.k6.js
k6 run -e VUS=1 -e DURATION=30s -e RUN_ID=$env:RUN_ID scenarios/perf/02-nearby-search.k6.js
k6 run -e VUS=1 -e DURATION=30s -e RUN_ID=$env:RUN_ID scenarios/perf/03-ride-requests.k6.js
k6 run -e VUS=1 -e DURATION=30s -e RUN_ID=$env:RUN_ID scenarios/perf/04-ride-matching.k6.js
k6 run -e VUS=1 -e DURATION=2m -e RUN_ID=$env:RUN_ID scenarios/perf/05-sustained-traffic.k6.js
k6 run -e RUN_ID=$env:RUN_ID scenarios/perf/06-gradual-stress.k6.js
```

> High-load stress (`> 20` VUs) in `06-gradual-stress.k6.js` requires `-e ALLOW_HIGH_LOAD=true` after reviewing 1–20 VU results.

## Step 3: Run Concurrency Correctness Tests & Verify DB Invariants

```powershell
# Direct double-assignment (needs VUS+1 drivers & VUS+1 rides, e.g., 21 for VUS=20)
node scripts/seed.mjs --drivers 21 --rides 21
$env:DIRECT_RUN_ID="<DIRECT_RUN_ID>"
k6 run -e VUS=20 -e RUN_ID=$env:DIRECT_RUN_ID scenarios/correctness/01-double-assignment-direct.k6.js
node scripts/verify-invariants.mjs --run-id $env:DIRECT_RUN_ID

# Match-service scarcity contention (e.g., 5 drivers competing for 20 REQUESTED rides)
node scripts/seed.mjs --drivers 5 --rides 20
$env:MATCH_RUN_ID="<MATCH_RUN_ID>"
k6 run -e VUS=20 -e RUN_ID=$env:MATCH_RUN_ID scenarios/correctness/02-double-assignment-match.k6.js
node scripts/verify-invariants.mjs --run-id $env:MATCH_RUN_ID
```

## Step 4: Generate Reports

```powershell
node scripts/generate-reports.mjs
```

Reports are written to `performance-tests/reports/`:
- `location-service-report.md`
- `ride-service-report.md`
- `match-service-report.md`
- `e2e-ridemesh-report.md`
- `concurrency-correctness-report.md`

## Step 5: Safe Scoped Cleanup

```powershell
# Dry-run first (no mutations)
node scripts/cleanup.mjs --run-id $env:RUN_ID --dry-run

# Execute scoped cleanup for this RUN_ID only
node scripts/cleanup.mjs --run-id $env:RUN_ID
```
