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
  /** A video session is running (cloud services are on). */
  live: boolean;
  onGenerate: () => void;
  onClose: () => void;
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

/** "Bring your own keys" panel: Sign-Speak recognition + art AI providers. */
export function SettingsPanel(p: SettingsPanelProps) {
  const ss = p.keys.signspeak;
  const kind = ss.key ? signSpeakKeyKind(ss.key) : null;
  const needsKey = p.engine === 'fal' || p.engine === 'gemini';

  return (
    <aside className="settings wide" aria-label="AI settings">
      <header>
        <h2>AI &amp; keys</h2>
        <button className="close" onClick={p.onClose} aria-label="Close settings">×</button>
      </header>
      <p className="muted">
        Nothing is sent or charged until you press <strong>● Start video</strong>. Each session stops by itself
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
        camera video (no audio). The art AI receives small snapshots of the <em>painting</em>, never the camera.
      </p>

      <label className="field context">
        <span>Context (optional)</span>
        <textarea
          rows={2}
          maxLength={300}
          value={p.context}
          onChange={(e) => p.onContext(e.target.value)}
          placeholder="e.g. A story about my grandmother's farm in Iowa; names: Rosa, Max"
        />
      </label>
      <p className="muted small">
        Like briefing an interpreter: the topic, setting or names you'll sign about. It helps interpret what was
        recognised (Gemini can read a mis-recognised sign as the word that fits) and sets the scene of the painting. It is
        sent with the prompts to the art AI; Sign-Speak's live recognition doesn't take context.
      </p>

      <details open>
        <summary>1 · Sign recognition: Sign-Speak</summary>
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
        <label className="check" title="Redraw from the words while you are still signing, before the sentence settles">
          <input type="checkbox" checked={p.instant} onChange={(e) => p.onInstant(e.target.checked)} />
          Instant drawing (fal realtime): draw from words as they're recognised
        </label>
        <p className="muted small">
          With instant drawing, the picture starts changing from the first words, about a second after you sign them,
          and is corrected when the sentence settles. Without it, the picture changes as soon as a sentence starts settling. Words lock in as you sign. <strong>glance</strong> is fastest (about 3 s per word) but a little less accurate;{' '}
          <strong>view</strong> (about 5 s) and <strong>gaze</strong> (about 6 s) are as accurate as waiting for the whole
          sentence. Turn on <strong>CC</strong> to see what was recognised.
        </p>
        <label className="check" title="Sign Activity Detection starts and stops recognition automatically (preview feature)">
          <input type="checkbox" checked={p.handsFree} onChange={(e) => p.onHandsFree(e.target.checked)} />
          Hands-free (preview)
        </label>
        <p className="muted small">
          Off (recommended): everything you sign during a session is recognised. On: Sign-Speak's activity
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
        <summary>2 · Art AI</summary>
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
              Re-paints your canvas several times a second, steered by what you sign. Key from{' '}
              <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">fal.ai/dashboard/keys</a>. Set a
              spending limit on it: every frame is a paid request.
            </p>
            <KeyForm provider="fal" info={p.keys.fal} placeholder="fal key (id:secret)" onSave={p.onSaveKey} onForget={p.onForgetKey} />
          </>
        )}
        {(p.engine === 'gemini' || p.enhance) && (
          <>
            <p className="muted">
              {p.engine === 'gemini' ? 'Creates a new painting each time you finish a phrase (a few seconds each). ' : 'Used to enhance prompts. '}
              Key from <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>.
              Restrict it to the Generative Language API and to this site.
            </p>
            <KeyForm provider="gemini" info={p.keys.gemini} placeholder="Gemini API key" onSave={p.onSaveKey} onForget={p.onForgetKey} />
          </>
        )}
        <label className="check" title="A Gemini text model rewrites the signed phrase (often ASL gloss) into a vivid scene before it is painted">
          <input type="checkbox" checked={p.enhance} onChange={(e) => p.onEnhance(e.target.checked)} />
          Enhance prompts with Gemini text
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
            disabled={!p.live || p.engine === 'off' || (needsKey && !p.keys[p.engine as Provider].key)}
            title={p.live ? undefined : 'Start a video session first'}
          >
            Generate now
          </button>
        </div>
        <p className="status">Status: <strong>{artText(p.artStatus)}</strong></p>
      </details>
    </aside>
  );
}
