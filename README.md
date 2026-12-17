# SL2A: Sign Language to Art

SL2A turns live **American Sign Language** from your webcam into an expressive **painting**, in the browser. Where you sign, how fast you move, how tense your hands are, and what your face is doing all shape the brushstrokes.

**No text is ever shown.** The app never renders English words, subtitles or a transcript. If you add a Sign-Speak key, meaning is used only as a silent background influence on the painting's mood.

Live site (once deployed): `https://<your-user>.github.io/SL2A/`

---

## Architecture: a dual-stream pipeline

```
                ┌──────────────────── LOCAL (every frame, ~30–60 FPS) ─────────────────────┐
 webcam ──┬───► LandmarkTracker ──► FeatureExtractor ──────────────────────► Painter ──► canvas
          │     (MediaPipe hands,    (One-Euro smoothing, torso-relative        ▲  (strokes,
          │      pose, face)          space, velocity, tension, symmetry,       │   trails,
          │                           facial markers)                           │   particles)
          │                                                                     │
          └───► SignSpeakClient ──► SemanticModulator ──── mood only ───────────┘
                (WebSocket stream     (words → hue / valence / wash / motifs;
                 or REST clips)        words are discarded immediately)
                └──────────────────── CLOUD (async, optional) ──────────────────┘
```

Each layer is a separate, readable TypeScript module:

| Layer | File | Responsibility |
|---|---|---|
| Config | `src/config.ts` | Every tunable number in one place |
| Tracking | `src/tracking/landmarkTracker.ts` | Loads and runs MediaPipe (inference only) |
| | `src/tracking/oneEuroFilter.ts` | Adaptive jitter filter (math below) |
| | `src/tracking/signingSpace.ts` | Torso-relative coordinates and zones (math below) |
| | `src/tracking/features.ts` | Velocity, acceleration, tension, symmetry, facial markers |
| Semantic | `src/semantic/signSpeakClient.ts` | Sign-Speak WebSocket and REST client |
| | `src/semantic/semanticModulator.ts` | Recognised meaning → mood numbers (never text) |
| | `src/semantic/apiKey.ts` | Bring-your-own-key storage |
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
3. **Sign-Speak** *(optional)*: with a key set, words such as "fire", "flame", "ocean", "ground" or "wind" summon the matching element (`src/elements/lexicon.ts`). The words are thrown away right after the lookup and never shown.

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
| **Save PNG** | Download the painting (paper + paint, no UI) |
| **Style** | Watercolor Wash · Impasto Oil · Ink Ribbon |
| **Fade** | How long strokes persist: 3 s up to 180 s, or ∞ for never |
| **Mirror** | Selfie view: your right hand paints on the right |
| **Ghost** | Show a faint webcam image behind the paint |
| **Debug** (or `D`) | Skeletons, torso axes, signing-zone boxes, palm-to-canvas crosshairs and live feature values |
| **Signs** | Teach and tune the element signs; ▶ previews each effect |
| **1–4** | Summon fire / water / earth / wind (testing) |
| **API key** | Bring-your-own Sign-Speak key panel |

---

## Adding a Sign-Speak key safely (optional)

Without a key, the app runs in **Local-Only MediaPipe Mode**, which is fully functional.

**On the public site:** click **API key**, paste your Sign-Speak **public** key, and choose a model (`iris.5.glimpse` or `iris.5.glance`, or type any model ID under *custom…*). The key is kept in `sessionStorage`, which clears when the tab closes. It goes to `localStorage` only if you tick *Remember on this device*. It is sent only to `api.sign-speak.com`. Get keys at the [Sign-Speak developer portal](https://client.sign-speak.com).

**For local development only**, you can use an env file instead:

```bash
cp .env.example .env.local
```

Then set `VITE_SIGN_SPEAK_API_KEY=...` in `.env.local`.

> ⚠️ Vite inlines every `VITE_*` variable into the public JavaScript bundle. Never put a secret key there. **Do not add the key as a GitHub Actions secret** for the Pages build either, because it would be published to every visitor. `.env`, `.env.local` and `dist/` are git-ignored.

**What gets sent when a key is set:** video only (the audio track is dropped). By default it streams as 500 ms WebM slices over `wss://api.sign-speak.com/stream-recognize-sign`. The first frame is a JSON config: `api_key`, `model`, `single_recognition_mode: false`, `slr_continuous: true`, `slice_length`. If the socket can't be used, the app falls back to 3-second clips posted to `POST https://api.sign-speak.com/recognize-sign` with an `X-api-key` header, polling when the server answers 202.

The results (`{ prediction: [{ prediction, confidence, finished }] }`) go straight into `SemanticModulator`. There, each word is hashed to a hue and checked against a small list of emotional words, and then thrown away. Nothing textual is stored, logged or drawn. Even the debug overlay shows only the derived numbers.

> The wire protocol above follows the official [`@sign-speak/react-sdk`](https://www.npmjs.com/package/@sign-speak/react-sdk) source. Check model IDs and options against the [Sign-Speak docs](https://docs.sign-speak.com/) for your account; the model list is in `SIGN_SPEAK` in `src/config.ts`.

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

## Privacy

Video frames are processed on your device. Nothing leaves the browser unless you add a Sign-Speak key yourself, and then only video goes to Sign-Speak.
