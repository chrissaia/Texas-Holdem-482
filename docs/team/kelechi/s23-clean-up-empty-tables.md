# S23 administrator cleanup

## Story record

- Planned owner: Kelechi.
- Workbook source: [User_Stories.xlsx](../../reference/User_Stories.xlsx), `User Stories!A25:M25`.
- Workbook points: 2; planned sprint points: 2.
- Priority: Medium; epic: E15; NFR references: NFR5, NFR11.
- Tracked issue: [#21](https://github.com/chrissaia/Texas-Holdem-482/issues/21).

**User story:** as a administrator, i want empty or inactive tables to get cleaned up, so that the lobby does not fill with old tables.

**Workbook acceptance target:** done when old empty tables should eventually get deleted.

The workbook is a planning snapshot, not a live acceptance record. Only professor/CTO acceptance establishes Done. Owner names describe the supplied plan, not inferred commit authorship.

## Automatic cleanup

`docker compose up -d cleanup-worker` starts automatic cleanup with the existing
backend and PostgreSQL services. The full Compose stack also starts this worker
by default. Check it with `docker compose logs -f cleanup-worker`. The worker
checks every 30 seconds, even with no active browsers. The lobby reflects
retired tables on its next fetch.

The default inactivity threshold is two minutes. To change it, set
`TABLE_CLEANUP_INACTIVITY_MINUTES` to a positive whole number in the root
`.env`, then run `docker compose up -d --force-recreate backend cleanup-worker`.
A table exactly at the cutoff can be retired on a later sweep.

To run a single sweep without waiting:

```bash
docker compose exec backend python manage.py cleanup_poker_tables --once
```

For native development, activate the backend virtual environment and run
`python manage.py cleanup_poker_tables` from `backend/` after applying migrations.

## Eligibility and history

- Scheduled cleanup considers inactive waiting tables, including private tables
  without invitations and tables with only bot seats. Remaining funded bot
  stacks return to the shared reserve when the table retires.
- Human seats, active hands, pending cash-outs, and issued invitations block
  cleanup. Disconnected players keep their reserved stacks under the existing
  turn-timeout and sit-out policy. An inactive waiting table can drop from
  discovery while its funded players can still return through **Play Poker**.
- Empty tables with completed hands, cash-out receipts, or chat are closed to
  preserve history. Unused tables without history are deleted. Closed tables are
  excluded from lobby results.
- The worker uses the same table row lock as seating, gameplay, and invitation
  writes. It skips locked rows and checks eligibility on later sweeps. Reads
  never update the inactivity clock.

## Manual admin action

At `/admin/tables/pokertable/`, select public tables and choose
**Clean up selected old empty public tables**. A staff account with
`tables.delete_pokertable` must confirm the selection through the existing
CSRF-protected form. The action uses the same safety checks and records
deletions or closures in Django's admin audit log.

Run cleanup tests against the separate test database:

```bash
docker compose exec backend pytest tables/tests/test_cleanup.py -q
```

## Historical verification of manual cleanup

- Django system check passed; migration drift check reported no changes.
- All 213 backend tests passed, including 37 S23 cleanup tests.
- Configured backend coverage measured 100% statements and 100% branches:
  409 statements and 72 branches across accounts, core, and tables.
  Both tables/cleanup.py and tables/admin.py measured 100% statements/branches.
  Scope excludes tests and migrations; config/settings.py and HTML templates
  are outside the coverage source list. Coverage is not proof of acceptance.
- Actual PostgreSQL concurrency tests verified blocking on row locks, preservation
  after committed occupancy/activity/privacy/status changes, and single deletion/
  audit entry when two cleanup requests compete.
- Headless Edge used a temporary admin and five isolated local demo tables.
  Cancel preserved all tables. Confirm deleted the old empty public table and
  skipped fresh, occupied, private, and playing tables. The deleted table returned
  404 from the real detail API and disappeared from the real lobby screen.
  Verified the audit record and all four surviving records in PostgreSQL.
  No JavaScript page errors occurred. Visually inspected confirmation and lobby.
- Removed the temporary demo user, its remaining tables/logs, and temporary
  credentials after verification. Existing user data was not selected for cleanup.
