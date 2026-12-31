# Shared access setup, step by step (first time with Cloudflare)

This puts SL2A's API keys on a tiny server so visitors can use the site without their own keys. The keys never appear in the website.

**What Cloudflare is for here:** Cloudflare runs small programs called **Workers** on its servers. SL2A's Worker (the code in `proxy/`) holds the keys and gives each recording a limited pass. You don't need a domain or a credit card: the free plan is enough. You will hardly use the Cloudflare website: a GitHub Action uploads the Worker for you. You only need four things from Cloudflare: an **account**, a **workers.dev address**, an **API token** and your **Account ID**, plus (recommended) a **Turnstile** bot check.

Cloudflare sometimes renames menus. If a name below doesn't match exactly, look for the closest one, or use the search box at the top of the Cloudflare dashboard.

Never paste a key into code, an issue or a chat. Keys go only into the GitHub and Cloudflare secret boxes described below.

---

## Part A: Cloudflare (about 10 minutes)

### A1. Create the account
1. Go to **dash.cloudflare.com/sign-up**, enter an email and password, and confirm the email Cloudflare sends.
2. If Cloudflare asks you to "add a site" or "connect a domain", **skip it**: you don't need one.

### A2. Get your workers.dev address
1. In the left sidebar, open **Workers & Pages** (it may sit under **Compute (Workers)**).
2. If Cloudflare asks you to choose a **subdomain**, pick something short, e.g. `signkabob`. Your Worker will live at `https://sl2a-proxy.signkabob.workers.dev`.
3. If it offers to "create" a Worker or shows templates, you can leave the page: the GitHub Action creates the Worker later.

### A3. Copy your Account ID
Your Account ID is a 32-character code of letters and numbers.
- It is on the **Workers & Pages** overview page, on the right, under **Account details**, with a copy button.
- It is also in the address bar: `dash.cloudflare.com/`**`<this part>`**`/...`.

