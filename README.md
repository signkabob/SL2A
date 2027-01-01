# SL2A: Sign Language to Art

SL2A turns live **American Sign Language** from your webcam into **art**, in the browser: paintings, 3D scenes, comics, pixel art and more. What you sign becomes the subject; your facial expression and the energy of your signing shape its mood and form.

It needs **no training**:

1. **Sign-Speak** (pretrained sign recognition) reads what you sign.
2. An **art AI** (**fal.ai** realtime or **Google Gemini**) turns that phrase, plus your facial mood and movement, into art. Sign "fire on the mountain" and that is what gets painted.

Recognised words are used as the art prompt. With **Captions** (on by default) they also appear on screen, one sentence at a time, each one when the art changes to its scene.

Live site (once deployed): `https://<your-user>.github.io/SL2A/`

---

## Architecture: a dual-stream pipeline

```
 webcam ──┬──► SignSpeakClient ──► PhraseBuffer ─────────────┐
          │    (cloud: /v1 WebRTC)  (one entry per sentence) │
          │                                                  ▼
          └──► LandmarkTracker ──► mood, movement, ──► promptBuilder ──► art engine ──► AiLayer ──► screen
               (local: MediaPipe)  sign placement      (+ style, context)  (fal / Gemini)   │        PNG
                                                             ▲                              │        ArtRecorder (video)
                                                             └──── snapshot of the picture ─┘
                                                                   (never the camera)
```

Each layer is a separate, readable TypeScript module:

| Layer | File | Responsibility |
|---|---|---|
| Config | `src/config.ts` | Every tunable number in one place |
| Tracking | `src/tracking/landmarkTracker.ts` | Loads and runs MediaPipe (inference only) |
| | `src/tracking/oneEuroFilter.ts` | Adaptive jitter filter (math below) |
| | `src/tracking/signingSpace.ts` | Torso-relative coordinates and zones (math below) |
| | `src/tracking/features.ts` | Velocity, acceleration, tension, symmetry, facial markers |
| Semantic | `src/semantic/signSpeakClient.ts` | Sign-Speak `/v1` real-time client (client secret → WebRTC → transcript events) |
| | `src/semantic/phraseBuffer.ts` | The recording's transcript, one entry per sentence (corrections replace, never append) |
| | `src/semantic/semanticModulator.ts` | Recognised meaning → mood numbers |
| | `src/semantic/apiKey.ts` | Per-provider bring-your-own-key storage |
| Art AI | `src/artai/promptBuilder.ts` | Phrase + style + mood → prompt (worded so that no writing is painted) |
| | `src/artai/falEngine.ts` | fal.ai realtime image-to-image of the painting; final painting from text |
| | `src/artai/geminiEngine.ts` | Gemini image per phrase; Gemini text for the scene of the final painting |
| | `src/artai/aiLayer.ts` | Canvas over the paper; crossfades generated images |
| | `src/artai/mockEngine.ts` | Local stand-in for testing (`?mockart=1`) |
| Render | `src/render/painter.ts` | The paper, and flattening paper + art for pictures, videos and snapshots |
| | `src/render/artRecorder.ts` | Films the art for *Save video* |
| | `src/render/palette.ts` | The art styles: name, prompt, paper |
| | `src/assets/styles/`, `src/ui/styleThumbs.ts` | The picture of each style |
| | `src/render/debugOverlay.ts` | Skeletons, zone boxes and raw values for tuning |
| UI | `src/App.tsx`, `src/ui/*` | Webcam, frame loop, controls, settings panel, caption |

### How MediaPipe shapes the final painting

During a recording, MediaPipe tracks your face and hands locally (no video leaves the browser for this). `src/tracking/sessionSummary.ts` averages the readings over the recording, and when it ends turns them into words that are added to the final prompt, e.g. *"emotional tone from the signer's face: joyful, warm and bright; energy and form from the signer's hands: fast, energetic, sweeping movement; relaxed, open, organic forms"*.

