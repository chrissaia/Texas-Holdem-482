# Deploy RIVR to Render

The Blueprint provisions one public web service, two background workers, private
PostgreSQL, and private Redis-compatible Key Value in Ohio. Django serves the Vite
build and REST API on the same HTTPS origin. Daphne handles `/ws/` on that origin.
PostgreSQL holds sessions, wallets, hands, and table state. Key Value relays live
game notifications between Daphne and the workers.

## Create the services after review

1. Commit and push the reviewed changes to the GitHub branch you want Render to
   deploy. Verify `render.yaml` is at the root of that branch.
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint**.
   Connect GitHub and grant access to `chrissaia/Texas-Holdem-482` if needed. Select
   **Connect** next to that repository.
3. Name the Blueprint `RIVR`, select the deployment branch explicitly, and leave
   the Blueprint path at `render.yaml`. The three code services inherit the
   selected branch. [Render Blueprint setup](https://render.com/docs/infrastructure-as-code)
4. Review the five resources and monthly estimate. Choose **Deploy Blueprint**
   when ready to provision them. The first deploy starts all three code services.
   The workers wait for the database schema if they start before the web service.
5. Open **rivr-web → Events**. Confirm that the pre-deploy migration completed and
   the web service is live. Open the HTTPS `onrender.com` URL shown on that service.
   Check each worker’s logs for its startup message. The workers have no public URL.
6. In **rivr-web → Environment**, add the media variables together when the bucket
   is ready. Redeploy **rivr-web** to enable uploads. A new installation can use
   gameplay while those variables are unset.

Code services use manual deploys. For future updates, deploy **rivr-web** first and
verify migrations and health. Then deploy both workers from the same Git commit.
Blueprint changes can still trigger resource updates on sync. Make schema changes
compatible with the previous running version, since existing web and worker
processes may be active while migrations run. For a breaking schema change, pause
the workers and put the web service in maintenance before deploying.

### Free web-service alternative

Render's Free web services cannot run a separate background worker. For a
single-instance demo, set the web service's Docker Command to
`python config/start_render_free_web.py`. The command runs migrations, then
supervises the turn watcher and Daphne in the same container. Keep the web
service's production database, Redis, and secret environment variables configured.
Do not also run `rivr-turn-worker` in this mode.

This shares the web instance's CPU and memory, and the turn watcher stops whenever
the Free web service spins down or restarts. It is a best-effort demo setup, not
the recommended production deployment. The Blueprint's separate turn worker
remains the reliable option.

## Admin setup without Render Shell

If an administrator cannot use Render Shell, register the intended account through
the deployed app first. In the **web service's Environment** settings, set
`BOOTSTRAP_ADMIN_USERNAME` to that account's exact username (including case).
This grants full Django staff/superuser access to that existing account; verify
that the account belongs to the intended administrator before configuring it.
No password is set or changed, and no account is created.

Deploy the commit containing this setup command. Both the default production web
startup and `python config/start_render_free_web.py` run it before serving traffic.
Workers and local Compose startup do not run it. If a custom Docker Command
bypasses these scripts, use `sh config/start_render_web.sh` for the standard web
service, or retain `python config/start_render_free_web.py` for the Free demo.
The standard service still needs its existing pre-deploy migration command.

Look for `Admin bootstrap complete` in web-service logs. Sign out and back in,
then open `/moderation`. Remove `BOOTSTRAP_ADMIN_USERNAME` from the web service
and apply the environment change after verifying access. The database retains
the permissions. Unset/blank configuration does nothing, and repeating the
command for the same account is safe. A missing, inactive, bot, or unusable-password
account stops startup with an explanation; fix the username or remove the variable
and redeploy to recover. Do not enable it on a shared environment group.

The repository Blueprint disables automatic code deploys. Check the actual web
service's auto-deploy setting and branch in Render; use **Manual Deploy** if needed.

## Configuration

| Variable | Where it comes from |
| --- | --- |
| `DJANGO_PRODUCTION` | Blueprint sets `true` on all code services. It forces `DEBUG=False` and requires database and Redis connection strings. |
| `DJANGO_SECRET_KEY` | Blueprint generates one shared secret in `rivr-runtime`. Keep it stable across deploys and private. |
| `DATABASE_URL` | Blueprint references the database’s internal connection string. View it under **rivr-postgres → Connect** if troubleshooting. |
| `REDIS_URL` | Blueprint references Key Value’s internal connection string. View it under **rivr-redis → Connect** if troubleshooting. |
| `PORT` | Injected by Render into the web service. The Docker command defaults to `10000` for a local container. |
| `RENDER_EXTERNAL_HOSTNAME` | Injected by Render into the web service. Django automatically allows this host and trusts its HTTPS origin for CSRF. |

For a custom domain, add it in **rivr-web → Settings → Custom Domains**, then set
`DJANGO_ALLOWED_HOSTS` to the bare hostname and `DJANGO_CSRF_TRUSTED_ORIGINS` to the
full `https://` origin in **Environment**. Both support comma-separated values.
The default Render hostname remains allowed. `TABLE_CLEANUP_INACTIVITY_MINUTES`
defaults to `2` and `POKER_BOT_TURN_DELAY_SECONDS` defaults to `3.0`. Set a shared
override in `rivr-runtime` if you need to change either default. Render terminates
TLS, and Django uses the proxy’s `X-Forwarded-Proto` header for secure cookies,
HTTPS redirects, and CSRF origin validation.

## Build and start commands

| Phase | Command |
| --- | --- |
| Build, all three services | Render builds `Dockerfile.production` from the repository root. It runs `npm ci`, `npm run build -- --base=/static/rivr/`, `pip install --no-cache-dir -r requirements.txt`, and `python manage.py collectstatic --noinput`. |
| Pre-deploy, web only | `python manage.py migrate --noinput` |
| Start web | `python -m daphne -b 0.0.0.0 -p "$PORT" config.asgi:application` via the Dockerfile `CMD` |
| Start turn worker | `sh config/start_render_worker.sh watch_poker_turns` |
| Start cleanup worker | `sh config/start_render_worker.sh cleanup_poker_tables` |
| Health check | `GET /api/health/` queries PostgreSQL and returns HTTP 200 when it is available. |

Workers only check migration status before starting their existing commands. Render
runs the migration from a separate pre-deploy instance. Each build contains the
same Vite and collected Django admin assets. The image builds with temporary
static collection settings. Local development continues to use `compose.yaml`.

To build the same image locally from the repository root, run
`docker build --platform linux/amd64 -f Dockerfile.production -t rivr:render-review .`.

## Durable uploads

Avatar and rewarded-ad models both use Django’s default storage. Local development
stores files under `backend/media/`. Render can use a private **AWS S3** bucket
with signed HTTPS read URLs. WhiteNoise serves only the built frontend and Django
static files. Avatar uploads and ad media uploads are disabled in production
until the S3 variables are configured, including ad uploads via Django admin.

1. Create an S3 bucket with **Block all public access** enabled. Pick a region
   close to the Render service, such as `us-east-2` for Ohio. Consider versioning
   if you need to recover previously overwritten or deleted files.
2. Create a dedicated IAM principal for RIVR. Grant `s3:GetObject`, `s3:PutObject`,
   `s3:DeleteObject`, and `s3:AbortMultipartUpload` on the bucket’s `avatars/*`
   and `rewarded-ads/*` objects. Create an access key for the application.
   [S3 policy actions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html)
3. Add all four variables together in **rivr-web → Environment**. Keep them unset
   until you have the bucket and credentials.

| Variable | Value |
| --- | --- |
| `AWS_STORAGE_BUCKET_NAME` | The S3 bucket name from the S3 console |
| `AWS_S3_REGION_NAME` | The bucket’s AWS region code, such as `us-east-2` |
| `AWS_ACCESS_KEY_ID` | Access key ID for the dedicated IAM principal |
| `AWS_SECRET_ACCESS_KEY` | Secret shown when you create that IAM access key |

If you import an existing database, copy the files under its `backend/media/`
into the bucket with their existing keys, such as `avatars/example.webp` and
`rewarded-ads/example.mp4`. Retain the correct file content types. Database
records contain those paths. A new Blueprint starts with an empty database.
Import a backup separately to carry over
accounts, balances, and table history. Signed URLs expire, so refresh the page to
obtain a new URL if an older one stops loading.
[S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

## Estimated monthly cost

| Resource | Estimated USD/month |
| --- | ---: |
| Web service, 512 MB | $7.00 |
| Two 512 MB workers | $14.00 |
| PostgreSQL, 256 MB compute + 1 GB disk | $6.30 |
| Key Value, 256 MB | $10.00 |
| **Total on a Hobby workspace** | **$37.30** |

Check the Dashboard estimate before provisioning. AWS storage, requests and
egress, Render usage above plan allowances, optional domains, and taxes can
add cost. [Render pricing](https://render.com/pricing) · [AWS S3 pricing](https://aws.amazon.com/s3/pricing/)

## Live verification

- Open `/`, `/play`, `/lobby`, `/login`, and `/tables/create` directly and refresh
  them. Check that JavaScript, CSS, fonts and the Django admin assets load.
- Open `/api/health/` and confirm `{"status":"ok","database":"ok"}`. Confirm a
  missing API or static URL returns HTTP 404.
- Register a test account, sign out, and sign back in. Confirm the browser shows
  `Secure` on both the session and CSRF cookies, and `HttpOnly` on the session
  cookie. An authenticated POST with a missing or incorrect CSRF token should fail.
- Accept the play-money disclaimer. Create a public table and join it with a
  second account in another browser session. Confirm that the game starts and
  both players receive actions. DevTools should show a `wss://` connection to the
  same host under `/ws/tables/<id>/game/`, with an HTTP 101 upgrade.
- Create a bot-enabled table. Check that bots take turns. Close both tabs during
  a turn, then return after the deadline and check saved state or worker logs.
- Verify the wallet decreases by the buy-in and increases by the remaining stack
  at cash-out. Reload after leaving, then restart the web service with test data
  and verify the saved wallet and table records persist.
- Create an empty table and a bot-only table. Leave them unused for two minutes
  plus one lobby refresh, then check that they disappear from **Play Poker**.
  Confirm active hands remain visible and a player can resume a hidden waiting
  table with their funded stack intact. The cleanup worker retires eligible
  tables on its next 30-second sweep.
- Before S3 setup, confirm that new avatar and ad uploads are rejected. After
  setup, upload and replace an avatar, then upload an image and video as an
  authorized ad manager. Verify that they load, the video seeks, and files still
  load after a web service redeploy. Create an admin via the web service Shell
  with `python manage.py createsuperuser` if one is needed for this test.

## Operational limits

The web service and the two workers each have one small instance. An instance
restart can interrupt WebSockets. Clients reconnect and recover from the REST API.
Monitor web/worker logs and database storage as usage grows. Persistent wallets
and game state depend on PostgreSQL. Check database backup/restore availability
for the selected plan before depending on that data. PostgreSQL and Key Value
accept connections over Render’s private network. Keep the existing development
servers separate from the public deployment.

HTTPS and HSTS apply to the web hostname. Django’s `python manage.py check --deploy`
reports advisories for optional HSTS subdomain coverage and browser preloading.
