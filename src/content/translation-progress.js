/**
 * Translation progress on the player (Decision 43): a thin track just above YouTube's
 * progress bar shows which stretches of the video have their translation, and one line of
 * small text at its right end names the model. Nothing is drawn near the subtitles and
 * nothing here can be tapped (pointer-events: none).
 */
import { isAdPlaying } from './ad-state.js';

// The status hides itself after a terminal stage. It is not interactive, so an error must
// not stay forever either; Retry and close live in the error toast (Decision 33).
export const PROGRESS_DONE_HIDE_MS = 2500;
export const PROGRESS_ERROR_HIDE_MS = 8000;

const TRACK_HEIGHT_PX = 6; // same as .yousub-progress-track in overlay.css
const TRACK_GAP_PX = 3;
const PART_GAP_PX = 4;
const LABEL_GAP_PX = 5;
const LABEL_SIDE_PX = 12;

// The line inside the player that shows the playback position (desktop).
const PROGRESS_BAR_SELECTORS = ['.ytp-progress-list', '.ytp-progress-bar'];
// m.youtube.com draws its own controls next to the player and shows them after a tap.
const MOBILE_PROGRESS_BAR_SELECTOR = '#player-control-overlay .ytProgressBarLineHost';
// It rebuilds them without telling, so the position is checked while the status is shown.
const FOLLOW_INTERVAL_MS = 300;
const CONTROLS_HIDDEN_CLASSES = ['ytp-autohide', 'ytp-autohide-active', 'ytp-hide-controls'];

const STATUS_CLASS = Object.freeze({
  DONE: 'done',
  IN_FLIGHT: 'active',
  FAILED: 'failed',
});

function msg(key, fallback, substitution) {
  const root =
    typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  try {
    const text = root?.i18n?.getMessage(key, substitution ? [substitution] : undefined);
    if (text) return text;
  } catch {
    /* outside the extension runtime */
  }
  return fallback;
}

/** "openai/gpt-oss-120b" -> "gpt-oss-120b" */
export function shortModelName(model) {
  const name = String(model || '').trim();
  if (!name || name === 'unknown' || name === 'auto') return '';
  return name.split('/').pop();
}

/**
 * What the status has to say about a telemetry snapshot (pure).
 * @param {object} snapshot PipelineTelemetry snapshot
 * @returns {{state: 'preparing'|'translating'|'done'|'error', model: string, percent: number,
 *   cues: number, cached: boolean}|null} null: nothing to show
 */
export function describeProgress(snapshot) {
  if (!snapshot) return null;
  const batches = Array.isArray(snapshot.batches) ? snapshot.batches : [];
  const doneBatches = batches.filter((b) => b.status === 'DONE').length;
  const active = batches.find((b) => b.status === 'IN_FLIGHT');
  // Gemini works on request: nothing is under way until the first part is asked for.
  if (snapshot.mode === 'gemini-video' && !batches.length && snapshot.stage !== 'ERROR')
    return null;
  const model = shortModelName(active?.model || snapshot.router?.activeModel);
  const total = Number(snapshot.sink?.totalCues) || 0;
  const cues = Number(snapshot.sink?.syncedCues) || 0;
  // D24: lines of unfinished batches that are on screen already (also after a failed try).
  const shownLines = batches.reduce(
    (sum, b) => sum + (b.status === 'DONE' ? 0 : Number(b.shownLines) || 0),
    0
  );
  const share =
    snapshot.mode !== 'gemini-video' && total > 0
      ? (cues + shownLines) / total
      : batches.length
        ? doneBatches / batches.length
        : 0;
  const base = {
    model,
    percent: Math.max(0, Math.min(100, Math.floor(share * 100))),
    cues,
    cached: snapshot.mode === 'cache',
  };
  if (snapshot.stage === 'ERROR') return { ...base, state: 'error' };
  if (snapshot.stage === 'COMPLETE') {
    // Gemini transcribes only as far as the user watches: a finished part is not the end.
    const partOnly = snapshot.mode === 'gemini-video' && doneBatches < batches.length;
    return partOnly ? null : { ...base, state: 'done', percent: 100 };
  }
  return { ...base, state: model && batches.length ? 'translating' : 'preparing' };
}

/**
 * The stretches of the track in percent of the video (pure). A part reaches up to the start
 * of the next one, so silence between two parts leaves no hole.
 * @param {Array<object>} batches telemetry batches with startMs / endMs / status
 * @param {number} durationSec duration of the video; 0 when it is not known
 */
