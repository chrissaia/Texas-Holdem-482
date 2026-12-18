# Shared foundation and handoff

## S28 in-app moderation milestone

Kelechi's `/moderation` dashboard uses staff-only `/api/moderation/` routes in
`core.moderation`. User/table reads and writes additionally require their Django
view/change model permissions; audit reads require `admin.view_logentry`.
Writes require CSRF, a reason and expected state. Regular unseated accounts can
be suspended/reactivated; self/admin targets are protected, and bot/NPC accounts
are excluded. Empty non-playing
tables can close/reopen under the same table lock as seating. No funds are moved.
Changes and existing Django LogEntry audit rows commit atomically. Every response
is private/no-store; no email, password or wallet fields are returned.
Creation-context adds top-level `is_admin` for the current viewer's navigation;
public `{id, username}` host shapes are unchanged. No models/migrations change.
Gameplay management and forced seat settlement remain engine dependencies.
See [S28 guide](../team/kelechi/s28-admin-dashboard.md) for access, API and demo.

## Implemented interfaces

- User: `accounts.User`, Django `AbstractUser` with avatar, chip balance, and reward timestamps. Its primary key is an integer (`BigAutoField`). Finn owns account validation, uniqueness policies, registration, login/logout, guest representation, and the eventual session endpoint. Usernames and non-blank emails are unique case-insensitively at the database level; see the accounts section below.
- User references: foreign keys use `settings.AUTH_USER_MODEL`; runtime code uses `get_user_model()`. Passwords use Django’s hashing APIs.
- Authentication: DRF session authentication; endpoints require authenticated users by default. The readiness endpoint explicitly permits anonymous GET requests. Cookie-authenticated writes must retain CSRF protection. No client-supplied host ID or development identity headers will be trusted.
- `GET /api/health/`: HTTP 200 with `{"status":"ok","database":"ok"}` after a PostgreSQL query; HTTP 503 with `{"status":"unavailable","database":"unavailable"}` when the database is inaccessible. It does not expose connection errors or credentials.
- Datetimes: timezone-aware UTC. Database credentials and Django configuration come from the root `.env`. Vite uses same-origin relative `/api/` requests through its development proxy.

## S2/S1/S4 accounts and sessions

Finn owns `backend/accounts/`. All endpoints live under `/api/auth/`, allow anonymous access, and enforce CSRF on every POST, including anonymous ones (DRF normally skips CSRF for anonymous requests).

- `GET session/`: sets the CSRF cookie and returns the session contract below.
- `POST register/`: `{username, email, password}`. Usernames are 3–30 characters of letters, numbers, `.`, `-`, `_`. Emails are stored lowercase. Both are unique case-insensitively, enforced by validation and by database constraints (concurrent duplicates return HTTP 400). Passwords use Django's validators and hashing. Success returns HTTP 201 and signs the new user in. Signed-in users get HTTP 400.
- `POST login/`: `{username, password}`; the username match is case-insensitive. Wrong passwords, unknown usernames, and inactive accounts all return HTTP 400 `{"non_field_errors": ["Invalid username or password."]}`. Login rotates the session key and CSRF token.
- `POST logout/`: deletes the server-side session; the old cookie no longer authenticates.
- `POST guest/`: `{name}`, trimmed, 2–20 characters of letters, numbers, spaces, `-`, `_`. Creates no database user. Guest names may repeat among guests but cannot match a registered username. The guest session expires after 24 hours or on logout. Signed-in users get HTTP 400.

Every response returns the session contract, including the current `csrf_token` because login and logout rotate it:

```json
{"state": "anonymous" | "guest" | "registered",
 "user": {"id": 1, "username": "...", "email": "...", "is_admin": false} | null,
 "guest": {"name": "..."} | null,
 "disclaimer_accepted": true | false,
 "csrf_token": "..."}
```

Guests stay anonymous Django users with `request.session["is_guest"] = True` and `request.session["guest_name"]`, so `tables.permissions.can_host` already denies them. Logging in or registering removes both guest keys. `is_admin` maps to Django `is_staff`. `user.email` is only returned to the account's own session; public responses must keep using `{id, username}`.

Registration runs inside `accounts.services.register_user`, a single transaction. The starting-chip grant runs there; a failed grant rolls back the account.

