import '../shared/libs/browser-polyfill.js';
import {
  RESUME_STORAGE_KEY,
  RESUME_VIDEO_KEY_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_SYNC_KEY,
} from '../shared/constants.js';
import { PlaybackResumeStore, formatTimestamp } from '../shared/playback-resume-store.js';
import { createIcon } from '../shared/ui-icons.js';
import { Logger } from '../shared/logger.js';
import { getConfirmModalEls, resolveOptionsMsg, showConfirmModal } from './options-modal.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

export function buildWatchUrl(videoId, timeSec = 0) {
  const t = Math.max(0, Math.floor(Number(timeSec) || 0));
  const suffix = t > 0 ? `&t=${t}s` : '';
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${suffix}`;
}

export function filterBookmarkedVideos(records, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return records;
  return records.filter((rec) => {
    if ((rec.title || '').toLowerCase().includes(q)) return true;
    if ((rec.channelName || '').toLowerCase().includes(q)) return true;
    if ((rec.videoId || '').toLowerCase().includes(q)) return true;
    return rec.bookmarks.some((bm) => (bm.label || '').toLowerCase().includes(q));
  });
}

async function openUrl(url) {
  try {
    if (browser.tabs?.create) {
      await browser.tabs.create({ url });
      return;
    }
  } catch (err) {
    Logger.warn('OptionsBookmarks', 'tabs.create failed, falling back', { error: err?.message });
  }
  window.open(url, '_blank', 'noopener');
}

export async function initBookmarksTab(i18nFn, saveIndicatorCallback) {
  const listEl = document.getElementById('bookmarks-list');
  if (!listEl) return null;
  const searchInput = document.getElementById('bookmarks-search');
  const countEl = document.getElementById('bookmarks-count');
  const clearAllBtn = document.getElementById('bookmarks-clear-all-btn');
  const modalEls = getConfirmModalEls();
  const msg = (key, fallback) => resolveOptionsMsg(i18nFn, key, fallback);

  let allRecords = [];

  function renderBookmarkRow(rec, bm) {
    const row = createEl('li', 'bm-row');

    const jumpBtn = createEl('button', 'bm-jump');
    jumpBtn.type = 'button';
    jumpBtn.title = buildWatchUrl(rec.videoId, bm.timeSec);
    jumpBtn.appendChild(createEl('span', 'bm-time', formatTimestamp(bm.timeSec)));
    jumpBtn.appendChild(createEl('span', 'bm-label', bm.label || ''));
    jumpBtn.addEventListener('click', () => openUrl(buildWatchUrl(rec.videoId, bm.timeSec)));

    const editBtn = createEl('button', 'bm-icon-btn');
    editBtn.type = 'button';
    editBtn.setAttribute('aria-label', `Edit bookmark ${bm.label || ''}`.trim());
    editBtn.appendChild(createIcon('edit', { size: 14 }));
    editBtn.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'bm-edit-input';
      inp.maxLength = 80;
      inp.value = bm.label || '';
      const commit = async () => {
        await PlaybackResumeStore.updateBookmarkLabel(rec.videoId, bm.id, inp.value);
        await refresh();
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') render();
      });
      const saveBtn = createEl('button', 'bm-icon-btn');
      saveBtn.type = 'button';
      saveBtn.setAttribute('aria-label', 'Save bookmark');
      saveBtn.appendChild(createIcon('check', { size: 14 }));
      saveBtn.addEventListener('click', commit);
      row.replaceChildren(createEl('span', 'bm-time', formatTimestamp(bm.timeSec)), inp, saveBtn);
      inp.focus();
    });

    const delBtn = createEl('button', 'bm-icon-btn bm-del');
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', `Remove bookmark ${bm.label || ''}`.trim());
    delBtn.appendChild(createIcon('close', { size: 14 }));
    delBtn.addEventListener('click', async () => {
      await PlaybackResumeStore.removeBookmark(rec.videoId, bm.id);
      await refresh();
    });

    row.append(jumpBtn, editBtn, delBtn);
    return row;
  }

  function renderVideoCard(rec) {
    const card = createEl('div', 'card bm-video-card');
    card.dataset.videoId = rec.videoId;

    const header = createEl('div', 'bm-video-header');
    const titleLink = createEl('a', 'bm-video-title', rec.title || rec.videoId);
    titleLink.href = buildWatchUrl(rec.videoId);
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';

    const metaParts = [];
    if (rec.channelName) metaParts.push(rec.channelName);
    if (rec.durationSec > 0) metaParts.push(formatTimestamp(rec.durationSec));
    metaParts.push(`${rec.bookmarks.length} ${msg('optionsBookmarksCountUnit', 'bookmark(s)')}`);
    const meta = createEl('div', 'bm-video-meta', metaParts.join(' · '));

    const info = createEl('div', 'bm-video-info');
    info.append(titleLink, meta);
    header.appendChild(info);

    const list = createEl('ul', 'bm-list');
    for (const bm of rec.bookmarks) {
      list.appendChild(renderBookmarkRow(rec, bm));
    }

    card.append(header, list);
    return card;
  }

  function render() {
    const filtered = filterBookmarkedVideos(allRecords, searchInput?.value);
    const totalBm = allRecords.reduce((sum, r) => sum + r.bookmarks.length, 0);
    if (countEl) {
      countEl.textContent = `${allRecords.length} ${msg('optionsBookmarksVideosUnit', 'videos')} · ${totalBm} ${msg('optionsBookmarksCountUnit', 'bookmark(s)')}`;
    }
    if (clearAllBtn) {
      clearAllBtn.disabled = totalBm === 0;
    }

    listEl.replaceChildren();
    if (filtered.length === 0) {
      const text = allRecords.length
        ? msg('optionsBookmarksNoMatch', 'No bookmarks match your search.')
        : msg(
            'optionsBookmarksEmpty',
            'No bookmarks yet. Use "+ Bookmark" in the popup or mobile drawer while watching a video.'
          );
      listEl.appendChild(createEl('div', 'card bm-empty', text));
      return;
    }
    for (const rec of filtered) {
      listEl.appendChild(renderVideoCard(rec));
    }
  }

  async function refresh() {
    try {
      allRecords = await PlaybackResumeStore.listBookmarkedVideos();
    } catch (err) {
      Logger.warn('OptionsBookmarks', 'Failed to load bookmarks', { error: err?.message });
      allRecords = [];
    }
    render();
  }

  if (searchInput) {
    searchInput.addEventListener('input', render);
  }

  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', () => {
      const title = msg('optionsResumeClearBookmarksConfirmTitle', 'Clear All Bookmarks');
      const message = msg(
        'optionsResumeClearBookmarksConfirmMsg',
        'Delete all saved video bookmarks? Your watch history positions will be kept.'
      );
      showConfirmModal(modalEls, title, message, async () => {
        await PlaybackResumeStore.clearAllBookmarks();
        await refresh();
        if (typeof saveIndicatorCallback === 'function') {
          saveIndicatorCallback();
        }
      });
    });
  }

  const onStorageChanged = (changes, area) => {
    if (area !== 'local' && area !== 'sync') return;
    if (!changes) return;
    const indexOrSyncChanged =
      RESUME_INDEX_KEY in changes || RESUME_STORAGE_KEY in changes || RESUME_SYNC_KEY in changes;
    const bookmarkVideoChanged = Object.entries(changes).some(([key, delta]) => {
      if (!key.startsWith(RESUME_VIDEO_KEY_PREFIX)) return false;
      const oldBms = Array.isArray(delta?.oldValue?.bookmarks) ? delta.oldValue.bookmarks : [];
      const newBms = Array.isArray(delta?.newValue?.bookmarks) ? delta.newValue.bookmarks : [];
      return JSON.stringify(oldBms) !== JSON.stringify(newBms);
    });
    if (indexOrSyncChanged || bookmarkVideoChanged) {
      refresh().catch(() => {});
    }
  };
  if (browser.storage?.onChanged?.addListener) {
    browser.storage.onChanged.addListener(onStorageChanged);
  }

  await refresh();

  return {
    refresh,
    destroy() {
      if (browser.storage?.onChanged?.removeListener) {
        try {
          browser.storage.onChanged.removeListener(onStorageChanged);
        } catch {
          // Ignore
        }
      }
    },
  };
}
