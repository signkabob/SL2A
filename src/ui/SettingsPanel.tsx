import { useState } from 'react';
import { SESSION, SIGN_SPEAK } from '../config';
import type { ArtStatus, EngineId } from '../artai/types';
import { signSpeakKeyKind, type KeySource, type Provider } from '../semantic/apiKey';
import type { SemanticStatus } from '../semantic/signSpeakClient';
import type { SharedAvailability } from '../semantic/shared';

export interface KeyInfo {
  source: KeySource;
  key: string;
}

export interface SettingsPanelProps {
  keys: Record<Provider, KeyInfo>;
  /** What the SL2A proxy offers without a key (null: no shared access). */
  shared: SharedAvailability | null;
  onSaveKey: (p: Provider, key: string, remember: boolean) => void;
  onForgetKey: (p: Provider) => void;
  // General
  mirror: boolean;
  onMirror: (v: boolean) => void;
  ghost: boolean;
  onGhost: (v: boolean) => void;
  caption: boolean;
  onCaption: (v: boolean) => void;
  onClear: () => void;
  /** Show the Advanced section open (nothing works until a key is added). */
  openAdvanced: boolean;
  // Sign-Speak
  model: string;
  onModel: (m: string) => void;
  eagerness: string;
  onEagerness: (e: string) => void;
  instant: boolean;
  onInstant: (v: boolean) => void;
  context: string;
  onContext: (c: string) => void;
  handsFree: boolean;
  onHandsFree: (v: boolean) => void;
  status: SemanticStatus;
  /** Recent Sign-Speak server events. */
  events: string[];
  // Art AI
  engine: EngineId;
  engines: EngineId[];
  onEngine: (e: EngineId) => void;
  artStatus: ArtStatus;
  aiOpacity: number;
  onAiOpacity: (v: number) => void;
  maxPerMin: number;
  onMaxPerMin: (v: number) => void;
  enhance: boolean;
  onEnhance: (v: boolean) => void;
  /** A recording is running (cloud services are on). */
  live: boolean;
  onGenerate: () => void;
}

const SOURCE_TEXT: Record<KeySource, string> = {
  session: 'Key set for this tab only (sessionStorage).',
  local: 'Key remembered on this device (localStorage).',
  env: 'Key from your local .env (dev only).',
  none: 'No key set.',
};

const ENGINE_NAME: Record<EngineId, string> = {
  off: 'Off (paint only)',
  fal: 'fal.ai: realtime',
  gemini: 'Gemini: image per phrase',
  mock: 'Mock (testing)',
};

function KeyForm({ provider, info, placeholder, onSave, onForget }: {
  provider: Provider;
  info: KeyInfo;
  placeholder: string;
  onSave: (p: Provider, k: string, remember: boolean) => void;
  onForget: (p: Provider) => void;
}) {
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(provider, draft, remember);
        setDraft('');
      }}
    >
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={info.key ? '•••••••• (key set, paste to replace)' : placeholder}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        aria-label={`${provider} API key`}
      />
      <div className="row">
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember on this device
        </label>
      </div>
      <div className="row">
        <button type="submit" disabled={!draft.trim()}>Use key</button>
        <button type="button" onClick={() => onForget(provider)} disabled={!info.key || info.source === 'env'}>
          Forget
        </button>
        <small className="muted src">{SOURCE_TEXT[info.source]}</small>
      </div>
    </form>
  );
}