Shared pytest fixtures live in `backend/conftest.py`: `registered_user`, `rivr_admin` (a superuser), `registered_client`, `rivr_admin_client`, and `guest_client`. The clients sign in through the real endpoints with CSRF enforced. They are named to avoid pytest-django's built-in `admin_user`/`admin_client`.

Open decisions: these username, guest-name, and guest-lifetime rules are Finn's implementation choices pending team agreement. Login rate limiting is not implemented.

## S3 play-money disclaimer

Finn owns the disclaimer. `accounts.User.disclaimer_accepted_at` (migration `accounts.0004`) is null until the account accepts. `POST /api/auth/disclaimer/` takes an empty JSON object `{}` and enforces CSRF. It records acceptance and returns the session contract with `disclaimer_accepted: true`. The first acceptance time is kept, so repeating the request is safe. Guests are stored only in the session (`guest_disclaimer_accepted`), and that is cleared on logout or login, so an account always accepts for itself. Anonymous callers get 403, and a non-empty body gets 400.

Seating (S15) depends on this. `join_table` refuses a new seat with HTTP 403 `{"detail": "...", "code": "disclaimer_required"}` until the account has accepted, and moves no chips. Leaving and already-held seats are not affected. The seat payload adds `disclaimer_accepted`. Table tests use `backend/tables/tests/conftest.py`, which overrides `registered_user` with an account that has already accepted. Users created directly in tests must set `disclaimer_accepted_at` before they join.

Open decisions: the disclaimer text has no version number, so changing it does not ask players to accept again. The age statement is self-declared, and no birth date is stored.

## S13 public-table creation

