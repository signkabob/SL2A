# SL2A: Sign Language to Art

SL2A turns live **American Sign Language** from your webcam into an expressive **painting**, in the browser. Where you sign, how fast you move, how tense your hands are, and what your face is doing all shape the brushstrokes.

With two optional keys it goes further, and needs **no training**:

1. **Sign-Speak** (pretrained sign recognition) reads what you sign.
2. An **art AI** (**fal.ai** realtime or **Google Gemini**) turns that phrase, plus your strokes, the active element and your facial mood, into a painting behind your live brushwork.

Recognised words are used as the art prompt. They appear on screen only if you turn on the **CC** caption toggle (off by default).

Live site (once deployed): `https://<your-user>.github.io/SL2A/`

---

## Architecture: a dual-stream pipeline

```
                ┌──────────────────── LOCAL (every frame, ~30–60 FPS) ─────────────────────┐
 webcam ──┬───► LandmarkTracker ──► FeatureExtractor ──┬───────────────────► Painter ──► paint + fx layers
          │     (MediaPipe hands,    (One-Euro, torso-   └─► element signs ──► ElementFx      │
          │      pose, face)          relative space…)        (offline fallback)  ▲          │ snapshot
          │                                                                      │          ▼ (never the camera)
          └───► SignSpeakClient ──► PhraseBuffer ──┬──► element words ───────────┘   promptBuilder
                (/v1 WebRTC, IRIS)  (rolling phrase,├──► SemanticModulator (mood)            │
                                     locked words)  ├──► CC caption (optional)               ▼
                                                    └──► phrase ───────────────► art engine: fal.ai realtime
                └───────────── CLOUD (async, optional, your own keys) ──────────┘  or Gemini ─► AiLayer (crossfade)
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
| | `src/semantic/phraseBuffer.ts` | Transcript segments → rolling phrase + "locked" events |
| | `src/semantic/semanticModulator.ts` | Recognised meaning → mood numbers |
| | `src/semantic/apiKey.ts` | Per-provider bring-your-own-key storage |
| Art AI | `src/artai/promptBuilder.ts` | Phrase + element + style + mood → prompt (always "no text") |
| | `src/artai/falEngine.ts` | fal.ai realtime image-to-image of the painting (queue fallback) |
| | `src/artai/geminiEngine.ts` | Gemini image per phrase; optional Gemini text prompt enhancer |
| | `src/artai/aiLayer.ts` | Canvas between paper and paint; crossfades generated images |
| | `src/artai/mockEngine.ts` | Local stand-in for testing (`?mockart=1`) |
| Render | `src/render/painter.ts` | Canvas layers, fade, particles, motifs |
| | `src/render/brushes.ts` | Watercolor Wash, Impasto Oil, Ink Ribbon brushes |
| | `src/render/palette.ts` | Style presets and the feature → colour model |
| | `src/render/debugOverlay.ts` | Skeletons, zone boxes and raw values for tuning |
| Elements | `src/elements/heuristics.ts` | Built-in FIRE / WATER / EARTH / WIND detectors |
| | `src/elements/templates.ts` | Teach mode: DTW matching of your own recordings |
| | `src/elements/elementRecognizer.ts` | Combines sources, debounces detections |
| | `src/elements/elementDirector.ts` | Detections → smooth per-element presence and summon triggers |
| | `src/render/elements/*.ts` | Fire, water, earth and wind effect layers |
| UI | `src/App.tsx`, `src/ui/*` | Webcam, frame loop, controls, settings and Signs panels |

### How features become paint

| Signal | Source | Painting effect |
|---|---|---|
| Hand location in signing space | Hands + pose | **Where** the stroke lands: high signs paint high, side signs paint at the side |
| Signing zone (neutral / high / low / side) | Hands + pose | Lighter, airier colour high up; deeper, earthier colour low; an accent hue at the sides |
| Speed | Palm velocity | Stroke width and energy, particle count |
| Acceleration | Change in velocity | Splatter / droplets |
| Handshape tension | 3D finger curl | Relaxed open hand gives **organic** marks (round, soft, curved). A tense fist gives **geometric** marks (hard edges, angle-snapped facets, shards) |
| Finger spread | 3D finger angles | Impasto fingertip trails splay apart or collapse together |
| Two-hand symmetry | Mirrored position + velocity | **Visual balance**: symmetric signing paints a mirrored echo across the canvas midline |
| Eyebrow raise / furrow | Face blendshapes | **Colour temperature**: raised brows warm the colour, a furrow cools it |
| Head tilt | Face mesh eye line | **Lighting contrast**: lightness pushed away from the paper, deeper vignette |
| Mouth openness | `jawOpen` blendshape | **Texture intensity**: grain, bristle noise, splatter |
| Sign-Speak meaning *(optional)* | Cloud stream | Slow palette hue drift, warm/cool valence, ambient background wash, and a bloom-ring motif when a phrase becomes final/locked |

---

## Element signs: Fire, Water, Earth, Wind

Four signs summon an **element** into the painting. Once it's there, your hands **bend** it:

| Sign | What appears | How your hands bend it |
|---|---|---|
| **FIRE** | A wall of flickering flame along the bottom; fire pours off your palms and fingertips | Faster movement makes fiercer flames; open hands throw fire from every fingertip; lowering a hand pulls the flames up toward it |
| **WATER** | The sea rises; each hand drags a flowing water tendril | Raising a hand pulls a swell up beneath it; fast moves shed droplets that splash into ripples |
| **EARTH / GROUND** | Layered ground strata rise from the bottom; the ground shakes | A sharp upward lift raises a rock pillar; a fast closed-fist punch hurls a boulder that shatters on landing |
| **WIND** | Visible air currents and tumbling leaves | Each hand is the eye of a vortex; circling sets the spin, and the gust follows your movement |

Each element also tints your regular brushstrokes, tints the background, and leaves marks on the painting: scorch trails, water washes, earth stipple, airy streaks. An element stays at full strength for 5 seconds after its sign. It keeps going for as long as you keep bending it (up to 30 seconds), then fades. Signing a new element crossfades to it. You can tune all of these timings under `ELEMENTS` in `src/config.ts`.

### How the signs are recognised (three sources)

1. **Built-in detectors** (`src/elements/heuristics.ts`) need no setup. They score the last ~1.3 s of tracked frames against common citation forms of each sign:
   - **FIRE**: both open hands low in front of the body, fingers fluttering as the hands rise.
   - **WATER**: "W" handshape (index, middle and ring fingers up), index finger tapping at the mouth or chin.
   - **WIND**: both open hands raised, swaying side to side together.
   - **EARTH**: one hand rocks on the back of the other, flat hand. **GROUND** variant: both flat hands low, spreading apart.
2. **Teach mode** (`src/elements/templates.ts`) is **recommended**. Signing differs between people and regions, so open **Signs** in the toolbar and press **Record** three times for each element, signing it your way. Recordings are matched with Dynamic Time Warping, take priority over the built-in rules, and stay in your browser's localStorage.
3. **Sign-Speak** *(optional, recommended)*: with a key set, Sign-Speak's pretrained model recognises the signs, and words such as "fire", "flame", "ocean", "ground" or "wind" summon the matching element (`src/elements/lexicon.ts`). Sources 1 and 2 remain as an offline fallback; teach mode is under **Signs → Advanced**.

**Testing without signing:** keys **1–4** (or ▶ in the Signs panel) summon fire, water, earth and wind. **Tuning:** the Debug overlay (**D**) shows each element's presence, its built-in detector score (it fires above 0.5) and its teach-mode DTW distance. The Sensitivity slider loosens or tightens both.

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

### Paint fade

Strokes should fall to 1% opacity after `D` seconds, so each frame erases the fraction `a = 1 − 0.01^(dt/D)`. Very small erases disappear in 8-bit alpha rounding. To avoid that, the erase is accumulated and applied once it reaches about 2%, and faint residue is swept away periodically.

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

| Control | Action |
|---|---|
| **Clear** (or `C`) | Wipe the painting |
| **Save PNG** | Download the painting (paper + AI layer + paint + effects, no UI) |
| **Style** | Watercolor Wash · Impasto Oil · Ink Ribbon |
| **Fade** | How long strokes persist: 3 s up to 180 s, or ∞ for never |
| **Mirror** | Selfie view: your right hand paints on the right |
| **Ghost** | Show a faint webcam image behind the paint |
| **Debug** (or `D`) | Skeletons, torso axes, signing-zone boxes, palm-to-canvas crosshairs and live feature values |
| **Signs** | Teach and tune the element signs; ▶ previews each effect |
| **1–4** | Summon fire / water / earth / wind (testing) |
| **CC** | Optional caption of what Sign-Speak recognised (off by default) |
| **AI & keys** | Sign-Speak, fal.ai and Gemini keys; art engine, AI-layer opacity, cost cap, *Generate now* |
| **Debug → Inject** | With Debug on, type a phrase to feed it through the pipeline as if it were signed |

---

## Keys (all optional, all bring-your-own)

Without keys the app runs in **Local-Only MediaPipe Mode**, which is fully functional. Open **AI & keys** to add any of these. Each key is kept in `sessionStorage` (cleared when the tab closes), or in `localStorage` if you tick *Remember on this device*, and is sent **only to that provider's API**.

### 1. Sign-Speak: sign recognition

- Create a **publishable key** (it starts with `s8k_pk_`) in the [Sign-Speak dashboard](https://sign-speak.com). Publishable keys are designed for browsers. Keys from Sign-Speak's older, unversioned API **do not work** with `/v1`; the panel tells you if your key looks like one.
- Choose a model (`iris.5.glance` by default, `view` or `gaze` for higher accuracy). *Hands-free* uses Sign-Speak's Sign Activity Detection (a preview feature) to start and stop recognition automatically; if your account doesn't have it, the status says `beta_required`; untick it.
- **How it works** (`src/semantic/signSpeakClient.ts`, per [docs.sign-speak.com/guides/realtime](https://docs.sign-speak.com/guides/realtime)):
  1. `POST /v1/realtime/client_secrets` with your publishable key mints a one-session client secret.
  2. A WebRTC call is opened with `POST /v1/realtime/calls`, sending a 640×480 copy of the camera video (no audio).
  3. Transcript events arrive on the `sign-speak-events` data channel; final segments become the locked phrase.
- The chip in the toolbar shows `connecting`, `queued`, `live` or the exact error (e.g. `HTTP 401 invalid_api_key`, `insufficient_credits`).

### 2. Art AI: fal.ai or Gemini

| Engine | What it does | Key |
|---|---|---|
| **fal.ai realtime** | Re-paints a 512 px snapshot of your painting ~2–3 times a second over a WebSocket (`fal-ai/fast-lcm-diffusion/image-to-image`, configurable in `ART` in `src/config.ts`). Your strokes steer composition and colour; what you sign steers the content. Falls back to one image per phrase if realtime is unavailable. | [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys) |
| **Gemini** | One new painting per locked phrase (a few seconds each) with `gemini-3.1-flash-image`, falling back to `gemini-2.5-flash-image`. | [Google AI Studio](https://aistudio.google.com/apikey) |

*Enhance prompts with Gemini text* (needs a Gemini key) rewrites ASL gloss such as "ME LOVE OCEAN" into a vivid scene before it is painted. Prompts always end with "no text, no letters", so words are not painted into the image.

**Costs:** both are paid per request. The *Max requests / min* slider is a hard cap (default 30). Set a spending limit on your fal key, and restrict your Gemini key to the Generative Language API and to your site's address in Google Cloud.

> fal and Google recommend a server-side proxy for production keys. This app is a static site with no server, so keys are used straight from your browser, as you chose by pasting them. Use keys with low limits.

### What is sent where

| Destination | What | When |
|---|---|---|
| Sign-Speak | Camera **video** only (640×480, no audio) | Sign-Speak key set |
| fal.ai / Google | A small JPEG of the **painting** (paper + strokes + effects, never the camera) and the text prompt | Art engine selected and key set |
| Nowhere | Everything else: tracking, features and painting stay on your device | Always |

### Local development env vars

```bash
cp .env.example .env.local
```

Then set `VITE_SIGN_SPEAK_API_KEY`, `VITE_FAL_KEY` or `VITE_GEMINI_API_KEY` in `.env.local`.

> ⚠️ Vite inlines every `VITE_*` variable into the public JavaScript bundle. Use these only locally, and **never add keys as GitHub Actions secrets** for the Pages build: they would be published to every visitor. `.env`, `.env.local` and `dist/` are git-ignored.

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
- Plain HTML5 Canvas 2D, with no rendering library, so every brush is readable code.
- [`@fal-ai/client`](https://www.npmjs.com/package/@fal-ai/client) 1.11.0 and [`@google/genai`](https://www.npmjs.com/package/@google/genai) 3.11.1, loaded on demand only when that engine is selected.

## Privacy

Video frames are processed on your device. Nothing leaves the browser unless you add keys yourself. Then only camera video goes to Sign-Speak, and only painting snapshots and text prompts go to the art AI you chose.
