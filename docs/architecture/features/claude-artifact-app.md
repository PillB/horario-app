# Horario as a Claude artifact app (CHG-112)

Horario can be built as a Claude artifact: a page hosted on claude.ai that the
Claude desktop app can install as a Mac or Windows app, and that the Claude web
and mobile apps can open. This page records what the platform allows (with
sources), how the build works, what was verified and what was not, and the
steps to switch it on.

## 1. What the platform offers (read 2026-12-01)

| Question | Answer | Source | Status |
|---|---|---|---|
| Which platforms can install an artifact as an app? | Mac and Windows only, in the Claude desktop app (6.28899.0 or later). "Apps aren't available on Linux, web, or mobile." Beta since 2026-11-24 on Free, Pro, Max, Ultra, Team, Enterprise (Enterprise: off until an owner turns it on). | [Install an artifact as an app](https://support.claude.com/en/articles/18516354-install-an-artifact-as-an-app) | Official |
| iOS and Android? | The artifact opens as a page inside the Claude app; it cannot be installed. Real phone apps are the EAS native builds (`eas.json`). | Same article; `desktop.d.ts` (`install.state()` is `"unavailable"` in the mobile apps) | Official |
| Must the installed app be online? | Yes: "To open an app, you need to be online and signed in to Claude Desktop." | Same article | Official |
| Can the page fetch our API, Clerk or Paddle? | No. The frame's CSP lets scripts load only from the page's own files and five CDNs; fetch, XHR and WebSocket reach only the page's own files. | Artifact tool page contract (this session's tool documentation) | Official |
| How can it reach live data then? | The `mcp` capability: `claude.use("mcp").callTool(server, tool, input)` calls the viewer's claude.ai connectors with the viewer's own credentials. | `mcp.d.ts`, runtime contract 0.2.99 | Official |
| Web Workers? WebAssembly? | Workers from the page's own files or `blob:` URLs work. WebAssembly compile from fetched bytes worked in a published artifact. | Page contract; [washi #517](https://github.com/ohtaman/washi/issues/517) (a library maintainer's test, 2026-11-30) | Official (workers), user report (WASM) |
| Service workers, iframes, popups, downloads, print, `alert`/`confirm`? | Service workers: no. Other sites in frames: no. `window.open`: null for most viewers; real `<a href>` links open a new tab. `<a download>`: inert; the `downloads` capability saves files. `print()`, `alert()`, `confirm()`: do nothing. | Page contract | Official |
| Storage? | localStorage and IndexedDB work, per artifact origin, per device; may be empty or throw. | Page contract | Official |
| Routing? | Only a plain `#name` passes between the artifact link and the page; no path or query. | Page contract | Official |
| Size limits? | Page ≤ 16 MB; each text file ≤ 16 MB, binary ≤ 15 MB; ≤ 255 files and 64 MB per publish. | Artifact tool | Official |
| Published paths starting with `_`? | Refused ("reserved"). | A publish refused in this session | Observed |
| A file containing U+FFFD? | Refused. | A publish refused in this session | Observed |
| Custom connectors | Streamable HTTP; OAuth with DCR or CIMD; 401 with `WWW-Authenticate: Bearer resource_metadata=…` starts sign-in; `resource` must equal the pasted URL; PKCE S256; port 443; Free plan: one custom connector; mobile apps use connectors added on claude.ai. Tool results about 150,000 characters, 300 s timeout. | [Connector authentication](https://claude.com/docs/connectors/building/authentication), [Custom connectors](https://support.claude.com/en/articles/11175166) | Official |
| Clerk as the authorization server | OAuth access tokens can be JWTs (default for new apps), signed by the instance key; DCR and CIMD supported; an `org_id` claim when the person picks an organization on the consent screen (`user:org:read`); the resource server must check `aud`. | [Clerk JWT OAuth tokens](https://clerk.com/changelog/2026-01-08-jwt-oauth-access-tokens), [Build an MCP server](https://clerk.com/docs/nextjs/guides/ai/mcp/build-mcp-server), [How Clerk implements OAuth](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth.md) | Official |

## 2. Architecture

```
Claude desktop app (Mac/Windows, installed)   claude.ai / mobile apps (page)
        │                                              │
        └──────────── artifact frame (CSP: own files only) ────────────┘
                 Horario web bundle, EXPO_PUBLIC_RUNTIME=artifact
                 services/proxyTransport.ts ──► claude.use("mcp").callTool("Horario", "horario_request", {request})
                                                      │ (claude.ai, viewer's OAuth token)
                                                      ▼
                        app/api/mcp+api.ts (Streamable HTTP, stateless JSON)
                        server/mcpAuth.ts: Clerk OAuth JWT, aud = HORARIO_MCP_RESOURCE_URL, no sid,
                                           tenant = org_id or user, admin role checked with Clerk's API
                                                      ▼
                        runProxyAction (app/api/secure-proxy+api.ts): roles, rate limit, plan gate, dispatch
                                                      ▼
                                                  Supabase
```

- One door for both clients: `runProxyAction` is the body of the proxy's POST, so the web app and the artifact get the same rules and the same answers. The MCP tool returns `{ status, body }`; the client turns it back into a `Response`, so no service changed its error handling.
- Token separation: the proxy refuses any token with `aud` (an OAuth access token), and the MCP route refuses any token with `sid` (a session token) or without this resource in `aud`.
- The artifact bundle has no Clerk key and no checkout flag; plans are bought on the web.

## 3. What the build changes in the app (and why)

| Incompatibility found | Fix |
|---|---|
| Nine places called `fetch(EXPO_PUBLIC_SECURE_PROXY_URL)` directly | `services/proxyTransport.ts` (`proxyFetch`), used by every service |
| Clerk sign-in cannot load in the frame | No Clerk key in the artifact build; the connector signs the person in; `IdentityContext` reads the account from `whoAmI` (which now returns `accountId`) |
| `/api/geo-hint` unreachable | Returns the empty hint in an artifact (the person confirms the country by hand, as in local development) |
| Paddle checkout cannot load; `location.assign` would navigate the frame away | No buy buttons in an artifact (`PricingModal`); the billing portal opens as a link |
| `Linking.openURL` is `window.open`, null in an artifact | `utils/openExternalUrl.ts`: a new-tab anchor, https only |
| `<a download>` is inert | `utils/fileDownload.ts`: the `downloads` capability |
| Expo writes `_expo/` (reserved) and absolute `/_expo/`, `/assets/` URLs | `scripts/artifact/bundle.js` moves it to `expo/` and rewrites the URLs |
| Minified library contains U+FFFD (refused) | Escaped to `�` inside its string literal (same value) |
| The page is served at a path the router does not know | A boot script moves the path to `/` before the bundle runs |
| `web.output: "server"` (API routes) | `app.config.js` switches to `"single"` only when `HORARIO_BUILD_TARGET=artifact`; the web deploy is unchanged (`scripts/__tests__/appConfig.test.ts`) |
| Desktop app icon | The boot script draws `app-icon.png` to a 256 px canvas and calls `desktop.app.dock.setIcon` |

Not a problem: the HiGHS solver worker and WASM (run under an emulated artifact CSP by `npm run artifact:check`), `AsyncStorage` (localStorage, already wrapped in try/catch), `Alert.alert` (already a no-op path on web), no service worker in the app.

## 4. Verified, inferred, not yet checked

- Verified by tests in this repository: the transport (both runtimes, every runtime error code), the MCP route (OAuth start, token separation, protocol, member / admin / former member), the frame fixes, the bundle transforms and limits, the web config staying `server`.
- Verified by `npm run artifact:check` (Chromium, emulated CSP): boots to Home from an unknown path, shows the "add the Horario connector" sentence, the HiGHS worker solves an ILP from the published files, no request leaves the origin. Removing `'wasm-unsafe-eval'` from the emulated policy makes the solver fall back to the greedy, so the real frame must allow WASM compile (the washi report says it does).
- Published as a test artifact (private): the publish accepted the layout (31 files, 7.1 MB).
- Not yet checked in the real frame: that the page renders in the Claude desktop app, web and phone apps; that `/expo/…` absolute URLs resolve on the artifact host; WASM in the real CSP; `desktop.app.dock.setIcon`; the connector end to end (needs the Clerk settings below and a deploy). `scripts/artifact/check.js` and the probe artifact exist for that.

## 5. Switching it on

1. **Clerk dashboard** (OAuth applications): access token format JWT; turn on "Publish DCR support" (or CIMD); default scopes for dynamic clients include `profile email user:org:read`.
2. **Server environment** (Vercel): `HORARIO_MCP_RESOURCE_URL=https://<your domain>/api/mcp` (exactly what people paste into Claude), and `CLERK_SECRET_KEY` so organization admins can write through the connector (without it, organization members are read-only there). `CLERK_JWKS_URL` / `CLERK_ISSUER` as today.
3. **Claude**: Settings > Connectors > Add custom connector, name it exactly **Horario**, URL as above, sign in with Clerk and pick the business.
4. **Build and publish**: `npm run build:artifact`, then publish `dist-artifact/horario.html` with the files and capabilities in `dist-artifact/publish.json` (the Artifact tool). `npm run artifact:check` before publishing.
5. **Install**: open the artifact in the Claude desktop app, title menu > Install as app.

## 6. Limits, on purpose

- Mac and Windows only for an installed app; phones get the page in the Claude app, or the native EAS build.
- Only Claude users can use the artifact app, with the Horario connector added; staff without Claude use the web app.
- The connector is also a tool Claude can call in a chat: with it connected, Claude can read and change the schedule when asked, and the data enters that conversation. The tool is marked destructive so Claude asks before using it, but this is a real change in who can act on the data. Anthropic becomes a processor of schedule data for people who use it; the privacy policy needs a line for that before launch (docs/legal).
- A connector call that times out may or may not have saved: the message says to reload and check (client ids already make a retried create the same row).
- Large lists: a tool result over about 150,000 characters may be cut by Claude; a 500-row page of workers fits, untested at the largest pages.
- Org role lookup is cached for 60 s: a demoted admin keeps write access for up to a minute through the connector.
- Organization users must pick their business on Clerk's consent screen; without it the connector acts on their personal account (empty, not someone else's).