| Reading (session average) | Source | Words added to the final prompt |
|---|---|---|
| Smile / frown | `mouthSmile*` / `mouthFrown*` blendshapes | joyful, warm and bright / sorrowful, muted and melancholic |
| Eyebrow furrow / raise | `browDown*` / `browInnerUp`, `browOuterUp*` | intense and serious, deep shadows / full of wonder and surprise, luminous |
| Mouth openness | `jawOpen` | expressive and exclamatory |
| Head tilt | Face mesh eye line | dramatic, dynamic angles |
| (none of the above) | | calm and composed |
| Movement energy | Palm speed of both hands | fast, energetic, sweeping / steady, flowing / slow, gentle, deliberate movement |
| Handshape tension | 3D finger curl | tense, angular, sharp-edged forms / relaxed, open, organic forms |
| Two-hand symmetry | Mirrored position + velocity | balanced, symmetrical composition |
| Where the hands were | Signing-space zones | rising, uplifted, skyward / grounded, earthy, low / wide, expansive composition |
| Finger flutter | Fingertip motion relative to the wrist | flickering, shimmering detail |

Thresholds are at the top of `sessionSummary.ts`.

### Where signs were placed

ASL puts people and things in the space around the signer. `src/tracking/placement.ts` watches for **holds** (a hand moves, then briefly stops) during the recording and records where each one was, from the **signer's own viewpoint**:

| Axis | Measured from | Labels |
|---|---|---|
| Left / right | Palm position relative to the chest, in shoulder widths | far left, left, centre, right, far right |
| Height | Palm height relative to the chest | high, middle, low |
| Near / far | Apparent hand size compared with the shoulders, relative to the recording's typical size (an outstretched arm brings the hand toward the camera) | near (close to the body), middle, far (arm extended) |

One camera can't measure depth, so near/far is an estimate; left/right and height are reliable. Hands resting at the waist and holds in plain neutral space are ignored. Each placement is matched to the phrase being signed at that moment, using Sign-Speak's segment times (seconds from the start of each utterance).

In the scene, the signer's left is the painting's left, close to the body is the foreground, and an outstretched arm puts a thing further back. Signing *two towers* with one placed at the left close to you and the other at the right with your arm extended asks for a tower in the left foreground and another far in the right background.

- **With *Compose the final painting with Gemini*** (on by default; needs a Gemini key or shared access)**:** Gemini receives the transcript with times, the placements, and the facial mood and hand movement, and writes one scene description with the layout. That becomes the subject of the final prompt. It is asked to include everything that was signed and invent nothing. If it fails, or takes longer than 8 s, the signed words are used as they are.
- **Without:** the layout is added in plain words, e.g. *layout, as placed by the signer: "I see two towers.": left foreground; right background, high up*.

With `?debug` in the address, the overlay shows the placements of the last recording (`placed`) and the final prompt. Image models don't follow layouts perfectly: two or three placed things usually work, many less reliably. With `?debug` in the address, the overlay shows the session averages and the final prompt.

---

## The math

### One-Euro filter (`src/tracking/oneEuroFilter.ts`)

This is a low-pass filter whose cutoff frequency rises with speed. Holds are smoothed heavily, which removes jitter. Fast movements are smoothed lightly, which avoids lag. For each new sample `xᵢ` at time `tᵢ`:

```
Te      = tᵢ − tᵢ₋₁                                  time step (s)
α(fc)   = 1 / (1 + τ/Te),   τ = 1 / (2π·fc)           RC low-pass smoothing factor
dxᵢ     = (xᵢ − x̂ᵢ₋₁) / Te                            raw speed
dx̂ᵢ     = α(dCutoff)·dxᵢ + (1 − α(dCutoff))·dx̂ᵢ₋₁      smoothed speed
fcᵢ     = minCutoff + β·|dx̂ᵢ|                          speed-adaptive cutoff
x̂ᵢ      = α(fcᵢ)·xᵢ + (1 − α(fcᵢ))·x̂ᵢ₋₁                filtered output
```

To tune it (Casiez et al., CHI 2012): set `β = 0` and lower `minCutoff` until the hand is steady at rest. Then raise `β` until fast signs stop lagging. The parameters are in `FILTERS` in `src/config.ts`. Every one of the 21 landmarks × 3 axes of each hand gets its own filter, and so do the shoulders, velocity and facial values.

### Torso-relative signing space (`src/tracking/signingSpace.ts`)

ASL locations are defined relative to the body, not the camera. Every hand point is re-expressed in a frame attached to the shoulders:

