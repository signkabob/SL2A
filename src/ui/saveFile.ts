/**
 * Hand a file to the visitor. On phones and tablets this opens the share sheet, where
 * "Save Image" / "Save Video" puts it in their photos; elsewhere it downloads.
 */
export async function saveFile(blob: Blob, name: string): Promise<void> {
  const file = new File([blob], name, { type: blob.type });
  if (window.matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return; // closed the share sheet
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** sl2a-painting-2026-01-31T12-00-00.png */
export const fileName = (what: string, ext: string) => `sl2a-${what}-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.${ext}`;
