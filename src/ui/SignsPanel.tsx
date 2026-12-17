import { useState } from 'react';
import type { ElementId } from '../elements/types';
import { ELEMENT_IDS } from '../elements/types';

export interface RecordState {
  element: ElementId;
  phase: 'countdown' | 'recording';
  count: number;
}

export interface SignsPanelProps {
  counts: Record<ElementId, number>;
  recording: RecordState | null;
  /** Element most recently detected, for a brief highlight (no text). */
  flash: ElementId | null;
  builtin: boolean;
  sensitivity: number;
  onRecord: (e: ElementId) => void;
  onClear: (e: ElementId) => void;
  onPreview: (e: ElementId) => void;
  onBuiltin: (v: boolean) => void;
  onSensitivity: (v: number) => void;
  onClose: () => void;
}

const META: Record<ElementId, { label: string; glyph: string; hint: string }> = {
  fire: { label: 'Fire', glyph: '🔥', hint: 'Both open hands low, fingers fluttering upward' },
  water: { label: 'Water', glyph: '💧', hint: '"W" hand, index finger taps the chin' },
  earth: { label: 'Earth / Ground', glyph: '⛰️', hint: 'Hand rocks on the back of the other hand (or flat hands spread low)' },
  wind: { label: 'Wind', glyph: '🌬️', hint: 'Both open hands raised, swaying side to side' },
};

/** Teach mode: record your own version of each element sign. */
export function SignsPanel(p: SignsPanelProps) {
  const busy = p.recording !== null;
  const [advanced, setAdvanced] = useState(false);
  return (
    <aside className="settings signs" aria-label="Element signs">
      <header>
        <h2>Element signs</h2>
        <button className="close" onClick={p.onClose} aria-label="Close">×</button>
      </header>
      <p className="muted">
        With a Sign-Speak key, signing <strong>FIRE</strong>, <strong>WATER</strong>, <strong>EARTH</strong> or{' '}
        <strong>WIND</strong> (or words like ocean, flame, storm) summons that element, and every other sign you make
        steers the art AI. Without a key, built-in detectors recognise the four element signs. Move your hands to
        bend the element.
      </p>
      <ul className="element-list">
        {ELEMENT_IDS.map((e) => (
          <li key={e} className={p.flash === e ? 'flash' : ''}>
            <span className="glyph" aria-hidden>{META[e].glyph}</span>
            <span className="el-text">
              <strong>{META[e].label}</strong>
              <small>{META[e].hint}</small>
            </span>
            {advanced && (
              <>
                <span className="el-count" title="Recorded samples">{p.counts[e]}×</span>
                <button disabled={busy} onClick={() => p.onRecord(e)}>Record</button>
                <button disabled={busy || p.counts[e] === 0} onClick={() => p.onClear(e)} title="Delete recordings">Reset</button>
              </>
            )}
            <button disabled={busy} onClick={() => p.onPreview(e)} title="Preview the effect (key 1–4)">▶</button>
          </li>
        ))}
      </ul>
      <details open={advanced} onToggle={(e) => setAdvanced((e.target as HTMLDetailsElement).open)}>
        <summary>Advanced: offline detection &amp; teach mode</summary>
        <p className="muted small">
          Optional, for use without Sign-Speak: record each sign 3 times the way you sign it (recordings stay in
          this browser).
        </p>
        <label className="check">
          <input type="checkbox" checked={p.builtin} onChange={(e) => p.onBuiltin(e.target.checked)} />
          Built-in sign detection (for signs you haven't recorded)
        </label>
        <label className="field">
          <span>Sensitivity</span>
          <input
            type="range"
            min={0.6}
            max={1.6}
            step={0.05}
            value={p.sensitivity}
            onChange={(e) => p.onSensitivity(Number(e.target.value))}
            aria-label="Detection sensitivity"
          />
        </label>
      </details>
    </aside>
  );
}

/** Full-screen countdown / recording indicator for Teach mode. */
export function RecordOverlay({ state }: { state: RecordState }) {
  return (
    <div className="record-overlay" aria-live="assertive">
      <div className={`record-ring ${state.phase}`}>
        <span className="glyph">{META[state.element].glyph}</span>
        <span className="big">{state.phase === 'countdown' ? state.count : 'Sign now'}</span>
      </div>
    </div>
  );
}
