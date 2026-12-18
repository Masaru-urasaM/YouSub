import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { TextEncoder } from 'util';

if (!globalThis.TextEncoder) {
  globalThis.TextEncoder = TextEncoder;
}

const mockOverlay = {
  applyStyles: jest.fn(),
  resetLayout: jest.fn(),
  setTouchHandlesVisible: jest.fn((v) => Boolean(v)),
  areTouchHandlesVisible: jest.fn(() => false),
};

const mockPlaybackResume = {
  getCurrentState: jest.fn(),
  seekTo: jest.fn(() => Promise.resolve(true)),
  addCurrentBookmark: jest.fn(() => Promise.resolve({ videoId: 'vid-mob-1', bookmarks: [] })),
};

jest.unstable_mockModule('../../src/content/overlay.js', () => ({
  Overlay: mockOverlay,
}));
jest.unstable_mockModule('../../src/content/playback-resume.js', () => ({
  PlaybackResume: mockPlaybackResume,
}));

const { RESUME_STORAGE_KEY, RESUME_VIDEO_KEY_PREFIX } =
  await import('../../src/shared/constants.js');
const { PlaybackResumeStore } = await import('../../src/shared/playback-resume-store.js');
const { MobileDrawer, shouldShowMobileFab, MOBILE_FAB_POS_KEY } =
  await import('../../src/content/mobile-drawer.js');