function semText(s: SemanticStatus): string {
  switch (s.kind) {
    case 'off':
      return 'off';
    case 'connecting':
      return 'connecting…';
    case 'waiting':
      return `waiting for a free slot${s.position ? ` (#${s.position} in queue)` : ''}`;
    case 'streaming':
      return s.signing === undefined ? 'live' : s.signing ? 'live: signing detected' : 'live: idle';
    case 'error':
      return `error: ${s.message}`;
  }
}

function artText(s: ArtStatus): string {
  switch (s.kind) {
    case 'off':
      return 'off';
    case 'ready':
      return `ready${s.note ? ` (${s.note})` : ''}`;
    case 'working':
      return 'generating…';
    case 'limited':
      return s.note;
    case 'error':
      return `error: ${s.message}`;
  }
}

function Toggle({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" className={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={on} title={hint} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className="knob" aria-hidden="true" />
    </button>
  );
}

/** Settings: context and view options first; keys and engine tuning under Advanced. */
export function SettingsPanel(p: SettingsPanelProps) {
  const ss = p.keys.signspeak;
  const kind = ss.key ? signSpeakKeyKind(ss.key) : null;
  const needsKey = p.engine === 'fal' || p.engine === 'gemini';

  return (
    <aside className="sheet settings" id="sheet-settings" aria-label="Settings">
      <label className="field context">
        <span>Context: what will you sign about? (optional)</span>
        <textarea
          rows={2}
          maxLength={300}
          value={p.context}
          onChange={(e) => p.onContext(e.target.value)}
          placeholder="e.g. My grandmother's farm in Iowa; names: Rosa, Max"
        />
      </label>
      <p className="muted small">Like briefing an interpreter: a topic, place or names help the art AI understand your signs.</p>

      <div className="toggles">
        <Toggle label="Captions" hint="Show each sentence when the art changes to it" on={p.caption} onChange={p.onCaption} />
        <Toggle label="Ghost" hint="A faint view of you over the art, so you can see yourself signing (never saved)" on={p.ghost} onChange={p.onGhost} />
        <Toggle label="Mirror" hint="Show yourself as in a mirror" on={p.mirror} onChange={p.onMirror} />
        <Toggle label="Instant drawing" hint="Draw from your words while you are still signing, before the sentence settles" on={p.instant} onChange={p.onInstant} />
      </div>
      <button type="button" className="wide-btn" onClick={p.onClear}>Clear the canvas</button>

      <details className="advanced" open={p.openAdvanced}>
      <summary>Advanced</summary>
      <p className="muted">
        Nothing is sent or charged until you press <strong>● Start video</strong>. Each recording stops by itself
        after {SESSION.maxSeconds} seconds.
      </p>
      {p.shared && (p.shared.signspeak || p.shared.fal || p.shared.gemini) && (
        <p className="shared-note">
          <strong>Free shared access</strong> is on for{' '}
          {[p.shared.signspeak && 'Sign-Speak', p.shared.fal && 'fal.ai', p.shared.gemini && 'Gemini'].filter(Boolean).join(', ')}: no key
          needed{p.shared.perHour ? `, up to ${p.shared.perHour} recordings per hour` : ''}. SL2A's keys stay on its server; this page
          only gets a one-recording pass. A key you add below is used instead.
        </p>
      )}
      <p className="warn">
        Keys stay in your browser and are sent only to that provider's API. Only Sign-Speak receives
        camera video (no audio). The art AI receives small snapshots of the <em>painting</em> and your words, never the camera.
      </p>

      <details open>
        <summary>Sign recognition: Sign-Speak</summary>
        <p className="muted">
          Recognises your signing with Sign-Speak's pretrained model (no training needed). Create a{' '}
          <strong>publishable key</strong> (starts with <code>s8k_pk_</code>) in the{' '}
          <a href="https://sign-speak.com" target="_blank" rel="noreferrer">Sign-Speak dashboard</a>. Keys from the
          older API do not work.
        </p>
        <KeyForm provider="signspeak" info={ss} placeholder="s8k_pk_…" onSave={p.onSaveKey} onForget={p.onForgetKey} />
        {kind === 'legacy' && <p className="error small">This key doesn't look like a /v1 key. Create a publishable key (s8k_pk_…).</p>}
        {kind === 'secret' && <p className="error small">This is a secret key. It works, but never use it on a public page: create a publishable key instead.</p>}
        <label className="field">
          <span>Model</span>
          <select value={p.model} onChange={(e) => p.onModel(e.target.value)}>
            {SIGN_SPEAK.models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Word timing</span>
          <select value={p.eagerness} onChange={(e) => p.onEagerness(e.target.value)}>
            <option value="eager">Fast: locks sooner, corrects less</option>
            <option value="balanced">Balanced (default)</option>
            <option value="patient">Careful: waits longer, corrects more</option>
          </select>
        </label>
        <p className="muted small">
          Words lock in as you sign. <strong>view</strong> (the default, about 5 s per word) and <strong>gaze</strong> (about
          6 s) are as accurate as waiting for the whole sentence; <strong>glance</strong> is fastest (about 3 s) but a little
          less accurate. Instant drawing starts before that, whichever you pick.
        </p>
        <label className="check" title="Sign Activity Detection starts and stops recognition automatically (preview feature)">
          <input type="checkbox" checked={p.handsFree} onChange={(e) => p.onHandsFree(e.target.checked)} />
          Hands-free (preview)
        </label>
        <p className="muted small">
          Off (recommended): everything you sign during a recording is recognised. On: Sign-Speak's activity
          detector starts recognition only when it sees you signing toward the camera; if it misses you, nothing is
          recognised.
        </p>
        <p className="status">Status: <strong>{semText(p.status)}</strong></p>
        <details className="events" open={p.events.length > 0}>
          <summary>Sign-Speak events ({p.events.length})</summary>
          <pre>
            {p.events.length
              ? p.events.join('\n')
              : !ss.key && !p.shared?.signspeak
                ? 'No Sign-Speak key set: add one above.'
                : p.live
                  ? 'Nothing yet.'
                  : 'Press ● Start video to connect.'}
          </pre>
        </details>
      </details>

      <details open>
        <summary>Art AI</summary>
        <label className="field">
          <span>Engine</span>
          <select value={p.engine} onChange={(e) => p.onEngine(e.target.value as EngineId)}>
            {p.engines.map((e) => (
              <option key={e} value={e}>{ENGINE_NAME[e]}</option>
            ))}
          </select>
        </label>
        {p.engine === 'fal' && (
          <>
            <p className="muted">
              Repaints as you sign. Key from{' '}
              <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">fal.ai/dashboard/keys</a>. Set a
              spending limit on it: every picture is a paid request.
            </p>
            <KeyForm provider="fal" info={p.keys.fal} placeholder="fal key (id:secret)" onSave={p.onSaveKey} onForget={p.onForgetKey} />
          </>
        )}
        {(p.engine === 'gemini' || p.enhance) && (
          <>
            <p className="muted">
              {p.engine === 'gemini' ? 'Creates a new painting each time you finish a phrase (a few seconds each). ' : 'Composes the scene of the final painting. '}
              Key from <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>.
              Restrict it to the Generative Language API and to this site.
            </p>
            <KeyForm provider="gemini" info={p.keys.gemini} placeholder="Gemini API key" onSave={p.onSaveKey} onForget={p.onForgetKey} />
          </>
        )}
        <label className="check" title="Gemini turns your words, sign placement, mood and context into one scene for the final painting. The pictures while you sign always use your words as they are.">
          <input type="checkbox" checked={p.enhance} onChange={(e) => p.onEnhance(e.target.checked)} />
          Compose the final painting with Gemini
        </label>
        <label className="field">
          <span>AI layer opacity</span>
          <input type="range" min={0} max={1} step={0.05} value={p.aiOpacity} onChange={(e) => p.onAiOpacity(Number(e.target.value))} />
        </label>
        <label className="field" title="Cost guard: maximum art requests per minute">
          <span>Max requests / min: {p.maxPerMin}</span>
          <input type="range" min={2} max={180} step={1} value={p.maxPerMin} onChange={(e) => p.onMaxPerMin(Number(e.target.value))} />
        </label>
        <div className="row">
          <button
            onClick={p.onGenerate}
            disabled={!p.live || p.engine === 'off' || (needsKey && !p.keys[p.engine as Provider].key && !p.shared?.[p.engine as Provider])}
            title={p.live ? undefined : 'Start a recording first'}
          >
            Generate now
          </button>
        </div>
        <p className="status">Status: <strong>{artText(p.artStatus)}</strong></p>
      </details>
      </details>
    </aside>
  );
}
