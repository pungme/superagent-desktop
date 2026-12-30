# Website download click attribution

GitHub Pages serves `main:/docs` at https://superagent.computer. There was no
analytics script in the website. `.github/workflows/downloads-badge.yml` and the
owner's GitHub asset snapshot count downloads from all sources; they cannot
attribute historical downloads to this website. Do not mix those totals with
these new counters.

This change preserves the five direct GitHub installer anchors. A best-effort
beacon records platform (`mac`, `windows`) and placement (`nav`, `hero`, `footer`).
The Windows nav button is attributed from its final installer URL. Mouse,
keyboard and middle clicks work; right-click “Save link” does not emit an event.
No redirect, wait, cookie, visitor identifier, IP or referrer is stored by this
code. The infrastructure still processes request metadata in the ordinary way.
The counter accepts only the production website origins and six known values,
with a 128-byte body limit. Origin checking is not bot authentication: scripted
clients can forge it. Repeat clicks count; blockers and delivery failures can
undercount. These are **clicks**, not completed downloads, unique people or
installs. Updaters and direct GitHub asset requests do not emit website events.

## Owner's counts

After approved deployment, open:

- https://superagent-downloads.superagent-relay.workers.dev/ — private table, total and start date; refresh for current counts.
- https://superagent-downloads.superagent-relay.workers.dev/counts.json — JSON export with all six totals.

Counters start from zero at deployment, not from historical GitHub totals.
Only six lifetime totals and a start timestamp are retained, in one transactional
SQLite-backed Durable Object. There is no daily breakdown or visitor history.
There is no reset endpoint.

## Sign-in

Everything except `POST /click` needs the owner's password, in the browser's own
prompt (user name `pungme`). It exists only as the Worker secret `COUNTS_PASSWORD`;
without that secret the totals are closed (503), never open. Tries are limited to
20 a minute per network. Preview URLs are off. To change the password, pipe the
new one into `npx wrangler@4 secret put COUNTS_PASSWORD --name superagent-downloads`
(never as an argument); it applies at once.

## Exact deployment requirements — approval required

Live since 2026-12-27. These steps are for a fresh setup; a change to the
counter needs only the sign-in secret in place and step 2.

1. Review/approve this change, the new `superagent-downloads` Worker and its one
   `DownloadCounts` Durable Object in the existing Cloudflare account whose
   Workers subdomain is `superagent-relay.workers.dev`. Confirm the account and
   that its current plan supports SQLite Durable Objects, available quotas and
   acceptable usage costs. No paid plan upgrade is authorized by this patch.
   Storage is bounded, but requests/writes grow with traffic; this is not a
   promise of zero cost. The existing phone relay is not modified or redeployed.
2. With the owner's authenticated Cloudflare access, run `npx wrangler@4 whoami`
   and verify that account. From this repository run
   `npx wrangler@4 deploy --config website-tracking/wrangler.toml` only after go.
   This creates the binding/migration from that config. If the confirmed account
   has a different Workers subdomain, update the endpoint in
   `docs/download-tracking.js` and these URLs before publishing the website.
3. Check that GET `/` and `/counts.json` on the deployed Worker answer 401
   without the password. For a live smoke check,
   one real approved website click should add exactly one to its matching bucket;
   label that test click in the handoff, since there is deliberately no reset.
4. Review the exact main diff/any concurrent website changes before merging.
   Merge only the approved tracking patch to desktop `main`; GitHub Pages
   publishes `/docs` automatically. This does **not** require a desktop app beta
   or TestFlight build. The separate Worker should be available first.
5. Open the production site on Mac and Windows, confirm attribution and direct
   installer navigation, and verify that both GitHub URLs still return 200.
   Production attribution cannot be claimed until this post-deploy check passes.

Rollback: remove the tracking script tag from the website and publish that
approved change. Direct installer anchors already work independently. Keep the
counter resource/data unless the owner explicitly approves its deletion.

## Targeted verification

Use Node 22 and the existing desktop app dependencies, from the project root:

```sh
mkdir -p .superagent/download-tracking/build
node superagent-desktop/app/node_modules/typescript/bin/tsc \
  superagent-desktop/website-tracking/worker.ts --strict --target ES2022 \
  --module ES2022 --lib ES2022,DOM --skipLibCheck \
  --outDir .superagent/download-tracking/build
node superagent-desktop/website-tracking/check-auth.mjs
node superagent-desktop/website-tracking/check.mjs
```

The browser harness runs the real landing page and tracking script, with a local
counter and intercepted external requests. It checks all five buttons on Mac
and Windows (10 clicks, exactly 10 attributed events), invalid/oversized events,
blocked and throwing analytics, JS disabled, and light/dark screenshots of the
page and large aggregate totals. Counts in screenshots are **test data**.

For the real Cloudflare runtime locally (from the desktop repository):

```sh
npx wrangler@4 dev --local --config website-tracking/wrangler.toml \
  --var COUNTS_PASSWORD:made-up --port 8789 --persist-to ../.superagent/download-tracking/worker-state
```

The app's COVE_PERF_DATA/transcript stores are not inputs to this static website
or counter. No live stores were opened or copied. The 17-agent/running-agent,
long-transcript and image/error app stress scenario was not performed; this
patch does not alter the app. Browser screenshots cover the actual website and
counter, not a real-store app session.

With that local runtime running, run `node website-tracking/check-runtime.mjs`.
Verified with Wrangler 4.177.0: 100 concurrent requests produced exactly 100
increments; restarting the runtime preserved those totals. Both public installer
URLs followed redirects to HTTP 200 on 2026-12-27. Strict worker TypeScript and
the browser harness passed.
