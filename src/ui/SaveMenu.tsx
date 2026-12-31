/** Video of the last recording: none yet, being made, ready, or not possible in this browser. */
export type VideoState = 'none' | 'making' | 'ready' | 'unsupported';

const VIDEO_NOTE: Record<VideoState, string> = {
  none: 'Record first, then save the video here',
  making: 'Ready a few seconds after the final painting',
  ready: 'Your art changing as you signed, no sound',
  unsupported: "This browser can't record video",
};

export function SaveMenu({ video, onPicture, onVideo }: { video: VideoState; onPicture: () => void; onVideo: () => void }) {
  return (
    <div className="sheet save-menu" id="sheet-save" role="group" aria-label="Save">
      <button onClick={onPicture}>
        <strong>Save picture</strong>
        <small>The painting as it is now</small>
      </button>
      <button onClick={onVideo} disabled={video !== 'ready'}>
        <strong>Save video</strong>
        <small>{VIDEO_NOTE[video]}</small>
      </button>
      <p className="muted small">You are never in the picture or the video: only the art and its captions.</p>
    </div>
  );
}