async function flushMicrotasks(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('MobileDrawer & In-Page Control Pill (Phase 86)', () => {
  beforeEach(() => {
    jest.useRealTimers();
    chrome.storage.local.store = {};
    chrome.storage.sync.store = {};
    chrome.storage.onChanged._listeners = [];
    PlaybackResumeStore._resetInternalForTests();
    document.body.innerHTML = '';
    jest.clearAllMocks();

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: null,
    });
    window.history.replaceState({}, '', '/watch?v=vid-mob-1');
    mockOverlay.areTouchHandlesVisible.mockReturnValue(false);
    mockPlaybackResume.getCurrentState.mockResolvedValue({
      videoId: 'vid-mob-1',
      title: 'Long Audiobook Ch.1',
      currentTimeSec: 1200,
      durationSec: 7200,
      settings: { enabled: true },
      record: {
        videoId: 'vid-mob-1',
        title: 'Long Audiobook Ch.1',
        durationSec: 7200,
        lastTimeSec: 1200,
        lastInteractionTimeSec: 900,
        furthestTimeSec: 1500,
        bookmarks: [{ id: 'bm-1', timeSec: 600, label: 'Intro', createdAt: 1000 }],
        checkpoints: [{ timeSec: 1800, savedAt: 2000 }],
      },
    });
  });

  afterEach(() => {
    MobileDrawer.destroy();
    PlaybackResumeStore._resetInternalForTests();
    jest.useRealTimers();
  });

  test('shouldShowMobileFab detects m.youtube.com, touch viewports, and Desktop opt-in toggle', () => {
    expect(
      shouldShowMobileFab({
        hostname: 'm.youtube.com',
        matchMedia: () => ({ matches: false }),
        maxTouchPoints: 0,
        innerWidth: 400,
        showDesktopFab: false,
      })
    ).toBe(true);

    expect(
      shouldShowMobileFab({
        hostname: 'www.youtube.com',
        matchMedia: (q) => ({ matches: q.includes('pointer: coarse') }),
        maxTouchPoints: 5,
        innerWidth: 412,
        showDesktopFab: false,
      })
    ).toBe(true);

    expect(
      shouldShowMobileFab({
        hostname: 'www.youtube.com',
        matchMedia: () => ({ matches: false }),
        maxTouchPoints: 0,
        innerWidth: 1440,
        showDesktopFab: false,
      })
    ).toBe(false);

    expect(
      shouldShowMobileFab({
        hostname: 'www.youtube.com',
        matchMedia: () => ({ matches: false }),
        maxTouchPoints: 0,
        innerWidth: 1440,
        showDesktopFab: true,
      })
    ).toBe(true);
  });

  test('auto-dims pill after 3.5s, toggles bottom sheet on tap, and executes subtitle + appearance controls', async () => {
    jest.useFakeTimers();
    const onToggleTranslation = jest.fn();
    const onToggleDualMode = jest.fn();
    const onChangeTargetLang = jest.fn();
    const onOpenSettings = jest.fn();

    chrome.storage.local.store = {
      yousub_appearance: {
        fontSize: 1.5,
        fontColor: '#ffffff',
        bgOpacity: 0.25,
        posBottom: 40,
        showDesktopFab: true,
      },
      targetLang: 'vi',
      yousub_dual_mode: false,
    };

    MobileDrawer.init({
      onToggleTranslation,
      onToggleDualMode,
      onChangeTargetLang,
      onOpenSettings,
    });
    await MobileDrawer.onEnter('vid-mob-1');

    const fab = document.getElementById('yousub-mobile-fab');
    expect(fab).not.toBeNull();
    expect(fab.classList.contains('yousub-fab-dimmed')).toBe(false);

    jest.advanceTimersByTime(3600);
    expect(fab.classList.contains('yousub-fab-dimmed')).toBe(true);
    jest.useRealTimers();

    // Open drawer
    fab.click();
    await flushMicrotasks();
    const drawer = document.getElementById('yousub-mobile-drawer');
    expect(MobileDrawer.isOpen()).toBe(true);
    expect(drawer.classList.contains('hidden')).toBe(false);

    // Toggle translation ON
    document.getElementById('ys-drawer-translate-btn').click();
    expect(onToggleTranslation).toHaveBeenCalledWith(true, 'vi', 'vid-mob-1');
    expect(fab.classList.contains('yousub-fab-active')).toBe(true);
    await flushMicrotasks();

    // Toggle Dual Subtitles
    document.getElementById('ys-drawer-dual-btn').click();
    await flushMicrotasks();
    expect(onToggleDualMode).toHaveBeenCalledWith(true);
    expect(chrome.storage.local.store.yousub_dual_mode).toBe(true);

    // Change Target Language
    const langSel = document.getElementById('ys-drawer-lang-select');
    langSel.value = 'ja';
    langSel.dispatchEvent(new Event('change'));
    await flushMicrotasks();
    expect(onChangeTargetLang).toHaveBeenCalledWith('ja');
    expect(chrome.storage.local.store.targetLang).toBe('ja');

    // Increase font size (1.5 -> 1.6)
    document.getElementById('ys-drawer-font-inc').click();
    await flushMicrotasks();
    expect(chrome.storage.local.store.yousub_appearance.fontSize).toBe(1.6);
    expect(mockOverlay.applyStyles).toHaveBeenCalledWith(
      expect.objectContaining({ fontSize: 1.6 })
    );

    // Touch handles toggle & Reset Position
    document.getElementById('ys-drawer-touch-handles-btn').click();
    expect(mockOverlay.setTouchHandlesVisible).toHaveBeenCalledWith(true);

    document.getElementById('ys-drawer-reset-layout-btn').click();
    await flushMicrotasks();
    expect(mockOverlay.resetLayout).toHaveBeenCalled();

    // Open settings button
    document.getElementById('ys-drawer-settings-btn').click();
    expect(onOpenSettings).toHaveBeenCalled();
  });

  test('executes Resume pills, + Bookmark, remove bookmark, recent list, and hides active panel on Shorts', async () => {
    chrome.storage.local.store = {
      yousub_appearance: { showDesktopFab: true },
      [RESUME_STORAGE_KEY]: {
        'vid-mob-1': {
          videoId: 'vid-mob-1',
          title: 'Audiobook 1',
          durationSec: 3600,
          lastTimeSec: 1200,
          updatedAt: 5000,
          bookmarks: [{ id: 'bm-1', timeSec: 600, label: 'Intro', createdAt: 1000 }],
        },
        'vid-other-2': {
          videoId: 'vid-other-2',
          title: 'Audiobook 2',
          durationSec: 1800,
          lastTimeSec: 400,
          updatedAt: 4000,
        },
      },
    };

    await MobileDrawer.onEnter('vid-mob-1');
    MobileDrawer.open();
    await flushMicrotasks();

    // Linear Timeline renders chronologically on /watch (Start -> Active -> Last -> Furthest -> Checkpoint)
    const tlNodes = Array.from(
      document.querySelectorAll('#ys-drawer-timeline-tree .yousub-tl-node')
    );
    expect(tlNodes.map((n) => n.dataset.tlKind)).toEqual([
      'start',
      'active',
      'last',
      'furthest',
      'checkpoint',
    ]);
    tlNodes[2].click();
    await flushMicrotasks();
    expect(mockPlaybackResume.seekTo).toHaveBeenCalledWith(1200, { allowResetToZero: false });

    document.getElementById('ys-drawer-bookmark-btn').click();
    await flushMicrotasks();
    expect(mockPlaybackResume.addCurrentBookmark).toHaveBeenCalledWith('');

    // Delete bookmark bm-1
    const delBmBtn = document.querySelector('.yousub-drawer-bookmark-del');
    delBmBtn.click();
    await flushMicrotasks();
    const storedAfterDel = chrome.storage.local.store[`${RESUME_VIDEO_KEY_PREFIX}vid-mob-1`];
    expect(storedAfterDel.bookmarks).toEqual([]);

    // Navigate to Shorts: hides + Bookmark & quick pills while keeping Recent list
    window.history.replaceState({}, '', '/shorts/short123');
    await MobileDrawer.onEnter('short123');
    MobileDrawer.open();
    await flushMicrotasks();
    expect(document.getElementById('ys-drawer-bookmark-btn')).toBeNull();
    expect(document.querySelectorAll('.yousub-drawer-recent-row').length).toBeGreaterThanOrEqual(1);
  });

  test('supports edge vertical drag persistence and reparents into fullscreenElement', async () => {
    chrome.storage.local.store = { yousub_appearance: { showDesktopFab: true } };
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    await MobileDrawer.onEnter('vid-drag-1');
    const fab = document.getElementById('yousub-mobile-fab');

    const pointerEvt = (type, y) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      ev.clientY = y;
      ev.pointerId = 1;
      return ev;
    };

    fab.dispatchEvent(pointerEvt('pointerdown', 400));
    fab.dispatchEvent(pointerEvt('pointermove', 240)); // -160px = -20% (62% -> 42%)
    fab.dispatchEvent(pointerEvt('pointerup', 240));
    await flushMicrotasks();

    expect(MobileDrawer.isOpen()).toBe(false);
    expect(chrome.storage.local.store[MOBILE_FAB_POS_KEY].topPct).toBe(42);

    // Fullscreen reparenting
    const fsHost = document.createElement('div');
    document.body.appendChild(fsHost);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: fsHost });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(fsHost.contains(document.getElementById('yousub-mobile-fab-root'))).toBe(true);

    // Desktop opt-in toggle via storage.onChanged removes/adds pill cleanly
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ yousub_appearance: { newValue: { showDesktopFab: false } } }, 'local')
    );
    expect(MobileDrawer.isVisible()).toBe(false);

    MobileDrawer.onLeave();
    expect(document.getElementById('yousub-mobile-fab-root')).toBeNull();
  });

  test('respects yousub_feature_toggles inside MobileDrawer resume controls & addons', async () => {
    chrome.storage.local.store = {
      yousub_appearance: { showDesktopFab: true },
      yousub_feature_toggles: {
        resumeBookmarks: false,
        resumeQuickJumps: false,
        resumeCheckpoints: false,
        resumeAbLoop: false,
        resumeSleepTimer: false,
        resumeRecentHistory: false,
      },
      [RESUME_STORAGE_KEY]: {
        vid_ft_mob: {
          videoId: 'vid_ft_mob',
          lastTimeSec: 120,
          furthestTimeSec: 300,
          bookmarks: [{ id: 'b1', timeSec: 60, label: 'Ch1', createdAt: 1000 }],
          checkpoints: [{ timeSec: 180, savedAt: 2000 }],
        },
      },
    };
    mockPlaybackResume.getCurrentState.mockResolvedValue({
      videoId: 'vid_ft_mob',
      settings: { enabled: true },
      record: chrome.storage.local.store[RESUME_STORAGE_KEY].vid_ft_mob,
    });

    MobileDrawer.registerAddon('ab-loop', (host, ctx) => {
      if (ctx?.featureToggles?.resumeAbLoop === false) return;
      const d = document.createElement('div');
      d.id = 'ys-drawer-ab-addon';
      host.appendChild(d);
    });

    await MobileDrawer.onEnter('vid_ft_mob');
    MobileDrawer.open();
    await flushMicrotasks();

    expect(document.getElementById('ys-drawer-bookmark-btn')).toBeNull();
    expect(document.getElementById('ys-drawer-timeline')).toBeNull();
    expect(document.getElementById('ys-drawer-bookmarks')).toBeNull();
    expect(document.getElementById('ys-drawer-ab-addon')).toBeNull();
    expect(document.querySelector('.yousub-drawer-recent-row')).toBeNull();

    // Turning resumeQuickJumps back on restores Timeline even while resumeBookmarks stays OFF!
    chrome.storage.local.store.yousub_feature_toggles = {
      ...chrome.storage.local.store.yousub_feature_toggles,
      resumeQuickJumps: true,
    };
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn(
        {
          yousub_feature_toggles: {
            newValue: { ...chrome.storage.local.store.yousub_feature_toggles },
          },
        },
        'local'
      )
    );
    await flushMicrotasks();
    expect(document.getElementById('ys-drawer-timeline')).not.toBeNull();
    expect(document.getElementById('ys-drawer-bookmark-btn')).toBeNull();

    // Turning bookmark back on updates open drawer immediately via storage.onChanged
    chrome.storage.local.store.yousub_feature_toggles.resumeBookmarks = true;
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn(
        {
          yousub_feature_toggles: {
            newValue: { ...chrome.storage.local.store.yousub_feature_toggles },
          },
        },
        'local'
      )
    );
    await flushMicrotasks();
    expect(document.getElementById('ys-drawer-bookmark-btn')).not.toBeNull();
  });

  test('preserves bookmark input DOM & focus across 3s storage ticks and wires Source Mode, Shorts, and section reorder (Phase 97)', async () => {
    const onChangeSourceMode = jest.fn();
    chrome.storage.local.store = {
      yousub_appearance: { showDesktopFab: true, uiTheme: 'light' },
      yousub_api_keys: [{ provider: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaTest' }],
      yousub_panel_order_drawer: ['shorts', 'subs', 'resume', 'tools', 'recent'],
    };

    MobileDrawer.init({ onChangeSourceMode });
    await MobileDrawer.onEnter('vid-mob-1');
    MobileDrawer.open();
    await flushMicrotasks();

    // DarkReaderShield applied theme to #yousub-mobile-fab-root
    expect(document.getElementById('yousub-mobile-fab-root').getAttribute('data-ys-theme')).toBe(
      'light'
    );

    // Persisted section order applied + reset order button restores default order
    const sectionsHost = document.getElementById('ys-drawer-sections-host');
    expect(sectionsHost.firstElementChild.dataset.ysSection).toBe('shorts');
    document.getElementById('ys-drawer-reset-order-btn').click();
    await flushMicrotasks();
    expect(sectionsHost.firstElementChild.dataset.ysSection).toBe('subs');

    // Type inside #ys-drawer-bookmark-note and trigger a 3s playback progress storage tick:
    // the exact input node, value, and focus MUST be preserved (no full-DOM wipe!)
    const noteInput = document.getElementById('ys-drawer-bookmark-note');
    noteInput.focus();
    noteInput.value = 'Important quote';
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ [`${RESUME_VIDEO_KEY_PREFIX}vid-mob-1`]: { newValue: { lastTimeSec: 1205 } } }, 'local')
    );
    await flushMicrotasks();
    expect(document.getElementById('ys-drawer-bookmark-note')).toBe(noteInput);
    expect(noteInput.value).toBe('Important quote');
    expect(document.activeElement).toBe(noteInput);

    // Source mode 1-tap segmented chips inside Drawer
    const chipsGroup = document.getElementById('ys-drawer-source-chips');
    expect(chipsGroup).not.toBeNull();
    expect(document.getElementById('ys-drawer-source-select')).toBeNull();
    const transcriptChip = chipsGroup.querySelector('[data-source-mode="transcript_only"]');
    transcriptChip.click();
    await flushMicrotasks();
    expect(chrome.storage.local.store.yousub_source_mode).toBe('transcript_only');
    expect(onChangeSourceMode).toHaveBeenCalledWith('transcript_only');
    expect(transcriptChip.classList.contains('yousub-btn-on')).toBe(true);
    expect(transcriptChip.getAttribute('aria-pressed')).toBe('true');

    // Shorts Hide toggle + Shorts Quality selector inside Drawer
    const hideShorts = document.getElementById('ys-drawer-hide-shorts-toggle');
    hideShorts.checked = true;
    hideShorts.dispatchEvent(new Event('change'));
    await flushMicrotasks();
    expect(chrome.storage.local.store.yousub_hide_shorts).toBe(true);

    const shortsQuality = document.getElementById('ys-drawer-shorts-quality-select');
    shortsQuality.value = 'hd720';
    shortsQuality.dispatchEvent(new Event('change'));
    await flushMicrotasks();
    expect(chrome.storage.local.store.yousub_shorts_quality).toBe('hd720');

    // On /watch, open-as-watch button is hidden; on /shorts/<id>, it becomes visible
    expect(
      document.getElementById('ys-drawer-shorts-open-watch-btn').classList.contains('hidden')
    ).toBe(true);

    window.history.replaceState({}, '', '/shorts/shMob99');
    await MobileDrawer.onEnter('shMob99');
    MobileDrawer.open();
    await flushMicrotasks();
    expect(
      document.getElementById('ys-drawer-shorts-open-watch-btn').classList.contains('hidden')
    ).toBe(false);

    // Public setters, Escape close, font-dec, pos-slider, resume toggle, and storage live sync
    MobileDrawer.setTranslationActive(true);
    MobileDrawer.setDualMode(true);
    MobileDrawer.setSourceMode('ai_video');
    MobileDrawer.setBadgeText('5m');
    MobileDrawer.refresh();
    await flushMicrotasks();
    const aiChipAfterSetter = document.querySelector(
      '#ys-drawer-source-chips [data-source-mode="ai_video"]'
    );
    expect(aiChipAfterSetter.classList.contains('yousub-btn-on')).toBe(true);
    expect(aiChipAfterSetter.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.yousub-fab-badge').textContent).toBe('5m');

    document.getElementById('ys-drawer-font-dec').click();
    const posSlider = document.getElementById('ys-drawer-pos-slider');
    posSlider.value = '80';
    posSlider.dispatchEvent(new Event('input'));
    document.getElementById('ys-drawer-resume-toggle').click();
    await flushMicrotasks();
    expect(chrome.storage.local.store.yousub_appearance.posBottom).toBe(80);

    // Live storage.onChanged sync for source mode, shorts hide/quality, lang, dual, api keys
    Object.assign(chrome.storage.local.store, {
      targetLang: 'en',
      yousub_dual_mode: false,
      yousub_hide_shorts: false,
      yousub_shorts_quality: 'hd1080',
      yousub_source_mode: 'auto',
      yousub_api_keys: [],
    });
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn(
        {
          targetLang: { newValue: 'en' },
          yousub_dual_mode: { newValue: false },
          yousub_hide_shorts: { newValue: false },
          yousub_shorts_quality: { newValue: 'hd1080' },
          yousub_source_mode: { newValue: 'auto' },
          yousub_api_keys: { newValue: [] },
        },
        'local'
      )
    );
    await flushMicrotasks();
    expect(document.getElementById('ys-drawer-shorts-quality-select').value).toBe('hd1080');

    // Escape closes drawer; Hide Floating Pill tears down FAB
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(MobileDrawer.isOpen()).toBe(false);
    MobileDrawer.open();
    await flushMicrotasks();
    document.getElementById('ys-drawer-hide-fab-btn').click();
    expect(MobileDrawer.isVisible()).toBe(false);
  });

  test('renders Playback Timeline immediately at 0:02 on new videos and live-ticks every 1.5s while open', async () => {
    jest.useFakeTimers();
    chrome.storage.local.store = { yousub_appearance: { showDesktopFab: true } };
    let liveCurrent = 2;
    mockPlaybackResume.getCurrentState.mockImplementation(async () => ({
      videoId: 'vid-live-tick',
      title: 'New Episode',
      currentTimeSec: liveCurrent,
      durationSec: 10722,
      settings: { enabled: false }, // Even with Auto: OFF, Timeline stays live!
      record: null,
    }));

    await MobileDrawer.onEnter('vid-live-tick');
    MobileDrawer.open();
    await flushMicrotasks();

    // Timeline visible immediately at 0:02 (Start 0:00 + Current 0:02)
    expect(document.getElementById('ys-drawer-timeline')).not.toBeNull();
    let times = Array.from(
      document.querySelectorAll('#ys-drawer-timeline-tree .yousub-tl-time')
    ).map((el) => el.textContent);
    expect(times).toEqual(['0:00', '0:02']);

    // Video advances to 2:03:04 (7384s) while Drawer stays open -> 1.5s ticker updates Timeline!
    liveCurrent = 7384;
    await jest.advanceTimersByTimeAsync(1600);
    await flushMicrotasks();

    times = Array.from(document.querySelectorAll('#ys-drawer-timeline-tree .yousub-tl-time')).map(
      (el) => el.textContent
    );
    expect(times).toEqual(['0:00', '2:03:04']);

    MobileDrawer.close();
    mockPlaybackResume.getCurrentState.mockClear();
    await jest.advanceTimersByTimeAsync(3500);
    expect(mockPlaybackResume.getCurrentState).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  test('forwards i18n substitutions for popupTranslateTo so Mobile Drawer never renders "Translate to null"', async () => {
    const getMsgSpy = jest
      .spyOn(browser.i18n, 'getMessage')
      .mockImplementation((key, substitutions) => {
        if (key === 'popupTranslateTo') {
          const lang = Array.isArray(substitutions) ? substitutions[0] : substitutions;
          return `Translate to ${lang ?? 'null'}`;
        }
        return '';
      });

    try {
      chrome.storage.local.store = {
        yousub_appearance: { showDesktopFab: true },
        targetLang: 'vi',
      };

      await MobileDrawer.onEnter('vid-i18n-1');
      MobileDrawer.open();
      await flushMicrotasks();

      const btn = document.getElementById('ys-drawer-translate-btn');
      expect(btn.textContent).toBe('Translate to VIETNAMESE');
      expect(btn.textContent).not.toContain('null');
      expect(getMsgSpy).toHaveBeenCalledWith('popupTranslateTo', ['VIETNAMESE']);

      // Switching target language updates substitution cleanly
      const langSel = document.getElementById('ys-drawer-lang-select');
      langSel.value = 'ja';
      langSel.dispatchEvent(new Event('change'));
      await flushMicrotasks();
      expect(btn.textContent).toBe('Translate to JAPANESE');
      expect(getMsgSpy).toHaveBeenCalledWith('popupTranslateTo', ['JAPANESE']);
    } finally {
      getMsgSpy.mockRestore();
    }
  });

  test('recognizes provider "auto" Gemini keys and gates AI Video segmented chip availability', async () => {
    const onChangeSourceMode = jest.fn();
    chrome.storage.local.store = {
      yousub_appearance: { showDesktopFab: true },
      yousub_api_keys: [{ provider: 'auto', apiKey: 'AIzaSyAutoGeminiKey1234' }],
    };

    MobileDrawer.init({ onChangeSourceMode });
    await MobileDrawer.onEnter('vid-auto-gemini');
    MobileDrawer.open();
    await flushMicrotasks();

    const aiChip = document.querySelector('#ys-drawer-source-chips [data-source-mode="ai_video"]');
    expect(aiChip.disabled).toBe(false);
    expect(aiChip.getAttribute('aria-disabled')).toBe('false');

    // Clicking AI Video chip selects ephemeral mode without persisting to yousub_source_mode
    aiChip.click();
    await flushMicrotasks();
    expect(onChangeSourceMode).toHaveBeenCalledWith('ai_video');
    expect(aiChip.classList.contains('yousub-btn-on')).toBe(true);
    expect(chrome.storage.local.store.yousub_source_mode).toBeUndefined();

    // Non-Google 'auto' key disables AI Video chip and blocks clicks
    chrome.storage.local.store.yousub_api_keys = [
      { provider: 'auto', apiKey: 'sk-proj-openai123' },
    ];
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ yousub_api_keys: { newValue: chrome.storage.local.store.yousub_api_keys } }, 'local')
    );
    await flushMicrotasks();
    expect(aiChip.disabled).toBe(true);
    expect(aiChip.getAttribute('aria-disabled')).toBe('true');

    // Switch back to auto, then try clicking disabled AI Video chip
    document.querySelector('#ys-drawer-source-chips [data-source-mode="auto"]').click();
    await flushMicrotasks();
    onChangeSourceMode.mockClear();
    aiChip.click();
    await flushMicrotasks();
    expect(onChangeSourceMode).not.toHaveBeenCalled();
  });

  test('skips live-sync while a <select> is focused and emits zero redundant DOM mutations across live ticks', async () => {
    jest.useFakeTimers();
    let sleepState = { active: false, badgeText: '', totalSec: 0 };
    mockPlaybackResume.getSleepTimerState = jest.fn(() => sleepState);
    mockPlaybackResume.getLoopState = jest.fn(() => ({
      active: false,
      pointA: null,
      pointB: null,
    }));

    const addonRenderSpy = jest.fn((host) => {
      const chip = document.createElement('span');
      chip.id = 'ys-test-sleep-chip';
      chip.textContent = sleepState.active ? `Sleep ${sleepState.badgeText}` : 'Sleep Off';
      host.appendChild(chip);
    });
    MobileDrawer.registerAddon('sleep-timer', addonRenderSpy);

    chrome.storage.local.store = {
      yousub_appearance: { showDesktopFab: true },
      targetLang: 'vi',
      yousub_shorts_quality: 'hd720',
      yousub_api_keys: [{ provider: 'google', apiKey: 'AIzaTestKey' }],
    };

    await MobileDrawer.onEnter('vid-focus-guard');
    MobileDrawer.open();
    await flushMicrotasks();
    expect(addonRenderSpy).toHaveBeenCalledTimes(1);

    // Focus-guard: focusing a <select> inside drawer pauses 1.5s live-sync ticks
    const langSel = document.getElementById('ys-drawer-lang-select');
    langSel.focus();
    expect(document.activeElement).toBe(langSel);
    mockPlaybackResume.getCurrentState.mockClear();
    await jest.advanceTimersByTimeAsync(3200);
    await flushMicrotasks();
    expect(mockPlaybackResume.getCurrentState).not.toHaveBeenCalled();

    // Direct storage change while langSel is focused must NOT clobber its value
    chrome.storage.local.store.targetLang = 'ja';
    chrome.storage.onChanged._listeners.forEach((fn) =>
      fn({ targetLang: { newValue: 'ja' } }, 'local')
    );
    await flushMicrotasks();
    expect(langSel.value).toBe('vi');

    // Blur select and verify live ticks cause ZERO redundant DOM mutations in subs/shorts/addons
    langSel.blur();
    await jest.advanceTimersByTimeAsync(1600);
    await flushMicrotasks();
    expect(langSel.value).toBe('ja');

    const subsCard = document.getElementById('ys-drawer-subs');
    const shortsCard = document.getElementById('ys-drawer-shorts');
    const addonHost = document.getElementById('ys-drawer-addons');
    const mutations = [];
    const mo = new MutationObserver((records) => mutations.push(...records));
    mo.observe(subsCard, { attributes: true, childList: true, subtree: true, characterData: true });
    mo.observe(shortsCard, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    mo.observe(addonHost, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });

    addonRenderSpy.mockClear();
    await jest.advanceTimersByTimeAsync(3200);
    await flushMicrotasks();
    mo.disconnect();

    expect(addonRenderSpy).not.toHaveBeenCalled();
    expect(mutations).toHaveLength(0);

    // Changing Sleep Timer state invalidates tools signature and re-renders addon cleanly
    sleepState = { active: true, badgeText: '15m', totalSec: 900 };
    await jest.advanceTimersByTimeAsync(1600);
    await flushMicrotasks();
    expect(addonRenderSpy).toHaveBeenCalledTimes(1);
    expect(document.getElementById('ys-test-sleep-chip').textContent).toBe('Sleep 15m');

    delete mockPlaybackResume.getSleepTimerState;
    delete mockPlaybackResume.getLoopState;
    jest.useRealTimers();
  });
});