```
0. isotropic image space      p' = (aspect · x, y)            (aspect = videoW / videoH)
1. shoulders                  S  = (Ls + Rs)/2,   W = |Ls − Rs|          pose landmarks 11, 12
2. axes                       r̂  = (Rs − Ls)/W                → signer's right
                              û  = ⊥(r̂), oriented to point up the body
3. origin (chest)             O  = S − û · (0.5 · W)
4. projection                 x  = ((P − O) · r̂) / W           + = signer's right
                              y  = ((P − O) · û) / W           + = up
                              z  = (P.z − S.z) / (W / aspect)
5. zones                      |x| > 0.95 → side,  y > 0.75 → high,  y < −1.1 → low,  else neutral
```

All coordinates are in **shoulder widths from the chest**. The forehead sits near `y ≈ +1.5` for any signer at any distance, and the frame rotates with a leaning body. The canvas mapping is linear: `x ∈ [−2.3, 2.3]` spans the width, and `y ∈ [−2.1, 2.1]` spans the height around `canvasOriginY`. All of these thresholds are in `SIGNING_SPACE`.

### Handshape tension (`src/tracking/features.ts`)

Tension is computed from MediaPipe's 3D **world** landmarks, which are in metres and centred on the hand, so it doesn't change with camera distance:

```
curl_f   = clamp((2.0 − |tip − wrist| / |mcp − wrist|) / 1.0)    per finger (straight ≈ 2.0, curled ≈ 1.0)
curl_th  = clamp((1.6 − |thumbTip − pinkyMCP| / |indexMCP − pinkyMCP|) / 0.9)
tension  = 0.8 · mean(curl_f) + 0.2 · curl_th
```

### Two-hand symmetry

The right hand is mirrored across `x = 0` and compared with the left: `posSym = exp(−|L − mirror(R)| / 0.6)`. While both hands move, this is blended with the direction agreement `(1 + cos∠(vL, mirror(vR))) / 2`, weighted by how similar their speeds are.

---

## Run locally

Requirements: **Node 20+** (22 recommended) and a webcam.

```bash
git clone https://github.com/signkabob/SL2A.git
```

```bash
cd SL2A
```

```bash
npm install
```

```bash
npm run dev
```

Open **http://localhost:5173/SL2A/** and click **Start camera**. `localhost` counts as a secure context, so the webcam works without HTTPS.

`npm install` runs a `postinstall` script that copies MediaPipe's WASM runtime from `node_modules` into `public/mediapipe-wasm/`. That folder is git-ignored. The app serves the runtime itself, at exactly the pinned version, with no CDN. The models (`.task` files) are fetched from Google's public MediaPipe model bucket.

Other scripts:

```bash
npm run build      # type-check + production build into dist/
```

```bash
npm run preview    # serve dist/ at http://localhost:4173/SL2A/
```

### Controls

One row at the bottom: **Style**, **Start**, **Save**, **Settings**. Each opens a pop-up above the bar (on a phone, never more than the lower half of the screen) that closes when you press Start, tap outside it or press `Esc`.

| Control | Action |
|---|---|
| **Style** | A grid of pictures, one per art style (see below) |
| **● Start video** | Connects to Sign-Speak, which takes a few seconds, then says **Start signing now**: the clock starts there, and anything signed before is not seen. A recording is **at most 60 seconds** (press **■ Stop** to end early). Sign-Speak recognition, the art AI and MediaPipe tracking run only during a recording. When it ends, the app waits for the last words and makes **one final painting** from the whole transcript plus your facial mood and hand movement (*Painting final…*), or none if no signs were recognised. Between recordings nothing is sent or charged |
| **Save → Save picture** | The art as it is now, as a PNG |
| **Paint again** | Appears above the bar after the final painting: makes another one from the same words, without signing again. Pick another art style first to repaint in that style. The saved video keeps the first version. With shared access, one recording covers up to 4 final paintings within about 4 minutes; after that, painting again counts as another recording. |
| **Save → Save video** | The last recording's art, changing as you signed, with captions (if on) and ending on the final painting. MP4 where the browser can record it, otherwise WebM; no sound. It starts at the first picture and leaves out the wait for the final painting. It is made and kept on your device until you save it, and the next recording replaces it |
| **Settings → Context** | What you will sign about (see *Context* below) |
| **Settings → Captions** | On by default. One sentence at a time, shown when the art changes to that sentence's scene. After a recording only the last sentence stays |
| **Settings → Ghost** | On by default. A faint view of you over the art, so you can see yourself signing. Never in saved pictures or videos |
| **Settings → Mirror** | Show yourself as in a mirror |
| **Settings → Instant drawing** | On by default (see below) |
| **Settings → Clear the canvas** (or `C`) | Wipe the picture. What you signed so far in this recording still counts |
| **Settings → Advanced** | Your own Sign-Speak, fal.ai and Gemini keys; recognition model and timing; art engine, opacity, cost cap, *Generate now* |

