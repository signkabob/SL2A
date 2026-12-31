import { STYLE_PRESETS, type StyleId } from '../render/palette';
import { STYLE_THUMBS } from './styleThumbs';

/** Pop-up grid of art styles, one picture tile each. */
export function StylePicker({ value, onPick }: { value: StyleId; onPick: (id: StyleId) => void }) {
  return (
    <div className="sheet style-grid" id="sheet-style" role="group" aria-label="Art style">
      {Object.values(STYLE_PRESETS).map((s) => (
        <button key={s.id} className={`style-tile ${s.id === value ? 'on' : ''}`} aria-pressed={s.id === value} onClick={() => onPick(s.id)}>
          <img src={STYLE_THUMBS[s.id]} alt="" draggable={false} />
          <span>{s.name}</span>
        </button>
      ))}
    </div>
  );
}
