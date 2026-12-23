// Functions evaluated inside the YouTube page (main world) through RDP.
// Each one is sent as source text with `(${fn})(${JSON.stringify(arg)})`, so it must be
// self-contained: no imports, no closure variables, only its single argument.
// They return JSON strings. Subtitle text is never returned, only character counts.

/** Is the page on the expected video, loaded, and is YouSub injected? */
export function pageReadyProbe(videoId) {
  const video = document.querySelector('video');
  return JSON.stringify({
    href: location.href,
    onVideo: location.href.includes(videoId),
    ready: document.readyState,
    visible: document.visibilityState === 'visible',
    yousub: Boolean(window.__yousubMainExtractorReady),
    video: Boolean(video),
  });
}

/** Snapshot of everything the scenarios assert on. */
export function pageStateProbe() {
  // The translation progress (Decision 43). Its words are localized, so the scenarios read
  // its data attributes, spelled out here as the fixed terms they look for.
  const progress = document.getElementById('yousub-progress');
  const { state, cues, cached } = progress ? progress.dataset : {};
  const progressText =
    state === 'done'
      ? `${cached === 'true' ? 'Cache ✓ ' : ''}Synced ${cues} cues`
      : state === 'error'
        ? `${cues === '0' ? 'Extract ✗ ' : ''}Stopped`
        : state || '';
  const videos = [...document.querySelectorAll('video')];
  const active =
    videos.find((v) => !v.paused) || videos.find((v) => v.offsetWidth > 0) || videos[0] || null;
  const translated = document.getElementById('yousub-text-translated');
  const player = document.getElementById('movie_player');
  const drawer = document.getElementById('yousub-mobile-drawer');
  const translateBtn = document.getElementById('ys-drawer-translate-btn');
  return JSON.stringify({
    href: location.href,
    pill: progress
      ? {
          hidden: progress.classList.contains('yousub-progress-hidden'),
          text: progressText,
          label: progress.textContent,
          error: state === 'error',
        }
      : null,
    toasts: [...document.querySelectorAll('.yousub-status-msg')].map((toast) => ({
      id: toast.getAttribute('data-status-id'),
      type:
        [...toast.classList].find(
          (c) => c.startsWith('yousub-status-') && !/msg|dismissible|interactive/.test(c)
        ) || '',
      buttons: [...toast.querySelectorAll('button')].map((b) => b.textContent.trim()),
      text: toast.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
      inPortal: Boolean(toast.closest('#yousub-status-portal')),
      seen: toast.dataset.e2eSeen === '1',
    })),
    video: active
      ? {
          tag: active.dataset.e2eTag || null,
          paused: active.paused,
          time: Math.round(active.currentTime * 10) / 10,
          readyState: active.readyState,
          width: active.offsetWidth,
        }
      : null,
    videos: videos.map((v) => v.dataset.e2eTag || 'untagged'),
    ad: Boolean(player && player.classList.contains('ad-showing')),
    translatedChars: translated ? translated.textContent.trim().length : 0,
    fab: Boolean(document.getElementById('yousub-mobile-fab')),
    drawerOpen: drawer ? !drawer.classList.contains('hidden') : null,
    translateActive: translateBtn ? translateBtn.classList.contains('yousub-btn-active') : null,
  });
}

/**
 * Mark every toast that is on screen now. Input from adb reaches the page a moment after
 * `adb input tap` returns, so right after a tap the previous toast can still be there; a
 * marked toast is never taken for the result of the next action.
 */
export function pageMarkToasts() {
  const toasts = document.querySelectorAll('.yousub-status-msg');
  for (const toast of toasts) toast.dataset.e2eSeen = '1';
  return JSON.stringify({ marked: toasts.length });
}

/**
 * Tag every current <video> element (overwriting older tags), so a later replacement
 * can be detected: a replaced element shows up untagged.
 */
export function pageTagVideos(tag) {
  const videos = document.querySelectorAll('video');
  for (const video of videos) video.dataset.e2eTag = tag;
  return JSON.stringify({ tagged: videos.length });
}

/**
 * Find an element, measure it, and hit-test its center with elementFromPoint (which
 * honours pointer-events and stacking), so "visible but covered" is caught before a tap.
 * With click: true the element under the point is clicked (desktop runs).
 */
export function pageLocate({ selector, text, click }) {
  const describe = (node) =>
    node
      ? node.tagName.toLowerCase() +
        (node.id ? `#${node.id}` : '') +
        (typeof node.className === 'string' && node.className.trim()
          ? `.${node.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '')
      : null;
  const candidates = [...document.querySelectorAll(selector)].filter(
    (el) => text === undefined || text === null || el.textContent.trim() === text
  );
  const el =
    candidates.find((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) || candidates[0];
  if (!el) return JSON.stringify({ found: false, candidates: candidates.length });
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return JSON.stringify({ found: true, visible: false });
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  const hitIsTarget = Boolean(hit) && (hit === el || el.contains(hit));
  if (click && hitIsTarget) hit.click();
  return JSON.stringify({
    found: true,
    visible: true,
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    view: {
      dpr: window.devicePixelRatio,
      screenX: window.mozInnerScreenX || 0,
      screenY: window.mozInnerScreenY || 0,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    },
    hitIsTarget,
    clicked: Boolean(click && hitIsTarget),
    hit: describe(hit),
    target: describe(el),
  });
}

/** Start playback programmatically (desktop: autoplay is allowed in the test profile). */
export function pagePlay() {
  const video = document.querySelector('video');
  if (!video) return JSON.stringify({ ok: false, reason: 'no video' });
  const result = video.play();
  if (result && typeof result.catch === 'function') result.catch(() => {});
  return JSON.stringify({ ok: true });
}