Chris owns `backend/tables/` and the table feature UI. Custom names are trimmed to 1–80 characters. An omitted or blank name uses the authenticated host's username followed by `'s Table`, shortened to fit the same limit. Capacity is 2/4/6/8/9. Amounts are positive whole chips, the big blind is exactly twice the small blind, buy-in is at least the big blind, and minimum balance is at least the buy-in. Duplicate names are allowed and IDs distinguish tables. Amounts are limited to 2,147,483,647 for PostgreSQL integer storage; the small blind is at most 1,073,741,823 so its double fits.

Implemented endpoints:

- `GET /api/tables/creation-context/`: public, returns `{host: {id, username} | null, profile_summary: {avatar_url, chip_balance} | null, csrf_token}` and sets the CSRF cookie for the form. This form-specific interface coexists with the implemented account/session API.
- `POST /api/tables/`: requires an active registered user's Django session and CSRF token. JSON fields: `max_players`, `buy_in`, `minimum_balance`, `small_blind`, `big_blind`, and optional `name` and bot settings. Returns HTTP 201 with the saved table. Missing required fields, invalid settings, unknown fields, or server-controlled fields return HTTP 400 with field-keyed error arrays. Session/CSRF permission failures return HTTP 403.
- `GET /api/tables/<id>/`: public read-back of a public table. Missing/private tables return HTTP 404. S10 now adds GET listing/filtering on `/api/tables/`; see the lobby contract below.

Server-controlled output fields: `id`, `host` (only ID and username), `is_public`, `player_count`, `status`, `created_at`, and `last_activity_at`. Creation sets visibility, waiting status and UTC timestamps. Configured bots count toward starting occupancy. The Create Table screen then uses the existing authenticated seating flow to take the host's seat. A host who cannot join can still open the saved table's details and, for a private table, manage invitations. All writes use the authenticated host; client-supplied host/occupancy/status fields are rejected.

User references use `settings.AUTH_USER_MODEL` with `PROTECT` on deletion to prevent an accidental account delete from removing tables. Finn must coordinate account deletion behavior with Chris if adding it later. Registered accounts currently mean active Django users; guests must remain anonymous/session-only or expose an explicit `user.is_guest` or session `is_guest` marker. Both markers deny creation. Finn owns the eventual permanent guest representation and must preserve this boundary.

`player_count` is server-owned and constrained to capacity. Seating updates occupancy and activity atomically under the table lock. `last_activity_at` is initialized on creation and indexed. Reads do not refresh it. Cleanup rechecks occupancy under the same lock. `status` permits `waiting`, `playing`, and `closed`.

The form is at `/tables/create`; saved settings can be read at `/tables/<id>`. Local development uses the normal `/register` and `/login` screens; hosting does not require a staff account. See [the S13 guide](../team/chris/s13-make-a-public-table.md) for exact commands and acceptance evidence.

## S10 public lobby

`GET /api/tables/` is public and paginated. It includes public tables whose status is not `closed`, using the same safe host serialization as S13. POST remains registered-session-only with CSRF enforcement.

The request supports name/host `search`, `min_buy_in`, `max_buy_in`, exact `big_blind`, exact `max_players`, `available_seats=true|false`, `bot_tables=true|false`, `status=waiting|playing`, fixed `ordering` choices, `page`, and bounded `page_size`. Unknown, repeated, or invalid queries return HTTP 400. Missing pages return HTTP 404. See [../team/chris/s10-browse-public-tables.md](../team/chris/s10-browse-public-tables.md) for exact defaults and sort behavior.

Response: `{count, next, previous, page, page_size, total_pages, total_tables, total_players, results}`. `results` uses the existing table response shape. `count` reflects applied filters; the two `total_*` values describe all active public tables. The frontend explicitly filters available seats by default, saves view state in the URL, and supports manual refresh.

Play Poker at `/play` resumes a funded seat or shows public games. The former `/lobby` URL redirects there and preserves its filters. The My Tables tab at `/tables/private` uses the authenticated private-table endpoint for hosted and invited tables. Both views offer Join & Play through existing seat permission, affordability, and disclaimer checks. Table details remain available for reading saved settings, watching where permitted, and managing private invitations. Browsing does not update occupancy or activity.


## S23 table cleanup

Kelechi owns tables/cleanup.py and the cleanup admin action. At /admin/tables/pokertable/,
staff with tables.delete_pokertable permission (and normal admin view access) select
tables and choose "Clean up selected old empty public tables". The action requires
a CSRF-protected confirmation POST. Anonymous, ordinary, inactive, and staff users
without table-delete permission cannot invoke the cleanup service.

The `cleanup-worker` service runs `python manage.py cleanup_poker_tables` every
30 seconds. The inactivity threshold is `TABLE_CLEANUP_INACTIVITY_MINUTES`
and defaults to two minutes. Scheduled cleanup considers waiting public or
private tables strictly older than the cutoff. The manual action still works
only on selected public tables.

Both paths recheck the roster, occupancy count, hands, cash-out records, and
invitations under the table lock shared by seating and gameplay. Human seats
stay funded even when sitting out. Active hands, pending cash-outs, and issued
invitations block cleanup. Bot-only seats do not block cleanup. Retirement
returns remaining funded bot stacks to the shared reserve.
Tables with completed hands, cash-out receipts, or chat history are closed and
hidden from the lobby, preserving those records. Eligible tables without
history are deleted.

Public Games and My Tables fetch updates every ten seconds. Their lists hide
waiting tables older than the threshold, including abandoned tables with a
funded seat. Active hands and private invitations remain visible to authorized
players. Funded seats remain accessible from Play Poker for resuming or cashing out.

Human seating changes, valid game actions, and resuming play refresh activity.
Browsing, bot moves, and automatic timeout actions do not refresh it. A
scheduled cash-out refreshes activity when the seat is released. A busy table is
skipped for that sweep and can be reconsidered on a later one.

Each manual retirement records a Django admin LogEntry with the actor, table ID,
name, and cleanup cutoff. The audit and retirement commit or roll back together.
Both paths are safe to rerun. Teammate review and professor acceptance remain pending.
## Ownership

- Chris: tables, lobby, table fixtures, API contracts, creation/browsing tests.
- Finn: accounts and session/guest contracts, authentication tests, S19 friends, team test and coverage coordination.
- Kelechi: saved theme preference and shared theme styles; admin cleanup after agreeing on inactivity threshold and authoritative occupancy. Cleanup must check current occupancy and permissions.
- Royal: avatar storage and validation, starting-chip and daily-reward fields/services. Approved rewards are 1,000 starting chips and 500 daily chips per UTC calendar day; see the profile contract below.

Coordinate user field and migration changes before implementation. Royal and Kelechi extend the shared user model with their own reviewed migrations. Django staff/superuser flags support framework administration; any application-specific role mapping remains to be agreed with Finn.

## Scope and known document differences

The system design’s 60% coverage baseline is superseded for Sprint 1 by the above-80% statement and above-50% branch-coverage target. S13 has a working form/API and tests; S10 provides public browsing, filters, sorting, and pagination; S21 provides online-friend status, direct messaging, and table chat. Iteration 3 gameplay and wallet-funded bots are implemented as described below. Professor acceptance remains pending, and other owners’ story ownership remains separate. The Create Table layout uses inspected Figma frame 12:1619.

## S5/S14/S29 profiles and virtual chips

Implemented on `saia` at Chris's request, covering Royal's three feature stories. Human story ownership and professor acceptance remain unchanged. See [the feature guide](../team/royal/profile-rewards.md).

`accounts.User` adds `avatar`, `chip_balance`, `starting_chips_granted_at`, and `daily_chips_claimed_at` in migration `0003`. Existing accounts retain their balance (initially zero); no retroactive starting grant runs. Real registration grants 1,000 chips in the account-creation transaction. `profiles.rewards.grant_starting_chips` is retry-safe through a locked timestamp marker. Every future balance writer must lock the same user row and update atomically. Balances are nonnegative integers capped at 9,007,199,254,740,991.

All `/api/profile/` endpoints require an active registered session; guests and anonymous requests receive 403. Writes enforce CSRF and use only the session's user. Responses are private and not cached.

- `GET /api/profile/`: `{id, username, avatar_url, chip_balance, starting_chips_granted_at, daily_reward: {amount, available, next_claim_at}, csrf_token}`. Sets the CSRF cookie. `next_claim_at` is null when currently available.
- `POST /api/profile/avatar/`: multipart with exactly one `avatar` file, no extra fields. JPEG/PNG/WebP, up to 2 MiB and 4096×4096 pixels. Actual content and matching MIME type are validated; animations and corrupt images are rejected. Applies EXIF orientation, strips metadata, crops/resizes to 256×256 WebP with a generated filename. Replacement deletes the old image after commit and cleans a newly written image on database failure. Returns the profile payload without `csrf_token`; invalid files return 400.
- `POST /api/profile/daily-chips/`: empty JSON object `{}`. Server time is read after acquiring the account row lock. Grants exactly 500 once per UTC calendar date; no streak or rolling cooldown. Repeat claims and balance-limit failures return 409. Success returns the profile payload without `csrf_token`. Client-supplied user IDs, amounts, and timestamps are rejected (400).

The creation-context `profile_summary` is private to the signed-in user and null for guests/anonymous users. Public table hosts remain `{id, username}`. Settings at `/settings` supports avatar changes alongside Kelechi's theme picker; `/rewards` supports claiming and refreshing the persisted balance. Uploaded media is served by Django only in DEBUG; Vite proxies `/media`. Production must supply a media-serving/storage configuration.

The store at `/rewards` uses `GET /api/profile/shop/` for the catalog and owned
items. CSRF-protected `POST` accepts `{action, category, item_id}`. A purchase
uses the server's price, equips the item, and records one `cosmetic:<item_id>`
wallet receipt under the account lock. Owned items can be equipped for free, and
`item_id: null` restores the category's default. The profile returns equipped
`cosmetics` for `avatar`, `felt`, and `cards`. Felt and cards are personal render
preferences. The equipped avatar appears anywhere the account exposes its avatar
URL, including at the table. Stock artwork is bundled with the frontend.

## S19 friends

Finn owns `backend/friends/` and the `/friends` page. All endpoints live under `/api/friends/` and require an active registered session; anonymous users and guests get 403. Writes enforce CSRF and act only as the session's user. Responses are private and not cached.

Every successful response returns the full lists, so the page replaces its state in one step:

```json
{"friends":  [{"id": 7, "player": {"id": 2, "username": "..."}, "created_at": "..."}],
 "incoming": [...],
 "outgoing": [...],
 "csrf_token": "..."}