export function buildSegments(batches, durationSec) {
  const parts = (Array.isArray(batches) ? batches : [])
    .filter((b) => b && Number.isFinite(b.startMs))
    .sort((a, b) => a.startMs - b.startMs);
  if (!parts.length) return [];
  const lastEndMs = Math.max(...parts.map((b) => Number(b.endMs) || b.startMs));
  const totalMs = durationSec > 0 ? durationSec * 1000 : lastEndMs;
  if (!(totalMs > 0)) return [];
  const pct = (ms) => Math.max(0, Math.min(100, (ms / totalMs) * 100));
  return parts
    .map((b, i) => {
      const start = i === 0 ? 0 : pct(b.startMs);
      const end = i === parts.length - 1 ? 100 : pct(parts[i + 1].startMs);
      const lineCount = b.endLine - b.startLine + 1;
      const filled =
        b.status === 'IN_FLIGHT' && lineCount > 0 ? (b.shownLines || 0) / lineCount : 0;
      return {
        start,
        width: Math.max(0, end - start),
        status: STATUS_CLASS[b.status] || '',
        filled: Math.round(Math.min(1, filled) * 100),
      };
    })
    .filter((s) => s.width > 0);
}

function labelFor({ state, model, cached }) {
  if (state === 'error') return msg('playerProgressStopped', 'Translation stopped');
  if (state === 'done' && cached) return msg('playerProgressCached', 'Translation from cache');
  if (state === 'done') {
    return model
      ? msg('playerProgressDone', `Translated with ${model}`, model)
      : msg('playerProgressDoneShort', 'Translated');
  }
  if (state === 'translating') {
    return msg('playerProgressTranslating', `Translating with ${model}`, model);
  }
  return msg('playerProgressPreparing', 'Preparing subtitles');
}

/**
 * @param {HTMLElement} playerElement
 * @param {{onMove?: () => void}} [options]
 */
