import { SESSION } from '../config';
import { STYLE_PRESETS, type StyleId } from '../render/palette';
import { STYLE_THUMBS } from './styleThumbs';

/** The pop-up open above the bar, if any (one at a time). */
export type Sheet = 'style' | 'save' | 'settings' | null;

export interface ControlBarProps {
  preset: StyleId;
  sheet: Sheet;
  onSheet: (s: Sheet) => void;
  /** The final painting of the last recording is being made. */
  finalizing: boolean;
  /** …and it is another version, asked for with "Paint again". */
  again: boolean;
  /** Getting a shared-access ticket. */
  starting: boolean;
  /** A recording is running. */
  live: boolean;
  /** Seconds left in the recording. */
  remaining: number;
  onLive: () => void;
}

/** One row at the bottom: Style, Start, Save, Settings. */
export function ControlBar(p: ControlBarProps) {
  const tab = (id: Exclude<Sheet, null>) => ({
    className: p.sheet === id ? 'on' : '',
    'aria-expanded': p.sheet === id,
    'aria-controls': `sheet-${id}`,
    onClick: () => p.onSheet(p.sheet === id ? null : id),
  });
  const style = STYLE_PRESETS[p.preset];
  const styleTab = tab('style');
  return (
    <div className={`control-bar ${p.live ? 'dim' : ''}`} role="toolbar" aria-label="Controls">
      <button {...styleTab} className={`style-btn ${styleTab.className}`} aria-label={`Art style: ${style.name}`} title="Art style">
        <img src={STYLE_THUMBS[p.preset]} alt="" draggable={false} />
        <span className="style-name">{style.name}</span>
        <span className="caret" aria-hidden="true">▾</span>
      </button>
      <button
        className={`live-btn ${p.live ? 'is-live' : ''}`}
        aria-pressed={p.live}
        onClick={p.onLive}
        disabled={p.finalizing || p.starting}
        title={`Sign for up to ${SESSION.maxSeconds} seconds and watch it become art`}
      >
        {p.live
          ? `■ Stop ${Math.floor(p.remaining / 60)}:${String(p.remaining % 60).padStart(2, '0')}`
          : p.finalizing
            ? p.again ? 'Painting again…' : 'Painting final…'
            : p.starting
              ? 'Connecting…'
              : <><span className="rec">●</span> Start video</>}
      </button>
      <button {...tab('save')}>Save</button>
      <button {...tab('settings')}>Settings</button>
    </div>
  );
}
