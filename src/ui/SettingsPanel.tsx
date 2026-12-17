import { useState } from 'react';
import { SIGN_SPEAK } from '../config';
import type { KeySource } from '../semantic/apiKey';
import type { SemanticStatus } from '../semantic/signSpeakClient';

export interface SettingsPanelProps {
  keySource: KeySource;
  hasKey: boolean;
  model: string;
  status: SemanticStatus;
  onSaveKey: (key: string, remember: boolean) => void;
  onForgetKey: () => void;
  onModel: (m: string) => void;
  onClose: () => void;
}

const SOURCE_TEXT: Record<KeySource, string> = {
  session: 'Using your key for this tab only (sessionStorage).',
  local: 'Using your key remembered on this device (localStorage).',
  env: 'Using VITE_SIGN_SPEAK_API_KEY from your local .env (dev only).',
  none: 'No key: running in Local-Only MediaPipe Mode.',
};

/** Collapsible "Bring Your Own API Key" panel. */
export function SettingsPanel(p: SettingsPanelProps) {
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(false);
  const known = (SIGN_SPEAK.models as readonly string[]).includes(p.model);
  const [custom, setCustom] = useState(known ? '' : p.model);

  return (
    <aside className="settings" aria-label="Sign-Speak settings">
      <header>
        <h2>Bring your own API key</h2>
        <button className="close" onClick={p.onClose} aria-label="Close settings">×</button>
      </header>

      <p className="muted">
        Optional. A <a href="https://sign-speak.com" target="_blank" rel="noreferrer">Sign-Speak</a> key adds a
        silent <em>semantic layer</em>: what you sign gently shifts the palette, background wash and motifs.
        Recognised words are <strong>never displayed</strong>.
      </p>
      <p className="warn">
        Paste a <strong>public</strong> (browser-safe) key only. It stays in your browser and is sent only to
        api.sign-speak.com. With a key set, short webcam video clips (no audio) go to Sign-Speak for recognition.
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          p.onSaveKey(draft, remember);
          setDraft('');
        }}
      >
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={p.hasKey ? '•••••••• (key set, paste to replace)' : 'Paste your public key'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Sign-Speak public API key"
        />
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember on this device
        </label>
        <div className="row">
          <button type="submit" disabled={!draft.trim()}>Use key</button>
          <button type="button" onClick={p.onForgetKey} disabled={!p.hasKey || p.keySource === 'env'}>
            Forget key
          </button>
        </div>
      </form>

      <label className="field">
        <span>Model</span>
        <select
          value={known ? p.model : 'custom'}
          onChange={(e) => (e.target.value === 'custom' ? p.onModel(custom || SIGN_SPEAK.defaultModel) : p.onModel(e.target.value))}
        >
          {SIGN_SPEAK.models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          <option value="custom">custom…</option>
        </select>
      </label>
      {!known && (
        <input
          className="custom-model"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onBlur={() => custom.trim() && p.onModel(custom.trim())}
          placeholder="model id"
          aria-label="Custom model id"
        />
      )}

      <p className="status">
        {SOURCE_TEXT[p.keySource]}
        <br />
        Status: <strong>{p.status.kind}</strong>
        {p.status.kind === 'error' && <> ({p.status.message})</>}
      </p>
    </aside>
  );
}