```

`id` is the friendship row ID that the action endpoints take; `player` is the other person. `friends` is sorted by username, case-insensitively; `incoming` and `outgoing` are newest first. Only `{id, username}` is exposed, never email.

- `GET /api/friends/`: sets the CSRF cookie and returns the lists.
- `GET /api/friends/search/?q=...`: registered-only username suggestions, at most five `{id, username}` entries in `{results}`. Case-insensitive substring matching, sorted by lowercase username then ID; excludes self and inactive accounts except for the seeded Kingrocha game character. Blank queries return no suggestions. Repeated/unknown parameters or queries over 150 characters return 400. The input waits 250 ms after typing, ignores stale results and uses the browser's native keyboard-accessible suggestions dropdown. Selecting a name fills the input; Send Request still performs the write.
- `POST /api/friends/requests/`: `{username}`, matched case-insensitively against active accounts. Returns 201 when a new pending request is created. If that player has already sent you a pending request, it is accepted instead and returns 200. Unknown or inactive usernames return 400 `{"username": ["No registered player has that username."]}`. Adding yourself, an existing friend, or someone you already asked returns 400 `non_field_errors`.
- Requesting the seeded inactive bot account named `kingrocha` accepts the friendship immediately and returns 200. The request creates its opening direct message, `what do you want?`; the bot cannot authenticate.
- `POST /api/friends/requests/<id>/accept/`: empty body `{}`. Only the receiver of a pending request may accept.
- `POST /api/friends/requests/<id>/decline/`: empty body `{}`. Only the receiver; deletes the request.
- `POST /api/friends/requests/<id>/cancel/`: empty body `{}`. Only the sender; deletes the request.
- `DELETE /api/friends/<id>/`: either friend may remove the friendship; deletes the row.

A request or friendship that does not exist, is not yours, or is in the wrong state returns 404, so the IDs of other players' rows are not revealed. A non-empty body on accept/decline/cancel returns 400; unsupported methods return 405.

Storage is `friends.Friendship`: `from_user`, `to_user` (both `settings.AUTH_USER_MODEL`, `CASCADE`), `status` (`pending` or `accepted`), and `created_at`. Database constraints block self-friending and invalid statuses, and allow one row per pair in either direction. Declining, cancelling, and removing delete the row, so either player may send a new request later. Sending locks the pair's row; a concurrent duplicate caught by the unique constraint continues with the row that won. Deleting an account deletes its friendships.

For later stories: S20 (online status), S21 (messaging), and S27 (private-table invitations) can read accepted friends through `friends.services.involving(user).filter(status="accepted")`. On the page, the Online and Recently Played tabs and the Message and Invite to Table buttons are shown but disabled until those stories land. The layout follows Figma frame 18:15681.

Tests: `backend/friends/tests/` (model constraints and API) and `frontend/src/features/friends/FriendsPage.test.tsx`.

Open decisions: request-and-accept (rather than instant follow), auto-accepting crossed requests, and allowing a new request after a decline are Finn's implementation choices pending team agreement. There is no blocking or request rate limit. Professor acceptance remains pending.

## Kingrocha game character

Migration `accounts.0006` seeds the inactive, unusable-password bot account
`kingrocha` if that case-insensitive username is available. It appears in friend
search and cannot sign in. After the friendship is accepted, each direct message
gets an automated reply: exact body `a+` earns 10,000 chips and replies `granted`;
any other valid message replies `no can do`. The normal direct-message rate limit
still applies. Each award is persisted through `chips.services.save_chip_result`
with a message-specific receipt; a balance-limit failure rejects the message
without changing the wallet. Send responses include the automated reply and, for
`a+`, the reward amount and updated balance.

## S32 XP and achievements

The twenty-four one-time achievements and their trusted backend hooks are documented in [../team/chris/s32-earn-xp-and-achievements.md](../team/chris/s32-earn-xp-and-achievements.md). `GET /api/achievements/` returns the registered account's total XP, total collection size and earned details only; locked metadata stays on the server. Avatar upload and table creation are integrated atomically. Gameplay/friend/message services must call the trusted hooks when implemented; no client event or claim endpoint exists. Each achievement grants 50 XP once; outright hand wins grant 100 XP per unique hand, while splits never count as wins. The leaderboard is outside this milestone. All progression writes lock the account row and preserve CSRF on originating actions.


## S18 all-time XP rankings

`GET /api/leaderboard/` is public, uses the authoritative progression event ledger and includes active registered accounts (including zero XP). Ties share competition rank; IDs stabilize equal-XP pagination. Query fields are only `page` and bounded `page_size`. Public rows expose ID, username, avatar URL, XP, rank and current-user flag; private account fields and chip balances are excluded. Authenticated responses add the viewer's own global rank even off page. All-time only; seasonal rankings remain S33. See [../team/chris/s18-see-the-leaderboard.md](../team/chris/s18-see-the-leaderboard.md) for response shape, limits, privacy and integration details.


## S16 first milestone: trusted game-result chip persistence

Kelechi owns chips.services.save_chip_result(user_id, source=..., delta=...).
It records a signed whole-chip account-wallet delta with a unique (user, source)
receipt in chips.ChipResult. Rewards and result writes lock the same accounts.User
row. The balance and receipt are atomic; duplicate identical results do not pay
twice, conflicting deltas are rejected, and bounds remain 0..9,007,199,254,740,991.
A retry returns the latest account balance, not its receipt's historical snapshot.
The existing private profile endpoint reads the current saved balance.

This is a trusted Python hook, not a player-write API. The game engine must derive
IDs/deltas from actual results, resolve wallet versus reserved-table-stack semantics,
and use an outer transaction with ascending account lock order for multiple players.
Do not send client-provided balance/outcome claims to this hook. No game engine or
seating integration is claimed; gameplay acceptance remains pending. See
[the S16 guide](../team/kelechi/s16-save-chip-balance.md). Existing reward services
and account fields are unchanged. The only new schema is chips.0001_initial.


## S15 public-table buy-in and funded seats

`GET/POST/DELETE /api/tables/<id>/seat/` requires an active registered session.
GET returns only the viewer's seat, whether they may leave, wallet, table
occupancy, other_table_id (if already seated elsewhere), and CSRF token.
POST requires CSRF plus `{}`. DELETE requires CSRF and accepts `{}` or
`{seat_id, after_hand?}`. A seat ID makes retries specific to that funded seat.
The seat response also includes `disclaimer_accepted`. New seats require saved
play-money and age disclaimer acceptance via CSRF-protected
`POST /api/auth/disclaimer/` with `{}`. An unaccepted join returns 403 with
`code: "disclaimer_required"`. Existing seats can be opened or released.
Registered `GET /api/tables/current-seat/` returns `{table_id: number | null}`
for the requesting player only, respecting private table access. The response
is non-cacheable. Play Poker uses this endpoint to resume play or show tables.
Join & Play checks the seat before posting the existing buy-in request.
Join rechecks current wallet >= max(buy_in, minimum_balance), non-closed status,
and capacity under table-then-user row locks. It debits buy-in into TableSeat.stack;
OneToOne user prevents two active seats. Identical joins/leaves are repeat-safe.
The game payload offers `viewer_seat.rebuy` for an empty seat outside an active
hand with no pending cash-out. `POST /api/tables/<id>/seat/rebuy/` accepts
`{seat_id, last_hand_number}` with CSRF. It applies the table's buy-in to the
same seat after validating the last completed hand and existing buy-in rules.
Rebuys use the same wallet rules at human-only and bot-enabled tables.
Leave returns the current stack and deletes the seat atomically. The response
includes `cash_out: {seat_id, chips, is_practice}` when a seat is released.
During an active hand, a player who has not folded can request `after_hand: true`.
The saved request leaves turn order and pot eligibility intact. It pays out after
the current hand settles and before the next deal. Pending seats are excluded
from subsequent deals, including if a wallet guard requires a retry.
Game REST responses can return the player's own receipt and wallet balance
after the requested seat is released. Game WebSocket access still requires a seat.
Money bounds and failed writes retain all funds. Occupancy/activity update in the
same transaction; S23 checks seat existence as well as its occupancy counter.
TableSeat and referenced accounts/tables are protected from accidental deletion.

Gameplay uses the same table-then-user locking order, serializes stack/pot updates,
and preserves reserved funds. S16's account-wallet delta must not repeat a buy-in
or credit chips that remain reserved at a table. Guests remain ineligible; private
table access follows the host-or-invitation policy above.


## S17 private all-time hand statistics

`GET /api/profile/stats/` requires an active registered session and returns
`{username, period: "all_time", hands_played, hands_won, hands_lost, hands_split,
win_rate}`. It aggregates only the session user's `progression.Event(kind="hand")`
rows. Win rate is outright wins / all dealt completed hands, rounded to one decimal;
splits are not wins. An empty ledger returns zero counts and 0.0%. Responses are
private/no-store; queries and writes are rejected. `/statistics` supplies refresh,
retry, guest gating and an empty state; it exposes no event write/claim UI.

The existing progression hand hook remains the authoritative writer. The S6 poker
engine supplies verified completed-hand events exactly once per participant and
stable hand ID. Chip rewards, wallet deltas, table creation and joining alone must
not be converted into hand participation. No invented game/action/pot history or
time-series is derived from missing facts.


## S6 authoritative Texas Hold'em gameplay

`GET /api/tables/<id>/game/` requires an active registered player seated at a
visible table. It returns the table, current hand (or `null` while waiting), the
last completed-hand summary, and the viewer's identity. Only the requesting
player receives their hole cards; opponents' cards and the shuffled deck are
never exposed. Responses are private and non-cacheable.

`POST /api/tables/<id>/game/action/` requires CSRF and accepts exactly
`{action}` for `fold`, `check`, `call`, or `all_in`, or `{action: "raise",
raise_to}` for a whole-chip raise target. The server validates turn ownership,
legal actions, stack limits, minimum raises, and whether betting has reopened.
The client cannot set cards, pot, stack, outcome, turn, or user identity.
`POST /api/tables/<id>/game/timeout/` accepts only `{}` and applies the server's
check-if-possible/otherwise-fold rule after the saved 30-second turn deadline.

The server securely shuffles and deals a standard deck, starts a hand when two
funded seats are available, posts blinds, advances betting streets, evaluates
best five-card hands, settles ties and side pots, and records each completed hand
through the progression hook. Players who join during a hand are seated for the
next hand. Chips remain reserved in `TableSeat.stack`; payouts return to that
table stack and never directly alter the wallet.

The gameplay screen is `/tables/<id>/play`. It bootstraps and recovers through
the private REST endpoint, and receives authenticated table-scoped WebSocket
change signals after committed seating, action, and timeout updates. Each client
then fetches its own authorized state; WebSocket messages never contain cards or
other private game state. The seated-player GET includes an ordered `action_feed`
for the current and last completed hands on load. Subsequent reads can pass
`after_action_id` to catch up across hands and page through any missed actions.
The game screen refreshes the wallet after each newly observed completed hand.
The table stack comes from the game state. The screen polls if the live
connection is unavailable.
The feed reports recorded chips contributed in `amount` and the cumulative
street target in `bet_to` for bets and raises.
Redis backs the shared Channels layer in Compose and
multi-process deployments. The in-memory layer supports native single-process
development only. The read-only spectator endpoint remains a separate
projection and never receives this seated-player payload.


## S22 server-owned AFK handling

The `turn-worker` service sweeps persisted deadlines and takes the same
table lock as player actions. Expired turns use S6's check-or-fold rule
and set the funded seat's `is_sitting_out` flag. Sit-outs keep reserved
chips and skip future deals. `GET /api/tables/<id>/game/` exposes the
flag on seated players. Seated players resume their own seat through
`POST /api/tables/<id>/game/resume/` with CSRF and an empty object.
The gameplay UI sends the hand ID and turn timestamp together with
betting actions so the server can reject a stale click. When sent, both
fields are required. See the [S22 walkthrough](../team/kelechi/s22-afk-players.md).

## Wallet-funded computer opponents

Table creation accepts `bot_count` (zero through `max_players - 1`) and
`bot_difficulty` (`easy`, `medium`, or `hard`). Configured bots are created as
inactive `accounts.User` identities with unusable passwords, occupy ordinary
`TableSeat` rows, count toward capacity, and receive cards from the S6 dealer.
The inactive marker and database constraint prevent bot identities from
authenticating as player accounts.

Migration `tables.0009` issues 1,000,000 virtual chips once per database into
`BotChipPool`. Both public and private creation transfer one table buy-in per
bot from that reserve into the bot's `TableSeat.stack` under database locks.
Creation rolls back if the reserve cannot cover the allocation. The
`BotTableFunding` record preserves each table's allocation and returned
amount, including after a table is deleted. The migration is irreversible
because reseeding a spent reserve could issue the same chips twice.

Human players use their wallets for buy-ins, rebuys, and cash-outs on all new
tables. Their wallet, current stack, and buy-in are displayed separately.
Hand contributions move chips from stacks to the active pot. Settlement moves
them back to stacks, and cash-out moves a departing human's remaining stack
to their wallet. Bot stacks receive no automatic refills. Busted bots wait
with a zero stack, and a new hand needs two funded players including a human.
Bot-enabled tables continue to skip XP and achievements.

Retiring a funded bot table returns its remaining bot stacks to the reserve.
The original reserve issuance and existing account rewards increase total
virtual chips. Allocation, betting, settlement, cash-out, and retirement
transfer chips between the reserve, wallets, table stacks, and active pots.

The migration marks old free-practice tables as `legacy_practice` and closes
unoccupied ones with no active hand. Those tables are hidden in browsing.
Existing players can finish the active hand and leave. Legacy stacks were
issued without wallet debits and are discarded on exit. Existing receipts
keep their original values. New seats, rebuys, and hands are blocked on legacy
tables.

`tables.bot_strategy` uses only the acting bot's hole cards, public board,
round, pot, call amount, stack, difficulty, and engine-provided legal actions.
The turn worker processes persisted bot deadlines under the same table lock as
human actions, and sends the existing post-commit WebSocket notification. Its
delay uses `POKER_BOT_TURN_DELAY_SECONDS` as its base and adds up to 50% per
turn, giving a default range of 3–4.5 seconds. A worker restart resumes from the
saved deadline. A deterministic per-turn seed keeps retries stable. The
frontend shows bot seats and provides a filter for bot-enabled tables.

## S7 private poker hand view

The seated-player game response includes the viewer's two private cards and, once
the flop is available, a server-evaluated description of their current best
five-card hand. The game screen displays these in a dedicated "Your hand" panel.
The completed-hand `showdown` list contains cards from players who reached a
showdown. Hands won by folding have an empty list. The active hand and the
spectator endpoint keep opponents' hole cards private.
Before the flop it explains that the hand is not ranked yet; a player who joined
during an active hand is told their cards will be dealt into the next hand.
Opponent hole cards and hand descriptions remain private until the game rules
allow a showdown reveal. Guests, spectators, and unseated accounts do not receive
the seated-player hand response.


## S11/S27/S26 table extensions on saia

Royal's planned Iteration 2 stories now add a minimum buy-in range, private creation/invitations and a read-only spectator foundation. The detailed current boundaries are in [S11](../team/royal/s11-filter-tables.md), [S27](../team/royal/s27-make-a-private-table.md) and [S26](../team/royal/s26-watch-a-game.md). These extend the earlier public-only S13 interfaces; they do not turn public creation into private creation based on client-supplied `is_public`.

`POST /api/tables/private/` uses the existing settings schema and forces private visibility. Registered `GET` lists hosted/invited private tables. Invitations are host-only grants to active accepted friends through `GET/POST/DELETE /api/tables/<id>/invitations/`, with exactly `{user_id}` for writes. Duplicate invitation grants are safe. Revocation locks the table row and rejects seated targets; seating uses the same table lock and checks invitation access before debiting. Existing join capacity, buy-in, wallet and refund rules remain authoritative.

Private detail/seat/watch reads apply one shared host-or-invitation policy, returning 404 to outsiders. Public lobby queries and totals never include private tables. Responses containing private data are non-cacheable. All session-authenticated writes retain CSRF enforcement.

`GET /api/tables/<id>/watch/` returns only table identity, visibility, status, host identity, capacity, blinds, seated player identities/table stacks and `gameplay_available: false`. It performs no writes and exposes no cards or account balances. This is table observation, not completed live-game spectating. Future gameplay integration must publish an explicit public projection; never reuse a private player payload for spectators.

`min_buy_in` is an optional positive whole-chip lobby filter bounded by MAX_CHIPS. Combined ranges are inclusive and inverted min/max pairs return 400. Historical filtering and chip infrastructure must not be counted twice as new iteration work.
