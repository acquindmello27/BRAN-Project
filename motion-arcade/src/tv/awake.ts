// Keeps the TV from starting its screensaver while nobody touches the remote.
//
// Browsers that offer a screen wake lock get one. The browser engines inside
// many TVs do not, so a tiny silent video also plays, hidden behind the game:
// a playing video is what keeps the screen awake there.
//
// The video (public/awake.webm) is six seconds of a dark picture with a silent
// sound track; some older browser engines only count a video that has sound.
// It was made with:
//   ffmpeg -f lavfi -i "color=c=0x050416:s=160x90:r=2:d=6" -f lavfi -i "anullsrc=r=48000:cl=mono" \
//     -t 6 -c:v libvpx -b:v 20k -g 12 -pix_fmt yuv420p -c:a libopus -b:a 6k -shortest awake.webm

interface WakeLockHandle {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

export interface ScreenAwake {
  /** Call on every remote key press: retries anything the browser refused to start by itself. */
  poke(): void;
  /** Off lets the TV's screensaver start again; on keeps it away. */
  want(on: boolean): void;
}

/** A page shown inside another page may not be allowed a wake lock; asking anyway only earns a complaint in the log. */
function wakeLockAllowed(): boolean {
  const policy = (document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy;
  try {
    return !policy || policy.allowsFeature('screen-wake-lock');
  } catch {
    return true;
  }
}

export function keepScreenAwake(stage: HTMLElement): ScreenAwake {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockHandle> } };
  const mayLock = !!nav.wakeLock && wakeLockAllowed();
  let wanted = true;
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

  const letGo = () => {
    const held = lock;
    lock = null;
    if (held) held.release().catch(() => {});
    if (video && !video.paused) video.pause();
  };

  const refresh = () => {
    if (!wanted) {
      letGo();
      return;
    }
    if (document.visibilityState !== 'visible') return;
    if (nav.wakeLock && mayLock && !lock && !asking) {
      asking = true;
      nav.wakeLock
        .request('screen')
        .then((handle) => {
          lock = handle;
          handle.addEventListener('release', () => {
            if (lock === handle) lock = null;
          });
          if (!wanted) letGo();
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
  return {
    poke: refresh,
    want(on: boolean): void {
      if (on === wanted) return;
      wanted = on;
      refresh();
    },
  };
}