export function createTranslationProgress(playerElement, { onMove = null } = {}) {
  const el = (tag, className) => {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  };
  const root = el('div', 'yousub-progress yousub-progress-hidden');
  root.id = 'yousub-progress';
  const track = el('div', 'yousub-progress-track');
  const label = el('div', 'yousub-progress-label');
  const text = el('span', 'yousub-progress-text');
  text.setAttribute('aria-live', 'polite');
  // Not announced: a screen reader would read every single percent.
  const percent = el('span', 'yousub-progress-percent');
  percent.setAttribute('aria-hidden', 'true');
  label.append(text, percent);
  root.append(track, label);
  playerElement.appendChild(root);

  let batches = [];
  let shown = null;
  let hideTimer = null;
  let drawnTrack = '';
  let followTimer = null;
  let atTop = false;
  let lastPlace = 'hidden';

  const clearHideTimer = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  };

  const stopFollowing = () => {
    clearInterval(followTimer);
    followTimer = null;
  };

  /** Tell the overlay when the text moved, came or went: a wide subtitle stays clear of it. */
  function reportMove(where) {
    if (where === lastPlace) return;
    lastPlace = where;
    onMove?.();
  }

  /** The part of a running batch whose lines are already on screen. */
  function setFill(node, { status, filled }) {
    if (status !== 'active') return;
    const fill = node.firstElementChild || node.appendChild(el('i', 'yousub-progress-fill'));
    fill.style.width = `${filled}%`;
  }

  function drawTrack() {
    const video = playerElement.querySelector('video');
    const duration = Number(video?.duration);
    let segments = buildSegments(batches, Number.isFinite(duration) ? duration : 0);
    if (!segments.length) segments = [{ start: 0, width: 100, status: '', filled: 0 }];
    if (shown?.state === 'done') segments = segments.map((s) => ({ ...s, status: 'done' }));
    if (shown?.state === 'error') {
      // Nothing works on it any more: this is where the translation stopped.
      segments = segments.map((s) => (s.status === 'active' ? { ...s, status: 'failed' } : s));
    }
    const pxPerPercent = playerElement.getBoundingClientRect().width / 100;
    // A long video has many narrow blocks: the gap must not eat them.
    segments = segments.map((s) => ({
      ...s,
      gap:
        s.start + s.width < 99.999
          ? Math.min(PART_GAP_PX, Math.floor((s.width * pxPerPercent) / 4))
          : 0,
    }));
    // A block that only fills up keeps its element, so its light goes on without a jump.
    const signature = JSON.stringify(segments.map((s) => ({ ...s, filled: 0 })));
    if (signature === drawnTrack) {
      segments.forEach((s, i) => setFill(track.children[i], s));
      return;
    }
    drawnTrack = signature;
    track.textContent = '';
    for (const segment of segments) {
      const node = el('i', `yousub-progress-part ${segment.status}`.trim());
      node.style.left = `${segment.start.toFixed(3)}%`;
      node.style.width = `calc(${segment.width.toFixed(3)}% - ${segment.gap}px)`;
      setFill(node, segment);
      track.appendChild(node);
    }
  }

  /** Where YouTube's progress bar is inside the player; null while it is not on screen. */
  function findProgressBar() {
    const player = playerElement.getBoundingClientRect();
    const candidates = [];
    if (!CONTROLS_HIDDEN_CLASSES.some((c) => playerElement.classList.contains(c))) {
      for (const selector of PROGRESS_BAR_SELECTORS) {
        candidates.push([...playerElement.querySelectorAll(selector)]);
      }
    }
    candidates.push(
      [...document.querySelectorAll(MOBILE_PROGRESS_BAR_SELECTOR)].filter(
        (node) => getComputedStyle(node).visibility !== 'hidden'
      )
    );
    for (const nodes of candidates) {
      // One list per chapter: together they span the whole bar.
      const rects = nodes
        .map((node) => node.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      return {
        left: Math.min(...rects.map((r) => r.left)) - player.left,
        right: player.right - Math.max(...rects.map((r) => r.right)),
        bottom: player.bottom - Math.min(...rects.map((r) => r.top)) + TRACK_GAP_PX,
      };
    }
    return null;
  }

  /** Follow the player: its progress bar, hidden controls, full screen, ads. */
  function place() {
    if (!shown) return;
    // An ad has its own bar and its Skip button in this corner.
    const ad = isAdPlaying(playerElement.querySelector('video'));
    root.classList.toggle('yousub-progress-hidden', ad);
    if (ad) {
      reportMove('hidden');
      return;
    }
    drawTrack();

    // A Short has its title, channel and own bar at the bottom; its top edge is free.
    atTop = location.pathname.startsWith('/shorts/');
    const bar = atTop ? null : findProgressBar();
    const { left, right, bottom } = bar || { left: 0, right: 0, bottom: 0 };
    const [edge, otherEdge] = atTop ? ['top', 'bottom'] : ['bottom', 'top'];
    track.style.left = `${Math.round(left)}px`;
    track.style.right = `${Math.round(right)}px`;
    track.style[edge] = `${Math.round(bottom)}px`;
    track.style[otherEdge] = 'auto';
    label.style.right = `${Math.round(Math.max(right, LABEL_SIDE_PX))}px`;
    label.style[edge] = `${Math.round(bottom) + TRACK_HEIGHT_PX + LABEL_GAP_PX}px`;
    label.style[otherEdge] = 'auto';
    reportMove(`${edge} ${label.style[edge]} ${label.style.right}`);
  }

  function hide() {
    clearHideTimer();
    stopFollowing();
    shown = null;
    root.classList.add('yousub-progress-hidden');
    delete root.dataset.state;
    reportMove('hidden');
  }

  function render(snapshot) {
    const next = describeProgress(snapshot);
    if (!next) {
      hide();
      return;
    }
    clearHideTimer();
    shown = next;
    batches = snapshot.batches || [];
    root.dataset.state = next.state;
    root.dataset.cues = String(next.cues || snapshot.coalescer?.coalescedCount || 0);
    root.dataset.cached = String(next.cached);
    const words = labelFor(next);
    if (text.textContent !== words) text.textContent = words;
    percent.textContent =
      next.state === 'translating' && next.percent > 0 ? ` · ${next.percent}%` : '';
    place();
    if (!followTimer) followTimer = setInterval(place, FOLLOW_INTERVAL_MS);
    if (next.state === 'done') hideTimer = setTimeout(hide, PROGRESS_DONE_HIDE_MS);
    if (next.state === 'error') hideTimer = setTimeout(hide, PROGRESS_ERROR_HIDE_MS);
  }

  /** The label's box while it is on screen, so that a wide subtitle can stay clear of it. */
  function getLabelRect() {
    if (!shown || atTop || root.classList.contains('yousub-progress-hidden')) return null;
    const rect = label.getBoundingClientRect();
    return rect.width > 0 ? rect : null;
  }

  // The duration changes when an ad ends or the player loads the video late.
  const onMedia = () => place();
  playerElement.addEventListener('durationchange', onMedia, true);

  return {
    element: root,
    render,
    place,
    hide,
    getLabelRect,
    destroy() {
      clearHideTimer();
      stopFollowing();
      playerElement.removeEventListener('durationchange', onMedia, true);
      root.remove();
    },
  };
}