Keep it handy (it is not a secret, but don't post it around).

### A4. Create an API token (lets GitHub upload the Worker)
1. Click the **person icon** at the top right → **My Profile** → **API Tokens** (newer dashboards: **Manage account → Account API Tokens** also works).
2. Click **Create Token**.
3. Next to the template **Edit Cloudflare Workers**, click **Use template**.
4. Under **Account Resources**, choose *Include* → **your account**. Under **Zone Resources**, choose *Include* → **All zones** (you have none; that's fine).
5. Click **Continue to summary** → **Create Token**.
6. **Copy the token now.** Cloudflare shows it only once. (If you lose it, delete it and make a new one.)

### A5. Turnstile bot check (recommended, 2 minutes)
1. In the left sidebar, open **Turnstile** (or search "Turnstile").
2. Click **Add widget**.
3. Name: `SL2A`. Hostname: click **Add hostnames** and enter `signkabob.github.io`.
4. Widget mode: **Invisible** (if it isn't offered, choose **Managed**).
5. Click **Create**. You now see a **Site Key** (public) and a **Secret Key** (secret). Keep the page open.

---

## Part B: the provider keys for the demo

Make **new keys just for the public demo**, so you can cap them and revoke them without touching your own:
- **Sign-Speak:** a **secret key** (`s8k_sk_…`) or a **publishable key** (`s8k_pk_…`), with a small quota. Both work on the Worker; a publishable key has fewer powers, so it's a fine choice. Not an admin key (`s8k_admin_…`).
- **fal.ai:** a new key at fal.ai/dashboard/keys. Keep only a small credit balance on the account.
- **Gemini:** a new key at aistudio.google.com/apikey. In Google Cloud, restrict it to the *Generative Language API* and set a budget alert.

You can skip any provider: it simply won't be shared.

---

## Part C: GitHub (about 5 minutes)

Open **github.com/signkabob/SL2A** → **Settings** (top tab) → left sidebar **Secrets and variables** → **Actions**.

### C1. Secrets (tab "Secrets" → "New repository secret")
Add each one: type the **Name** exactly as written, paste the value into **Secret**, click **Add secret**.

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from A4 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from A3 |
| `SIGN_SPEAK_SECRET_KEY` | Sign-Speak secret (`s8k_sk_…`) or publishable (`s8k_pk_…`) key |
| `FAL_KEY` | fal key |
| `GEMINI_API_KEY` | Gemini key |
| `TURNSTILE_SECRET` | Turnstile **Secret Key** from A5 (optional) |
| `IP_SALT` | any long random text, e.g. mash the keyboard (optional) |

GitHub never shows a secret again after you save it; that's normal.

### C2. Deploy the Worker
1. Open the **Actions** tab.
2. In the left list, click **Deploy shared-access proxy**. (It appears once the shared-access code is on `main`.)
3. Click **Run workflow** (right side) → branch `main` → **Run workflow**.
4. After a minute the run turns green. Click it → **deploy** → expand **Deploy the Worker**. Near the end is the address, like `https://sl2a-proxy.signkabob.workers.dev`. Copy it.
5. Expand **Set Worker secrets**: it should say `set …` for each key you added.

**Check it:** open `https://sl2a-proxy.<your-subdomain>.workers.dev/health` in a browser tab. You should see something like
`{"signspeak":true,"fal":true,"gemini":true,"turnstile":true,"perHour":60}`.
`true` means that key is set on the Worker. (The page shows no keys, only true/false.)

### C3. Point the website at the Worker (tab "Variables" → "New repository variable")

| Name | Value |
|---|---|
| `SL2A_PROXY_URL` | the address from C2, e.g. `https://sl2a-proxy.signkabob.workers.dev` |
| `TURNSTILE_SITE_KEY` | Turnstile **Site Key** from A5 (only if you set `TURNSTILE_SECRET`) |

Then **Actions** → **Deploy to GitHub Pages** → **Run workflow** → `main`.

### C4. Try it
Open signkabob.github.io/SL2A in a private window (so no keys of your own are stored), start the camera, open **Settings → Advanced**: it should say **Free shared access is on for …**. Press **● Start video** and sign.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| Proxy workflow says "CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set: skipping" | A secret name is misspelled or missing (C1). Names must match exactly. |
| "Authentication error" or code `10000` in **Deploy the Worker** | The token is wrong or doesn't include your account: make a new one (A4) and update the secret. |
| "You need to register a workers.dev subdomain" | Do A2, then re-run the workflow. |
| `/health` shows `false` for a provider | That secret is missing or misspelled; add it and re-run **Deploy shared-access proxy**. |
| The site never says "Free shared access" | `SL2A_PROXY_URL` is missing or mistyped, or **Deploy to GitHub Pages** wasn't re-run after setting it. |
| "Shared access: bot check failed" | The Turnstile hostname isn't exactly `signkabob.github.io`, or the Site Key and Secret Key are from different widgets. |
| "could not load the bot check" | An ad-blocker is blocking challenges.cloudflare.com. Allow it, or remove `TURNSTILE_SECRET` and `TURNSTILE_SITE_KEY` to run without the bot check. |
| "limit of 60 shared recordings per hour" / "used up for today" | The limits working. Change them in `proxy/wrangler.toml` (`RECORDINGS_PER_HOUR`, `RECORDINGS_PER_DAY`) and push. |
| Sign-Speak error in the events log (e.g. `invalid_api_key`, `insufficient_credits`) | The Worker reached Sign-Speak; fix the key or credits, update `SIGN_SPEAK_SECRET_KEY`, re-run the proxy workflow. |

**To stop sharing immediately:** Cloudflare → Workers & Pages → `sl2a-proxy` → Settings → **Delete**. Or delete the `SL2A_PROXY_URL` variable and re-run **Deploy to GitHub Pages**.

**To change a key:** update its GitHub secret, then re-run **Deploy shared-access proxy**.
