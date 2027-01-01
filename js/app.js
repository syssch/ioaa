(function () {
  'use strict';

  const DATA = window.IOAA_DATA;
  if (!DATA || !Array.isArray(DATA.modules)) return;

  const STORAGE_WATCHED = 'ioaa_watched_v1';
  const STORAGE_LAST = 'ioaa_last_video_v1';
  const SITE_SHORT = 'IOAA';

  // Flatten all lessons in course order for seamless prev/next navigation
  const ALL_VIDEOS = [];
  const VIDEO_BY_ID = new Map();
  const VIDEO_BY_YT_ID = new Map();
  const MODULE_BY_CODE = new Map();
  const NOTES_BY_PDF = new Map();

  DATA.modules.forEach((mod, modIdx) => {
    MODULE_BY_CODE.set(mod.code, mod);
    const pdfUrl = mod.notes && mod.notes.pdf;
    if (pdfUrl) {
      if (NOTES_BY_PDF.has(pdfUrl)) {
        const item = NOTES_BY_PDF.get(pdfUrl);
        item.codes.push(mod.code);
        if (!item.moduleCodes.includes(mod.code)) item.moduleCodes.push(mod.code);
        item.videoCount += mod.videos.length;
      } else {
        NOTES_BY_PDF.set(pdfUrl, {
          code: mod.code,
          codes: [mod.code],
          moduleCodes: [mod.code],
          title: (mod.notes && mod.notes.title) || `${mod.title} — Teaching Notes`,
          notes: mod.notes,
          track: mod.track,
          videoCount: mod.videos.length,
        });
      }
    }
    mod.videos.forEach((vid, epIdx) => {
      const entry = {
        ...vid,
        moduleCode: mod.code,
        moduleTitle: mod.title,
        moduleTrack: mod.track,
        moduleNotes: mod.notes || null,
        playlistId: mod.playlistId,
        playlistUrl: mod.playlistUrl,
        globalIndex: ALL_VIDEOS.length,
        moduleIndex: modIdx,
        epIndex: epIdx,
      };
      ALL_VIDEOS.push(entry);
      VIDEO_BY_ID.set(vid.id, entry);
      if (vid.youtubeId) VIDEO_BY_YT_ID.set(vid.youtubeId, entry);
    });
  });

  const ALL_NOTES = [...NOTES_BY_PDF.values()].map((item) => ({
    ...item,
    code: item.codes.length > 1 ? `${item.codes[0]}–${item.codes[item.codes.length - 1]}` : item.codes[0],
    hasVideos: true,
  }));

  // State
  let watchedSet = loadWatched();
  let lastVideoId = loadLastVideo();
  let activeVideoId = null;
  let activeModuleCode = 'ALL';
  let searchQuery = '';
  let unwatchedOnly = false;
  let copyTimer = null;

  // YouTube IFrame Player API state
  let ytApiState = 'idle'; // 'idle' | 'loading' | 'ready' | 'failed'
  let ytPlayer = null;
  let ytPlayerReady = false;
  let pendingLoad = null;
  let lastEndedVideoId = null;
  let ytFallbackTimer = null;

  // DOM references
  const els = {
    heroStats: document.getElementById('hero-stats'),
    searchInput: document.getElementById('search-input'),
    progressCount: document.getElementById('progress-count'),
    progressFill: document.getElementById('progress-fill'),
    progressBarWrap: document.getElementById('progress-bar-wrap'),
    btnResume: document.getElementById('btn-resume'),
    btnResumeLabel: document.getElementById('btn-resume-label'),
    btnResetProgress: document.getElementById('btn-reset-progress'),
    moduleNav: document.getElementById('module-nav'),
    viewSegment: document.getElementById('view-segment'),
    btnTopicsMenu: document.getElementById('btn-topics-menu'),
    topicsTriggerBadge: document.getElementById('topics-trigger-badge'),
    topicsTriggerLabel: document.getElementById('topics-trigger-label'),
    topicsDrawer: document.getElementById('topics-drawer'),
    topicsDrawerHint: document.getElementById('topics-drawer-hint'),
    btnCloseTopics: document.getElementById('btn-close-topics'),
    topicsGrid: document.getElementById('topics-grid'),
    moduleTabs: document.getElementById('module-tabs'),
    btnUnwatchedOnly: document.getElementById('btn-unwatched-only'),
    theaterSection: document.getElementById('theater-section'),
    theaterBreadcrumb: document.getElementById('theater-breadcrumb'),
    btnCloseTheater: document.getElementById('btn-close-theater'),
    playerFrame: document.getElementById('player-frame'),
    playerSlot: document.getElementById('player-slot'),
    youtubePlayer: document.getElementById('youtube-player'),
    videoPending: document.getElementById('video-pending'),
    videoPendingPoster: document.getElementById('video-pending-poster'),
    videoPendingKicker: document.getElementById('video-pending-kicker'),
    videoPendingTitle: document.getElementById('video-pending-title'),
    videoPendingDesc: document.getElementById('video-pending-desc'),
    videoPendingActions: document.getElementById('video-pending-actions'),
    npCode: document.getElementById('np-code'),
    npEp: document.getElementById('np-ep'),
    npDuration: document.getElementById('np-duration'),
    npTitle: document.getElementById('np-title'),
    btnMarkWatched: document.getElementById('btn-mark-watched'),
    btnMarkWatchedLabel: document.getElementById('btn-mark-watched-label'),
    btnNote: document.getElementById('btn-note'),
    btnCopyLink: document.getElementById('btn-copy-link'),
    btnCopyLinkLabel: document.getElementById('btn-copy-link-label'),
    btnOpenVideo: document.getElementById('btn-open-video'),
    btnOpenVideoLabel: document.getElementById('btn-open-video-label'),
    btnPrevEp: document.getElementById('btn-prev-ep'),
    prevEpName: document.getElementById('prev-ep-name'),
    btnNextEp: document.getElementById('btn-next-ep'),
    nextEpName: document.getElementById('next-ep-name'),
    queueTitle: document.getElementById('queue-title'),
    queueSubtitle: document.getElementById('queue-subtitle'),
    queueYtLink: document.getElementById('queue-yt-link'),
    queueList: document.getElementById('queue-list'),
    hostingNotice: document.getElementById('hosting-notice'),
    hostingNoticeText: document.getElementById('hosting-notice-text'),
    activeFilterBanner: document.getElementById('active-filter-banner'),
    activeFilterText: document.getElementById('active-filter-text'),
    btnClearFilters: document.getElementById('btn-clear-filters'),
    modulesContainer: document.getElementById('modules-container'),
    notesLibrarySection: document.getElementById('notes-library-section'),
    emptyState: document.getElementById('empty-state'),
    btnEmptyReset: document.getElementById('btn-empty-reset'),
    brandHome: document.getElementById('brand-home'),
  };

  function loadWatched() {
    try {
      const raw = localStorage.getItem(STORAGE_WATCHED);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((id) => VIDEO_BY_ID.has(id)) : []);
    } catch {
      return new Set();
    }
  }

  function saveWatched() {
    try {
      localStorage.setItem(STORAGE_WATCHED, JSON.stringify([...watchedSet]));
    } catch {
      // ignore storage quota / private mode errors
    }
  }

  function loadLastVideo() {
    try {
      const id = localStorage.getItem(STORAGE_LAST);
      return id && VIDEO_BY_ID.has(id) ? id : null;
    } catch {
      return null;
    }
  }

  function saveLastVideo(id) {
    lastVideoId = id;
    try {
      if (id) localStorage.setItem(STORAGE_LAST, id);
      else localStorage.removeItem(STORAGE_LAST);
    } catch {
      // ignore
    }
  }

  function formatDurationTotal(seconds) {
    const mins = Math.round(seconds / 60);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  function padEp(n) {
    return String(n).padStart(2, '0');
  }

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function trackClass(track) {
    if (track === 'foundation') return 'foundation';
    if (track === 'lab') return 'lab';
    return 'core';
  }

  function hasPublicVideo(entry) {
    return Boolean(entry.youtubeId || entry.videoUrl);
  }

  const PDF_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M4 2.5h5.5L13 6v7.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" stroke-linejoin="round"/>' +
    '<path d="M9.5 2.5V6H13" stroke-linejoin="round"/>' +
    '</svg>';

  function renderNoteButtonsHtml(notes, code, title) {
    const url = notes && notes.pdf;
    if (!url) return '';
    return (
      `<a class="module-note-btn module-note-btn--student" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escHtml(code)} ${escHtml(title)} — Teaching Notes (PDF)" aria-label="Open ${escHtml(code)} Notes PDF">` +
      `${PDF_ICON_SVG}<span>Notes PDF</span>` +
      `</a>`
    );
  }

  function renderHostingNotice() {
    if (!els.hostingNotice) return;
    const wired = ALL_VIDEOS.filter(hasPublicVideo).length;
    if (wired >= ALL_VIDEOS.length) {
      els.hostingNotice.hidden = true;
      return;
    }
    els.hostingNoticeText.innerHTML = wired === 0
      ? `<strong>Video hosting pending:</strong> All ${ALL_VIDEOS.length} finished lessons, cover thumbnails and ${ALL_NOTES.length} PDF note sets are catalogued here. Public video links will be added once hosting is chosen.`
      : `<strong>Video rollout in progress:</strong> ${wired} of ${ALL_VIDEOS.length} lesson videos are linked so far. Unlinked lessons still provide their notes and study progress.`;
    els.hostingNotice.hidden = false;
  }

  function renderHeroStats() {
    const totalVideos = ALL_VIDEOS.length;
    const totalSeconds = DATA.modules.reduce((acc, m) => acc + (m.totalSeconds || 0), 0);
    const unitCount = DATA.unitCount || DATA.modules.length;
    const hasIntro = DATA.modules.some((m) => m.unit === 0);

    const stats = [
      `<span class="hero-stat"><strong>${unitCount}${hasIntro ? ' + intro' : ''}</strong> units</span>`,
      `<span class="hero-stat"><strong>${totalVideos}</strong> lessons</span>`,
      `<span class="hero-stat"><strong>${formatDurationTotal(totalSeconds)}</strong> runtime</span>`,
    ];
    if (ALL_NOTES.length > 0) {
      stats.push(`<span class="hero-stat"><strong>${ALL_NOTES.length}</strong> PDF note sets</span>`);
    }
    els.heroStats.innerHTML = stats.join('');
  }

  function updateProgressUI() {
    const total = ALL_VIDEOS.length;
    const done = watchedSet.size;
    const pct = total ? Math.round((done / total) * 100) : 0;

    els.progressCount.textContent = `${done} / ${total} watched`;
    els.progressFill.style.width = `${pct}%`;
    els.progressBarWrap.setAttribute('aria-valuenow', String(pct));
    els.btnResetProgress.hidden = done === 0 && !lastVideoId;

    // Determine best resume target: next unwatched after last watched, or last watched, or first unwatched
    let target = null;
    if (lastVideoId && VIDEO_BY_ID.has(lastVideoId)) {
      const last = VIDEO_BY_ID.get(lastVideoId);
      if (watchedSet.has(last.id)) {
        target = ALL_VIDEOS.slice(last.globalIndex + 1).find((v) => !watchedSet.has(v.id)) || last;
      } else {
        target = last;
      }
    } else {
      target = ALL_VIDEOS.find((v) => !watchedSet.has(v.id)) || ALL_VIDEOS[0];
    }

    if (target) {
      const verb = done > 0 || lastVideoId ? 'Continue' : 'Start';
      els.btnResumeLabel.textContent = `${verb} ${target.moduleCode} ep${padEp(target.ep)}`;
      els.btnResume.dataset.videoId = target.id;
    }
  }

  function openTopicsDrawer() {
    if (!els.topicsDrawer || !els.btnTopicsMenu) return;
    els.topicsDrawer.hidden = false;
    els.btnTopicsMenu.setAttribute('aria-expanded', 'true');
  }

  function closeTopicsDrawer() {
    if (!els.topicsDrawer || !els.btnTopicsMenu) return;
    els.topicsDrawer.hidden = true;
    els.btnTopicsMenu.setAttribute('aria-expanded', 'false');
  }

  function toggleTopicsDrawer() {
    if (!els.topicsDrawer) return;
    if (els.topicsDrawer.hidden) openTopicsDrawer();
    else closeTopicsDrawer();
  }

  function renderModuleTabs() {
    // 1. Primary segmented switcher: All Units | PDF Notes
    if (els.viewSegment) {
      const segments = [
        { code: 'ALL', label: 'All Units', shortLabel: 'All', count: ALL_VIDEOS.length },
      ];
      if (ALL_NOTES.length > 0) {
        segments.push({
          code: 'NOTES',
          label: 'PDF Notes',
          shortLabel: 'Notes',
          count: ALL_NOTES.length,
        });
      }
      els.viewSegment.innerHTML = segments
        .map(
          (s) => `
        <button
          type="button"
          role="tab"
          class="segment-btn${activeModuleCode === s.code ? ' is-active' : ''}"
          aria-selected="${activeModuleCode === s.code ? 'true' : 'false'}"
          data-module-tab="${escHtml(s.code)}">
          <span class="segment-label-full">${escHtml(s.label)}</span>
          <span class="segment-label-short">${escHtml(s.shortLabel)}</span>
          <span class="segment-count">${s.count}</span>
        </button>`
        )
        .join('');
    }

    // 2. Topics trigger button reflects selected unit if one is active
    const activeMod = MODULE_BY_CODE.get(activeModuleCode) || null;
    if (els.btnTopicsMenu && els.topicsTriggerBadge && els.topicsTriggerLabel) {
      if (activeMod) {
        els.btnTopicsMenu.classList.add('is-module-selected');
        els.topicsTriggerBadge.hidden = false;
        els.topicsTriggerBadge.textContent = activeMod.code;
        els.topicsTriggerBadge.className = `topics-trigger-badge topics-trigger-badge--${trackClass(activeMod.track)}`;
        els.topicsTriggerLabel.textContent = activeMod.title;
      } else {
        els.btnTopicsMenu.classList.remove('is-module-selected');
        els.topicsTriggerBadge.hidden = true;
        els.topicsTriggerLabel.textContent = 'Topics';
      }
    }

    // 3. Quick-jump unit code strip (U0..U10)
    const stripParts = [];
    DATA.modules.forEach((m, idx) => {
      if (idx > 0 && m.track !== DATA.modules[idx - 1].track) {
        stripParts.push('<span class="strip-divider" aria-hidden="true"></span>');
      }
      const watchedInMod = m.videos.filter((v) => watchedSet.has(v.id)).length;
      const isComplete = m.videos.length > 0 && watchedInMod === m.videos.length;
      const tc = trackClass(m.track);
      const tip = `${m.code} ${m.title} · ${m.videos.length}`;
      stripParts.push(`
        <button
          type="button"
          role="tab"
          class="module-tab module-tab--${tc}${activeModuleCode === m.code ? ' is-active' : ''}${isComplete ? ' is-complete' : ''}"
          aria-selected="${activeModuleCode === m.code ? 'true' : 'false'}"
          aria-label="${escHtml(m.code)} ${escHtml(m.title)} (${m.videos.length} lessons)"
          title="${escHtml(m.code)} ${escHtml(m.title)} (${m.videos.length} lessons)"
          data-tooltip="${escHtml(tip)}"
          data-module-tab="${escHtml(m.code)}">
          <span>${escHtml(m.code)}</span>
        </button>`);
    });
    els.moduleTabs.innerHTML = stripParts.join('');

    // Keep active code pill centered when scrolling horizontally on phones
    const activeTabEl = els.moduleTabs.querySelector('.module-tab.is-active');
    if (activeTabEl && window.innerWidth <= 640) {
      activeTabEl.scrollIntoView({ inline: 'center', block: 'nearest' });
    }

    // 4. Expandable Topics syllabus grid drawer
    if (els.topicsDrawerHint) {
      els.topicsDrawerHint.textContent = `${DATA.modules.length} units (U0–U${DATA.modules.length - 1}) · ${ALL_VIDEOS.length} lessons`;
    }
    if (els.topicsGrid) {
      els.topicsGrid.innerHTML = DATA.modules
        .map((m) => {
          const watchedInMod = m.videos.filter((v) => watchedSet.has(v.id)).length;
          const isComplete = m.videos.length > 0 && watchedInMod === m.videos.length;
          const tc = trackClass(m.track);
          const progressText = isComplete
            ? ' · <span class="topic-option-done">✓ Done</span>'
            : watchedInMod > 0
              ? ` · <span class="topic-option-done">${watchedInMod}/${m.videos.length} watched</span>`
              : '';
          return `
          <button
            type="button"
            class="topic-option${activeModuleCode === m.code ? ' is-active' : ''}"
            data-module-tab="${escHtml(m.code)}">
            <span class="code-pill code-pill--${tc}">${escHtml(m.code)}</span>
            <span class="topic-option-body">
              <span class="topic-option-title">${escHtml(m.title)}</span>
              <span class="topic-option-meta">${m.videos.length} lessons · ${formatDurationTotal(m.totalSeconds)}${progressText}</span>
            </span>
          </button>`;
        })
        .join('');
    }
  }

  function getFilteredModules() {
    if (activeModuleCode === 'NOTES') return [];
    const q = searchQuery.trim().toLowerCase();
    return DATA.modules
      .filter((m) => activeModuleCode === 'ALL' || m.code === activeModuleCode)
      .map((mod) => {
        const modText = `${mod.code} ${mod.title} ${mod.summary}`.toLowerCase();
        const modMatchesQuery = q && modText.includes(q);
        const videos = mod.videos.filter((v) => {
          if (unwatchedOnly && watchedSet.has(v.id)) return false;
          if (!q) return true;
          if (modMatchesQuery) return true;
          const haystack = `${mod.code} ep${padEp(v.ep)} ${v.id} ${v.title}`.toLowerCase();
          return haystack.includes(q);
        });
        return { ...mod, filteredVideos: videos };
      })
      .filter((m) => m.filteredVideos.length > 0);
  }

  function getFilteredNotes() {
    const q = searchQuery.trim().toLowerCase();
    if (activeModuleCode === 'NOTES') {
      if (!q) return ALL_NOTES;
      return ALL_NOTES.filter((item) =>
        `${item.code} ${item.title} ${item.codes.join(' ')} pdf notes`.toLowerCase().includes(q)
      );
    }
    return [];
  }

  function renderNotesLibrary(notesList) {
    if (!els.notesLibrarySection) return;
    if (notesList.length === 0) {
      els.notesLibrarySection.hidden = true;
      els.notesLibrarySection.innerHTML = '';
      return;
    }

    const subtitle =
      'Self-contained PDF teaching notes for every IOAA unit, with worked examples, check questions, full solutions and a teacher guide.';

    const cardsHtml = notesList
      .map((item) => {
        const tc = trackClass(item.track);
        const videoJumpHtml = `<button type="button" class="note-card-video-link" data-jump-module="${escHtml(item.moduleCodes[0])}">${item.videoCount} lessons →</button>`;
        return `
        <article class="note-card">
          <div class="note-card-top">
            <span class="code-pill code-pill--${tc}">${escHtml(item.code)}</span>
            ${videoJumpHtml}
          </div>
          <h3 class="note-card-title">${escHtml(item.title)}</h3>
          <div class="note-card-actions">
            ${renderNoteButtonsHtml(item.notes, item.code, item.title)}
          </div>
        </article>`;
      })
      .join('');

    els.notesLibrarySection.className = `notes-library-section is-standalone`;
    els.notesLibrarySection.innerHTML = `
      <div class="module-header">
        <div class="module-header-main">
          <div class="module-heading-row">
            <h2 class="module-title">All Course Notes (PDF)</h2>
          </div>
          <p class="module-summary">${escHtml(subtitle)}</p>
        </div>
        <div class="module-header-meta">
          <span class="module-stats">${notesList.length} note set${notesList.length === 1 ? '' : 's'}</span>
        </div>
      </div>
      <div class="notes-grid">
        ${cardsHtml}
      </div>`;
    els.notesLibrarySection.hidden = false;
  }

  function renderCatalog() {
    const filtered = getFilteredModules();
    const filteredNotes = getFilteredNotes();
    const totalShown = filtered.reduce((acc, m) => acc + m.filteredVideos.length, 0);
    const hasFilter = activeModuleCode !== 'ALL' || searchQuery.trim() !== '' || unwatchedOnly;

    if (hasFilter && (totalShown > 0 || filteredNotes.length > 0)) {
      const parts = [];
      if (activeModuleCode === 'NOTES') {
        parts.push('All PDF Notes');
      } else if (activeModuleCode !== 'ALL') {
        const mod = MODULE_BY_CODE.get(activeModuleCode);
        if (mod) parts.push(`${mod.code} ${mod.title}`);
      }
      if (searchQuery.trim()) parts.push(`matching "${searchQuery.trim()}"`);
      if (unwatchedOnly && activeModuleCode !== 'NOTES') parts.push('unwatched only');

      const counts = [];
      if (totalShown > 0) counts.push(`${totalShown} lesson${totalShown === 1 ? '' : 's'}`);
      if (filteredNotes.length > 0 && activeModuleCode === 'NOTES') {
        counts.push(`${filteredNotes.length} note set${filteredNotes.length === 1 ? '' : 's'}`);
      }
      els.activeFilterText.textContent = `Showing ${counts.join(' and ')} (${parts.join(' · ')})`;
      els.activeFilterBanner.hidden = false;
    } else {
      els.activeFilterBanner.hidden = true;
    }

    if (filtered.length === 0 && filteredNotes.length === 0) {
      els.modulesContainer.innerHTML = '';
      renderNotesLibrary([]);
      els.emptyState.hidden = false;
      return;
    }

    els.emptyState.hidden = true;

    els.modulesContainer.innerHTML = filtered
      .map((mod) => {
        const watchedInMod = mod.videos.filter((v) => watchedSet.has(v.id)).length;
        const tc = trackClass(mod.track);
        const progressHtml =
          watchedInMod > 0
            ? `<span class="module-progress-badge">${watchedInMod}/${mod.videos.length} watched</span>`
            : '';
        const notesHtml = renderNoteButtonsHtml(mod.notes, mod.code, mod.title);
        const playlistHtml = mod.playlistUrl
          ? `<a class="module-yt-btn" href="${escHtml(mod.playlistUrl)}" target="_blank" rel="noopener noreferrer">
               <span>YouTube Playlist</span>
               <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M5 11L11 5M6 5h5v5"/></svg>
             </a>`
          : '';

        const cardsHtml = mod.filteredVideos
          .map((v) => {
            const isWatched = watchedSet.has(v.id);
            const isPlaying = activeVideoId === v.id;
            const epLabel = `EP ${padEp(v.ep)}`;
            const tagHtml = isWatched
              ? '<span class="card-watched-tag">Watched</span>'
              : !hasPublicVideo(v)
                ? '<span class="card-pending-tag">Video pending</span>'
                : '';
            return `
            <article class="video-card${isWatched ? ' is-watched' : ''}${isPlaying ? ' is-playing' : ''}" data-video-card="${v.id}">
              <button
                type="button"
                class="card-watched-btn"
                data-toggle-watched="${v.id}"
                aria-pressed="${isWatched ? 'true' : 'false'}"
                aria-label="${isWatched ? 'Mark as unwatched' : 'Mark as watched'}: ${escHtml(v.title)}"
                title="${isWatched ? 'Watched (click to undo)' : 'Mark as watched'}">
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                  <path d="M3.2 8.4l3 3 6.6-6.8" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </button>
              <button
                type="button"
                class="video-card-trigger"
                data-play-video="${v.id}"
                aria-label="Open ${escHtml(mod.code)} ${epLabel}: ${escHtml(v.title)} (${v.duration})">
                <div class="thumb-wrap">
                  <img
                    class="thumb-img"
                    src="${escHtml(v.poster)}"
                    alt=""
                    loading="lazy"
                    width="480"
                    height="270">
                  <span class="thumb-ep-badge">${epLabel}</span>
                  ${v.duration ? `<span class="thumb-dur-badge">${escHtml(v.duration)}</span>` : ''}
                  ${isPlaying ? '<span class="thumb-playing-pill">Playing</span>' : ''}
                  <span class="thumb-play-overlay" aria-hidden="true">
                    <span class="thumb-play-circle">
                      <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor"><path d="M5 3.2l8 4.8-8 4.8V3.2z"/></svg>
                    </span>
                  </span>
                </div>
                <div class="card-body">
                  <h3 class="card-title">${escHtml(v.title)}</h3>
                  <div class="card-meta">
                    <span class="card-meta-code">${escHtml(mod.code)} · ${epLabel}</span>
                    ${tagHtml}
                  </div>
                </div>
              </button>
            </article>`;
          })
          .join('');

        return `
        <section class="module-section" id="module-${escHtml(mod.code)}">
          <div class="module-header">
            <div class="module-header-main">
              <div class="module-heading-row">
                <span class="code-pill code-pill--${tc}">${escHtml(mod.code)}</span>
                <h2 class="module-title">${escHtml(mod.title)}</h2>
              </div>
              ${mod.summary ? `<p class="module-summary">${escHtml(mod.summary)}</p>` : ''}
            </div>
            <div class="module-header-meta">
              ${progressHtml}
              <span class="module-stats">${mod.videos.length} lesson${mod.videos.length === 1 ? '' : 's'} · ${formatDurationTotal(mod.totalSeconds)}</span>
              <div class="module-header-actions">
                ${notesHtml}
                ${playlistHtml}
              </div>
            </div>
          </div>
          <div class="video-grid">
            ${cardsHtml}
          </div>
        </section>`;
      })
      .join('');

    renderNotesLibrary(filteredNotes);
  }

  function renderTheaterQueue(entry) {
    const mod = MODULE_BY_CODE.get(entry.moduleCode);
    if (!mod) return;

    const watchedCount = mod.videos.filter((v) => watchedSet.has(v.id)).length;
    els.queueTitle.textContent = `${mod.code} ${mod.title}`;
    els.queueSubtitle.textContent = `${entry.epIndex + 1} / ${mod.videos.length} · ${watchedCount} watched`;
    els.queueYtLink.hidden = !mod.playlistUrl;
    if (mod.playlistUrl) els.queueYtLink.href = mod.playlistUrl;

    els.queueList.innerHTML = mod.videos
      .map((v) => {
        const isPlaying = v.id === entry.id;
        const isWatched = watchedSet.has(v.id);
        const icon = isPlaying ? '▶' : isWatched ? '✓' : padEp(v.ep);
        return `
        <li>
          <button
            type="button"
            class="queue-item${isPlaying ? ' is-playing' : ''}${isWatched ? ' is-watched' : ''}"
            data-play-video="${v.id}"
            aria-current="${isPlaying ? 'true' : 'false'}">
            <span class="queue-index" aria-hidden="true">${icon}</span>
            <span class="queue-item-body">
              <span class="queue-item-title">${escHtml(v.title)}</span>
            </span>
            <span class="queue-item-dur">${escHtml(v.duration)}</span>
          </button>
        </li>`;
      })
      .join('');

    const activeItem = els.queueList.querySelector('.queue-item.is-playing');
    if (activeItem) {
      activeItem.scrollIntoView({ block: 'nearest' });
    }
  }

  function updateTheaterWatchedButton() {
    if (!activeVideoId) return;
    const isWatched = watchedSet.has(activeVideoId);
    els.btnMarkWatched.setAttribute('aria-pressed', isWatched ? 'true' : 'false');
    els.btnMarkWatchedLabel.textContent = isWatched ? 'Watched' : 'Mark watched';
  }

  function stopYouTubePlayback() {
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.stopVideo === 'function') {
      ytPlayer.stopVideo();
    }
    const fallback = els.playerSlot.querySelector('iframe.yt-fallback-iframe');
    if (fallback) fallback.setAttribute('src', '');
  }

  function renderPendingPanel(entry) {
    stopYouTubePlayback();
    els.playerSlot.hidden = true;
    els.videoPending.hidden = false;
    els.videoPendingPoster.src = entry.poster || '';
    els.videoPendingPoster.alt = `${entry.moduleCode} ep${padEp(entry.ep)} cover`;

    const notesUrl = entry.moduleNotes && entry.moduleNotes.pdf;
    const actionParts = [];
    if (entry.videoUrl) {
      els.videoPendingKicker.textContent = 'External video';
      els.videoPendingTitle.textContent = `${entry.moduleCode} ep${padEp(entry.ep)} · ${entry.title}`;
      els.videoPendingDesc.textContent = 'This lesson video is hosted externally. Open it in a new tab, or use the Notes PDF alongside it.';
      actionParts.push(`<a class="btn-action" href="${escHtml(entry.videoUrl)}" target="_blank" rel="noopener noreferrer">Open video ↗</a>`);
    } else {
      els.videoPendingKicker.textContent = 'Video pending hosting';
      els.videoPendingTitle.textContent = `${entry.moduleCode} ep${padEp(entry.ep)} · ${entry.title}`;
      els.videoPendingDesc.textContent = 'This finished lesson video is not yet published online. The full PDF teaching notes for this unit are available now, and you can mark your study progress here.';
    }
    if (notesUrl) {
      actionParts.push(`<a class="btn-action" href="${escHtml(notesUrl)}" target="_blank" rel="noopener noreferrer">${PDF_ICON_SVG}<span>Notes PDF</span></a>`);
    }
    els.videoPendingActions.innerHTML = actionParts.join('');
  }

  function renderFallbackIframe(entry, autoplay) {
    const params = new URLSearchParams({
      rel: '0',
      modestbranding: '1',
      playsinline: '1',
    });
    if (autoplay) params.set('autoplay', '1');
    const embedSrc = `https://www.youtube-nocookie.com/embed/${entry.youtubeId}?${params.toString()}`;

    let iframe = els.playerSlot.querySelector('iframe.yt-fallback-iframe');
    if (!iframe) {
      els.playerSlot.innerHTML = '';
      iframe = document.createElement('iframe');
      iframe.className = 'yt-fallback-iframe';
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allowFullscreen = true;
      els.playerFrame.appendChild(iframe);
    }
    if (iframe.getAttribute('src') !== embedSrc) {
      iframe.setAttribute('src', embedSrc);
    }
    iframe.setAttribute('title', `${entry.moduleCode} ep${padEp(entry.ep)} ${entry.title}`);
  }

  function applyIframeAttrs(entry) {
    if (!ytPlayer || typeof ytPlayer.getIframe !== 'function') return;
    const iframe = ytPlayer.getIframe();
    if (!iframe) return;
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    if (entry) {
      iframe.setAttribute('title', `${entry.moduleCode} ep${padEp(entry.ep)} ${entry.title}`);
    }
  }

  function onPlayerReady(event) {
    ytPlayerReady = true;
    clearTimeout(ytFallbackTimer);

    if (!activeVideoId || !(VIDEO_BY_ID.get(activeVideoId) || {}).youtubeId) {
      if (typeof event.target.stopVideo === 'function') event.target.stopVideo();
      return;
    }

    const activeEntry = VIDEO_BY_ID.get(activeVideoId);
    applyIframeAttrs(activeEntry);

    if (pendingLoad) {
      const { entry, autoplay } = pendingLoad;
      pendingLoad = null;
      const currentData = event.target.getVideoData ? event.target.getVideoData() : null;
      if (!currentData || currentData.video_id !== entry.youtubeId) {
        if (autoplay) event.target.loadVideoById(entry.youtubeId);
        else event.target.cueVideoById(entry.youtubeId);
      }
      applyIframeAttrs(entry);
    }
  }

  function onPlayerStateChange(event) {
    const YTState = window.YT && window.YT.PlayerState;
    if (!YTState || !activeVideoId) return;

    if (event.data === YTState.ENDED) {
      if (lastEndedVideoId === activeVideoId) return;
      lastEndedVideoId = activeVideoId;

      const current = VIDEO_BY_ID.get(activeVideoId);
      if (current && !watchedSet.has(current.id)) {
        watchedSet.add(current.id);
        saveWatched();
      }

      const next = current ? ALL_VIDEOS[current.globalIndex + 1] : null;
      if (next) {
        openVideo(next.id, { autoplay: true, scroll: false, updateHash: true });
      } else if (current) {
        updateProgressUI();
        updateTheaterWatchedButton();
        renderTheaterQueue(current);
        renderCatalog();
      }
      return;
    }

    if (
      event.data === YTState.PLAYING ||
      event.data === YTState.BUFFERING ||
      event.data === YTState.CUED
    ) {
      lastEndedVideoId = null;
      const data = event.target && typeof event.target.getVideoData === 'function' ? event.target.getVideoData() : null;
      const playingId = data && data.video_id;
      if (playingId && playingId !== activeVideoId) {
        const playingEntry = VIDEO_BY_YT_ID.get(playingId);
        if (playingEntry && playingEntry.id !== activeVideoId) {
          syncTheaterUI(playingEntry, { updateHash: true });
          applyIframeAttrs(playingEntry);
        }
      }
    }
  }

  function loadIntoYouTubePlayer(entry, autoplay) {
    if (ytPlayer && ytPlayerReady) {
      applyIframeAttrs(entry);
      if (autoplay) ytPlayer.loadVideoById(entry.youtubeId);
      else ytPlayer.cueVideoById(entry.youtubeId);
      return;
    }

    if (ytPlayer && !ytPlayerReady) {
      pendingLoad = { entry, autoplay };
      return;
    }

    if (!(window.YT && window.YT.Player)) {
      pendingLoad = { entry, autoplay };
      return;
    }

    els.playerSlot.innerHTML = '';
    const playerDiv = document.createElement('div');
    playerDiv.id = 'youtube-player';
    els.playerSlot.appendChild(playerDiv);
    els.youtubePlayer = playerDiv;

    const playerVars = {
      rel: 0,
      modestbranding: 1,
      playsinline: 1,
      autoplay: autoplay ? 1 : 0,
    };
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      playerVars.origin = window.location.origin;
    }

    ytPlayerReady = false;
    ytPlayer = new window.YT.Player('youtube-player', {
      host: 'https://www.youtube-nocookie.com',
      width: '100%',
      height: '100%',
      videoId: entry.youtubeId,
      playerVars,
      events: {
        onReady: onPlayerReady,
        onStateChange: onPlayerStateChange,
      },
    });
    applyIframeAttrs(entry);
  }

  function ensureYouTubeAPI() {
    if (window.YT && window.YT.Player) {
      ytApiState = 'ready';
      return;
    }
    if (ytApiState === 'loading' || ytApiState === 'failed') return;

    ytApiState = 'loading';
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = function () {
      if (typeof prevReady === 'function') prevReady();
      ytApiState = 'ready';
      clearTimeout(ytFallbackTimer);
      if (pendingLoad && activeVideoId) {
        const { entry, autoplay } = pendingLoad;
        pendingLoad = null;
        loadIntoYouTubePlayer(entry, autoplay);
      }
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = function () {
      ytApiState = 'failed';
      clearTimeout(ytFallbackTimer);
      if (pendingLoad && activeVideoId) {
        const { entry, autoplay } = pendingLoad;
        pendingLoad = null;
        renderFallbackIframe(entry, autoplay);
      }
    };
    document.head.appendChild(script);
  }

  function syncTheaterUI(entry, options = {}) {
    const { updateHash = true } = options;

    activeVideoId = entry.id;
    lastEndedVideoId = null;
    saveLastVideo(entry.id);

    els.theaterBreadcrumb.innerHTML = `${escHtml(entry.moduleCode)} · <strong>${escHtml(entry.moduleTitle)}</strong>`;
    els.npCode.textContent = entry.moduleCode;
    els.npCode.className = `code-pill code-pill--${trackClass(entry.moduleTrack)}`;
    els.npEp.textContent = `EP ${padEp(entry.ep)}`;
    els.npDuration.textContent = entry.duration || '';
    els.npTitle.textContent = entry.title;

    // External / YouTube link button (hidden until a video URL is configured)
    if (entry.youtubeId) {
      els.btnOpenVideo.hidden = false;
      els.btnOpenVideoLabel.textContent = 'YouTube';
      els.btnOpenVideo.href = `https://www.youtube.com/watch?v=${entry.youtubeId}${entry.playlistId ? `&list=${entry.playlistId}` : ''}`;
    } else if (entry.videoUrl) {
      els.btnOpenVideo.hidden = false;
      els.btnOpenVideoLabel.textContent = 'Open video';
      els.btnOpenVideo.href = entry.videoUrl;
    } else {
      els.btnOpenVideo.hidden = true;
      els.btnOpenVideo.removeAttribute('href');
    }

    // Unit PDF notes button in theater bar
    const notesUrl = entry.moduleNotes && entry.moduleNotes.pdf;
    if (notesUrl) {
      els.btnNote.hidden = false;
      els.btnNote.href = notesUrl;
      els.btnNote.title = `Open ${entry.moduleCode} ${entry.moduleTitle} — Teaching Notes (PDF)`;
      els.btnNote.setAttribute('aria-label', `Open ${entry.moduleCode} Notes PDF`);
    } else {
      els.btnNote.hidden = true;
    }

    // Prev / Next buttons across entire course
    const prev = ALL_VIDEOS[entry.globalIndex - 1] || null;
    const next = ALL_VIDEOS[entry.globalIndex + 1] || null;

    els.btnPrevEp.disabled = !prev;
    els.btnPrevEp.dataset.videoId = prev ? prev.id : '';
    els.prevEpName.textContent = prev ? `${prev.moduleCode} ep${padEp(prev.ep)} · ${prev.title}` : 'Start of course';

    els.btnNextEp.disabled = !next;
    els.btnNextEp.dataset.videoId = next ? next.id : '';
    els.nextEpName.textContent = next ? `${next.moduleCode} ep${padEp(next.ep)} · ${next.title}` : 'End of course';

    updateTheaterWatchedButton();
    renderTheaterQueue(entry);
    els.theaterSection.hidden = false;

    if (updateHash) {
      const targetHash = `#v=${entry.id}`;
      if (window.location.hash !== targetHash) {
        history.pushState(null, '', targetHash);
      }
    }

    document.title = `${entry.moduleCode} ep${padEp(entry.ep)} ${entry.title} · ${SITE_SHORT}`;
    updateProgressUI();
    renderCatalog();
  }

  function openVideo(videoId, options = {}) {
    const { autoplay = true, scroll = true, updateHash = true } = options;
    const entry = VIDEO_BY_ID.get(videoId);
    if (!entry) return;

    syncTheaterUI(entry, { updateHash });

    if (entry.youtubeId) {
      els.videoPending.hidden = true;
      els.playerSlot.hidden = false;
      if (ytApiState === 'failed') {
        renderFallbackIframe(entry, autoplay);
      } else if (ytApiState === 'ready' || (window.YT && window.YT.Player)) {
        ytApiState = 'ready';
        loadIntoYouTubePlayer(entry, autoplay);
      } else {
        pendingLoad = { entry, autoplay };
        ensureYouTubeAPI();
        clearTimeout(ytFallbackTimer);
        ytFallbackTimer = setTimeout(() => {
          if (pendingLoad && activeVideoId && !ytPlayerReady) {
            const { entry: fallbackEntry, autoplay: fallbackAuto } = pendingLoad;
            pendingLoad = null;
            ytApiState = 'failed';
            renderFallbackIframe(fallbackEntry, fallbackAuto);
          }
        }, 4500);
      }
    } else {
      pendingLoad = null;
      renderPendingPanel(entry);
    }

    if (scroll) {
      els.theaterSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function closeTheater(updateHash = true) {
    activeVideoId = null;
    pendingLoad = null;
    lastEndedVideoId = null;
    clearTimeout(ytFallbackTimer);
    stopYouTubePlayback();
    els.videoPending.hidden = true;
    els.playerSlot.hidden = false;

    els.theaterSection.hidden = true;
    document.title = DATA.siteTitle;
    if (updateHash && window.location.hash.startsWith('#v=')) {
      history.pushState(null, '', window.location.pathname + window.location.search);
    }
    renderCatalog();
  }

  function toggleWatched(videoId) {
    if (!VIDEO_BY_ID.has(videoId)) return;
    if (watchedSet.has(videoId)) {
      watchedSet.delete(videoId);
    } else {
      watchedSet.add(videoId);
    }
    saveWatched();
    updateProgressUI();
    updateTheaterWatchedButton();
    if (activeVideoId) {
      renderTheaterQueue(VIDEO_BY_ID.get(activeVideoId));
    }
    renderModuleTabs();
    renderCatalog();
  }

  function setModuleFilter(code, updateHash = false) {
    if (code === 'NOTES' && ALL_NOTES.length > 0) {
      activeModuleCode = 'NOTES';
    } else {
      activeModuleCode = MODULE_BY_CODE.has(code) ? code : 'ALL';
    }
    closeTopicsDrawer();
    renderModuleTabs();
    renderCatalog();
    if (updateHash && !activeVideoId) {
      if (activeModuleCode === 'ALL') {
        if (window.location.hash) {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        }
      } else {
        history.replaceState(null, '', `#m=${activeModuleCode}`);
      }
    }
  }

  function clearAllFilters() {
    searchQuery = '';
    unwatchedOnly = false;
    activeModuleCode = 'ALL';
    els.searchInput.value = '';
    els.btnUnwatchedOnly.setAttribute('aria-pressed', 'false');
    closeTopicsDrawer();
    renderModuleTabs();
    renderCatalog();
  }

  function applyRouteFromLocation(isInitial) {
    const hash = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(hash);
    const vid = params.get('v');
    const mod = params.get('m');

    if (vid && VIDEO_BY_ID.has(vid)) {
      openVideo(vid, { autoplay: !isInitial, scroll: !isInitial, updateHash: false });
      return;
    }

    if (activeVideoId && !vid) {
      closeTheater(false);
    }

    if (mod) {
      const upper = mod.toUpperCase();
      if (upper === 'NOTES' || MODULE_BY_CODE.has(upper)) {
        setModuleFilter(upper, false);
      }
    }
  }

  // Event listeners
  if (els.moduleNav) {
    els.moduleNav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-module-tab]');
      if (!btn) return;
      setModuleFilter(btn.dataset.moduleTab, true);
    });
  }

  if (els.btnTopicsMenu) {
    els.btnTopicsMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTopicsDrawer();
    });
  }

  if (els.btnCloseTopics) {
    els.btnCloseTopics.addEventListener('click', () => closeTopicsDrawer());
  }

  document.addEventListener('click', (e) => {
    if (els.topicsDrawer && !els.topicsDrawer.hidden && els.moduleNav && !els.moduleNav.contains(e.target)) {
      closeTopicsDrawer();
    }
  });

  els.btnUnwatchedOnly.addEventListener('click', () => {
    unwatchedOnly = !unwatchedOnly;
    els.btnUnwatchedOnly.setAttribute('aria-pressed', unwatchedOnly ? 'true' : 'false');
    renderCatalog();
  });

  els.searchInput.addEventListener('input', () => {
    searchQuery = els.searchInput.value;
    renderCatalog();
  });

  els.modulesContainer.addEventListener('click', (e) => {
    const watchBtn = e.target.closest('[data-toggle-watched]');
    if (watchBtn) {
      e.stopPropagation();
      toggleWatched(watchBtn.dataset.toggleWatched);
      return;
    }
    const playBtn = e.target.closest('[data-play-video]');
    if (playBtn) {
      openVideo(playBtn.dataset.playVideo, { autoplay: true, scroll: true, updateHash: true });
    }
  });

  if (els.notesLibrarySection) {
    els.notesLibrarySection.addEventListener('click', (e) => {
      const jumpBtn = e.target.closest('[data-jump-module]');
      if (jumpBtn) {
        setModuleFilter(jumpBtn.dataset.jumpModule, true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }

  els.queueList.addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-play-video]');
    if (playBtn) {
      openVideo(playBtn.dataset.playVideo, { autoplay: true, scroll: false, updateHash: true });
    }
  });

  els.btnResume.addEventListener('click', () => {
    const vid = els.btnResume.dataset.videoId;
    if (vid) openVideo(vid, { autoplay: true, scroll: true, updateHash: true });
  });

  els.btnResetProgress.addEventListener('click', () => {
    if (!window.confirm('Clear all watched lesson checkmarks on this device?')) return;
    watchedSet.clear();
    saveWatched();
    saveLastVideo(null);
    updateProgressUI();
    updateTheaterWatchedButton();
    if (activeVideoId) renderTheaterQueue(VIDEO_BY_ID.get(activeVideoId));
    renderModuleTabs();
    renderCatalog();
  });

  els.btnCloseTheater.addEventListener('click', () => closeTheater(true));

  els.btnMarkWatched.addEventListener('click', () => {
    if (activeVideoId) toggleWatched(activeVideoId);
  });

  els.btnPrevEp.addEventListener('click', () => {
    const id = els.btnPrevEp.dataset.videoId;
    if (id) openVideo(id, { autoplay: true, scroll: false, updateHash: true });
  });

  els.btnNextEp.addEventListener('click', () => {
    const id = els.btnNextEp.dataset.videoId;
    if (id) openVideo(id, { autoplay: true, scroll: false, updateHash: true });
  });

  els.btnCopyLink.addEventListener('click', async () => {
    if (!activeVideoId) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}#v=${activeVideoId}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      const tmp = document.createElement('input');
      tmp.value = shareUrl;
      document.body.appendChild(tmp);
      tmp.select();
      document.execCommand('copy');
      tmp.remove();
    }
    els.btnCopyLinkLabel.textContent = 'Copied!';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      els.btnCopyLinkLabel.textContent = 'Copy link';
    }, 1800);
  });

  els.btnClearFilters.addEventListener('click', clearAllFilters);
  els.btnEmptyReset.addEventListener('click', clearAllFilters);

  els.brandHome.addEventListener('click', (e) => {
    e.preventDefault();
    closeTheater(true);
    clearAllFilters();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  window.addEventListener('hashchange', () => applyRouteFromLocation(false));

  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement && document.activeElement.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA';

    if (e.key === '/' && !inInput) {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
      return;
    }

    if (e.key === 'Escape') {
      if (els.topicsDrawer && !els.topicsDrawer.hidden) {
        closeTopicsDrawer();
      } else if (inInput) {
        els.searchInput.blur();
      } else if (activeVideoId) {
        closeTheater(true);
      }
      return;
    }

    if (!inInput && activeVideoId) {
      if (e.key === 'ArrowLeft' && els.btnPrevEp.dataset.videoId) {
        openVideo(els.btnPrevEp.dataset.videoId, { autoplay: true, scroll: false, updateHash: true });
      } else if (e.key === 'ArrowRight' && els.btnNextEp.dataset.videoId) {
        openVideo(els.btnNextEp.dataset.videoId, { autoplay: true, scroll: false, updateHash: true });
      }
    }
  });

  // Initial render
  renderHostingNotice();
  renderHeroStats();
  renderModuleTabs();
  updateProgressUI();
  renderCatalog();
  applyRouteFromLocation(true);
})();
