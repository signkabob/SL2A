/**
 * Lower-third caption of what Sign-Speak recognised: one sentence at a time,
 * shown when the art changes to that sentence's scene (not on every frame).
 */
export function Caption({ text, fresh, raised }: { text: string; fresh: boolean; raised?: boolean }) {
  if (!text) return null;
  return (
    <div className={`caption ${fresh ? 'fresh' : 'stale'} ${raised ? 'raised' : ''}`} aria-live="polite">
      {text}
    </div>
  );
}
