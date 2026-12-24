# Domains: equipara.app and equipara.dev

What exists (checked 2026-12-24 with RDAP and public DNS):

| Domain | Registered | Registrar | Name servers | Records today |
|---|---|---|---|---|
| `equipara.app` | 2026-12-12, renews 2027-12-12 | Cloudflare Registrar | `jamie.ns.cloudflare.com`, `odin.ns.cloudflare.com` | none (no A, AAAA, CNAME, MX or TXT) |
| `equipara.dev` | 2026-12-12, renews 2027-12-12 | Cloudflare Registrar | same | none |

Roles (Pablo, 2026-11-01): **equipara.app** is the product's only address. **equipara.dev** only redirects to it and never sends or receives mail. **equipara.com** is not ours (a domain seller's listing, setup finding HOR-09): never print, link or email it. **horario.app** is another company's scheduling product (HOR-03). `node scripts/deploy/deployment.js check-env` refuses all three foreign names (CHG-152).

Both TLDs are on the browsers' HSTS preload list, so they work over HTTPS only. Nothing has to be configured for that, but a plain-HTTP test URL never loads.

Every step here is in the Cloudflare dashboard (dash.cloudflare.com, the account that holds the two zones) or the Clerk dashboard. No token is created and nothing is pasted into a chat. A check at the end of each step is read-only.

## 0. Move both domains into the "horario" account first

The two zones and their registrations were bought in the **gylio** account. Each project keeps its own Cloudflare account, so they move to **horario** (account created 2026-12-24, id `12bafcc50c6eab61141d36cb48df3ab9`). Cloudflare: a Registrar domain moves between accounts only when both accounts confirm; it must be more than 10 days old (both were registered 2026-12-12), DNSSEC must be off, the domain must already be added as a website on a plan in the target account, the gaining account approves by email within five days, **all configuration in the source account is lost**, and the registration is transfer-locked for 30 days after the move (developers.cloudflare.com/registrar/account-options/inter-account-transfer, read 2026-12-24).

1. Switch to the **horario** account → Add a domain → `equipara.app` → Free plan. Do the same for `equipara.dev`. Both stay "Pending" until the move; that is expected.
2. Switch to **gylio** → Domain Registration → Manage Domains → `equipara.app` → Manage → Configuration → move to another account, with the horario account id above. Same for `equipara.dev`.
3. Approve each move from the email Cloudflare sends to the horario account's owner.
4. Check: in horario both zones are Active; in gylio they show Moved Away.

Do not turn on DNSSEC or add records before the move: DNSSEC blocks it, and records in gylio are lost.

## 1. After the move, whatever the host

### 1.1 DNSSEC on both zones

Zone → DNS → Settings → DNSSEC → Enable. With Cloudflare as the registrar the DS record is added for you. Do it on `equipara.app` and on `equipara.dev`.

Check, after up to an hour: `dig +short DS equipara.app` prints one line.

### 1.2 equipara.dev never sends mail

Zone `equipara.dev` → DNS → Records → Add record, three times, each **DNS only**:

| Type | Name | Content | Why |
|---|---|---|---|
| MX | `@` | `.` with priority `0` | "Null MX" (RFC 7505): the domain accepts no mail |
| TXT | `@` | `v=spf1 -all` | no server may send as `@equipara.dev` |
| TXT | `_dmarc` | `v=DMARC1; p=reject;` | receivers reject anything that claims to be from it |

If the dashboard refuses `.` as MX content, skip that row and say so; the SPF and DMARC rows are the ones that stop spoofing.

### 1.3 equipara.dev redirects to equipara.app

1. Zone `equipara.dev` → DNS → Records → Add record: type **AAAA**, name `@`, content `100::`, **Proxied** (orange cloud). Add a second one with name `www`. `100::` is a discard address: the record only exists so Cloudflare answers the request and can redirect it.
2. Zone `equipara.dev` → Rules → Redirect Rules → Create rule (custom filter expression):
   - When: all incoming requests.
   - Then: Dynamic, expression `concat("https://equipara.app", http.request.uri.path)`, status **301**, preserve query string on.

Check: `curl -sI "https://equipara.dev/scheduler?x=1"` shows `301` and `location: https://equipara.app/scheduler?x=1`.

## 2. When the host is chosen

`equipara.app` is the canonical address and `www.equipara.app` redirects to it (one address keeps Clerk's authorized parties, the CSP and Paddle's approved domain to a single origin).

**Cloudflare Workers.** The deploy script adds the Worker's custom domains for `equipara.app` and `www.equipara.app`, and Cloudflare creates their records. Do not add A or CNAME records for them by hand. Then a Redirect Rule on `equipara.app`: when hostname equals `www.equipara.app`, redirect to `concat("https://equipara.app", http.request.uri.path)`, 301, query string kept.

**Vercel.** In the Vercel project → Settings → Domains add `equipara.app`, then `www.equipara.app` set to redirect to it. Vercel shows the exact records to create; add them in zone `equipara.app` as **DNS only** (grey cloud), because a proxied record hides the domain from Vercel's certificate check.

Either way, the Production variables then use the domain: `EXPO_PUBLIC_APP_ORIGIN=https://equipara.app`, `CLERK_AUTHORIZED_PARTIES=https://equipara.app`, `HORARIO_PRODUCTION_URL=https://equipara.app` (DEPLOY_PRODUCTION.md).

## 3. Clerk production instance

Clerk Dashboard → create the production instance with domain `equipara.app` → Domains. Add every record that page lists to zone `equipara.app`, each **DNS only**. Clerk: "Set the DNS record for this subdomain to a 'DNS only' mode on your host to prevent proxying", or its check fails (clerk.com/docs, deploy to production, read 2026-12-24). The Frontend API host is then `clerk.equipara.app`: add `https://clerk.equipara.app` to `script-src` and `connect-src` in the CSP; `deployment.js check-env` says when it is missing.

Clerk's mail records (`clkmail`, `clk._domainkey`, `clk2._domainkey` or whatever the page lists) must exist before the first sign-up, or verification emails fail.

## 4. Mail on equipara.app (open decision HOR-08)

Paddle's seller review and customers write to a support address on the product's own domain, and replies must come from it. One mail host per domain (one MX set) and one DMARC record. Which host is still Pablo's decision (setup finding HOR-08). Until then, add only:

| Type | Name | Content |
|---|---|---|
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:<an address you read>` |

and tighten it to `p=quarantine`, then `p=reject`, once the mail host's SPF and DKIM pass.

## Checks after everything

- `dig +short NS equipara.app` → the two Cloudflare name servers.
- `curl -sI https://equipara.app/api/health` → `200`, and the body says production.
- `curl -sI https://www.equipara.app` and `curl -sI https://equipara.dev` → `301` to `https://equipara.app/`.
- `dig +short TXT _dmarc.equipara.dev` → `"v=DMARC1; p=reject;"`.