On phones and tablets, saving opens the share sheet, where *Save Image* / *Save Video* puts it in your photos.

**Troubleshooting:** open the page with `?debug` for an overlay with skeletons, signing-zone boxes, live values, what Sign-Speak heard and the prompts sent, plus a box to type a phrase as if it were signed. `D` toggles it.

### Art styles

Watercolor, Oil, Ink, 3D Render, Clay, Low-Poly, Paper Cut-Out, Anime, Comic Book, Pixel Art, Stained Glass and Pencil Sketch. The 3D styles are flat pictures that look 3D, not models you can rotate.

To add one: add its entry to `src/render/palette.ts` (name, prompt, paper colour), put its picture in `src/assets/styles/`, and list it in `src/ui/styleThumbs.ts`. Pictures are 4:3 WebP, about 320 px wide.

Five of the pictures are cropped from museum artworks that the Smithsonian has released into the public domain (CC0, [Smithsonian Open Access](https://www.si.edu/openaccess)):

| Style | Artwork |
|---|---|
| Watercolor | Thomas Moran, [*Cliffs of the Rio Virgin, South Utah*](https://collection.cooperhewitt.org/view/objects/asitem/id/21735), 1873. Cooper Hewitt |
| Oil | Thomas Moran, [*Sunset Cloud, Green River, Wyoming*](https://americanart.si.edu/collections/search/artwork/?id=110308), 1917. Smithsonian American Art Museum |
| Ink | Unknown artist, [*Landscape with Mt. Fuji*](https://asia.si.edu/object/F1894.32/), late 16th to early 17th century. National Museum of Asian Art |
| Stained Glass | John La Farge, [*Peonies in the Wind with Kakemono Borders*](https://americanart.si.edu/collections/search/artwork/?id=14200), about 1893. Smithsonian American Art Museum |
| Pencil Sketch | William Trost Richards, [*Countryside with Trees and Rocks*](https://collection.cooperhewitt.org/view/objects/asitem/id/108488), 1870–85. Cooper Hewitt |

The other seven were made for this app from Blender renders of a mountain landscape.

---

## Keys (all optional)

If the site has **shared access** set up (see *Shared access* below), visitors can sign and get paintings with no keys at all. Otherwise, or to use their own accounts, they open **Settings → Advanced** to add any of these; a visitor's own key always takes priority over shared access. Each key is kept in `sessionStorage` (cleared when the tab closes), or in `localStorage` if you tick *Remember on this device*, and is sent **only to that provider's API**.

### 1. Sign-Speak: sign recognition

- Create a **publishable key** (it starts with `s8k_pk_`) in the [Sign-Speak dashboard](https://sign-speak.com). Publishable keys are designed for browsers. Keys from Sign-Speak's older, unversioned API **do not work** with `/v1`; the panel tells you if your key looks like one.
- Choose a model: `iris.5.view` by default, `glance` to lock words sooner with a little less accuracy, or `gaze`, the largest. *Hands-free* (off by default) uses Sign-Speak's Sign Activity Detection (a preview feature) to start and stop recognition automatically. It filters on gaze, so if it doesn't see you signing toward the camera nothing is recognised; leave it off unless you need it. With it off, recognition runs for the whole session, and when the session ends the app sends `slr.stop`, waits for the final transcript (usually about 2 s, at most 6), and starts the final painting as soon as it arrives.
- **How it works** (`src/semantic/signSpeakClient.ts`, per [docs.sign-speak.com/guides/realtime](https://docs.sign-speak.com/guides/realtime)):
  1. `POST /v1/realtime/client_secrets` with your publishable key mints a one-session client secret.
  2. A WebRTC call is opened with `POST /v1/realtime/calls`, sending a small copy of the camera video (about as many pixels as 640×480, in the camera's own shape so that nothing is cut off; no audio).
  3. Transcript events arrive on the `sign-speak-events` data channel; final segments become the locked phrase.
- A message at the top of the screen says when it is connecting or waiting in line, or gives the exact error (e.g. `HTTP 401 invalid_api_key`, `insufficient_credits`).
- **Sign-Speak events** (in Settings → Advanced, and in the `?debug` overlay) lists what the server sends back. Every update of the words repeats everything signed so far, so the list shows the newest part of it, and only the latest update in a row: `activity: signing/idle` from Sign Activity Detection, each transcript `delta`/`done` with its text, `usage`, and any error, including non-fatal ones. If you sign and see no `activity: signing`, Sign Activity Detection isn't seeing you sign toward the camera: untick *Hands-free*.

### 2. Art AI: fal.ai or Gemini

| Engine | What it does | Key |
|---|---|---|
| **fal.ai realtime** | Repaints the picture over a WebSocket with [FLUX.2 [klein] realtime](https://fal.ai/models/fal-ai/flux-2/klein/realtime) (`fal-ai/flux-2/klein/realtime`, configurable in `ART` in `src/config.ts`). It changes the scene **each time a sentence settles**, with two pictures per sentence. The final painting is made from the words alone with [FLUX.2 [dev]](https://fal.ai/models/fal-ai/flux-2) (`fal-ai/flux-2`, text to image, about one megapixel in the shape of the canvas), so mistakes in the live pictures don't carry over. If realtime is unavailable, each phrase gets one picture the same way. | [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys) |
| **Gemini** | One new painting per locked phrase (a few seconds each) with `gemini-3.1-flash-image`, falling back to `gemini-2.5-flash-image`. | [Google AI Studio](https://aistudio.google.com/apikey) |

**How the picture follows your signing (fal realtime):** the scene changes as soon as Sign-Speak marks a sentence as *settling*, a moment before it fully locks, and again only if its final words differ. The **newest sentence leads the prompt**, with the ones just before it (about 30 words, `ART.earlierWords`) kept around it, plus what MediaPipe has seen so far (facial mood, hand movement, where things were placed). The previous image is fed back in, so the scene evolves rather than restarting, unless it shows a guess that Sign-Speak has corrected since, or the previous recording. Words still being signed are drawn once two updates in a row agree on them, and a sentence recognised twice in a row counts once. Two frames are sent per sentence, not a continuous stream: the first as the sentence settles, the second a follow-up frame that sharpens the first. These live pictures always use the signed words as they are; Gemini's text model composes the final painting only. When the recording stops, one final painting is made from the whole transcript (see *How MediaPipe shapes the final painting*). Gemini as the image engine makes one image per sentence. With `?debug` in the address, the overlay shows what Sign-Speak heard and the last prompt sent. To keep writing out of the pictures, prompts never mention text or put words in quotation marks (FLUX.2 has no negative prompts, and draws quoted words), leave out names, and ask for clean, unmarked surfaces. Captions are laid over the picture by the app and can be turned off.

**Instant drawing** (on by default, *Settings*): the picture also redraws from the words **while you are still signing them** (Sign-Speak's live, not-yet-settled words), one quick frame at a time, at most every 1.2 s. After the first 8 pictures the extra ones are spread out, so the per-minute cap lasts until the recording ends. Each finished sentence still gets its first picture, and one request is always kept for the final painting. The connection to fal opens when you press Start, with one small warm-up request, so the first words don't wait for it. When the sentence settles, the scene is corrected and sharpened. The caption shows the in-progress words with "…".

**Context** (optional, top of *Settings*): like briefing an interpreter, type the topic, setting or names you'll sign about, e.g. *a story about my grandmother's farm in Iowa; names: Rosa, Max*. It is added to every prompt as the setting, and Gemini uses it for the final painting to interpret what was recognised: where a recognised word makes little sense in that context, it reads it as the likely intended sign. Sign-Speak's live recognition has no context input (its `hint` field exists only for uploaded videos and speech), so context improves interpretation and the scene, not the raw recognition. It is sent to the art AI with the prompts and remembered on this device.

**Faster words:** Sign-Speak locks a word about 5 s after it is signed with `view` (3 s with `glance`, 6 s with `gaze`). Instant drawing doesn't wait for that: it uses the interim words, from the fast `iris.5.glimpse` model. **Settings → Advanced → Word timing → Fast** makes words lock sooner (Sign-Speak's `eager` setting), at some cost in accuracy.

**Costs:** Sign-Speak and both art AIs are paid. They run only during a **video session** (**● Start video**), which stops automatically after 60 seconds (`SESSION.maxSeconds` in `src/config.ts`). Within a session, the *Max requests / min* slider caps art requests (default 30). Set a spending limit on your fal key, and restrict your Gemini key to the Generative Language API and to your site's address in Google Cloud.

> fal and Google recommend a server-side proxy for production keys. A key you paste is used straight from your browser, as you chose by pasting it: use keys with low limits. The site's own keys are only ever used through the proxy (see *Shared access*).

### What is sent where

| Destination | What | When |
|---|---|---|
| Sign-Speak | Camera **video** only (about 640×480, no audio) | Sign-Speak key set, or shared access |
| SL2A proxy (shared access) | A request for a one-recording pass; the text prompts and painting snapshots for fal/Gemini final images and the scene composer (never video) | Shared access in use |
| fal.ai / Google | A small JPEG of the **painting** (never the camera) and the text prompt | Art engine selected, with a key or shared access |
| Nowhere | Everything else: tracking, features and painting stay on your device | Always |

### Local development env vars

```bash
cp .env.example .env.local
```

Then set `VITE_SIGN_SPEAK_API_KEY`, `VITE_FAL_KEY` or `VITE_GEMINI_API_KEY` in `.env.local`.

> ⚠️ Vite inlines every `VITE_*` variable into the public JavaScript bundle. Use these only locally, and **never add keys as GitHub Actions secrets** for the Pages build: they would be published to every visitor. `.env`, `.env.local` and `dist/` are git-ignored. The Pages build also refuses to publish if a Sign-Speak secret/admin key or a Google API key pattern shows up in the bundle.

---

## Shared access (no keys for visitors)

A static site can't hide a key: anything in the page's JavaScript is readable by anyone. So shared access uses a tiny server, the **SL2A proxy** in `proxy/` (a Cloudflare Worker, free tier). The keys live there as encrypted secrets; the page only ever gets a **one-recording pass**.

```
browser ── POST /session (bot check) ──► SL2A proxy ── ticket (5 min, small budget)
browser ── ticket ──► proxy ── secret key ──► Sign-Speak   one-session client secret
                                                            └─► browser streams video straight to Sign-Speak (WebRTC)
browser ── ticket ──► proxy ── fal key ─────► fal          120-second realtime token for the one image model
                                                            └─► browser streams frames straight to fal (WebSocket)
browser ── ticket ──► proxy ── fal key ─────► fal          final painting (queue request)
browser ── ticket ──► proxy ── Gemini key ──► Gemini       scene composer / Gemini images
```

**Limits** (all in `proxy/src/index.js` and `proxy/wrangler.toml`):

- **Origin:** only `https://signkabob.github.io` (`ALLOWED_ORIGINS`). This stops other websites using it from a browser; scripts can fake an origin, which is what the next three are for.
- **Bot check:** Cloudflare Turnstile, invisible unless Cloudflare is unsure (optional but recommended).
- **Per recording:** a ticket allows 2 Sign-Speak sessions, 3 fal realtime tokens, 6 fal images and 16 Gemini calls, and expires after 5 minutes.
- **Per visitor:** 60 recordings an hour, counted by a hash of the IP address (`RECORDINGS_PER_HOUR`). **Overall:** 150 recordings a day (`RECORDINGS_PER_DAY`).
- **At the same time:** Sign-Speak allows 2 live recordings per account by default; more people wait in line. To raise it, add your Sign-Speak admin key as the repository secret `SIGN_SPEAK_ADMIN_KEY` and run *Actions → Set Sign-Speak live limit* (10 by default, or as many as Sign-Speak allows on the account). Then delete the secret: the limit stays.
- **Only what the app uses:** Sign-Speak requests are rebuilt to recognition only (no avatar, 120-second secrets, known models); fal and Gemini requests are limited to the app's models.
- **Spending caps at the providers** are the real worst-case guarantee: set them too (below).

The proxy stores only hashed IP addresses with recent ticket times, a daily count and live tickets. Video never passes through it.

### Setting it up (about 15 minutes, once)

First time with Cloudflare? Follow the click-by-click guide in [docs/shared-access-setup.md](docs/shared-access-setup.md). The short version:

Never paste keys into code, issues or chats. They go only into GitHub's and Cloudflare's secret stores.

1. **Make separate keys for the demo**, so they can be capped and revoked on their own:
   - **Sign-Speak:** a **secret key** (`s8k_sk_…`) or a **publishable key** (`s8k_pk_…`), with a quota. It stays on the proxy and mints one-session client secrets, as the Sign-Speak docs recommend. Not an admin key.
   - **fal.ai:** a new key at [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys). Keep only a small credit balance and use any spending limit fal offers.
   - **Gemini:** a key in its own Google Cloud project. Restrict it to the *Generative Language API*, set a budget alert, and lower the per-day request quota.
2. **Cloudflare:** create a free account. Open **Workers & Pages** once and choose your `workers.dev` subdomain. Under *My Profile → API Tokens*, create a token from the **Edit Cloudflare Workers** template, and note your **Account ID** (on the Workers & Pages overview).
3. **Turnstile (recommended):** Cloudflare dashboard → **Turnstile** → *Add widget*, hostname `signkabob.github.io`, mode *Invisible*. You get a **site key** (public) and a **secret key**.
4. **GitHub:** repo **Settings → Secrets and variables → Actions**.
   - *Secrets* tab: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SIGN_SPEAK_SECRET_KEY`, `FAL_KEY`, `GEMINI_API_KEY`, and optionally `TURNSTILE_SECRET` and `IP_SALT` (any long random string). Leave out a provider's key to not share it.
5. **Deploy the proxy:** **Actions → Deploy shared-access proxy → Run workflow**. The *Deploy the Worker* step prints its URL, `https://sl2a-proxy.<your-subdomain>.workers.dev`.
6. **Point the site at it:** *Variables* tab: `SL2A_PROXY_URL` = that URL, and `TURNSTILE_SITE_KEY` = the Turnstile site key. Then **Actions → Deploy to GitHub Pages → Run workflow**.
7. **Check:** open the site → **Settings → Advanced** shows *Free shared access is on for …*. Press **● Start video** with no keys of your own.

To change limits, edit `proxy/wrangler.toml` and push (the proxy redeploys on changes under `proxy/`). To stop sharing at once, delete the Worker in Cloudflare or remove `SL2A_PROXY_URL` and redeploy the site; to rotate a key, update its GitHub secret and re-run the proxy workflow.

**Local testing:** `cd proxy && npx wrangler dev`, with the keys as `--var` flags or in `proxy/.dev.vars` (git-ignored), `ALLOWED_ORIGINS` including your dev origin, and `VITE_SHARED_PROXY_URL=http://127.0.0.1:8787` for the app.

---

## Deploy to GitHub Pages

1. **Set the repo name in `vite.config.ts`.** `REPO_NAME` must exactly match your repository name (it's case-sensitive). It's already `'SL2A'`. For a `<user>.github.io` repository, set `base` to `'/'`.
2. **Enable Pages:** go to the repo's **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. **Push to `main`.** `.github/workflows/deploy.yml` runs `npm ci && npm run build` and publishes `dist/`. Your site goes live at `https://<user>.github.io/SL2A/`. Pages serves HTTPS, which the webcam requires.

To push your local work to GitHub:

```bash
git add -A
```

```bash
git commit -m "Describe your change"
```

```bash
git push origin main
```

You can also re-run the deploy by hand from **Actions → Deploy to GitHub Pages → Run workflow**.

---

## Tech

- React 19 + TypeScript + Vite 7
- [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) **1.4.0**, pinned exactly: HandLandmarker (2 hands × 21 points), PoseLandmarker (lite), and FaceLandmarker with blendshapes. It tries the GPU delegate first and falls back to CPU.
- Plain HTML5 Canvas 2D, with no rendering library; `MediaRecorder` for videos.
- [`@fal-ai/client`](https://www.npmjs.com/package/@fal-ai/client) 1.11.0 and [`@google/genai`](https://www.npmjs.com/package/@google/genai) 3.11.1, loaded on demand only when that engine is selected.

## Privacy

Video frames are processed on your device. Nothing leaves the browser unless you add keys yourself. Then only camera video goes to Sign-Speak, and only painting snapshots and text prompts go to the art AI you chose.
