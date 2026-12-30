import { PAINT, SESSION } from '../config';
import { STYLE_PRESETS, type StyleId } from '../render/palette';
import type { SemanticStatus } from '../semantic/signSpeakClient';

export interface ControlBarProps {
  preset: StyleId;
  onPreset: (id: StyleId) => void;
  mirror: boolean;
  onMirror: (v: boolean) => void;
  ghost: boolean;
  onGhost: (v: boolean) => void;
  debug: boolean;
  onDebug: (v: boolean) => void;
  decay: number; // seconds, Infinity = never
  onDecay: (v: number) => void;
  onClear: () => void;
  onSave: () => void;
  settingsOpen: boolean;
  onSettings: (v: boolean) => void;
  semanticStatus: SemanticStatus;
  caption: boolean;
  onCaption: (v: boolean) => void;
  /** The final painting of the last recording is being made. */
  finalizing: boolean;
  /** Getting a shared-access ticket. */
  starting: boolean;
  artLabel: { text: string; cls: string } | null;
  /** A video session (paid cloud services) is running. */
  live: boolean;
  /** Seconds left in the session. */
  remaining: number;
  onLive: () => void;
  /** A Sign-Speak key or an art engine is configured. */
  cloudReady: boolean;
}

/** Slider position <-> decay seconds. The last step means "never fade". */
const STEPS = 60;
const toSeconds = (step: number) => (step >= STEPS ? Infinity : Math.round(3 + (step / STEPS) ** 2 * (PAINT.maxDecaySeconds - 3)));
const toStep = (sec: number) => (!Number.isFinite(sec) ? STEPS : Math.round(Math.sqrt((sec - 3) / (PAINT.maxDecaySeconds - 3)) * STEPS));

function modeLabel(s: SemanticStatus): { text: string; cls: string } {
  switch (s.kind) {
    case 'off':
      return { text: 'Local-only', cls: 'chip' };
    case 'connecting':
      return { text: 'Signs: connecting', cls: 'chip chip-wait' };
    case 'waiting':
      return { text: `Signs: queued${s.position ? ` #${s.position}` : ''}`, cls: 'chip chip-wait' };
    case 'streaming':
      return { text: s.signing ? 'Signs: reading…' : 'Signs: live', cls: 'chip chip-live' };
    case 'error':
      return { text: 'Signs: error (see AI & keys)', cls: 'chip chip-err' };
  }
}

export function ControlBar(p: ControlBarProps) {
  const mode = modeLabel(p.semanticStatus);
  return (
    <div className="control-bar" role="toolbar" aria-label="Painting controls">
      <button
        className={`live-btn ${p.live ? 'is-live' : ''}`}
        aria-pressed={p.live}
        onClick={p.onLive}
        disabled={p.finalizing || p.starting}
        title={
          p.cloudReady
            ? `Paint, recognise signs with Sign-Speak and run the art AI for up to ${SESSION.maxSeconds} seconds`
            : `Paint for up to ${SESSION.maxSeconds} seconds (add keys under AI & keys for sign recognition and AI art)`
        }
      >
        {p.live
          ? `■ Stop ${Math.floor(p.remaining / 60)}:${String(p.remaining % 60).padStart(2, '0')}`
          : p.finalizing
            ? 'Painting final…'
            : p.starting
              ? 'Connecting…'
              : '● Start video'}
      </button>
      <button onClick={p.onClear} title="Clear canvas (C)">Clear</button>
      <button onClick={p.onSave} title="Save painting as PNG">Save PNG</button>

      <label className="select">
        <span className="sr-only">Art style</span>
        <select value={p.preset} onChange={(e) => p.onPreset(e.target.value as StyleId)} aria-label="Art style preset">
          {Object.values(STYLE_PRESETS).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>

      <label className="fade" title="How long strokes take to fade">
        <span>Fade</span>
        <input
          type="range"
          min={0}
          max={STEPS}
          value={toStep(p.decay)}
          onChange={(e) => p.onDecay(toSeconds(Number(e.target.value)))}
          aria-label="Fade window"
        />
        <span className="fade-val">{Number.isFinite(p.decay) ? `${p.decay}s` : '∞'}</span>
      </label>

      <button className={p.mirror ? 'on' : ''} aria-pressed={p.mirror} onClick={() => p.onMirror(!p.mirror)} title="Mirror (selfie view)">
        Mirror
      </button>
      <button className={p.ghost ? 'on' : ''} aria-pressed={p.ghost} onClick={() => p.onGhost(!p.ghost)} title="Show a faint webcam ghost">
        Ghost
      </button>
      <button className={p.debug ? 'on' : ''} aria-pressed={p.debug} onClick={() => p.onDebug(!p.debug)} title="Developer overlay (D)">
        Debug
      </button>

      <button className={p.caption ? 'on' : ''} aria-pressed={p.caption} onClick={() => p.onCaption(!p.caption)} title="Caption: each recognised sentence, shown when the art changes to its scene">
        CC
      </button>

      <span className="spacer" />
      <span className={mode.cls} title={p.semanticStatus.kind === 'error' ? p.semanticStatus.message : undefined}>{mode.text}</span>
      {p.artLabel && <span className={p.artLabel.cls}>{p.artLabel.text}</span>}
      <button className={p.settingsOpen ? 'on' : ''} aria-expanded={p.settingsOpen} onClick={() => p.onSettings(!p.settingsOpen)}>
        AI &amp; keys
      </button>
    </div>
  );
}
