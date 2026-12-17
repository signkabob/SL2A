/** Optional lower-third caption of what Sign-Speak recognised (off by default). */
export function Caption({ text, interim, fresh }: { text: string; interim: string; fresh: boolean }) {
  if (!text && !interim) return null;
  return (
    <div className={`caption ${fresh ? 'fresh' : 'stale'}`} aria-live="polite">
      {text}
      {interim && <span className="interim"> {interim}</span>}
    </div>
  );
}
