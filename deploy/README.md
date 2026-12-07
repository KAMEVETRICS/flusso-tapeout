# Production Deployment

This bundle deploys Flusso to one Linux VPS: the web app, the order worker, the MCP server for agents, and a daily operations job, behind Caddy with TLS.

~~~text
Browsers and agents
        |
        | https://PUBLIC_HOSTNAME   (Caddy, automatic TLS)
        v
  /mcp ----------------> MCP server     127.0.0.1:3108   flusso-mcp.service
  everything else -----> Next.js app    127.0.0.1:3107   flusso-engine.service
                         order worker   (no port)        flusso-worker.service
                         daily ops      00:10 UTC        flusso-ops.timer
        |
        +-- Neon PostgreSQL        (accounts, orders, checks, campaigns)
        +-- OpenRouter             (campaign models and the second model)
        +-- Firecrawl              (sources and evidence)
        +-- Zetaris                (the evidence agent's data layer)
        +-- X Layer                (rule circuits, SiteKeepers, receipts on DeWEB)
        +-- OKX x402 facilitator   (USD₮0 payments)
~~~

Every service runs as the **flusso** service account, reads **/etc/flusso/flusso.env** (0640, root:flusso), and listens on localhost only. Customers sign in with their wallet; there is no password.

## Assumptions

- Ubuntu or another systemd-based Linux distribution
- curl, rsync, and Caddy (https://caddyserver.com/docs/install)
- Node.js 24 or newer (the worker, MCP server and ops job run TypeScript with `--experimental-strip-types`)
- a DNS record pointing **PUBLIC_HOSTNAME** at the VPS, with ports 80 and 443 open
- a Neon pooled connection string, and OpenRouter, Firecrawl, Zetaris and OKX API keys
- the operator wallet: a fresh key holding about 1 OKB for gas and fees and about 1 BEM for TapeOut fees, plus the USD₮0 refund float
- the X Layer setup from **scripts/chain-setup.ts**: **FLUSSO_PROCESSOR**, **FLUSSO_PROCESSOR_NUMBER** and **KEEPER_FACTORY**

The fixed production paths are:

- application: **/opt/flusso**
- service account: **flusso**
- protected environment: **/etc/flusso/flusso.env**

## 1. Pack a release

The server gets a tarball of the code, not a Git clone. On the machine with the code, from the repository root (Git Bash on Windows):

~~~bash
bash deploy/pack-release.sh
~~~

It writes **flusso-release.tar.gz** with the files Git tracks or would track, so **.gitignore** keeps out **.env.local**, **.next**, **node_modules** and logs. It also skips every env or key file except the two templates, refuses to pack if one slips through, and converts Windows line endings (bash and systemd reject them). Copy it to the server:

~~~bash
scp flusso-release.tar.gz ubuntu@PUBLIC_HOSTNAME:~/
~~~

## 2. Install on the VPS

~~~bash
sudo tar -xzf ~/flusso-release.tar.gz -C /opt
sudo bash /opt/flusso/deploy/install-vps.sh
~~~

The first run creates **/etc/flusso/flusso.env** from **deploy/env.production.example** and stops. Fill it in:

~~~bash
sudo editor /etc/flusso/flusso.env
~~~

The installer refuses to continue while a required value is empty, refuses **PAYMENTS_MODE=fake**, and refuses a file with Windows line endings (edit it on the server, or paste into it there). Quote the database URL if it contains **&**. Then run it again:

~~~bash
sudo bash /opt/flusso/deploy/install-vps.sh
~~~

It installs locked dependencies, builds the app, installs and starts the four units, writes **/etc/caddy/Caddyfile** for **PUBLIC_HOSTNAME**, and runs the smoke test.

## 3. Before taking real payments

1. **Zetaris catalog.** The evidence agent reads the views and semantic layer that `npm run zetaris:setup -- --apply` creates. A Zetaris instance that already has them needs no change: each run reads its workspace's campaign IDs from Neon and limits every query to those. On a new instance, run `sudo -u flusso npm --prefix /opt/flusso run zetaris:setup -- --apply` once. Until the catalog exists, the agent's queries fail: campaigns run without its evidence plan, and those whose rule requires the agent hold and are refunded.
2. **OKX facilitator.** The smoke test runs **scripts/check-okx-facilitator.ts**, which confirms the API key and that USD₮0 on X Layer is supported. If it cannot pass in time, set **PAYMENTS_MODE=transfer**: signed-in customers then send a plain USD₮0 transfer from the wallet they signed in with, and Flusso accepts it only for a quote made before the transfer. A transfer cannot be tied to an API key, so in this mode agents cannot pay through MCP until x402 is back.
3. **Operator wallet.** Fund it with OKB (gas, TapeOut fees, site fees) and BEM (circuit and transistor fees), and keep **USDT_FLOAT** of USD₮0 for refunds. The ops job alerts below **OKB_MIN_BALANCE** and sweeps USD₮0 above the float to **COLD_ADDRESS**.
4. **Explorer links.** Open one transaction link from a campaign page and confirm the explorer path (**lib/receipt/words.ts**, `EXPLORER_TX_URL`).

## 4. Verify

~~~bash
sudo bash /opt/flusso/deploy/smoke-test.sh
sudo systemctl status flusso-engine flusso-worker flusso-mcp flusso-ops.timer
sudo journalctl -u flusso-worker -n 100 --no-pager
~~~

The smoke test reports one line per check: **/api/health** is ready, **/mcp** answers 401 without a key, every unit is active, **Zetaris** can read the evidence agent's tables, and (in x402 mode) the OKX facilitator check passes.

## 5. Deploy later updates

Pack and copy a new release as in step 1, then:

~~~bash
sudo bash /opt/flusso/deploy/update-vps.sh ~/flusso-release.tar.gz
~~~

The updater replaces the code with the release (keeping **node_modules**, **.next** and **.flusso**), then runs the new release's own updater, which rebuilds, reinstalls the units, restarts the services (the worker first finishes the order in hand), and reruns the smoke test.

## Operations

- **Alerts** go to **ALERT_WEBHOOK_URL** (a Slack-style webhook taking `{"text": …}`) and to the journal. They fire for: a low operator balance, a failed sweep, a refund stuck mid-send, payments settling for over an hour, an order failing for 24 hours (it is refunded), a broken loop invariant, and an order **stopped** because the publisher's own wallet acted on its keeper mid-campaign (no automatic refund; refund by hand if it was a mistake).
- **An approved order whose receipt will not publish** (status **publishing**, failing for 24 hours) is **stopped** with an alert and no automatic refund: the customer has its posts, and the publisher can write to the receipt's directory itself, so a refund would reward breaking the upload. Fix the cause and set it back to **publishing**, or refund by hand.
- **A refund stuck at "sending"** means the worker stopped during the transfer. Check the operator wallet's USD₮0 transfers to the payer before clearing **refund_tx**; never send twice.
- **The daily OKB cap** (**OKB_DAILY_CAP**) stops chain spending for the rest of the UTC day once reached; orders retry hourly.
- **One wallet, one sender at a time.** The web app, the worker and the ops job all send from the operator wallet through a database lock that hands out nonces (table **chain_sender**). Do not send from that wallet by hand while Flusso runs.
- **The free studio** (the generator without payment, uploads and the studio history) answers 404 in production. Set **FLUSSO_STUDIO=on** only on a private demo host: it spends model and crawl money with no payment.

## Retiring the OKX marketplace setup

Earlier versions ran an OKX.AI marketplace agent next to the engine. The first **update-vps.sh** run disables and removes its systemd units (**flusso-a2a**, **flusso-a2a-health**, **flusso-recovery**). Finish the cleanup once by hand:

1. Stop the OKX communication daemon: `sudo -iu flusso okx-a2a daemon stop`
2. Disable or uninstall the **flusso-a2a-guard** plugin in OpenClaw.
3. Delete **/home/flusso/.config/systemd/user/openclaw-gateway.service.d/flusso.conf**.
4. Delete the old skill copies: **/home/flusso/.agents/skills/flusso-content-engineering** and **/home/flusso/.openclaw/workspace/skills/flusso-content-engineering**.
5. Remove the **A2A_***, **CONTENT_ENGINE_URL**, **LLM_PROVIDER**, and **OPENAI_*** entries from **/etc/flusso/flusso.env**.
