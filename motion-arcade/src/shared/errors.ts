// A TV has no developer console, and neither does a phone propped against it.
// Unexpected errors are shown on screen so they can be read and reported.
const MAX_LINES = 4;

export function installErrorOverlay(): void {
  // The page's own script has started: the "browser too old" notice in the HTML stands down.
  (window as unknown as { motionArcadeBooted?: boolean }).motionArcadeBooted = true;
  const lines: string[] = [];
  let box: HTMLDivElement | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const show = (text: string) => {
    if (!text) return;
    lines.push(text.length > 260 ? `${text.slice(0, 260)}…` : text);
    while (lines.length > MAX_LINES) lines.shift();
    if (!box) {
      box = document.createElement('div');
      box.id = 'error-overlay';
      box.style.cssText =
        'position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;padding:8px 12px;' +
        'background:rgba(120,0,20,0.92);color:#fff;font:12px/1.4 monospace;border-radius:8px;' +
        'white-space:pre-wrap;word-break:break-word;pointer-events:none';
      document.body.appendChild(box);
    }
    box.textContent = lines.join('\n');
    box.style.display = 'block';
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (box) box.style.display = 'none';
    }, 20000);
  };

  window.addEventListener('error', (e) => {
    const where = e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : '';
    show(`${e.message}${where}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason as { message?: string } | string | undefined;
    show(`Unhandled: ${typeof reason === 'object' && reason ? reason.message || String(reason) : String(reason)}`);
  });
}
