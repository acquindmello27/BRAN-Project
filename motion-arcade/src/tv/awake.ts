// Keeps the TV from starting its screensaver while nobody touches the remote.
//
// Browsers that offer a screen wake lock get one. The browser engines inside
// many TVs do not, so a tiny silent video also plays, hidden behind the game:
// a playing video is what keeps the screen awake there.

interface WakeLockHandle {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

/**
 * Starts keeping the screen awake. Returns a function to call on every remote
 * key press, which retries anything the browser refused to start by itself.
 */
export function keepScreenAwake(stage: HTMLElement): () => void {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockHandle> } };
  let lock: WakeLockHandle | null = null;
  let asking = false;

  let video: HTMLVideoElement | null = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.autoplay = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  video.tabIndex = -1;
  // Full size, underneath the game's canvas: it has to count as "on screen".
  video.style.cssText = 'position:absolute;left:0;top:0;width:1920px;height:1080px;pointer-events:none;';
  video.addEventListener('error', () => {
    if (video && video.parentNode) video.parentNode.removeChild(video);
    video = null;
  });
  video.src = new URL('./awake.webm', document.baseURI).href;
  stage.insertBefore(video, stage.firstChild);

  const refresh = () => {
    if (document.visibilityState !== 'visible') return;
    if (nav.wakeLock && !lock && !asking) {
      asking = true;
      nav.wakeLock
        .request('screen')
        .then((handle) => {
          lock = handle;
          handle.addEventListener('release', () => {
            lock = null;
          });
        })
        .catch(() => {})
        .then(() => {
          asking = false;
        });
    }
    if (video && video.paused) {
      try {
        const playing = video.play();
        if (playing) playing.catch(() => {});
      } catch {
        // Not allowed yet; the next key press tries again.
      }
    }
  };

  document.addEventListener('visibilitychange', refresh);
  refresh();
  return refresh;
}
