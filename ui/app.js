// Zen Notes v0.3 - Main Application Logic, Tauri v2 Disk Storage, Git Snapshots & Markdown Engine

class ZenApp {
  constructor() {
    this.notes = {};
    this.folders = new Set();
    this.expandedFolders = new Set();
    this.sortBy = localStorage.getItem('zen_notes_sort') || 'name-asc';

    this.openTabs = [];
    this.activeNote = null;
    this.history = [];
    this.historyIndex = -1;
    try {
      this.noteModes = JSON.parse(localStorage.getItem('zen_notes_modes') || '{}') || {};
    } catch {
      this.noteModes = {};
    }
    this.imageAssetCache = new Map();
    this.browserAssets = {};
    try {
      this.pinnedNotes = new Set(JSON.parse(localStorage.getItem('zen_notes_pinned') || '[]'));
    } catch {
      this.pinnedNotes = new Set();
    }
    try {
      this.recentNotes = JSON.parse(localStorage.getItem('zen_notes_recent') || '[]');
    } catch {
      this.recentNotes = [];
    }
    this.focusedPane = 'primary';
    this.splitActive = false;
    this.splitTabs = [];
    this.splitNote = null;
    this.splitMode = 'edit';
    this.splitNoteModes = {};
    this.splitEditor = null;
    this.graph = null;
    this.splitGraph = null;
    this.findState = {
      primary: { open: false, replaceOpen: false, caseSensitive: false, matches: [], index: -1 },
      secondary: { open: false, replaceOpen: false, caseSensitive: false, matches: [], index: -1 }
    };
    this._templatePickerContext = { mode: 'new', editor: null };

    this.isTauri = this.detectTauri();
    this.vaultDir = null;
    this.saveTimers = new Map();
    this.pendingSaves = new Map();
    this.gitSnapshotTimer = null;
    this._vaultRecalcTimer = null;
    this.showAssetsFolder = false;
    this.gitAvailable = !this.isTauri;
    this._quotaWarned = false;
    this._isClosingWindow = false;
    this.vaultUnlisten = null;
    this.isSyncingVault = false;
    this.syncQueued = false;
    this.isRenaming = false;

    // Daily Calendar state
    const now = new Date();
    this.calendarYear = now.getFullYear();
    this.calendarMonth = now.getMonth();
    this.calendarCollapsed = localStorage.getItem('zen_notes_cal_collapsed') === '1';

    // Right sidebar active tab ('inspector' | 'history')
    this.rightSidebarTab = 'inspector';

    // Browser fallback snapshot history: { [noteTitle]: Array<{ hash, short_hash, date, message, content }> }
    this.browserSnapshots = {};

    this.zenMode = false;
    this.settings = this.loadSettings();
    this.showAssetsFolder = Boolean(this.settings.showAssetsFolder);
    this._editingTemplateId = null;

    this.initTheme();
    this.initElements();
    this.applyEditorPreferences();
    this.initResizers();
    this.initEvents();
    this.initStorage();
  }

  get isEditMode() {
    if (!this.activeNote) return true;
    return this.getNoteMode(this.activeNote) !== 'view';
  }

  getNoteMode(noteKey) {
    if (!noteKey) return 'edit';
    if (this.noteModes[noteKey]) {
      return this.noteModes[noteKey] === 'view' ? 'view' : 'edit';
    }
    return this.settings?.defaultNoteMode === 'view' ? 'view' : 'edit';
  }

  setNoteMode(noteKey, mode) {
    if (!noteKey) return;
    this.noteModes[noteKey] = mode === 'view' ? 'view' : 'edit';
    try {
      localStorage.setItem('zen_notes_modes', JSON.stringify(this.noteModes));
    } catch (err) {
      console.warn('Could not persist noteModes:', err);
    }
  }

  detectTauri() {
    return Boolean(
      window.__TAURI__ &&
        window.__TAURI__.core &&
        typeof window.__TAURI__.core.invoke === 'function'
    );
  }

  async invoke(cmd, args = {}) {
    return window.__TAURI__.core.invoke(cmd, args);
  }

  // =========================================================================
  // Theme Management (Pitch-Black Dark & Warm Parchment Light)
  // =========================================================================

  initTheme() {
    const saved = localStorage.getItem('zen_notes_theme') || 'dark';
    this.applyTheme(saved);
  }

  applyTheme(theme) {
    const valid = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', valid);
    localStorage.setItem('zen_notes_theme', valid);

    const iconEl = document.getElementById('theme-icon');
    const btnEl = document.getElementById('theme-toggle-btn');
    if (iconEl) {
      iconEl.innerHTML = valid === 'light'
        ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'
        : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
    }
    if (btnEl) {
      btnEl.title =
        valid === 'light'
          ? 'Switch to Pitch-Black Dark Mode'
          : 'Switch to Warm Parchment Light Mode';
    }
    if (this.graph && !this.graphViewPanel?.classList.contains('hidden')) {
      this.graph.render();
    }
  }

  toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    this.applyTheme(current === 'light' ? 'dark' : 'light');
  }

  // =========================================================================
  // DOM Elements
  // =========================================================================

  initElements() {
    this.fileListEl = document.getElementById('file-list');
    this.sortSelect = document.getElementById('sort-select');
    if (this.sortSelect) {
      this.sortSelect.value = this.sortBy;
    }

    // Calendar elements
    this.calendarSectionEl = document.getElementById('calendar-section');
    this.calendarBodyEl = document.getElementById('calendar-body');
    this.calendarChevronEl = document.getElementById('calendar-chevron');
    this.calMonthLabelEl = document.getElementById('cal-month-label');
    this.calGridEl = document.getElementById('calendar-grid');
    if (this.calendarCollapsed) {
      this.calendarBodyEl?.classList.add('collapsed');
      if (this.calendarChevronEl) this.calendarChevronEl.textContent = '▸';
    }

    this.tabsContainerEl = document.getElementById('tabs-container');
    this.noteHeaderEl = document.getElementById('note-header');
    this.breadcrumbsEl = document.getElementById('note-breadcrumbs');
    this.noteTitleInput = document.getElementById('note-title-input');

    this.editorContainer = document.getElementById('markdown-editor');
    this.markdownInput = new LivePreviewEditor(this.editorContainer, {
      onInput: () => this.saveCurrentNote(),
      onOpenWikilink: (target, opts) => this.openNote(target, { ...opts, pane: 'primary' }),
      onOpenExternalLink: url => this.openExternalUrl(url),
      getNoteTitles: () => this.getWikilinkSuggestions(),
      onPasteImage: (file, dataUrl) => this.handlePasteImage(file, dataUrl),
      resolveAssetSrc: src => this.resolveAssetSrcSync(src),
      onSlashTemplate: ed => this.openTemplatePicker({ mode: 'insert', editor: ed })
    });
    this.markdownOutput = document.getElementById('markdown-output');
    this.editorView = document.getElementById('editor-view');
    this.renderedView = document.getElementById('rendered-view');
    this.graphViewPanel = document.getElementById('graph-view-panel');
    this.graphSearchInput = document.getElementById('graph-search-input');

    this.outlineListEl = document.getElementById('outline-list');
    this.outgoingListEl = document.getElementById('outgoing-links-list');
    this.backlinksListEl = document.getElementById('backlinks-list');
    this.noteTagsListEl = document.getElementById('note-tags-list');
    this.globalTagsEl = document.getElementById('tags-cloud');

    // Right sidebar tabs & history
    this.rsTabInspector = document.getElementById('rs-tab-inspector');
    this.rsTabHistory = document.getElementById('rs-tab-history');
    this.rsPanelInspector = document.getElementById('rs-panel-inspector');
    this.rsPanelHistory = document.getElementById('rs-panel-history');
    this.historyListEl = document.getElementById('history-list');

    this.searchModal = document.getElementById('search-modal-backdrop');
    this.searchInput = document.getElementById('modal-search-input');
    this.searchResultsEl = document.getElementById('search-results-list');

    this.inputModal = document.getElementById('input-modal-backdrop');
    this.inputModalTitle = document.getElementById('input-modal-title');
    this.inputModalField = document.getElementById('input-modal-field');
    this.inputModalConfirm = document.getElementById('input-modal-confirm');
    this.inputModalCancel = document.getElementById('input-modal-cancel');
    this.contextMenuEl = document.getElementById('context-menu');

    this.statusFilename = document.getElementById('status-filename');
    this.statusGit = document.getElementById('status-git');
    this.statusWords = document.getElementById('status-words');
    this.statusChars = document.getElementById('status-chars');
    this.statusTime = document.getElementById('status-time');

    this.vaultLabel = document.getElementById('vault-label');
    this.chooseVaultBtn = document.getElementById('choose-vault-btn');

    this.leftSidebar = document.getElementById('left-sidebar');
    this.rightSidebar = document.getElementById('right-sidebar');
    this.leftResizer = document.getElementById('left-resizer');
    this.rightResizer = document.getElementById('right-resizer');

    this.navBackBtn = document.getElementById('nav-back-btn');
    this.navForwardBtn = document.getElementById('nav-forward-btn');
    this.modeToggleBtn = document.getElementById('mode-toggle-btn');
    this.modeIcon = document.getElementById('mode-icon');
    this.modeText = document.getElementById('mode-text');

    // v0.5 Elements: Pinned, Properties, Unlinked Mentions, Blank Tab, Split Pane, Graph Controls
    this.pinnedSectionEl = document.getElementById('pinned-section');
    this.pinnedListEl = document.getElementById('pinned-list');
    this.propertiesBarEl = document.getElementById('note-properties-bar');
    this.unlinkedMentionsEl = document.getElementById('unlinked-mentions-list');
    this.blankTabView = document.getElementById('blank-tab-view');
    this.blankRecentListEl = document.getElementById('blank-recent-list');
    this.newTabBtn = document.getElementById('new-tab-btn');

    this.calStreakBadgeEl = document.getElementById('calendar-streak-badge');
    this.splitToggleBtn = document.getElementById('split-toggle-btn');
    this.splitResizer = document.getElementById('split-resizer');
    this.primaryPane = document.getElementById('primary-pane');
    this.secondaryPane = document.getElementById('secondary-pane');
    this.splitTabsContainerEl = document.getElementById('split-tabs-container');
    this.splitNewTabBtn = document.getElementById('split-new-tab-btn');
    this.splitNoteHeaderEl = document.getElementById('split-note-header');
    this.splitBreadcrumbsEl = document.getElementById('split-note-breadcrumbs');
    this.splitNoteTitleInput = document.getElementById('split-note-title-input');
    this.splitPropertiesBarEl = document.getElementById('split-note-properties-bar');
    this.splitModeBtn = document.getElementById('split-mode-btn');
    this.splitCloseBtn = document.getElementById('split-close-btn');
    this.splitEditorView = document.getElementById('split-editor-view');
    this.splitRenderedView = document.getElementById('split-rendered-view');
    this.splitMarkdownOutput = document.getElementById('split-markdown-output');
    this.splitEditorContainer = document.getElementById('split-markdown-editor');
    this.splitBlankTabView = document.getElementById('split-blank-tab-view');
    this.splitBlankRecentListEl = document.getElementById('split-blank-recent-list');
    this.splitGraphViewPanel = document.getElementById('split-graph-view-panel');
    this.splitGraphSearchInput = document.getElementById('split-graph-search-input');
    this.splitGraphLocalToggle = document.getElementById('split-graph-local-toggle');
    this.splitGraphOrphansToggle = document.getElementById('split-graph-orphans-toggle');
    this.splitGraphRepelSlider = document.getElementById('split-graph-repel-slider');
    this.splitGraphDistSlider = document.getElementById('split-graph-dist-slider');
    this.splitGraphCenterSlider = document.getElementById('split-graph-center-slider');
    this.splitGraphFadeSlider = document.getElementById('split-graph-fade-slider');
    this.splitGraphFitBtn = document.getElementById('split-graph-fit-btn');
    this.splitGraphSettingsBtn = document.getElementById('split-graph-settings-btn');
    this.splitGraphSettingsPopover = document.getElementById('split-graph-settings-popover');
    this.graphLocalToggle = document.getElementById('graph-local-toggle');
    this.templateModal = document.getElementById('template-modal-backdrop');
    this.templateListEl = document.getElementById('template-list');
    if (this.splitEditorContainer) {
      this.splitEditor = new LivePreviewEditor(this.splitEditorContainer, {
        onInput: () => this.saveSplitNote(),
        onOpenWikilink: (target, opts) => this.openSplitNoteByTarget(target, opts),
        onOpenExternalLink: url => this.openExternalUrl(url),
        getNoteTitles: () => this.getWikilinkSuggestions(),
        onPasteImage: (file, dataUrl) => this.handlePasteImage(file, dataUrl),
        resolveAssetSrc: src => this.resolveAssetSrcSync(src),
        onSlashTemplate: ed => this.openTemplatePicker({ mode: 'insert', editor: ed })
      });
    }

    this.graphOrphansToggle = document.getElementById('graph-orphans-toggle');
    this.graphRepelSlider = document.getElementById('graph-repel-slider');
    this.graphDistSlider = document.getElementById('graph-dist-slider');
    this.graphCenterSlider = document.getElementById('graph-center-slider');
    this.graphFadeSlider = document.getElementById('graph-fade-slider');
    this.graphFitBtn = document.getElementById('graph-fit-btn');
    this.graphSettingsBtn = document.getElementById('graph-settings-btn');
    this.graphSettingsPopover = document.getElementById('graph-settings-popover');
  }

  // =========================================================================
  // Resizable Sidebars
  // =========================================================================

  initResizers() {
    const savedLeft = parseInt(localStorage.getItem('zen_notes_left_width'), 10);
    const savedRight = parseInt(localStorage.getItem('zen_notes_right_width'), 10);

    if (!Number.isNaN(savedLeft) && savedLeft >= 170 && savedLeft <= 460) {
      this.leftSidebar.style.width = `${savedLeft}px`;
    }
    if (!Number.isNaN(savedRight) && savedRight >= 170 && savedRight <= 460) {
      this.rightSidebar.style.width = `${savedRight}px`;
    }

    const setupDrag = (resizerEl, sidebarEl, side) => {
      if (!resizerEl || !sidebarEl) return;
      resizerEl.addEventListener('mousedown', e => {
        if (sidebarEl.classList.contains('collapsed')) return;
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = sidebarEl.getBoundingClientRect().width;
        sidebarEl.classList.add('resizing');
        resizerEl.classList.add('active');
        document.body.style.cursor = 'col-resize';

        const onMouseMove = moveEvt => {
          const delta = moveEvt.clientX - startX;
          const rawWidth = side === 'left' ? startWidth + delta : startWidth - delta;
          const clamped = Math.max(170, Math.min(460, rawWidth));
          sidebarEl.style.width = `${clamped}px`;
          if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
            this.graph.resize();
          }
        };

        const onMouseUp = () => {
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
          sidebarEl.classList.remove('resizing');
          resizerEl.classList.remove('active');
          document.body.style.cursor = '';
          const finalWidth = Math.round(sidebarEl.getBoundingClientRect().width);
          localStorage.setItem(
            side === 'left' ? 'zen_notes_left_width' : 'zen_notes_right_width',
            String(finalWidth)
          );
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
      });
    };

    setupDrag(this.leftResizer, this.leftSidebar, 'left');
    setupDrag(this.rightResizer, this.rightSidebar, 'right');

    if (this.splitResizer && this.primaryPane && this.secondaryPane) {
      this.splitResizer.addEventListener('mousedown', e => {
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = this.primaryPane.getBoundingClientRect().width;
        const containerW = document.getElementById('content-container').getBoundingClientRect().width;
        this.splitResizer.classList.add('active');
        document.body.style.cursor = 'col-resize';

        const onMove = moveEvt => {
          const nextW = Math.max(240, Math.min(containerW - 240, startWidth + (moveEvt.clientX - startX)));
          this.primaryPane.style.flex = `0 0 ${nextW}px`;
        };
        const onUp = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          this.splitResizer.classList.remove('active');
          document.body.style.cursor = '';
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
    }
  }

  toggleLeftSidebar(forceOpen = null) {
    const shouldCollapse =
      forceOpen === true
        ? false
        : forceOpen === false
          ? true
          : !this.leftSidebar.classList.contains('collapsed');
    this.leftSidebar.classList.toggle('collapsed', shouldCollapse);
    this.leftResizer?.classList.toggle('hidden', shouldCollapse);
  }

  handleResponsiveSidebars() {
    if (typeof window === 'undefined') return;
    const w = window.innerWidth;
    if (this.splitActive && w <= 1366) {
      if (this.rightSidebar && !this.rightSidebar.classList.contains('collapsed')) {
        this.toggleRightSidebar(false);
      }
    }
    if (this.splitActive && w <= 960) {
      if (this.leftSidebar && !this.leftSidebar.classList.contains('collapsed')) {
        this.toggleLeftSidebar(false);
      }
    } else if (!this.splitActive && w <= 900) {
      if (this.rightSidebar && !this.rightSidebar.classList.contains('collapsed')) {
        this.toggleRightSidebar(false);
      }
    }
  }

  toggleRightSidebar(forceOpen = null) {
    const shouldCollapse =
      forceOpen === true
        ? false
        : forceOpen === false
          ? true
          : !this.rightSidebar.classList.contains('collapsed');
    this.rightSidebar.classList.toggle('collapsed', shouldCollapse);
    this.rightResizer?.classList.toggle('hidden', shouldCollapse);
  }

  // =========================================================================
  // Storage Initialization (Tauri v2 & Browser Fallback)
  // =========================================================================

  async initStorage() {
    if (this.isTauri) {
      if (this.chooseVaultBtn) {
        this.chooseVaultBtn.classList.remove('hidden');
      }

      try {
        let savedDir = localStorage.getItem('zen_notes_vault_dir');
        if (!savedDir) {
          savedDir = await this.invoke('get_default_vault_dir');
          localStorage.setItem('zen_notes_vault_dir', savedDir);
        }
        await this.loadVaultFromDisk(savedDir);
        return;
      } catch (err) {
        console.error('Failed to initialize Tauri vault, falling back to browser storage:', err);
        this.isTauri = false;
      }
    }

    this.initBrowserFallback();
  }

  initBrowserFallback() {
    if (this.chooseVaultBtn) {
      this.chooseVaultBtn.classList.add('hidden');
    }
    const activeBV = this.getActiveBrowserVault();
    if (this.vaultLabel) {
      this.vaultLabel.textContent = activeBV.name;
      this.vaultLabel.title = 'In-browser fallback storage (localStorage)';
    }
    this.registerVault({ name: activeBV.name, path: activeBV.id, type: 'browser', id: activeBV.id });
    this.setGitStatus('Synced', 'synced', 'Browser Snapshot Sync');

    const loaded = this.loadBrowserVault();
    if (!loaded) {
      this.loadSampleVault();
      this.persistBrowserVault();
    }

    this.expandedFolders.clear();
    this.restoreWorkspaceSession();
    this.renderCalendar();
    this.renderFileList();
    this.renderPinnedList();
    this.renderTabs();
    if (this.activeNote && (this.activeNote === '__blank__' || this.notes[this.activeNote])) {
      if (this.activeNote === '__blank__') this.openBlankTab({ reuse: false });
      else this.openNote(this.activeNote, { recordHistory: false });
    } else if (this.openTabs.length > 0) {
      this.openNote(this.openTabs[0]);
    } else {
      this.renderEmptyEditorState();
    }
  }

  loadBrowserVault() {
    try {
      const raw = localStorage.getItem(this.getBrowserVaultStorageKey());
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.notes !== 'object') return false;

      const rawNotes = parsed.notes;
      const migratedNotes = {};
      const keyMigration = {};
      for (const [k, note] of Object.entries(rawNotes)) {
        if (!note || typeof note !== 'object') continue;
        if (note.folder) {
          this.addFolderAncestors(note.folder);
        } else {
          note.folder = '';
        }
        if (!note.title) note.title = k.replace(/\.md$/i, '').split('/').pop() || 'Untitled';
        const relPath = note.relPath || (note.folder ? `${note.folder}/${note.title}.md` : `${note.title}.md`);
        note.relPath = relPath;
        if (!note.modified) {
          note.modified = Math.floor(Date.now() / 1000);
        }
        migratedNotes[relPath] = note;
        keyMigration[k] = relPath;
      }

      this.notes = migratedNotes;
      this.folders = new Set(Array.isArray(parsed.folders) ? parsed.folders : []);
      this.browserAssets =
        parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {};

      const rawSnaps =
        parsed.snapshots && typeof parsed.snapshots === 'object' ? parsed.snapshots : {};
      this.browserSnapshots = {};
      for (const [k, list] of Object.entries(rawSnaps)) {
        const mappedKey = keyMigration[k] || k;
        this.browserSnapshots[mappedKey] = list;
      }

      this.openTabs = Array.isArray(parsed.openTabs)
        ? parsed.openTabs.map(t => keyMigration[t] || t).filter(t => Boolean(this.notes[t]))
        : Object.keys(this.notes).slice(0, 1);

      if (this.openTabs.length === 0 && Object.keys(this.notes).length > 0) {
        this.openTabs = [Object.keys(this.notes)[0]];
      }
      this.updateGraphLinks();
      return true;
    } catch (err) {
      console.warn('Could not load browser vault from localStorage:', err);
      return false;
    }
  }

  persistBrowserVault() {
    try {
      localStorage.setItem(
        'zen_notes_browser_vault',
        JSON.stringify({
          notes: this.notes,
          folders: Array.from(this.folders),
          openTabs: this.openTabs,
          snapshots: this.browserSnapshots,
          assets: this.browserAssets
        })
      );
      this._quotaWarned = false;
      return true;
    } catch (err) {
      const isQuota =
        err &&
        (err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22 ||
          err.code === 1014);
      if (isQuota) {
        if (this.statusTime) {
          this.statusTime.textContent = 'Storage quota exceeded — remove large images or use desktop app';
        }
        if (!this._quotaWarned) {
          this._quotaWarned = true;
          this.showToastNotification('Browser storage quota exceeded. Large pasted images cannot be saved in browser fallback mode.');
        }
      }
      console.warn('Could not persist browser vault to localStorage:', err);
      return false;
    }
  }

  showToastNotification(message) {
    if (!message || typeof document === 'undefined') return;
    let toast = document.getElementById('zen-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'zen-toast';
      toast.className = 'zen-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => toast.classList.add('hidden'), 5000);
  }

  addFolderAncestors(folderPath) {
    if (!folderPath) return;
    const parts = folderPath.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      this.folders.add(acc);
    }
  }

  async loadVaultFromDisk(vaultDir) {
    this.vaultDir = vaultDir;
    localStorage.setItem('zen_notes_vault_dir', vaultDir);

    const folderName = vaultDir.split(/[/\\]/).filter(Boolean).pop() || vaultDir;
    if (this.vaultLabel) {
      this.vaultLabel.textContent = folderName;
      this.vaultLabel.title = vaultDir;
    }
    this.registerVault({ name: folderName, path: vaultDir, type: 'tauri', id: vaultDir });

    // Detect Git availability before initializing repo
    try {
      this.gitAvailable = await this.invoke('check_git_available');
    } catch {
      this.gitAvailable = false;
    }

    const snapBtn = document.getElementById('git-snapshot-now-btn');
    if (this.gitAvailable) {
      if (snapBtn) {
        snapBtn.disabled = false;
        snapBtn.title = 'Create Git Snapshot Now';
      }
      try {
        await this.invoke('init_git_repo', { vaultDir });
        this.setGitStatus('Synced', 'synced', 'Git repository initialized');
      } catch (err) {
        console.warn('Git init warning:', err);
        this.setGitStatus('Git N/A', 'muted', 'Git snapshot history unavailable for this folder');
      }
    } else {
      if (snapBtn) {
        snapBtn.disabled = true;
        snapBtn.title = 'Git is not installed on this system';
      }
      this.setGitStatus('Git N/A', 'muted', 'Git not detected — snapshot history disabled');
    }

    let [metadataList, folderList] = await Promise.all([
      this.invoke('list_vault_notes', { vaultDir }),
      this.invoke('list_vault_folders', { vaultDir })
    ]);

    if (metadataList.length === 0 && !localStorage.getItem('zen_notes_vault_seeded')) {
      const today = this.getTodayDateString();
      const welcomeTitle = 'Welcome to Zen Notes';
      const welcomeContent = `# Welcome to Zen Notes\n\nYour notes are saved directly as Markdown (\`.md\`) files in:\n\`${vaultDir}\`\n\n## Core Features\n- **Instant Wikilinks**: Type \`[[\` to autocomplete, or jump to [[Daily ${today}]].\n- **Progress Callouts**: Track tasks dynamically.\n\n> [!progress]\n- [x] Initialize Zen Notes v0.3\n- [ ] Explore Daily Calendar & Graph View\n- [ ] Test Git Snapshots\n> [!end]\n\n#zen #productivity\n`;
      const filePath = await this.invoke('create_note', {
        vaultDir,
        title: welcomeTitle,
        folderRelPath: null
      });
      await this.invoke('save_note', { vaultDir, filePath, content: welcomeContent });
      localStorage.setItem('zen_notes_vault_seeded', '1');
      [metadataList, folderList] = await Promise.all([
        this.invoke('list_vault_notes', { vaultDir }),
        this.invoke('list_vault_folders', { vaultDir })
      ]);
      this.scheduleGitSnapshot(welcomeTitle);
    }

    this.folders = new Set(Array.isArray(folderList) ? folderList : []);
    this.expandedFolders.clear();

    const loadedNotes = {};
    await Promise.all(
      metadataList.map(async meta => {
        try {
          const content = await this.invoke('read_note', { vaultDir, filePath: meta.file_path });
          const { outlinks, tags } = this.parseMetadata(content);
          const relPath = meta.rel_path || (meta.folder ? `${meta.folder}/${meta.title}.md` : `${meta.title}.md`);
          loadedNotes[relPath] = {
            title: meta.title,
            filePath: meta.file_path,
            relPath,
            folder: meta.folder || '',
            modified: meta.modified || 0,
            content,
            outlinks,
            backlinks: [],
            tags
          };
          if (meta.folder) this.addFolderAncestors(meta.folder);
        } catch (err) {
          console.error(`Failed to read note ${meta.file_path}:`, err);
        }
      })
    );

    this.notes = loadedNotes;
    this.updateGraphLinks();

    const titles = Object.keys(this.notes);
    this.openTabs = titles.length > 0 ? [titles[0]] : [];
    this.activeNote = null;
    this.history = [];
    this.historyIndex = -1;
    this.restoreWorkspaceSession();
    this.updateNavButtons();

    this.renderCalendar();
    this.renderFileList();
    this.renderPinnedList();
    this.renderTabs();

    if (this.activeNote && (this.activeNote === '__blank__' || this.notes[this.activeNote])) {
      if (this.activeNote === '__blank__') this.openBlankTab({ reuse: false });
      else await this.openNote(this.activeNote, { recordHistory: false });
    } else if (this.openTabs.length > 0) {
      await this.openNote(this.openTabs[0]);
    } else {
      this.renderEmptyEditorState();
    }

    await this.startVaultWatcher(vaultDir);
  }

  renderEmptyEditorState() {
    this.markdownInput.value = '';
    if (this.noteHeaderEl) this.noteHeaderEl.classList.add('hidden');
    if (this.noteTitleInput) this.noteTitleInput.value = '';
    if (this.breadcrumbsEl) this.breadcrumbsEl.innerHTML = '';
    this.editorView?.classList.add('hidden');
    this.renderedView?.classList.add('hidden');
    this.graphViewPanel?.classList.add('hidden');
    this.blankTabView?.classList.remove('hidden');
    this.renderBlankRecent();
    const isEmptyVault = Object.keys(this.notes).length === 0;
    const subEl = this.blankTabView?.querySelector('.blank-space-sub');
    if (subEl) {
      subEl.textContent = isEmptyVault
        ? 'This vault folder is empty. Create your first note or start from today’s daily note.'
        : 'Open a note, start writing, or explore your knowledge graph.';
    }
    this.statusFilename.textContent = 'No note open';
    this.statusWords.textContent = '0 words';
    this.statusChars.textContent = '0 chars';
    if (this.statusTime) this.statusTime.textContent = isEmptyVault ? 'Empty vault' : 'Ready';
    this.renderRightSidebar();
  }

  async startVaultWatcher(vaultDir) {
    if (!this.isTauri) return;

    try {
      if (!this.vaultUnlisten && window.__TAURI__?.event?.listen) {
        this.vaultUnlisten = await window.__TAURI__.event.listen('vault-changed', () => {
          this.syncVaultFromDisk();
        });
      }
      await this.invoke('watch_vault', { vaultDir });
    } catch (err) {
      console.error('Failed to start filesystem watcher:', err);
    }
  }

  async syncVaultFromDisk() {
    if (!this.isTauri || !this.vaultDir) return;
    if (this.isSyncingVault) {
      this.syncQueued = true;
      return;
    }

    this.isSyncingVault = true;
    try {
      const [metadataList, folderList] = await Promise.all([
        this.invoke('list_vault_notes', { vaultDir: this.vaultDir }),
        this.invoke('list_vault_folders', { vaultDir: this.vaultDir })
      ]);
      const getMetaKey = meta => meta.rel_path || (meta.folder ? `${meta.folder}/${meta.title}.md` : `${meta.title}.md`);
      const diskByKey = new Map(metadataList.map(meta => [getMetaKey(meta), meta]));
      let changed = false;
      let activeNoteModifiedExternally = false;

      const nextFolders = new Set(Array.isArray(folderList) ? folderList : []);
      if (nextFolders.size !== this.folders.size || [...nextFolders].some(f => !this.folders.has(f))) {
        this.folders = nextFolders;
        changed = true;
      }

      for (const existingKey of Object.keys(this.notes)) {
        if (!diskByKey.has(existingKey) && !this.pendingSaves.has(existingKey)) {
          delete this.notes[existingKey];
          changed = true;
        }
      }

      await Promise.all(
        metadataList.map(async meta => {
          const noteKey = getMetaKey(meta);
          const existing = this.notes[noteKey];
          if (this.pendingSaves.has(noteKey)) {
            return;
          }

          if (
            !existing ||
            existing.filePath !== meta.file_path ||
            existing.modified !== meta.modified ||
            existing.folder !== (meta.folder || '')
          ) {
            try {
              const content = await this.invoke('read_note', { vaultDir: this.vaultDir, filePath: meta.file_path });
              if (
                !existing ||
                existing.content !== content ||
                existing.filePath !== meta.file_path ||
                existing.folder !== (meta.folder || '')
              ) {
                const { outlinks, tags } = this.parseMetadata(content);
                this.notes[noteKey] = {
                  title: meta.title,
                  filePath: meta.file_path,
                  relPath: noteKey,
                  folder: meta.folder || '',
                  modified: meta.modified || 0,
                  content,
                  outlinks,
                  backlinks: [],
                  tags
                };
                changed = true;
                if (this.activeNote === noteKey) {
                  activeNoteModifiedExternally = true;
                }
              } else {
                existing.modified = meta.modified;
              }
            } catch (err) {
              console.error(`Failed to sync note ${meta.file_path}:`, err);
            }
          }
        })
      );

      if (!changed) return;

      this.updateGraphLinks();
      this.openTabs = this.openTabs.filter(t => Boolean(this.notes[t]));

      if (this.activeNote && !this.notes[this.activeNote]) {
        this.activeNote = this.openTabs[this.openTabs.length - 1] || null;
        if (this.activeNote) {
          this.markdownInput.value = this.notes[this.activeNote].content;
          this.updateNoteHeader();
        } else {
          this.renderEmptyEditorState();
        }
      } else if (activeNoteModifiedExternally && this.activeNote && this.notes[this.activeNote]) {
        this.markdownInput.value = this.notes[this.activeNote].content;
      }

      if (this.activeNote && !this.isEditMode) {
        this.renderMarkdown();
      }

      this.updateStats();
      this.renderCalendar();
      this.renderFileList();
      this.renderTabs();
      this.renderRightSidebar();

      if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
        this.graph.setCustomTagColors(this.settings?.graphTagColors || {});
    this.graph.setData(this.notes);
    this.renderGraphLegend('primary');
      }

      if (this.statusTime && this.pendingSaves.size === 0) {
        this.statusTime.textContent = 'Synced';
      }
    } catch (err) {
      console.error('Failed to sync vault from disk:', err);
    } finally {
      this.isSyncingVault = false;
      if (this.syncQueued) {
        this.syncQueued = false;
        this.syncVaultFromDisk();
      }
    }
  }

  async chooseVaultFolder() {
    if (!this.isTauri) return;
    const dialogApi = window.__TAURI__ && window.__TAURI__.dialog;
    if (!dialogApi || typeof dialogApi.open !== 'function') {
      console.error('Tauri dialog plugin is not available.');
      return;
    }

    try {
      const selected = await dialogApi.open({
        directory: true,
        multiple: false,
        title: 'Select Zen Notes Vault Folder',
        defaultPath: this.vaultDir || undefined
      });

      if (typeof selected === 'string' && selected.trim()) {
        await this.flushAllSaves();
        await this.loadVaultFromDisk(selected);
      }
    } catch (err) {
      console.error('Failed to open vault folder dialog:', err);
    }
  }

  loadSampleVault() {
    const today = this.getTodayDateString();
    const now = Math.floor(Date.now() / 1000);
    this.folders = new Set(['Projects', 'Projects/Core', 'Daily']);
    this.notes = {
      'Welcome to Zen Notes.md': {
        title: 'Welcome to Zen Notes',
        folder: '',
        relPath: 'Welcome to Zen Notes.md',
        modified: now,
        content: `# Welcome to Zen Notes\n\nA lightning-fast, high-contrast note-taking app crafted for low-spec hardware.\n\n## Core Features in v0.4\n- **Instant Wikilinks**: Type \`[[\` to autocomplete, or jump to [[Architecture Overview]] or [[Daily ${today}]].\n- **Slash Commands**: Type \`/\` at the start of a line for rapid block insertion.\n- **Dynamic Progress Callout**: Track tasks live in View Mode.\n\n> [!progress]\n- [x] Fix multi-line text selection in Edit Mode\n- [ ] Explore Slash Commands & Drag-and-Drop\n- [ ] Preview Git Diffs before restoring\n> [!end]\n\n## Comparison Table\n| Feature | v0.3 | v0.4 |\n| --- | --- | --- |\n| Note Keying | By title | Unique relPath |\n| Git History | Restore only | Diff Preview + Restore |\n| Editor | Wikilinks | Slash Commands + Image Paste |\n\n#zen #productivity #archlinux\n`,
        outlinks: ['Architecture Overview', `Daily ${today}`],
        backlinks: [],
        tags: ['#zen', '#productivity', '#archlinux']
      },
      'Projects/Core/Architecture Overview.md': {
        title: 'Architecture Overview',
        folder: 'Projects/Core',
        relPath: 'Projects/Core/Architecture Overview.md',
        modified: now - 120,
        content: `# Architecture Overview\n\nUnlike Obsidian which bundles a 24MB ASAR with Chromium and WebGL overhead, Zen Notes is built for maximum responsiveness on dual-core hardware.\n\n## Links\n- [[Welcome to Zen Notes]]\n- [[Hardware Optimization]]\n\n#architecture #performance`,
        outlinks: ['Welcome to Zen Notes', 'Hardware Optimization'],
        backlinks: [],
        tags: ['#architecture', '#performance']
      },
      'Projects/Hardware Optimization.md': {
        title: 'Hardware Optimization',
        folder: 'Projects',
        relPath: 'Projects/Hardware Optimization.md',
        modified: now - 240,
        content: `# Hardware Optimization\n\nTuned for **1366x768** WLED TN panel:\n- Pitch black background (\`#000000\`) prevents backlight glow bleed.\n- Warm parchment light mode (\`#f4efe6\`) for glare-free daytime reading.\n- Zero unnecessary background polling or CPU churn.\n\nBack to [[Architecture Overview]]\n\n#hardware #display`,
        outlinks: ['Architecture Overview'],
        backlinks: [],
        tags: ['#hardware', '#display']
      },
      [`Daily/Daily ${today}.md`]: {
        title: `Daily ${today}`,
        folder: 'Daily',
        relPath: `Daily/Daily ${today}.md`,
        modified: now - 60,
        content: `# Daily Note — ${today}\n\n## Tasks for today\n- [ ] Explore Zen Notes v0.4\n- [ ] Link notes together with [[Welcome to Zen Notes]]\n\n## Quick Log\n- Organized notes into nested folders\n\n#daily`,
        outlinks: ['Welcome to Zen Notes'],
        backlinks: [],
        tags: ['#daily']
      }
    };

    this.openTabs = ['Welcome to Zen Notes.md'];
    this.updateGraphLinks();
  }

  getTodayDateString() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  getTimestampName() {
    const d = new Date();
    const dateStr = this.getTodayDateString();
    const timeStr = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    return `Note ${dateStr} ${timeStr}`;
  }

  // =========================================================================
  // Daily Note Calendar Mini-Widget
  // =========================================================================

  renderCalendar() {
    if (!this.calMonthLabelEl || !this.calGridEl) return;

    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    this.calMonthLabelEl.textContent = `${monthNames[this.calendarMonth]} ${this.calendarYear}`;
    this.calGridEl.innerHTML = '';

    const firstDay = new Date(this.calendarYear, this.calendarMonth, 1).getDay();
    const daysInMonth = new Date(this.calendarYear, this.calendarMonth + 1, 0).getDate();
    const todayStr = this.getTodayDateString();

    for (let i = 0; i < firstDay; i++) {
      const blank = document.createElement('span');
      blank.className = 'cal-cell cal-empty';
      this.calGridEl.appendChild(blank);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${this.calendarYear}-${String(this.calendarMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dailyTitle = `Daily ${dateStr}`;
      const dailyKey = this.notes[`Daily/${dailyTitle}.md`]
        ? `Daily/${dailyTitle}.md`
        : this.resolveNoteKey(dailyTitle);
      const hasNote = Boolean(dailyKey);
      const isToday = dateStr === todayStr;

      const btn = document.createElement('button');
      btn.className = 'cal-cell cal-day';
      if (isToday) btn.classList.add('is-today');
      if (hasNote) btn.classList.add('has-note');
      if (dailyKey && this.activeNote === dailyKey) btn.classList.add('is-active');

      btn.textContent = String(day);
      btn.title = hasNote ? `Open ${dailyTitle}` : `Create ${dailyTitle}`;

      if (hasNote) {
        const dot = document.createElement('span');
        dot.className = 'cal-dot';
        btn.appendChild(dot);
      }

      btn.addEventListener('click', () => {
        this.openDailyNoteForDate(dateStr);
      });

      this.calGridEl.appendChild(btn);
    }
    this.updateDailyStreakBadge();
  }

  computeDailyStreak() {
    const dailyDates = new Set();
    for (const [key, note] of Object.entries(this.notes)) {
      const m = (note?.title || key).match(/^Daily\s+(\d{4}-\d{2}-\d{2})$/i);
      if (m) dailyDates.add(m[1]);
    }
    if (dailyDates.size === 0) return 0;

    const toDateStr = d =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    if (!dailyDates.has(toDateStr(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
      if (!dailyDates.has(toDateStr(cursor))) return 0;
    }

    let streak = 0;
    while (dailyDates.has(toDateStr(cursor))) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  updateDailyStreakBadge() {
    if (!this.calStreakBadgeEl) return;
    const streak = this.computeDailyStreak();
    if (streak > 0) {
      const countEl = this.calStreakBadgeEl.querySelector('.streak-count');
      if (countEl) countEl.textContent = `${streak}d`;
      this.calStreakBadgeEl.title = `${streak}-day consecutive Daily Note streak`;
      this.calStreakBadgeEl.classList.remove('hidden');
    } else {
      this.calStreakBadgeEl.classList.add('hidden');
    }
  }

  async openDailyNoteForDate(dateStr) {
    const folder = (this.settings?.dailyFolder || 'Daily').trim();
    const pattern = (this.settings?.dailyNamingPattern || 'Daily {{date}}').trim();
    const dailyTitle = this.sanitizeTitle(pattern.replace(/\{\{\s*date\s*\}\}/gi, dateStr)) || `Daily ${dateStr}`;
    const template = `# Daily Note — ${dateStr}\n\n## Tasks\n- [ ] \n\n## Notes\n\n#daily`;
    await this.openNote(dailyTitle, { initialContent: template, folder });
  }

  // =========================================================================
  // Metadata, Wikilinks & Outline Parsing
  // =========================================================================

  parseFrontmatter(content) {
    const normalized = (content || '').replace(/\r\n/g, '\n');
    const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
    if (!match) return { props: {}, bodyStart: 0, hasFrontmatter: false };

    const props = {};
    const lines = match[1].split('\n');
    let currentKey = null;
    for (const line of lines) {
      const listMatch = line.match(/^\s*-\s+(.+)$/);
      if (listMatch && currentKey) {
        if (!Array.isArray(props[currentKey])) props[currentKey] = [];
        props[currentKey].push(listMatch[1].trim());
        continue;
      }
      const kv = line.match(/^([a-zA-Z0-9_\- ]+):\s*(.*)$/);
      if (kv) {
        const k = kv[1].trim();
        let v = kv[2].trim();
        currentKey = k;
        if (v.startsWith('[') && v.endsWith(']')) {
          props[k] = v
            .slice(1, -1)
            .split(',')
            .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
            .filter(Boolean);
        } else {
          props[k] = v.replace(/^['"]|['"]$/g, '');
        }
      }
    }
    return { props, bodyStart: match[0].length, hasFrontmatter: true };
  }

  serializeFrontmatter(props, body) {
    const entries = Object.entries(props).filter(([k]) => k.trim());
    if (entries.length === 0) return body;
    const yamlLines = ['---'];
    for (const [k, v] of entries) {
      if (Array.isArray(v)) {
        yamlLines.push(`${k}: [${v.join(', ')}]`);
      } else {
        yamlLines.push(`${k}: ${v}`);
      }
    }
    yamlLines.push('---', '');
    return yamlLines.join('\n') + body.replace(/^\n+/, '');
  }

  isValidTag(rawTag) {
    if (!rawTag) return false;
    const body = rawTag.startsWith('#') ? rawTag.slice(1) : rawTag;
    if (!body || !/[a-zA-Z]/.test(body)) return false;
    if (/^(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8}|0{3,4}|[fF]{3,4}|(?:[0-9]+[a-fA-F]|[a-fA-F]+[0-9])[0-9a-fA-F]{1,2})$/.test(body)) {
      return false;
    }
    return true;
  }

  parseMetadata(content) {
    const normalized = (content || '').replace(/\r\n/g, '\n');
    const outlinks = [];
    const tags = [];

    const { props, bodyStart, hasFrontmatter } = this.parseFrontmatter(normalized);
    if (props.tags) {
      const fmTags = Array.isArray(props.tags) ? props.tags : String(props.tags).split(/[\s,]+/);
      for (const rawT of fmTags) {
        const clean = rawT.trim();
        if (!clean) continue;
        const t = clean.startsWith('#') ? clean : `#${clean}`;
        if (this.isValidTag(t) && !tags.includes(t)) tags.push(t);
      }
    }

    // Strip frontmatter and fenced code blocks before scanning body
    const body = hasFrontmatter ? normalized.slice(bodyStart) : normalized;
    const bodyLines = body.split('\n');
    const nonCodeLines = [];
    let fenceChar = '';
    for (const line of bodyLines) {
      const trimmed = line.trimStart();
      if (!fenceChar) {
        if (trimmed.startsWith('```')) {
          fenceChar = '```';
          continue;
        }
        if (trimmed.startsWith('~~~')) {
          fenceChar = '~~~';
          continue;
        }
        nonCodeLines.push(line);
      } else {
        if (trimmed.startsWith(fenceChar)) {
          fenceChar = '';
        }
      }
    }

    // Strip inline code spans and URLs so #anchors or [[...]] inside them are ignored
    let cleaned = nonCodeLines.join('\n');
    cleaned = cleaned.replace(/(`+)([\s\S]*?)\1/g, ' ');
    cleaned = cleaned.replace(/!\[[^\]]*\]\((?:[^()\s]+|\([^()\s]*\))+\)/g, ' ');
    cleaned = cleaned.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^()\s]*\))+\)/g, '$1');
    cleaned = cleaned.replace(/https?:\/\/[^\s<>)\]]+/gi, ' ');

    const wikilinkRegex = /\[\[(.*?)\]\]/g;
    const tagRegex = /(?:^|\s)(#[a-zA-Z0-9_\-]+)/g;

    let match;
    while ((match = wikilinkRegex.exec(cleaned)) !== null) {
      const link = match[1].split('|')[0].trim();
      if (link && !outlinks.includes(link)) outlinks.push(link);
    }

    while ((match = tagRegex.exec(cleaned)) !== null) {
      const tag = match[1].trim();
      if (this.isValidTag(tag) && !tags.includes(tag)) tags.push(tag);
    }

    return { outlinks, tags };
  }

  getSessionStorageKey() {
    const scope = this.isTauri && this.vaultDir ? this.vaultDir : 'browser';
    return `zen_notes_session_${scope}`;
  }

  saveWorkspaceSession() {
    try {
      localStorage.setItem(
        this.getSessionStorageKey(),
        JSON.stringify({
          openTabs: this.openTabs,
          activeNote: this.activeNote,
          expandedFolders: Array.from(this.expandedFolders),
          splitActive: this.splitActive,
          splitTabs: this.splitTabs,
          splitNote: this.splitNote,
          splitNoteModes: this.splitNoteModes,
          focusedPane: this.focusedPane
        })
      );
    } catch (err) {
      console.warn('Could not save workspace session:', err);
    }
  }

  restoreWorkspaceSession() {
    try {
      const raw = localStorage.getItem(this.getSessionStorageKey());
      if (!raw) return;
      const s = JSON.parse(raw);
      if (Array.isArray(s.openTabs)) {
        const valid = s.openTabs.filter(
          t => t === '__blank__' || t === '__graph__' || Boolean(this.notes[t])
        );
        if (valid.length > 0) this.openTabs = valid;
      }
      if (
        s.activeNote &&
        (s.activeNote === '__blank__' || s.activeNote === '__graph__' || this.notes[s.activeNote])
      ) {
        this.activeNote = s.activeNote;
      }
      if (Array.isArray(s.expandedFolders)) {
        for (const f of s.expandedFolders) {
          if (this.folders.has(f)) this.expandedFolders.add(f);
        }
      }
      if (s.splitNoteModes && typeof s.splitNoteModes === 'object') {
        this.splitNoteModes = s.splitNoteModes;
      }
      if (s.splitActive) {
        const validSplit = Array.isArray(s.splitTabs)
          ? s.splitTabs.filter(t => t === '__blank__' || t === '__graph__' || Boolean(this.notes[t]))
          : [];
        if (validSplit.length > 0) {
          this.splitTabs = validSplit;
        } else if (s.splitNote && this.notes[s.splitNote]) {
          this.splitTabs = [s.splitNote];
        }
        const targetSplit =
          s.splitNote && (s.splitNote === '__blank__' || s.splitNote === '__graph__' || this.notes[s.splitNote])
            ? s.splitNote
            : this.splitTabs[0];
        if (targetSplit) {
          this.openSplitMode(targetSplit, { focus: s.focusedPane === 'secondary' });
        }
      }
      if (s.focusedPane === 'secondary' && this.splitActive) {
        this.setFocusedPane('secondary');
      } else {
        this.setFocusedPane('primary');
      }
    } catch (err) {
      console.warn('Could not restore workspace session:', err);
    }
  }

  parseHeadings(content) {
    const lines = (content || '').replace(/\r\n/g, '\n').split('\n');
    const headings = [];
    let inCode = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trimStart().startsWith('```')) {
        inCode = !inCode;
        continue;
      }
      if (inCode) continue;

      const m = line.match(/^(#{1,3})\s+(.+)$/);
      if (m) {
        headings.push({
          level: m[1].length,
          text: m[2].trim(),
          lineIndex: i,
          headingIndex: headings.length
        });
      }
    }
    return headings;
  }

  makeRelPath(title, folder = '') {
    const cleanFolder = (folder || '').replace(/^\/+|\/+$/g, '');
    return cleanFolder ? `${cleanFolder}/${title}.md` : `${title}.md`;
  }

  resolveNoteKey(target, srcFolder = null) {
    if (!target) return null;
    const raw = String(target).trim();
    if (!raw) return null;
    if (this.notes[raw]) return raw;
    if (this.notes[`${raw}.md`]) return `${raw}.md`;

    const lowerNoExt = raw.replace(/\.md$/i, '').toLowerCase();
    for (const key of Object.keys(this.notes)) {
      if (key.replace(/\.md$/i, '').toLowerCase() === lowerNoExt) {
        return key;
      }
    }

    // Match by title (prefer source note's folder, then root, then first match)
    const activeFolder =
      srcFolder !== null
        ? srcFolder
        : this.activeNote && this.notes[this.activeNote]
          ? this.notes[this.activeNote].folder
          : '';
    const exactMatches = [];
    const ciMatches = [];
    for (const [key, note] of Object.entries(this.notes)) {
      if (note.title === raw) exactMatches.push(key);
      else if (note.title.toLowerCase() === raw.toLowerCase()) ciMatches.push(key);
    }
    const candidates = exactMatches.length > 0 ? exactMatches : ciMatches;
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    const sameFolder = candidates.find(k => this.notes[k].folder === activeFolder);
    if (sameFolder) return sameFolder;
    const rootMatch = candidates.find(k => !this.notes[k].folder);
    return rootMatch || candidates[0];
  }

  getWikilinkSuggestions() {
    const counts = new Map();
    for (const note of Object.values(this.notes)) {
      const k = (note.title || '').toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return Object.values(this.notes).map(note => {
      const k = (note.title || '').toLowerCase();
      if ((counts.get(k) || 0) > 1) {
        return note.relPath.replace(/\.md$/i, '');
      }
      return note.title;
    });
  }

  updateGraphLinks() {
    const lowerKeyMap = new Map();
    const titleMap = new Map();
    const lowerTitleMap = new Map();

    for (const [key, note] of Object.entries(this.notes)) {
      note.backlinks = [];
      lowerKeyMap.set(key.replace(/\.md$/i, '').toLowerCase(), key);
      const t = note.title || '';
      if (!titleMap.has(t)) titleMap.set(t, []);
      titleMap.get(t).push(key);
      const lt = t.toLowerCase();
      if (!lowerTitleMap.has(lt)) lowerTitleMap.set(lt, []);
      lowerTitleMap.get(lt).push(key);
    }

    const resolveFast = (target, srcFolder) => {
      if (!target) return null;
      const raw = String(target).trim();
      if (!raw) return null;
      if (this.notes[raw]) return raw;
      if (this.notes[`${raw}.md`]) return `${raw}.md`;

      const lowerNoExt = raw.replace(/\.md$/i, '').toLowerCase();
      if (lowerKeyMap.has(lowerNoExt)) return lowerKeyMap.get(lowerNoExt);

      const candidates = titleMap.get(raw) || lowerTitleMap.get(raw.toLowerCase());
      if (!candidates || candidates.length === 0) return null;
      if (candidates.length === 1) return candidates[0];

      const sameFolder = candidates.find(k => this.notes[k].folder === srcFolder);
      if (sameFolder) return sameFolder;
      const rootMatch = candidates.find(k => !this.notes[k].folder);
      return rootMatch || candidates[0];
    };

    for (const [srcKey, note] of Object.entries(this.notes)) {
      for (const target of note.outlinks) {
        const targetKey = resolveFast(target, note.folder);
        if (targetKey && this.notes[targetKey]) {
          if (!this.notes[targetKey].backlinks.includes(srcKey)) {
            this.notes[targetKey].backlinks.push(srcKey);
          }
        }
      }
    }
  }

  scheduleVaultRecalc({ delay = 450 } = {}) {
    if (this._vaultRecalcTimer) {
      clearTimeout(this._vaultRecalcTimer);
    }
    this._vaultRecalcTimer = setTimeout(() => {
      this._vaultRecalcTimer = null;
      this.updateGraphLinks();
      this.renderRightSidebar();
      this.renderGlobalTags();
    }, delay);
  }

  flushVaultRecalc() {
    if (!this._vaultRecalcTimer) return;
    clearTimeout(this._vaultRecalcTimer);
    this._vaultRecalcTimer = null;
    this.updateGraphLinks();
    this.renderRightSidebar();
    this.renderGlobalTags();
  }

  async openExternalUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (this.isTauri) {
      try {
        await this.invoke('open_external_url', { url });
      } catch (err) {
        console.warn('Could not open external URL:', url, err);
      }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  // =========================================================================
  // Hierarchical File Tree (Folders, Sorting, Expand/Collapse, Archive)
  // =========================================================================

  buildFileTree() {
    const root = { name: '', path: '', folders: new Map(), notes: [] };

    const ensureFolderNode = folderPath => {
      if (!folderPath) return root;
      const parts = folderPath.split('/').filter(Boolean);
      let curr = root;
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        if (!curr.folders.has(part)) {
          curr.folders.set(part, {
            name: part,
            path: acc,
            folders: new Map(),
            notes: []
          });
        }
        curr = curr.folders.get(part);
      }
      return curr;
    };

    const isHiddenAssetFolder = fp =>
      !this.showAssetsFolder && (fp === 'assets' || fp.startsWith('assets/'));

    for (const folderPath of this.folders) {
      if (isHiddenAssetFolder(folderPath)) continue;
      ensureFolderNode(folderPath);
    }

    for (const note of Object.values(this.notes)) {
      if (isHiddenAssetFolder(note.folder || '')) continue;
      const parent = ensureFolderNode(note.folder || '');
      parent.notes.push(note);
    }

    return root;
  }

  sortFolderNodes(folderNodes) {
    return folderNodes.sort((a, b) => {
      if (a.path === '_archive' && b.path !== '_archive') return 1;
      if (b.path === '_archive' && a.path !== '_archive') return -1;
      const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      return this.sortBy === 'name-desc' ? -cmp : cmp;
    });
  }

  sortNotesList(notesArr) {
    return notesArr.sort((a, b) => {
      if (this.sortBy === 'name-desc') {
        return b.title.toLowerCase().localeCompare(a.title.toLowerCase());
      }
      if (this.sortBy === 'date-desc') {
        return (b.modified || 0) - (a.modified || 0);
      }
      if (this.sortBy === 'date-asc') {
        return (a.modified || 0) - (b.modified || 0);
      }
      return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
    });
  }


  togglePinNote(noteKey) {
    if (!noteKey || !this.notes[noteKey]) return;
    if (this.pinnedNotes.has(noteKey)) {
      this.pinnedNotes.delete(noteKey);
    } else {
      this.pinnedNotes.add(noteKey);
    }
    localStorage.setItem('zen_notes_pinned', JSON.stringify(Array.from(this.pinnedNotes)));
    this.renderPinnedList();
    if (this.activeNote === '__blank__') this.renderBlankTabView();
  }

  recordRecentNote(noteKey) {
    if (!noteKey || noteKey === '__blank__' || !this.notes[noteKey]) return;
    this.recentNotes = [noteKey, ...this.recentNotes.filter(k => k !== noteKey)].slice(0, 8);
    localStorage.setItem('zen_notes_recent', JSON.stringify(this.recentNotes));
  }

  renderPinnedList() {
    if (!this.pinnedSectionEl || !this.pinnedListEl) return;
    const valid = Array.from(this.pinnedNotes).filter(k => Boolean(this.notes[k]));
    if (valid.length === 0) {
      this.pinnedSectionEl.classList.add('hidden');
      this.pinnedListEl.innerHTML = '';
      return;
    }
    this.pinnedSectionEl.classList.remove('hidden');
    this.pinnedListEl.innerHTML = '';
    for (const key of valid) {
      const note = this.notes[key];
      const li = document.createElement('li');
      li.className = `tree-row tree-item ${this.activeNote === key ? 'active' : ''}`;
      li.title = key;
      li.innerHTML = `<span class="tree-chevron"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></span><span class="tree-label">${this.escapeHtml(note.title)}</span>`;
      li.addEventListener('click', e => this.openNote(key, { newTab: e.ctrlKey || e.metaKey }));
      this.pinnedListEl.appendChild(li);
    }
  }

  renderFileList() {
    this.fileListEl.innerHTML = '';
    const tree = this.buildFileTree();

    const renderFolderChildren = (node, containerEl, depth) => {
      const sortedFolders = this.sortFolderNodes(Array.from(node.folders.values()));
      const sortedNotes = this.sortNotesList([...node.notes]);

      for (const folderNode of sortedFolders) {
        const isExpanded = this.expandedFolders.has(folderNode.path);
        const isArchive = folderNode.path === '_archive' || folderNode.path.startsWith('_archive/');

        const groupLi = document.createElement('li');
        groupLi.className = 'tree-folder-group';

        const row = document.createElement('div');
        row.className = `tree-row tree-folder-row ${isArchive ? 'is-archive' : ''}`;
        row.style.paddingLeft = `${8 + depth * 14}px`;

        const chevron = document.createElement('span');
        chevron.className = 'tree-chevron';
        chevron.textContent = isExpanded ? '▾' : '▸';

        const icon = document.createElement('span');
        icon.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = folderNode.name;

        row.append(chevron, icon, label);

        if (!isArchive) {
          const actions = document.createElement('div');
          actions.className = 'tree-row-actions';
          const archBtn = document.createElement('button');
          archBtn.className = 'tree-archive-btn';
          archBtn.title = 'Move folder to _archive';
          archBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4"/></svg>';
          archBtn.addEventListener('click', e => {
            e.stopPropagation();
            this.archiveFolder(folderNode.path);
          });
          actions.appendChild(archBtn);
          row.appendChild(actions);
        }

        row.addEventListener('click', () => {
          if (this.expandedFolders.has(folderNode.path)) {
            this.expandedFolders.delete(folderNode.path);
          } else {
            this.expandedFolders.add(folderNode.path);
          }
          this.renderFileList();
        });

        row.addEventListener('contextmenu', e => {
          e.preventDefault();
          e.stopPropagation();
          this.showContextMenu(e.clientX, e.clientY, {
            type: 'folder',
            path: folderNode.path,
            name: folderNode.name,
            isArchive
          });
        });

        // Drag-and-Drop for folders
        row.draggable = true;
        row.addEventListener('dragstart', e => {
          e.stopPropagation();
          row.classList.add('is-dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'folder', relPath: folderNode.path }));
        });
        row.addEventListener('dragend', () => {
          row.classList.remove('is-dragging');
          this.fileListEl.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
          this.fileListEl.classList.remove('drop-target-root');
        });
        row.addEventListener('dragover', e => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          row.classList.add('drop-target');
          this.fileListEl.classList.remove('drop-target-root');
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drop-target');
        });
        row.addEventListener('drop', e => {
          e.preventDefault();
          e.stopPropagation();
          row.classList.remove('drop-target');
          this.fileListEl.classList.remove('drop-target-root');
          try {
            const payload = JSON.parse(e.dataTransfer.getData('text/plain') || '{}');
            if (payload.relPath && payload.relPath !== folderNode.path) {
              this.moveItem(payload.relPath, folderNode.path);
            }
          } catch (err) {
            console.warn('Invalid drag payload:', err);
          }
        });

        const childrenUl = document.createElement('ul');
        childrenUl.className = `tree-children ${isExpanded ? '' : 'collapsed'}`;
        renderFolderChildren(folderNode, childrenUl, depth + 1);

        groupLi.append(row, childrenUl);
        containerEl.appendChild(groupLi);
      }

      for (const note of sortedNotes) {
        const isArchived = (note.folder || '').startsWith('_archive');
        const li = document.createElement('li');
        li.className = `tree-row tree-item ${this.activeNote === note.relPath ? 'active' : ''}`;
        li.style.paddingLeft = `${8 + depth * 14}px`;
        li.draggable = true;

        const spacer = document.createElement('span');
        spacer.className = 'tree-chevron';
        spacer.textContent = '';

        const icon = document.createElement('span');
        icon.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = note.title;

        li.append(spacer, icon, label);

        if (!isArchived) {
          const actions = document.createElement('div');
          actions.className = 'tree-row-actions';
          const archBtn = document.createElement('button');
          archBtn.className = 'tree-archive-btn';
          archBtn.title = 'Move note to _archive';
          archBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4"/></svg>';
          archBtn.addEventListener('click', e => {
            e.stopPropagation();
            this.archiveNote(note.relPath);
          });
          actions.appendChild(archBtn);
          li.appendChild(actions);
        }

        li.addEventListener('click', e => {
          this.openNote(note.relPath, { newTab: e.ctrlKey || e.metaKey });
        });

        li.addEventListener('auxclick', e => {
          if (e.button === 1) {
            e.preventDefault();
            this.openNote(note.relPath, { newTab: true });
          }
        });

        li.addEventListener('contextmenu', e => {
          e.preventDefault();
          e.stopPropagation();
          this.showContextMenu(e.clientX, e.clientY, {
            type: 'note',
            key: note.relPath,
            title: note.title,
            isArchive: isArchived
          });
        });

        li.addEventListener('dragstart', e => {
          e.stopPropagation();
          li.classList.add('is-dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'note', relPath: note.relPath }));
        });
        li.addEventListener('dragend', () => {
          li.classList.remove('is-dragging');
          this.fileListEl.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
          this.fileListEl.classList.remove('drop-target-root');
        });

        containerEl.appendChild(li);
      }
    };

    renderFolderChildren(tree, this.fileListEl, 0);
    this.renderGlobalTags();
  }

  async moveItem(srcRelPath, destFolderRelPath = '') {
    if (!srcRelPath) return;
    const cleanDest = (destFolderRelPath || '').replace(/^\/+|\/+$/g, '');
    const isFolder = !this.notes[srcRelPath];

    if (isFolder && (cleanDest === srcRelPath || cleanDest.startsWith(`${srcRelPath}/`))) {
      if (this.statusTime) this.statusTime.textContent = 'Cannot move folder into itself';
      return;
    }

    if (this.isTauri && this.vaultDir) {
      try {
        await this.flushAllSaves();
        const newRelPath = await this.invoke('move_item', {
          vaultDir: this.vaultDir,
          srcRelPath,
          destFolderRelPath: cleanDest
        });
        // Migrate openTabs, activeNote, history, noteModes before sync
        if (!isFolder) {
          this._migrateNoteKey(srcRelPath, newRelPath);
        } else {
          this._migrateFolderKeys(srcRelPath, newRelPath);
        }
        await this.syncVaultFromDisk();
        if (cleanDest) this.expandedFolders.add(cleanDest);
        this.renderFileList();
        this.renderTabs();
        this.updateNoteHeader();
        this.scheduleGitSnapshot(newRelPath);
        if (this.statusTime) this.statusTime.textContent = 'Moved';
      } catch (err) {
        console.error('Failed to move item:', err);
        if (this.statusTime) this.statusTime.textContent = String(err);
      }
      return;
    }

    // Browser fallback move
    if (!isFolder) {
      const note = this.notes[srcRelPath];
      if (!note) return;
      const newRelPath = this.makeRelPath(note.title, cleanDest);
      if (newRelPath === srcRelPath) return;
      if (this.notes[newRelPath]) {
        if (this.statusTime) this.statusTime.textContent = 'Item already exists in destination';
        return;
      }
      delete this.notes[srcRelPath];
      note.folder = cleanDest;
      note.relPath = newRelPath;
      note.modified = Math.floor(Date.now() / 1000);
      this.notes[newRelPath] = note;
      this._migrateNoteKey(srcRelPath, newRelPath);
      if (cleanDest) {
        this.addFolderAncestors(cleanDest);
        this.expandedFolders.add(cleanDest);
      }
    } else {
      const folderName = srcRelPath.split('/').filter(Boolean).pop();
      const newFolderPath = cleanDest ? `${cleanDest}/${folderName}` : folderName;
      if (newFolderPath === srcRelPath) return;

      const nextFolders = new Set();
      for (const f of this.folders) {
        if (f === srcRelPath) nextFolders.add(newFolderPath);
        else if (f.startsWith(`${srcRelPath}/`)) nextFolders.add(`${newFolderPath}${f.slice(srcRelPath.length)}`);
        else nextFolders.add(f);
      }
      this.folders = nextFolders;
      if (cleanDest) {
        this.addFolderAncestors(cleanDest);
        this.expandedFolders.add(cleanDest);
      }
      this.expandedFolders.add(newFolderPath);

      const nextNotes = {};
      for (const [k, nObj] of Object.entries(this.notes)) {
        if (nObj.folder === srcRelPath || (nObj.folder && nObj.folder.startsWith(`${srcRelPath}/`))) {
          const updatedFolder = `${newFolderPath}${nObj.folder.slice(srcRelPath.length)}`;
          const newKey = this.makeRelPath(nObj.title, updatedFolder);
          nObj.folder = updatedFolder;
          nObj.relPath = newKey;
          nextNotes[newKey] = nObj;
          this._migrateNoteKey(k, newKey);
        } else {
          nextNotes[k] = nObj;
        }
      }
      this.notes = nextNotes;
    }

    this.updateGraphLinks();
    this.persistBrowserVault();
    this.renderFileList();
    this.renderTabs();
    this.updateNoteHeader();
    if (this.statusTime) this.statusTime.textContent = 'Moved';
  }

  _migrateNoteKey(oldKey, newKey) {
    if (!oldKey || !newKey || oldKey === newKey) return;
    if (this.noteModes[oldKey]) {
      this.noteModes[newKey] = this.noteModes[oldKey];
      delete this.noteModes[oldKey];
      localStorage.setItem('zen_notes_modes', JSON.stringify(this.noteModes));
    }
    if (this.browserSnapshots[oldKey]) {
      this.browserSnapshots[newKey] = this.browserSnapshots[oldKey];
      delete this.browserSnapshots[oldKey];
    }
    this.openTabs = this.openTabs.map(t => (t === oldKey ? newKey : t));
    this.history = this.history.map(t => (t === oldKey ? newKey : t));
    if (this.activeNote === oldKey) {
      this.activeNote = newKey;
    }
  }

  _migrateFolderKeys(oldPrefix, newPrefix) {
    if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return;
    const prefixSlash = `${oldPrefix}/`;
    const mapKey = k => (k.startsWith(prefixSlash) ? `${newPrefix}/${k.slice(prefixSlash.length)}` : k);
    this.openTabs = this.openTabs.map(mapKey);
    this.history = this.history.map(mapKey);
    if (this.activeNote && this.activeNote.startsWith(prefixSlash)) {
      this.activeNote = mapKey(this.activeNote);
    }
    const nextModes = {};
    for (const [k, v] of Object.entries(this.noteModes)) {
      nextModes[mapKey(k)] = v;
    }
    this.noteModes = nextModes;
    localStorage.setItem('zen_notes_modes', JSON.stringify(this.noteModes));
  }

  expandAllFolders() {
    for (const f of this.folders) {
      this.expandedFolders.add(f);
    }
    this.renderFileList();
  }

  collapseAllFolders() {
    this.expandedFolders.clear();
    this.renderFileList();
  }

  async createSubfolder(parentFolder = '') {
    const label = parentFolder ? `New Folder in "${parentFolder}"` : 'New Folder';
    const name = await this.promptInputModal(label, 'Folder name...');
    if (!name) return;

    const cleanName = name.trim().replace(/[/\\:*?"<>|]/g, '-');
    if (!cleanName) return;

    const relPath = parentFolder ? `${parentFolder}/${cleanName}` : cleanName;

    if (this.isTauri && this.vaultDir) {
      try {
        const createdRel = await this.invoke('create_folder', {
          vaultDir: this.vaultDir,
          relPath
        });
        this.addFolderAncestors(createdRel);
        this.expandedFolders.add(createdRel);
        if (parentFolder) this.expandedFolders.add(parentFolder);
      } catch (err) {
        console.error('Failed to create folder:', err);
        return;
      }
    } else {
      this.addFolderAncestors(relPath);
      this.expandedFolders.add(relPath);
      if (parentFolder) this.expandedFolders.add(parentFolder);
      this.persistBrowserVault();
    }

    this.renderFileList();
  }

  async createNoteInFolder(folderPath = '') {
    const label = folderPath ? `New Note in "${folderPath}"` : 'New Note';
    const defaultName = this.getTimestampName();
    const title = await this.promptInputModal(label, 'Note title...', defaultName);
    if (!title) return;

    const cleanTitle = this.sanitizeTitle(title);
    if (!cleanTitle) return;

    if (folderPath) {
      this.addFolderAncestors(folderPath);
      this.expandedFolders.add(folderPath);
    }

    await this.openNote(this.makeRelPath(cleanTitle, folderPath), { folder: folderPath, title: cleanTitle });
    this.markdownInput.focus();
  }

  async renameFolderPrompt(folderPath, currentName) {
    const newName = await this.promptInputModal(
      `Rename Folder "${currentName}"`,
      'New folder name...',
      currentName
    );
    if (!newName || newName.trim() === currentName) return;

    const cleanName = this.sanitizeTitle(newName);
    if (!cleanName || cleanName === currentName) return;

    const parentPrefix = folderPath.includes('/')
      ? folderPath.slice(0, folderPath.lastIndexOf('/'))
      : '';
    const newFolderPath = parentPrefix ? `${parentPrefix}/${cleanName}` : cleanName;

    if (this.isTauri && this.vaultDir) {
      try {
        await this.flushAllSaves();
        await this.invoke('rename_folder', {
          vaultDir: this.vaultDir,
          oldRelPath: folderPath,
          newName: cleanName
        });
        await this.syncVaultFromDisk();
      } catch (err) {
        console.error('Failed to rename folder:', err);
        if (this.statusTime) this.statusTime.textContent = String(err);
      }
      return;
    }

    // Browser fallback
    const nextFolders = new Set();
    for (const f of this.folders) {
      if (f === folderPath) nextFolders.add(newFolderPath);
      else if (f.startsWith(`${folderPath}/`)) nextFolders.add(`${newFolderPath}${f.slice(folderPath.length)}`);
      else nextFolders.add(f);
    }
    this.folders = nextFolders;
    const nextNotes = {};
    for (const [k, note] of Object.entries(this.notes)) {
      if (note.folder === folderPath || (note.folder && note.folder.startsWith(`${folderPath}/`))) {
        const nextFolder = note.folder === folderPath
          ? newFolderPath
          : `${newFolderPath}${note.folder.slice(folderPath.length)}`;
        const newKey = this.makeRelPath(note.title, nextFolder);
        note.folder = nextFolder;
        note.relPath = newKey;
        nextNotes[newKey] = note;
        this._migrateNoteKey(k, newKey);
      } else {
        nextNotes[k] = note;
      }
    }
    this.notes = nextNotes;
    this.updateGraphLinks();
    this.persistBrowserVault();
    this.renderFileList();
    this.updateNoteHeader();
  }

  async renameNotePrompt(noteKey) {
    const note = this.notes[noteKey];
    const oldTitle = note ? note.title : noteKey;
    const newTitle = await this.promptInputModal(
      `Rename Note "${oldTitle}"`,
      'New note title...',
      oldTitle
    );
    if (!newTitle || newTitle.trim() === oldTitle) return;
    await this.renameNoteByTitle(noteKey, newTitle);
  }

  async duplicateNote(noteKey) {
    const note = this.notes[noteKey];
    if (!note) return;

    if (this.isTauri && this.vaultDir && note.filePath) {
      try {
        await this.flushNoteSave(noteKey);
        const meta = await this.invoke('duplicate_note', {
          vaultDir: this.vaultDir,
          filePath: note.filePath
        });
        await this.syncVaultFromDisk();
        const copyKey = meta.rel_path || this.makeRelPath(meta.title, meta.folder || '');
        await this.openNote(copyKey, { newTab: true });
      } catch (err) {
        console.error('Failed to duplicate note:', err);
      }
      return;
    }

    // Browser fallback
    let copyTitle = `${note.title} Copy`;
    let copyKey = this.makeRelPath(copyTitle, note.folder || '');
    let idx = 2;
    while (this.notes[copyKey]) {
      copyTitle = `${note.title} Copy ${idx++}`;
      copyKey = this.makeRelPath(copyTitle, note.folder || '');
    }
    const now = Math.floor(Date.now() / 1000);
    const { outlinks, tags } = this.parseMetadata(note.content);
    this.notes[copyKey] = {
      title: copyTitle,
      folder: note.folder || '',
      relPath: copyKey,
      modified: now,
      content: note.content,
      outlinks,
      backlinks: [],
      tags
    };
    this.updateGraphLinks();
    this.persistBrowserVault();
    this.renderFileList();
    this.renderCalendar();
    await this.openNote(copyKey, { newTab: true });
  }

  async deleteItemPermanently(type, identifier) {
    const label = type === 'folder' ? `folder "${identifier}"` : `note "${identifier}"`;
    const confirmText = await this.promptInputModal(
      `Delete ${label} permanently?`,
      'Type DELETE to confirm',
      'DELETE'
    );
    if (confirmText !== 'DELETE') return;

    if (type === 'note') {
      const note = this.notes[identifier];
      if (!note) return;
      const relPath = note.relPath || (note.folder ? `${note.folder}/${identifier}.md` : `${identifier}.md`);

      if (this.isTauri && this.vaultDir) {
        try {
          await this.flushNoteSave(identifier);
          await this.invoke('delete_permanently', { vaultDir: this.vaultDir, relPath });
          await this.syncVaultFromDisk();
        } catch (err) {
          console.error('Failed to delete note:', err);
        }
        return;
      }

      delete this.notes[identifier];
      this.closeTab(identifier);
      this.updateGraphLinks();
      this.persistBrowserVault();
      this.renderFileList();
      this.renderCalendar();
    } else if (type === 'folder') {
      if (this.isTauri && this.vaultDir) {
        try {
          await this.flushAllSaves();
          await this.invoke('delete_permanently', { vaultDir: this.vaultDir, relPath: identifier });
          await this.syncVaultFromDisk();
        } catch (err) {
          console.error('Failed to delete folder:', err);
        }
        return;
      }

      const nextFolders = new Set();
      for (const f of this.folders) {
        if (f !== identifier && !f.startsWith(`${identifier}/`)) {
          nextFolders.add(f);
        }
      }
      this.folders = nextFolders;
      for (const [nTitle, nObj] of Object.entries(this.notes)) {
        if (nObj.folder === identifier || (nObj.folder && nObj.folder.startsWith(`${identifier}/`))) {
          delete this.notes[nTitle];
          this.openTabs = this.openTabs.filter(t => t !== nTitle);
        }
      }
      if (this.activeNote && !this.notes[this.activeNote]) {
        this.activeNote = this.openTabs[0] || Object.keys(this.notes)[0] || null;
        if (this.activeNote) await this.openNote(this.activeNote);
        else this.renderEmptyEditorState();
      }
      this.updateGraphLinks();
      this.persistBrowserVault();
      this.renderFileList();
      this.renderTabs();
      this.renderCalendar();
    }
  }

  async copyToClipboard(text, feedback = 'Copied to clipboard') {
    try {
      await navigator.clipboard.writeText(text);
      if (this.statusTime) this.statusTime.textContent = feedback;
    } catch (err) {
      console.warn('Clipboard write failed:', err);
    }
  }

  async archiveNote(noteKey) {
    const note = this.notes[noteKey];
    if (!note) return;

    if (this.isTauri && this.vaultDir) {
      try {
        await this.flushNoteSave(noteKey);
        const relPath = note.relPath || noteKey;
        const newRel = await this.invoke('archive_item', { vaultDir: this.vaultDir, relPath });
        this._migrateNoteKey(noteKey, newRel);
        await this.syncVaultFromDisk();
      } catch (err) {
        console.error('Failed to archive note:', err);
      }
      return;
    }

    const archiveFolder = '_archive';
    this.addFolderAncestors(archiveFolder);
    const newKey = `_archive/${note.title}.md`;
    delete this.notes[noteKey];
    note.folder = archiveFolder;
    note.relPath = newKey;
    note.modified = Math.floor(Date.now() / 1000);
    this.notes[newKey] = note;
    this._migrateNoteKey(noteKey, newKey);
    this.updateGraphLinks();
    this.persistBrowserVault();
    this.renderFileList();
    this.renderTabs();
    this.updateNoteHeader();
  }

  async archiveFolder(folderPath) {
    if (!folderPath || folderPath === '_archive' || folderPath.startsWith('_archive/')) return;

    if (this.isTauri && this.vaultDir) {
      try {
        await this.flushAllSaves();
        await this.invoke('archive_item', { vaultDir: this.vaultDir, relPath: folderPath });
        await this.syncVaultFromDisk();
      } catch (err) {
        console.error('Failed to archive folder:', err);
      }
      return;
    }

    const folderName = folderPath.split('/').filter(Boolean).pop();
    const targetPrefix = `_archive/${folderName}`;

    const nextFolders = new Set();
    for (const f of this.folders) {
      if (f === folderPath) {
        nextFolders.add(targetPrefix);
      } else if (f.startsWith(`${folderPath}/`)) {
        nextFolders.add(`${targetPrefix}${f.slice(folderPath.length)}`);
      } else {
        nextFolders.add(f);
      }
    }
    this.folders = nextFolders;
    this.addFolderAncestors(targetPrefix);

    const nextNotes = {};
    for (const [k, note] of Object.entries(this.notes)) {
      if (note.folder === folderPath || (note.folder && note.folder.startsWith(`${folderPath}/`))) {
        const nextFolder = note.folder === folderPath
          ? targetPrefix
          : `${targetPrefix}${note.folder.slice(folderPath.length)}`;
        const newKey = this.makeRelPath(note.title, nextFolder);
        note.folder = nextFolder;
        note.relPath = newKey;
        nextNotes[newKey] = note;
        this._migrateNoteKey(k, newKey);
      } else {
        nextNotes[k] = note;
      }
    }
    this.notes = nextNotes;
    this.updateGraphLinks();

    this.persistBrowserVault();
    this.renderFileList();
    this.updateNoteHeader();
  }

  // =========================================================================
  // Obsidian-Style Right-Click Context Menus (File Tree & Editor)
  // =========================================================================

  showContextMenu(x, y, target) {
    this.contextMenuEl.innerHTML = '';
    const items = [];

    if (target.type === 'folder') {
      items.push(
        { label: 'New Note Here', onClick: () => this.createNoteInFolder(target.path) },
        { label: 'New Folder Here', onClick: () => this.createSubfolder(target.path) },
        { label: 'Rename Folder', onClick: () => this.renameFolderPrompt(target.path, target.name) },
        { divider: true },
        {
          label: 'Copy Path',
          onClick: () =>
            this.copyToClipboard(
              this.vaultDir ? `${this.vaultDir}/${target.path}` : target.path,
              'Path copied'
            )
        },
        {
          label: 'Copy Relative Path',
          onClick: () => this.copyToClipboard(target.path, 'Relative path copied')
        },
        { divider: true }
      );
      if (!target.isArchive) {
        items.push({
          label: 'Move to Archive',
          onClick: () => this.archiveFolder(target.path)
        });
      }
      items.push({
        label: 'Delete Permanently',
        danger: true,
        onClick: () => this.deleteItemPermanently('folder', target.path)
      });
    } else if (target.type === 'note') {
      const noteKey = target.key || target.title;
      const note = this.notes[noteKey];
      const relPath = note?.relPath || noteKey;
      const fullPath = note?.filePath || relPath;

      const isPinned = this.pinnedNotes.has(noteKey);
      items.push(
        { label: 'Open in New Tab', onClick: () => this.openNote(noteKey, { newTab: true }) },
        { label: '◫ Split Right', onClick: () => this.openSplitMode(noteKey, { newTab: true, focus: true }) },
        { label: 'Export as HTML', onClick: () => this.exportNoteAsHtml(noteKey) },
        { label: isPinned ? 'Unpin Note' : 'Pin Note', onClick: () => this.togglePinNote(noteKey) },
        { label: 'Rename Note', onClick: () => this.renameNotePrompt(noteKey) },
        { label: 'Duplicate Note', onClick: () => this.duplicateNote(noteKey) },
        { divider: true },
        { label: 'Copy Path', onClick: () => this.copyToClipboard(fullPath, 'Path copied') },
        { label: 'Copy Relative Path', onClick: () => this.copyToClipboard(relPath, 'Relative path copied') },
        { divider: true }
      );
      if (!target.isArchive) {
        items.push({
          label: 'Move to Archive',
          onClick: () => this.archiveNote(noteKey)
        });
      }
      items.push({
        label: 'Delete Permanently',
        danger: true,
        onClick: () => this.deleteItemPermanently('note', noteKey)
      });
    } else if (target.type === 'tab') {
      const tabKey = target.key;
      const pane = target.pane || 'primary';
      const isRealNote = tabKey && tabKey !== '__blank__' && tabKey !== '__graph__' && Boolean(this.notes[tabKey]);
      if (pane === 'primary') {
        items.push({
          label: '◫ Split Right',
          onClick: () => this.openSplitMode(tabKey, { newTab: true, focus: true })
        });
      } else {
        items.push({
          label: '◫ Open in Primary Pane',
          onClick: () => {
            if (tabKey === '__graph__') this.openGraphView('primary');
            else if (tabKey === '__blank__') this.openBlankTab({ pane: 'primary' });
            else this.openNote(tabKey, { newTab: true, pane: 'primary' });
          }
        });
      }
      if (isRealNote) {
        items.push({
          label: 'Export as HTML',
          onClick: () => this.exportNoteAsHtml(tabKey)
        });
      }
      items.push({ divider: true });
      items.push({
        label: '× Close Tab',
        onClick: () => {
          if (pane === 'secondary') this.closeSplitTab(tabKey);
          else this.closeTab(tabKey);
        }
      });
    } else if (target.type === 'editor') {
      const ed = target.editor || this.getFocusedEditor() || this.markdownInput;
      const selected = ed.getSelectedText();
      items.push(
        {
          label: 'Cut',
          shortcut: 'Ctrl+X',
          onClick: async () => {
            if (selected) {
              await this.copyToClipboard(selected, 'Cut');
              ed.insertAtCursor('');
            }
          }
        },
        {
          label: 'Copy',
          shortcut: 'Ctrl+C',
          onClick: async () => {
            if (selected) await this.copyToClipboard(selected, 'Copied');
          }
        },
        {
          label: 'Paste',
          shortcut: 'Ctrl+V',
          onClick: async () => {
            try {
              const text = await navigator.clipboard.readText();
              if (text) ed.insertAtCursor(text.replace(/\r\n/g, '\n'));
            } catch (err) {
              console.warn('Clipboard read failed:', err);
            }
          }
        },
        { divider: true },
        {
          label: 'Format',
          shortcut: '▸',
          submenu: [
            { label: 'B  Bold', shortcut: 'Ctrl+B', onClick: () => ed.wrapSelection('**', '**', 'bold') },
            { label: 'I  Italic', shortcut: 'Ctrl+I', onClick: () => ed.wrapSelection('*', '*', 'italic') },
            { label: 'S  Strikethrough', onClick: () => ed.wrapSelection('~~', '~~', 'text') },
            { label: '<> Code', onClick: () => ed.wrapSelection('`', '`', 'code') }
          ]
        },
        {
          label: '¶  Paragraph',
          shortcut: '▸',
          submenu: [
            { label: 'H1  Heading 1', onClick: () => ed.applyBlockFormat('h1') },
            { label: 'H2  Heading 2', onClick: () => ed.applyBlockFormat('h2') },
            { label: 'H3  Heading 3', onClick: () => ed.applyBlockFormat('h3') },
            { label: '•  Bullet List', onClick: () => ed.applyBlockFormat('bullet') },
            { label: 'Checklist', onClick: () => ed.applyBlockFormat('checklist') },
            { label: 'Blockquote', onClick: () => ed.applyBlockFormat('blockquote') },
            { label: '¶  Plain Paragraph', onClick: () => ed.applyBlockFormat('paragraph') }
          ]
        },
        {
          label: 'Insert',
          shortcut: '▸',
          submenu: [
            { label: 'Wikilink', shortcut: '[[...]]', onClick: () => ed.wrapSelection('[[', ']]', '') },
            {
              label: 'Table (3×3)',
              onClick: () =>
                ed.insertAtCursor(
                  '\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n| Cell 4 | Cell 5 | Cell 6 |\n'
                )
            },
            {
              label: 'Progress Callout',
              onClick: () => ed.insertProgressCallout()
            },
            {
              label: 'Note Template',
              onClick: () => this.openTemplatePicker({ mode: 'insert', editor: ed })
            },
            { label: 'Today’s Date', onClick: () => ed.insertAtCursor(this.getTodayDateString()) }
          ]
        }
      );
    }

    for (const item of items) {
      if (item.divider) {
        const div = document.createElement('div');
        div.className = 'context-menu-divider';
        this.contextMenuEl.appendChild(div);
        continue;
      }
      const btn = document.createElement('button');
      btn.className = `context-menu-item ${item.danger ? 'danger' : ''}`;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);
      if (item.shortcut) {
        const kbd = document.createElement('span');
        kbd.className = 'context-menu-shortcut';
        kbd.textContent = item.shortcut;
        btn.appendChild(kbd);
      }
      if (Array.isArray(item.submenu)) {
        const wrap = document.createElement('div');
        wrap.className = 'context-menu-sub-wrap';
        wrap.appendChild(btn);
        const subEl = document.createElement('div');
        subEl.className = 'context-submenu';
        for (const sub of item.submenu) {
          const sBtn = document.createElement('button');
          sBtn.className = 'context-menu-item';
          const sLbl = document.createElement('span');
          sLbl.textContent = sub.label;
          sBtn.appendChild(sLbl);
          if (sub.shortcut) {
            const sKbd = document.createElement('span');
            sKbd.className = 'context-menu-shortcut';
            sKbd.textContent = sub.shortcut;
            sBtn.appendChild(sKbd);
          }
          sBtn.addEventListener('click', () => {
            this.hideContextMenu();
            sub.onClick();
          });
          subEl.appendChild(sBtn);
        }
        wrap.appendChild(subEl);
        this.contextMenuEl.appendChild(wrap);
      } else {
        btn.addEventListener('click', () => {
          this.hideContextMenu();
          item.onClick();
        });
        this.contextMenuEl.appendChild(btn);
      }
    }

    this.contextMenuEl.classList.remove('hidden');
    const rect = this.contextMenuEl.getBoundingClientRect();
    const clampedX = Math.min(x, window.innerWidth - rect.width - 8);
    const clampedY = Math.min(y, window.innerHeight - rect.height - 8);
    this.contextMenuEl.style.left = `${Math.max(8, clampedX)}px`;
    this.contextMenuEl.style.top = `${Math.max(8, clampedY)}px`;
  }

  hideContextMenu() {
    this.contextMenuEl?.classList.add('hidden');
  }

  promptInputModal(title, placeholder, defaultValue = '') {
    return new Promise(resolve => {
      this.inputModalTitle.textContent = title;
      this.inputModalField.placeholder = placeholder;
      this.inputModalField.value = defaultValue;
      this.inputModal.classList.remove('hidden');
      this.inputModalField.focus();
      this.inputModalField.select();

      const cleanup = result => {
        this.inputModal.classList.add('hidden');
        this.inputModalConfirm.removeEventListener('click', onConfirm);
        this.inputModalCancel.removeEventListener('click', onCancel);
        this.inputModalField.removeEventListener('keydown', onKey);
        this.inputModal.removeEventListener('click', onBackdrop);
        resolve(result);
      };

      const onConfirm = () => cleanup(this.inputModalField.value.trim() || null);
      const onCancel = () => cleanup(null);
      const onBackdrop = e => {
        if (e.target === this.inputModal) cleanup(null);
      };
      const onKey = e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onConfirm();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      };

      this.inputModalConfirm.addEventListener('click', onConfirm);
      this.inputModalCancel.addEventListener('click', onCancel);
      this.inputModalField.addEventListener('keydown', onKey);
      this.inputModal.addEventListener('click', onBackdrop);
    });
  }

  // =========================================================================
  // Tags, Tabs, Browser-Style Navigation & History Stack
  // =========================================================================

  renderGlobalTags() {
    // Left-sidebar tag cloud removed in v1.1.0; tags are integrated into Quick Switcher (Ctrl+O)
  }

  renderTabs() {
    this.tabsContainerEl.innerHTML = '';
    this.openTabs.forEach((noteKey, idx) => {
      const isBlank = noteKey === '__blank__';
      const isGraph = noteKey === '__graph__';
      const note = isBlank || isGraph ? null : this.notes[noteKey];
      const displayTitle = isBlank
        ? 'New Tab'
        : isGraph
        ? 'Graph View'
        : note
        ? note.title
        : noteKey.replace(/\.md$/i, '');
      const tab = document.createElement('div');
      tab.className = `tab ${this.activeNote === noteKey ? 'active' : ''}`;
      tab.title = isBlank ? 'New Blank Tab' : isGraph ? 'Knowledge Graph' : noteKey;
      tab.draggable = true;
      tab.innerHTML = `
        <span>${this.escapeHtml(displayTitle)}</span>
        <span class="tab-close" title="Close tab">×</span>
      `;

      tab.addEventListener('click', e => {
        this.setFocusedPane('primary');
        if (e.target.classList.contains('tab-close')) {
          this.closeTab(noteKey);
        } else if (isBlank) {
          this.openBlankTab({ reuse: false, pane: 'primary' });
        } else if (isGraph) {
          this.openGraphView('primary');
        } else {
          this.openNote(noteKey, { newTab: true, pane: 'primary' });
        }
      });

      tab.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        this.showContextMenu(e.clientX, e.clientY, { type: 'tab', key: noteKey, pane: 'primary' });
      });

      tab.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeTab(noteKey);
        }
      });

      tab.addEventListener('dragstart', e => {
        tab.classList.add('tab-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/zen-tab', String(idx));
      });
      tab.addEventListener('dragend', () => {
        tab.classList.remove('tab-dragging');
        this.tabsContainerEl.querySelectorAll('.tab').forEach(t => {
          t.classList.remove('tab-drop-before', 'tab-drop-after');
        });
      });
      tab.addEventListener('dragover', e => {
        if (!e.dataTransfer.types.includes('text/zen-tab')) return;
        e.preventDefault();
        const rect = tab.getBoundingClientRect();
        const isBefore = e.clientX < rect.left + rect.width / 2;
        tab.classList.toggle('tab-drop-before', isBefore);
        tab.classList.toggle('tab-drop-after', !isBefore);
      });
      tab.addEventListener('dragleave', () => {
        tab.classList.remove('tab-drop-before', 'tab-drop-after');
      });
      tab.addEventListener('drop', e => {
        const fromRaw = e.dataTransfer.getData('text/zen-tab');
        if (fromRaw === '') return;
        e.preventDefault();
        tab.classList.remove('tab-drop-before', 'tab-drop-after');
        const fromIdx = parseInt(fromRaw, 10);
        if (Number.isNaN(fromIdx) || fromIdx === idx) return;
        const rect = tab.getBoundingClientRect();
        const isBefore = e.clientX < rect.left + rect.width / 2;
        const [moved] = this.openTabs.splice(fromIdx, 1);
        let toIdx = fromIdx < idx ? idx - 1 : idx;
        if (!isBefore) toIdx++;
        this.openTabs.splice(toIdx, 0, moved);
        this.renderTabs();
        this.saveWorkspaceSession();
      });

      this.tabsContainerEl.appendChild(tab);
    });
  }

  updateNavButtons() {
    if (this.navBackBtn) {
      this.navBackBtn.disabled = this.historyIndex <= 0;
    }
    if (this.navForwardBtn) {
      this.navForwardBtn.disabled = this.historyIndex >= this.history.length - 1;
    }
  }

  recordNavigationHistory(title) {
    if (this.historyIndex >= 0 && this.history[this.historyIndex] === title) {
      return;
    }
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push(title);
    if (this.history.length > 100) {
      this.history.shift();
    }
    this.historyIndex = this.history.length - 1;
    this.updateNavButtons();
  }

  async navigateBack() {
    while (this.historyIndex > 0) {
      this.historyIndex--;
      const target = this.history[this.historyIndex];
      if (this.notes[target]) {
        await this.openNote(target, { recordHistory: false });
        this.updateNavButtons();
        return;
      }
    }
    this.updateNavButtons();
  }

  async navigateForward() {
    while (this.historyIndex < this.history.length - 1) {
      this.historyIndex++;
      const target = this.history[this.historyIndex];
      if (this.notes[target]) {
        await this.openNote(target, { recordHistory: false });
        this.updateNavButtons();
        return;
      }
    }
    this.updateNavButtons();
  }


  openBlankTab({ reuse = false, pane = null } = {}) {
    const targetPane = pane || this.focusedPane || 'primary';
    if (targetPane === 'secondary' && this.splitActive) {
      if (!this.splitTabs.includes('__blank__')) {
        if (reuse && this.splitNote && this.splitTabs.includes(this.splitNote)) {
          const idx = this.splitTabs.indexOf(this.splitNote);
          this.splitTabs[idx] = '__blank__';
        } else {
          this.splitTabs.push('__blank__');
        }
      }
      this.splitNote = '__blank__';
      this.splitNoteHeaderEl?.classList.add('hidden');
      this.splitEditorView?.classList.add('hidden');
      this.splitRenderedView?.classList.add('hidden');
      this.splitGraphViewPanel?.classList.add('hidden');
      this.splitBlankTabView?.classList.remove('hidden');
      this.renderSplitTabs();
      this.renderBlankTabView(this.splitBlankRecentListEl, 'secondary');
      this.saveWorkspaceSession();
      return;
    }

    if (!this.openTabs.includes('__blank__')) {
      if (reuse && this.activeNote && this.openTabs.includes(this.activeNote)) {
        const idx = this.openTabs.indexOf(this.activeNote);
        this.openTabs[idx] = '__blank__';
      } else {
        this.openTabs.push('__blank__');
      }
    }
    this.activeNote = '__blank__';
    this.noteHeaderEl?.classList.add('hidden');
    this.editorView.classList.add('hidden');
    this.renderedView.classList.add('hidden');
    this.graphViewPanel.classList.add('hidden');
    this.blankTabView?.classList.remove('hidden');
    this.statusFilename.textContent = 'New Tab';
    this.statusWords.textContent = '0 words';
    this.statusChars.textContent = '0 chars';
    this.renderTabs();
    this.renderBlankTabView(this.blankRecentListEl, 'primary');
    this.renderRightSidebar();
    this.saveWorkspaceSession();
  }

  renderBlankTabView(containerEl = this.blankRecentListEl, pane = 'primary') {
    if (!containerEl) return;
    containerEl.innerHTML = '';
    const keys = [
      ...Array.from(this.pinnedNotes),
      ...this.recentNotes
    ].filter((k, i, arr) => arr.indexOf(k) === i && this.notes[k]).slice(0, 8);

    if (keys.length === 0) {
      containerEl.innerHTML = '<span class="empty-state">No recent notes yet</span>';
      return;
    }
    for (const key of keys) {
      const note = this.notes[key];
      const btn = document.createElement('button');
      btn.className = 'blank-recent-chip';
      btn.textContent = note.title;
      btn.title = key;
      btn.addEventListener('click', () => this.openNote(key, { pane }));
      containerEl.appendChild(btn);
    }
  }

  renderPropertiesBar() {
    if (!this.propertiesBarEl) return;
    this.propertiesBarEl.innerHTML = '';
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const note = this.notes[this.activeNote];
    const { props } = this.parseFrontmatter(note.content);

    for (const [k, v] of Object.entries(props)) {
      const chip = document.createElement('span');
      chip.className = 'prop-chip';
      const valText = Array.isArray(v) ? v.join(', ') : String(v);
      chip.innerHTML = `<span class="prop-key">${this.escapeHtml(k)}:</span> <span class="prop-val">${this.escapeHtml(valText)}</span>`;
      const del = document.createElement('span');
      del.className = 'prop-del';
      del.textContent = '×';
      del.title = `Remove property "${k}"`;
      del.addEventListener('click', () => this.removeFrontmatterProperty(k));
      chip.appendChild(del);
      this.propertiesBarEl.appendChild(chip);
    }

    const addBtn = document.createElement('button');
    addBtn.className = 'prop-add-btn';
    addBtn.textContent = '+ Property';
    addBtn.title = 'Add YAML frontmatter property';
    addBtn.addEventListener('click', () => this.addFrontmatterPropertyPrompt());
    this.propertiesBarEl.appendChild(addBtn);
  }

  async addFrontmatterPropertyPrompt() {
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const raw = await this.promptInputModal('Add Property (key: value)', 'e.g. status: in-progress');
    if (!raw) return;
    const colonIdx = raw.indexOf(':');
    const key = (colonIdx === -1 ? raw : raw.slice(0, colonIdx)).trim();
    const val = (colonIdx === -1 ? '' : raw.slice(colonIdx + 1)).trim();
    if (!key) return;

    const note = this.notes[this.activeNote];
    const { props, bodyStart } = this.parseFrontmatter(note.content);
    props[key] = val;
    const body = note.content.slice(bodyStart);
    const nextContent = this.serializeFrontmatter(props, body);
    this.markdownInput.value = nextContent;
    this.saveCurrentNote();
    this.renderPropertiesBar();
  }

  removeFrontmatterProperty(key) {
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const note = this.notes[this.activeNote];
    const { props, bodyStart } = this.parseFrontmatter(note.content);
    delete props[key];
    const body = note.content.slice(bodyStart);
    const nextContent = this.serializeFrontmatter(props, body);
    this.markdownInput.value = nextContent;
    this.saveCurrentNote();
    this.renderPropertiesBar();
  }

  async openNote(targetOrKey, optionsOrContent = {}) {
    if (!targetOrKey) return;

    const opts =
      typeof optionsOrContent === 'string'
        ? { initialContent: optionsOrContent }
        : optionsOrContent || {};

    if (targetOrKey === '__blank__') {
      this.openBlankTab({ reuse: false, pane: opts.pane || this.focusedPane });
      return;
    }
    if (targetOrKey === '__graph__') {
      this.openGraphView(opts.pane || this.focusedPane);
      return;
    }

    const targetPane = opts.pane || (opts.fromSplit ? 'secondary' : this.focusedPane || 'primary');
    if (targetPane === 'secondary' && this.splitActive && !opts.forcePrimary) {
      return this.openNoteInSecondary(targetOrKey, opts);
    }

    const initialContent = opts.initialContent ?? null;
    const newTab = Boolean(opts.newTab);
    const recordHistory = opts.recordHistory !== false;
    const explicitFolder = opts.folder;
    const lineIndex = typeof opts.lineIndex === 'number' ? opts.lineIndex : null;

    let noteKey = null;
    if (this.notes[targetOrKey]) {
      noteKey = targetOrKey;
    } else if (typeof explicitFolder === 'string') {
      const baseTitle = opts.title || targetOrKey.replace(/\.md$/i, '').split('/').pop();
      const candidate = this.makeRelPath(baseTitle, explicitFolder);
      if (this.notes[candidate]) noteKey = candidate;
    } else {
      noteKey = this.resolveNoteKey(targetOrKey);
    }

    if (!noteKey) {
      let folderRelPath = explicitFolder ?? '';
      let title = opts.title || targetOrKey.replace(/\.md$/i, '');
      if (!explicitFolder && title.includes('/')) {
        const parts = title.split('/').filter(Boolean);
        title = parts.pop() || 'Untitled';
        folderRelPath = parts.join('/');
      }
      noteKey = this.makeRelPath(title, folderRelPath);

      const content = initialContent ?? `# ${title}\n\nStart writing here...\n`;
      const { outlinks, tags } = this.parseMetadata(content);
      const now = Math.floor(Date.now() / 1000);

      if (this.isTauri && this.vaultDir) {
        try {
          const filePath = await this.invoke('create_note', {
            vaultDir: this.vaultDir,
            title,
            folderRelPath: folderRelPath || null
          });
          await this.invoke('save_note', { vaultDir: this.vaultDir, filePath, content });
          this.notes[noteKey] = {
            title,
            filePath,
            relPath: noteKey,
            folder: folderRelPath,
            modified: now,
            content,
            outlinks,
            backlinks: [],
            tags
          };
          if (folderRelPath) this.addFolderAncestors(folderRelPath);
          this.scheduleGitSnapshot(title);
        } catch (err) {
          console.error(`Failed to create note '${title}' on disk:`, err);
          return;
        }
      } else {
        this.notes[noteKey] = {
          title,
          folder: folderRelPath,
          relPath: noteKey,
          modified: now,
          content,
          outlinks,
          backlinks: [],
          tags
        };
        if (folderRelPath) this.addFolderAncestors(folderRelPath);
        this.recordBrowserSnapshot(noteKey, content);
        this.persistBrowserVault();
      }

      this.updateGraphLinks();
      this.renderFileList();
      this.renderCalendar();
    } else if (
      this.isTauri &&
      this.notes[noteKey].filePath &&
      !this.pendingSaves.has(noteKey)
    ) {
      try {
        const diskContent = await this.invoke('read_note', {
          vaultDir: this.vaultDir,
          filePath: this.notes[noteKey].filePath
        });
        this.notes[noteKey].content = diskContent;
        const { outlinks, tags } = this.parseMetadata(diskContent);
        this.notes[noteKey].outlinks = outlinks;
        this.notes[noteKey].tags = tags;
        this.updateGraphLinks();
      } catch (err) {
        console.error(`Failed to read note '${noteKey}' from disk:`, err);
      }
    }

    if (this.openTabs.includes(noteKey)) {
      // Already open
    } else if (!newTab && this.activeNote && this.openTabs.includes(this.activeNote)) {
      const idx = this.openTabs.indexOf(this.activeNote);
      this.openTabs[idx] = noteKey;
    } else {
      this.openTabs.push(noteKey);
    }

    this.activeNote = noteKey;
    if (recordHistory) {
      this.recordNavigationHistory(noteKey);
    } else {
      this.updateNavButtons();
    }

    if (this.notes[noteKey].folder) {
      const parts = this.notes[noteKey].folder.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        this.expandedFolders.add(acc);
      }
    }

    this.markdownInput.value = this.notes[noteKey].content;
    this.updateNoteHeader();
    this.updateStats();
    this.renderTabs();
    this.renderFileList();
    this.renderCalendar();
    this.renderRightSidebar();

    if (this.rightSidebarTab === 'history') {
      this.renderHistoryPanel();
    }

    this.blankTabView?.classList.add('hidden');
    this.recordRecentNote(noteKey);
    this.renderPinnedList();
    this.applyModeUI(this.getNoteMode(noteKey), { focusEditor: false });
    this.hideGraph();
    this.saveWorkspaceSession();

    if (lineIndex !== null && lineIndex >= 0) {
      setTimeout(() => {
        if (this.isEditMode) {
          this.markdownInput.scrollToLine(lineIndex);
        } else {
          const lineText = (this.notes[noteKey].content.split('\n')[lineIndex] || '')
            .replace(/^#{1,6}\s+/, '')
            .trim();
          if (lineText) {
            const blocks = this.markdownOutput.querySelectorAll('h1, h2, h3, p, li, pre, blockquote, td');
            for (const b of blocks) {
              if (b.textContent && b.textContent.includes(lineText.slice(0, 32))) {
                b.scrollIntoView({ behavior: 'smooth', block: 'center' });
                break;
              }
            }
          }
        }
      }, 25);
    }

    if (!this.isTauri) {
      this.persistBrowserVault();
    }
  }

  closeTab(title) {
    this.openTabs = this.openTabs.filter(t => t !== title);
    if (this.openTabs.length === 0) {
      if (this.splitActive && this.splitTabs.length > 0) {
        this.openTabs = [...this.splitTabs];
        const nextPrimary = this.splitNote || this.openTabs[this.openTabs.length - 1];
        this.closeSplitMode();
        this.setFocusedPane('primary');
        if (nextPrimary) {
          this.openNote(nextPrimary, { newTab: true, pane: 'primary', forcePrimary: true });
        }
        return;
      }
      this.activeNote = null;
      this.renderEmptyEditorState();
      this.renderTabs();
      this.saveWorkspaceSession();
      return;
    }

    if (this.activeNote === title) {
      this.activeNote = this.openTabs[this.openTabs.length - 1] || null;
      if (this.activeNote === '__blank__') {
        this.openBlankTab({ pane: 'primary' });
      } else if (this.activeNote === '__graph__') {
        this.openGraphView('primary');
      } else if (this.activeNote) {
        this.openNote(this.activeNote, { newTab: true, pane: 'primary', forcePrimary: true });
      }
    }
    this.renderTabs();
    this.saveWorkspaceSession();
    if (!this.isTauri) {
      this.persistBrowserVault();
    }
  }

  // =========================================================================
  // Breadcrumbs & Dedicated Editable Note Title + Safe Link Refactoring
  // =========================================================================

  updateNoteHeader() {
    if (!this.activeNote || !this.notes[this.activeNote]) {
      this.noteHeaderEl?.classList.add('hidden');
      return;
    }

    this.noteHeaderEl?.classList.remove('hidden');
    const note = this.notes[this.activeNote];
    if (this.noteTitleInput && document.activeElement !== this.noteTitleInput) {
      this.noteTitleInput.value = note.title;
    }
    this.renderBreadcrumbs(note);
    this.renderPropertiesBar();
  }

  renderBreadcrumbs(note) {
    if (!this.breadcrumbsEl) return;
    this.breadcrumbsEl.innerHTML = '';

    const vaultCrumb = document.createElement('span');
    vaultCrumb.className = 'breadcrumb-item';
    vaultCrumb.textContent = 'Vault';
    vaultCrumb.addEventListener('click', () => {
      this.toggleLeftSidebar(true);
    });
    this.breadcrumbsEl.appendChild(vaultCrumb);

    const folderParts = (note.folder || '').split('/').filter(Boolean);
    let acc = '';
    for (const part of folderParts) {
      acc = acc ? `${acc}/${part}` : part;
      const folderPath = acc;

      const sep = document.createElement('span');
      sep.className = 'breadcrumb-sep';
      sep.textContent = '›';
      this.breadcrumbsEl.appendChild(sep);

      const crumb = document.createElement('span');
      crumb.className = 'breadcrumb-item';
      crumb.textContent = part;
      crumb.addEventListener('click', () => {
        this.toggleLeftSidebar(true);
        const parts = folderPath.split('/').filter(Boolean);
        let pAcc = '';
        for (const seg of parts) {
          pAcc = pAcc ? `${pAcc}/${seg}` : seg;
          this.expandedFolders.add(pAcc);
        }
        this.renderFileList();
      });
      this.breadcrumbsEl.appendChild(crumb);
    }

    const sep = document.createElement('span');
    sep.className = 'breadcrumb-sep';
    sep.textContent = '›';
    this.breadcrumbsEl.appendChild(sep);

    const currentCrumb = document.createElement('span');
    currentCrumb.className = 'breadcrumb-item current';
    currentCrumb.textContent = note.title;
    this.breadcrumbsEl.appendChild(currentCrumb);
  }

  sanitizeTitle(rawTitle) {
    const sanitized = rawTitle
      .trim()
      .replace(/[/\\:*?"<>|]/g, '-')
      .replace(/^\.+|\.+$/g, '')
      .trim();
    return sanitized || 'Untitled';
  }

  escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  async renameCurrentNote(rawNewTitle) {
    if (!this.activeNote) return;
    await this.renameNoteByTitle(this.activeNote, rawNewTitle);
  }

  async renameNoteByTitle(oldKey, rawNewTitle) {
    if (this.isRenaming || !oldKey || !this.notes[oldKey]) return;

    const note = this.notes[oldKey];
    const oldTitle = note.title;
    const cleanNewTitle = this.sanitizeTitle(rawNewTitle);
    const targetRelPath = this.makeRelPath(cleanNewTitle, note.folder || '');

    if (!rawNewTitle.trim() || cleanNewTitle === oldTitle) {
      if (oldKey === this.activeNote && this.noteTitleInput) {
        this.noteTitleInput.value = oldTitle;
      }
      return;
    }

    if (this.notes[targetRelPath]) {
      if (oldKey === this.activeNote && this.noteTitleInput) {
        this.noteTitleInput.value = oldTitle;
      }
      if (this.statusTime) this.statusTime.textContent = `Note "${cleanNewTitle}" already exists in this folder`;
      return;
    }

    this.isRenaming = true;
    try {
      await this.flushNoteSave(oldKey);

      let finalTitle = cleanNewTitle;
      let finalKey = targetRelPath;

      if (this.isTauri && this.vaultDir && note.filePath) {
        const meta = await this.invoke('rename_note', {
          vaultDir: this.vaultDir,
          oldFilePath: note.filePath,
          newTitle: cleanNewTitle
        });
        finalTitle = meta.title;
        finalKey = meta.rel_path || this.makeRelPath(finalTitle, meta.folder || '');
        note.filePath = meta.file_path;
        note.relPath = finalKey;
        note.folder = meta.folder;
        note.modified = meta.modified;
      } else {
        note.modified = Math.floor(Date.now() / 1000);
        note.relPath = finalKey;
      }

      delete this.notes[oldKey];
      note.title = finalTitle;
      this.notes[finalKey] = note;
      this._migrateNoteKey(oldKey, finalKey);

      // Auto-Link Refactoring across all notes in vault (folder-aware for same-named notes)
      const oldRelNoExt = oldKey.replace(/\.md$/i, '');
      const finalRelNoExt = finalKey.replace(/\.md$/i, '');
      const titlePattern = new RegExp(
        `\\[\\[\\s*(?:${this.escapeRegExp(oldRelNoExt)}|${this.escapeRegExp(oldTitle)})\\s*(\\|[^\\]]*)?\\]\\]`,
        'g'
      );

      const modifiedSaves = [];
      for (const [nTitle, nObj] of Object.entries(this.notes)) {
        if (!nObj.content) continue;
        let didChange = false;
        const updatedContent = nObj.content.replace(titlePattern, (fullMatch, aliasPart) => {
          const inner = fullMatch.slice(2, -2);
          const rawTarget = (aliasPart ? inner.slice(0, inner.indexOf('|')) : inner).trim();
          const isPathQualified = rawTarget.includes('/');
          if (isPathQualified) {
            if (rawTarget.toLowerCase() === oldRelNoExt.toLowerCase()) {
              didChange = true;
              return `[[${finalRelNoExt}${aliasPart || ''}]]`;
            }
            return fullMatch;
          }
          // Unqualified [[Old Title]]: only refactor if this note's folder resolves it to this note
          const sameFolderDup = Object.entries(this.notes).some(
            ([k, other]) =>
              k !== finalKey &&
              other.title.toLowerCase() === oldTitle.toLowerCase() &&
              (other.folder || '') === (nObj.folder || '')
          );
          const rootDup = Object.entries(this.notes).some(
            ([k, other]) =>
              k !== finalKey &&
              other.title.toLowerCase() === oldTitle.toLowerCase() &&
              !(other.folder || '')
          );
          const noteFolder = nObj.folder || '';
          const oldFolder = note.folder || '';
          const resolvesToThisNote =
            noteFolder === oldFolder || (!sameFolderDup && (!oldFolder || !rootDup));
          if (!resolvesToThisNote) return fullMatch;
          didChange = true;
          return `[[${finalTitle}${aliasPart || ''}]]`;
        });
        if (didChange && updatedContent !== nObj.content) {
          nObj.content = updatedContent;
          const { outlinks, tags } = this.parseMetadata(updatedContent);
          nObj.outlinks = outlinks;
          nObj.tags = tags;
          if (nTitle === this.activeNote) {
            this.markdownInput.value = updatedContent;
          }
          if (this.isTauri && nObj.filePath) {
            modifiedSaves.push(
              this.invoke('save_note', {
                vaultDir: this.vaultDir,
                filePath: nObj.filePath,
                content: updatedContent
              })
            );
          }
        }
      }

      if (modifiedSaves.length > 0) {
        await Promise.all(modifiedSaves);
      }

      this.updateGraphLinks();
      this.updateNoteHeader();
      this.updateStats();
      this.renderTabs();
      this.renderFileList();
      this.renderCalendar();
      this.renderRightSidebar();

      if (!this.isEditMode) {
        this.renderMarkdown();
      }
      if (this.isTauri) {
        this.scheduleGitSnapshot(finalTitle);
      } else {
        this.persistBrowserVault();
      }
      if (this.statusTime) {
        this.statusTime.textContent = 'Renamed & links updated';
      }
    } catch (err) {
      console.error('Failed to rename note:', err);
      if (oldKey === this.activeNote && this.noteTitleInput) {
        this.noteTitleInput.value = oldTitle;
      }
      if (this.statusTime) this.statusTime.textContent = 'Rename failed';
    } finally {
      this.isRenaming = false;
    }
  }

  // =========================================================================
  // Saving & Native Git Snapshots
  // =========================================================================

  setGitStatus(text, state = 'synced', title = '') {
    if (!this.statusGit) return;
    this.statusGit.textContent = text;
    this.statusGit.dataset.state = state;
    if (title) this.statusGit.title = title;
  }

  recordBrowserSnapshot(noteTitle, content) {
    if (!noteTitle) return;
    const list = this.browserSnapshots[noteTitle] || [];
    if (list.length > 0 && list[0].content === content) return;
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const hash = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
    list.unshift({
      hash,
      short_hash: hash.slice(0, 7),
      date: ts,
      message: `snapshot: ${noteTitle} (${ts})`,
      content
    });
    if (list.length > 25) list.length = 25;
    this.browserSnapshots[noteTitle] = list;
  }

  scheduleGitSnapshot(noteTitle) {
    if (!this.isTauri || !this.vaultDir || !this.gitAvailable) return;
    if (this.gitSnapshotTimer) {
      clearTimeout(this.gitSnapshotTimer);
    }
    this.setGitStatus('● Pending', 'pending', 'Git snapshot queued');
    this.gitSnapshotTimer = setTimeout(async () => {
      this.gitSnapshotTimer = null;
      await this.runGitSnapshot(noteTitle);
    }, 1800);
  }

  async runGitSnapshot(noteTitle = null) {
    if (!this.isTauri) {
      if (this.activeNote && this.notes[this.activeNote]) {
        this.recordBrowserSnapshot(this.activeNote, this.notes[this.activeNote].content);
        this.persistBrowserVault();
        this.setGitStatus('Synced', 'synced', 'Browser Snapshot Saved');
        if (this.rightSidebarTab === 'history') this.renderHistoryPanel();
      }
      return;
    }
    if (!this.vaultDir) return;

    try {
      this.setGitStatus('⟳ Syncing...', 'syncing', 'Creating Git snapshot...');
      await this.invoke('git_snapshot', {
        vaultDir: this.vaultDir,
        noteTitle: noteTitle || this.activeNote || null
      });
      this.setGitStatus('Synced', 'synced', 'All changes committed to Git');
      if (this.rightSidebarTab === 'history') {
        this.renderHistoryPanel();
      }
    } catch (err) {
      console.warn('Git snapshot failed:', err);
      this.setGitStatus('Git Error', 'warn', String(err));
    }
  }

  saveCurrentNote() {
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const title = this.activeNote;
    const note = this.notes[title];
    const content = this.markdownInput.value;

    note.content = content;
    note.modified = Math.floor(Date.now() / 1000);

    const { outlinks, tags } = this.parseMetadata(content);
    note.outlinks = outlinks;
    note.tags = tags;

    this.scheduleVaultRecalc();
    this.renderPropertiesBar();
    this.updateStats();
    if (this.splitActive && this.splitNote === title && this.splitEditor) {
      if (this.splitEditor.value !== content) this.splitEditor.value = content;
      if (this.getPaneNoteMode('secondary', title) === 'view') this.renderSplitMarkdown();
    }

    if (this.isTauri && note.filePath) {
      this.scheduleDiskSave(title, note.filePath, content);
    } else {
      this.recordBrowserSnapshot(title, content);
      this.persistBrowserVault();
      if (this.statusTime) this.statusTime.textContent = 'Saved';
      if (this.rightSidebarTab === 'history') this.renderHistoryPanel();
    }
  }

  scheduleDiskSave(title, filePath, content) {
    if (this.statusTime) this.statusTime.textContent = 'Saving...';
    this.pendingSaves.set(title, { filePath, content });

    if (this.saveTimers.has(title)) {
      clearTimeout(this.saveTimers.get(title));
    }

    const timer = setTimeout(async () => {
      this.saveTimers.delete(title);
      await this.flushNoteSave(title);
      this.scheduleGitSnapshot(title);
    }, 250);

    this.saveTimers.set(title, timer);
  }

  async flushNoteSave(title) {
    const pending = this.pendingSaves.get(title);
    if (!pending) return;

    this.pendingSaves.delete(title);
    try {
      await this.invoke('save_note', {
        vaultDir: this.vaultDir,
        filePath: pending.filePath,
        content: pending.content
      });
      if (this.statusTime && this.pendingSaves.size === 0) {
        this.statusTime.textContent = 'Saved';
      }
    } catch (err) {
      console.error(`Failed to save note '${title}' to disk:`, err);
      if (this.statusTime) this.statusTime.textContent = 'Save error';
    }
  }

  async flushAllSaves() {
    for (const timer of this.saveTimers.values()) {
      clearTimeout(timer);
    }
    this.saveTimers.clear();
    const titles = Array.from(this.pendingSaves.keys());
    await Promise.all(titles.map(title => this.flushNoteSave(title)));
  }

  // =========================================================================
  // Right Sidebar: Inspector & Git History Tab
  // =========================================================================

  switchRightSidebarTab(tab) {
    this.rightSidebarTab = tab === 'history' ? 'history' : 'inspector';
    const isHist = this.rightSidebarTab === 'history';

    this.rsTabInspector?.classList.toggle('active', !isHist);
    this.rsTabHistory?.classList.toggle('active', isHist);
    this.rsPanelInspector?.classList.toggle('hidden', isHist);
    this.rsPanelHistory?.classList.toggle('hidden', !isHist);

    if (isHist) {
      this.renderHistoryPanel();
    }
  }

  async renderHistoryPanel() {
    if (!this.historyListEl) return;

    if (!this.activeNote || !this.notes[this.activeNote]) {
      this.historyListEl.innerHTML = '<li class="empty-state">Open a note to view snapshots</li>';
      return;
    }

    const note = this.notes[this.activeNote];
    let commits = [];

    if (this.isTauri && note.filePath) {
      this.historyListEl.innerHTML = '<li class="empty-state">Loading history...</li>';
      try {
        commits = await this.invoke('get_note_history', { filePath: note.filePath });
      } catch (err) {
        console.error('Failed to load git history:', err);
        this.historyListEl.innerHTML = '<li class="empty-state">Could not read Git history</li>';
        return;
      }
    } else {
      commits = this.browserSnapshots[this.activeNote] || [];
    }

    this.historyListEl.innerHTML = '';
    if (!commits || commits.length === 0) {
      this.historyListEl.innerHTML = '<li class="empty-state">No snapshots for this note yet</li>';
      return;
    }

    commits.forEach((commit, idx) => {
      const li = document.createElement('li');
      li.className = 'history-item';

      const msgEl = document.createElement('div');
      msgEl.className = 'history-msg';
      msgEl.textContent = commit.message;

      const metaEl = document.createElement('div');
      metaEl.className = 'history-meta';
      const dateStr = (commit.date || '').slice(0, 19);
      metaEl.textContent = `${commit.short_hash} · ${dateStr}`;

      const actionsRow = document.createElement('div');
      actionsRow.className = 'history-actions-row';

      const diffBtn = document.createElement('button');
      diffBtn.className = 'history-diff-btn';
      diffBtn.textContent = 'Preview Diff';

      const restoreBtn = document.createElement('button');
      restoreBtn.className = 'history-restore-btn';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', () => {
        this.restoreNoteVersion(this.activeNote, commit);
      });

      const diffBox = document.createElement('div');
      diffBox.className = 'history-diff-container hidden';

      diffBtn.addEventListener('click', async () => {
        if (!diffBox.classList.contains('hidden')) {
          diffBox.classList.add('hidden');
          diffBtn.textContent = 'Preview Diff';
          return;
        }
        diffBtn.textContent = 'Hide Diff';
        diffBox.classList.remove('hidden');
        if (diffBox.dataset.loaded === '1') return;

        diffBox.textContent = 'Loading diff...';
        let diffText = '';
        if (this.isTauri && note.filePath) {
          try {
            diffText = await this.invoke('get_commit_diff', {
              filePath: note.filePath,
              commitHash: commit.hash
            });
          } catch (err) {
            diffBox.textContent = `Error: ${err}`;
            return;
          }
        } else {
          const prevContent = commits[idx + 1]?.content ?? '';
          diffText = this.computeSimpleLineDiff(prevContent, commit.content ?? '');
        }

        diffBox.innerHTML = '';
        if (!diffText || !diffText.trim()) {
          diffBox.textContent = 'No line changes in this snapshot.';
        } else {
          for (const line of diffText.split('\n')) {
            const lineEl = document.createElement('div');
            if (line.startsWith('+') && !line.startsWith('+++')) {
              lineEl.className = 'diff-line diff-add';
            } else if (line.startsWith('-') && !line.startsWith('---')) {
              lineEl.className = 'diff-line diff-del';
            } else if (line.startsWith('@@')) {
              lineEl.className = 'diff-line diff-hunk';
            } else {
              lineEl.className = 'diff-line diff-ctx';
            }
            lineEl.textContent = line || ' ';
            diffBox.appendChild(lineEl);
          }
        }
        diffBox.dataset.loaded = '1';
      });

      actionsRow.append(diffBtn, restoreBtn);
      li.append(msgEl, metaEl, actionsRow, diffBox);
      this.historyListEl.appendChild(li);
    });
  }

  computeSimpleLineDiff(oldText, newText) {
    const a = (oldText || '').split('\n');
    const b = (newText || '').split('\n');
    const out = ['@@ Browser Snapshot Diff @@'];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        out.push(` ${a[i]}`);
        i++;
        j++;
      } else {
        const nextInB = i < a.length ? b.indexOf(a[i], j) : -1;
        const nextInA = j < b.length ? a.indexOf(b[j], i) : -1;
        if (nextInB !== -1 && (nextInA === -1 || nextInB - j <= nextInA - i)) {
          while (j < nextInB) {
            out.push(`+${b[j]}`);
            j++;
          }
        } else if (nextInA !== -1) {
          while (i < nextInA) {
            out.push(`-${a[i]}`);
            i++;
          }
        } else {
          if (i < a.length) {
            out.push(`-${a[i]}`);
            i++;
          }
          if (j < b.length) {
            out.push(`+${b[j]}`);
            j++;
          }
        }
      }
    }
    return out.join('\n');
  }

  async restoreNoteVersion(title, commit) {
    const note = this.notes[title];
    if (!note) return;

    if (this.isTauri && note.filePath) {
      try {
        await this.flushNoteSave(title);
        await this.invoke('restore_note_version', {
          filePath: note.filePath,
          commitHash: commit.hash
        });
        const restoredContent = await this.invoke('read_note', { vaultDir: this.vaultDir, filePath: note.filePath });
        note.content = restoredContent;
        const { outlinks, tags } = this.parseMetadata(restoredContent);
        note.outlinks = outlinks;
        note.tags = tags;
        this.markdownInput.value = restoredContent;
        this.updateGraphLinks();
        this.updateStats();
        this.renderRightSidebar();
        this.renderHistoryPanel();
        if (!this.isEditMode) this.renderMarkdown();
        if (this.statusTime) this.statusTime.textContent = `Restored ${commit.short_hash}`;
        this.setGitStatus('Synced', 'synced', 'Version restored and committed');
      } catch (err) {
        console.error('Failed to restore version:', err);
        if (this.statusTime) this.statusTime.textContent = 'Restore failed';
      }
      return;
    }

    // Browser fallback restore
    if (typeof commit.content === 'string') {
      note.content = commit.content;
      const { outlinks, tags } = this.parseMetadata(commit.content);
      note.outlinks = outlinks;
      note.tags = tags;
      this.markdownInput.value = commit.content;
      this.recordBrowserSnapshot(title, commit.content);
      this.persistBrowserVault();
      this.updateGraphLinks();
      this.updateStats();
      this.renderRightSidebar();
      this.renderHistoryPanel();
      if (!this.isEditMode) this.renderMarkdown();
      if (this.statusTime) this.statusTime.textContent = `Restored ${commit.short_hash}`;
    }
  }

  renderRightSidebar() {
    if (!this.activeNote || !this.notes[this.activeNote]) {
      if (this.outlineListEl) {
        this.outlineListEl.innerHTML = '<li class="empty-state">No headings in note</li>';
      }
      this.outgoingListEl.innerHTML = '<li class="empty-state">No links in note</li>';
      this.backlinksListEl.innerHTML = '<li class="empty-state">No backlinks yet</li>';
      this.noteTagsListEl.innerHTML = '<span class="empty-state">No tags</span>';
      return;
    }

    const note = this.notes[this.activeNote];

    if (this.outlineListEl) {
      const headings = this.parseHeadings(note.content);
      this.outlineListEl.innerHTML = '';
      if (headings.length === 0) {
        this.outlineListEl.innerHTML = '<li class="empty-state">No headings in note</li>';
      } else {
        for (const h of headings) {
          const li = document.createElement('li');
          li.className = `outline-item outline-h${h.level}`;
          li.textContent = h.text;
          li.title = h.text;
          li.addEventListener('click', () => this.scrollToHeading(h));
          this.outlineListEl.appendChild(li);
        }
      }
    }

    this.outgoingListEl.innerHTML = '';
    if (note.outlinks.length === 0) {
      this.outgoingListEl.innerHTML = '<li class="empty-state">No links in note</li>';
    } else {
      for (const target of note.outlinks) {
        const li = document.createElement('li');
        li.className = 'link-item';
        li.innerHTML = `→ <span>${this.escapeHtml(target)}</span>`;
        li.addEventListener('click', e => this.openNote(target, { newTab: e.ctrlKey || e.metaKey }));
        li.addEventListener('auxclick', e => {
          if (e.button === 1) {
            e.preventDefault();
            this.openNote(target, { newTab: true });
          }
        });
        this.outgoingListEl.appendChild(li);
      }
    }

    this.backlinksListEl.innerHTML = '';
    if (note.backlinks.length === 0) {
      this.backlinksListEl.innerHTML = '<li class="empty-state">No backlinks yet</li>';
    } else {
      for (const sourceKey of note.backlinks) {
        const sourceNote = this.notes[sourceKey];
        const sourceLabel = sourceNote ? sourceNote.title : sourceKey;
        const li = document.createElement('li');
        li.className = 'link-item';
        li.title = sourceKey;
        li.innerHTML = `← <span>${this.escapeHtml(sourceLabel)}</span>`;
        li.addEventListener('click', e => this.openNote(sourceKey, { newTab: e.ctrlKey || e.metaKey }));
        li.addEventListener('auxclick', e => {
          if (e.button === 1) {
            e.preventDefault();
            this.openNote(source, { newTab: true });
          }
        });
        this.backlinksListEl.appendChild(li);
      }
    }

    this.noteTagsListEl.innerHTML = '';
    if (note.tags.length === 0) {
      this.noteTagsListEl.innerHTML = '<span class="empty-state">No tags</span>';
    } else {
      for (const tag of note.tags) {
        const span = document.createElement('span');
        span.className = 'tag-badge';
        span.textContent = tag;
        this.noteTagsListEl.appendChild(span);
      }
    }

    if (this.unlinkedMentionsEl) {
      const mentions = this.findUnlinkedMentions(this.activeNote);
      this.unlinkedMentionsEl.innerHTML = '';
      if (mentions.length === 0) {
        this.unlinkedMentionsEl.innerHTML = '<li class="empty-state">No unlinked mentions</li>';
      } else {
        for (const mKey of mentions) {
          const mNote = this.notes[mKey];
          const li = document.createElement('li');
          li.className = 'unlinked-item';
          const titleSpan = document.createElement('span');
          titleSpan.className = 'unlinked-title';
          titleSpan.textContent = mNote.title;
          titleSpan.title = mKey;
          titleSpan.addEventListener('click', () => this.openNote(mKey));

          const linkBtn = document.createElement('button');
          linkBtn.className = 'unlinked-link-btn';
          linkBtn.textContent = 'Link';
          linkBtn.addEventListener('click', () => this.linkMentionInNote(mKey, this.activeNote));

          li.append(titleSpan, linkBtn);
          this.unlinkedMentionsEl.appendChild(li);
        }
      }
    }
  }

  findUnlinkedMentions(targetKey) {
    const targetNote = this.notes[targetKey];
    if (!targetNote || !targetNote.title || targetNote.title.length < 2) return [];
    const escTitle = this.escapeRegExp(targetNote.title);
    const mentionRe = new RegExp(`(?<![\[\w#])${escTitle}(?![\]\w])`, 'i');
    const results = [];
    for (const [key, note] of Object.entries(this.notes)) {
      if (key === targetKey) continue;
      if (targetNote.backlinks.includes(key)) continue;
      const stripped = (note.content || '').replace(/\[\[[^\]]*\]\]/g, '');
      if (mentionRe.test(stripped)) {
        results.push(key);
      }
    }
    return results;
  }

  async linkMentionInNote(srcKey, targetKey) {
    const srcNote = this.notes[srcKey];
    const targetNote = this.notes[targetKey];
    if (!srcNote || !targetNote) return;

    const escTitle = this.escapeRegExp(targetNote.title);
    const mentionRe = new RegExp(`(?<![\[\w#])(${escTitle})(?![\]\w])`, 'i');
    const parts = srcNote.content.split(/(\[\[[^\]]*\]\])/g);
    let replaced = false;
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 1) continue; // inside [[...]]
      if (mentionRe.test(parts[i])) {
        parts[i] = parts[i].replace(mentionRe, `[[${targetNote.title}]]`);
        replaced = true;
        break;
      }
    }
    if (!replaced) return;

    srcNote.content = parts.join('');
    const { outlinks, tags } = this.parseMetadata(srcNote.content);
    srcNote.outlinks = outlinks;
    srcNote.tags = tags;

    if (this.isTauri && srcNote.filePath) {
      await this.invoke('save_note', { vaultDir: this.vaultDir, filePath: srcNote.filePath, content: srcNote.content });
      this.scheduleGitSnapshot(srcNote.title);
    } else {
      this.persistBrowserVault();
    }
    this.updateGraphLinks();
    this.renderRightSidebar();
    if (this.statusTime) this.statusTime.textContent = `Linked in ${srcNote.title}`;
  }

  scrollToHeading(heading) {
    if (!this.graphViewPanel.classList.contains('hidden')) {
      this.hideGraph();
    }
    if (this.isEditMode) {
      this.markdownInput.scrollToLine(heading.lineIndex);
    } else {
      const targetEl = this.markdownOutput.querySelector(
        `[data-heading-index="${heading.headingIndex}"]`
      );
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  // =========================================================================
  // Markdown View Mode Renderer (Tables, Progress Callouts, Tasks, Wikilinks)
  // =========================================================================

  _renderInlineHtml(text) {
    if (!text) return '';
    let out = this.escapeHtml(text);

    // Inline code (protect from further formatting)
    const codeSlots = [];
    out = out.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeSlots.length;
      codeSlots.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    // Images ![alt](src) (protect from link/wikilink/italic regexes)
    const imgSlots = [];
    out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
      const idx = imgSlots.length;
      const decodedSrc = src.replace(/&amp;/g, '&');
      const cached = this.imageAssetCache.get(decodedSrc) || this.browserAssets[decodedSrc];
      const initialSrc = cached || (decodedSrc.startsWith('http') || decodedSrc.startsWith('data:') ? decodedSrc : '');
      imgSlots.push(
        `<img class="md-image" src="${this.escapeAttr(initialSrc)}" data-asset-src="${this.escapeAttr(decodedSrc)}" alt="${this.escapeAttr(alt)}">`
      );
      return `\u0000IMG${idx}\u0000`;
    });

    // Standard Markdown links [label](url) (protect http(s) URLs from italic/tag regexes)
    const linkSlots = [];
    out = out.replace(/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, (full, label, rawHref) => {
      const decodedHref = rawHref.replace(/&amp;/g, '&').trim();
      if (!/^https?:\/\//i.test(decodedHref)) {
        return full;
      }
      const idx = linkSlots.length;
      linkSlots.push(
        `<a class="md-link" href="${this.escapeAttr(decodedHref)}" data-external-url="${this.escapeAttr(decodedHref)}" title="${this.escapeAttr(decodedHref)}" rel="noopener noreferrer">${label}</a>`
      );
      return `\u0000LINK${idx}\u0000`;
    });

    // Wikilinks [[target]] or [[target|alias]]
    out = out.replace(/\[\[(.*?)\]\]/g, (_, p1) => {
      const parts = p1.split('|');
      const target = parts[0].trim();
      const label = parts[1] ? parts[1].trim() : target;
      return `<span class="wikilink" data-target="${this.escapeAttr(target)}">[[${label}]]</span>`;
    });

    // Bold + Italic, Bold, Italic, Strikethrough
    out = out.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/~~(.+?)~~/g, '<del>$1</del>');
    out = out.replace(/\*([^*]+?)\*/g, '<em>$1</em>');

    // Tags
    out = out.replace(/(^|\s)(#[a-zA-Z0-9_\-]+)/g, '$1<span class="md-tag">$2</span>');

    // Restore links, images & inline code
    out = out.replace(/\u0000LINK(\d+)\u0000/g, (_, idx) => linkSlots[Number(idx)]);
    out = out.replace(/\u0000IMG(\d+)\u0000/g, (_, idx) => imgSlots[Number(idx)]);
    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)]);
    return out;
  }

  _splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map(cell => cell.trim());
  }

  _isTableSeparator(line) {
    const trimmed = line.trim();
    return /^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('|') && trimmed.includes('-');
  }

  renderMarkdown() {
    this.renderMarkdownInto(this.markdownInput.value || '', this.markdownOutput, this.activeNote);
  }

  renderMarkdownInto(rawContent, outputEl, noteKey = this.activeNote) {
    if (!outputEl) return;
    const normalized = (rawContent || '').replace(/\r\n/g, '\n');
    const { bodyStart, hasFrontmatter } = this.parseFrontmatter(normalized);
    const raw = hasFrontmatter ? normalized.slice(bodyStart) : normalized;
    const lines = raw.split('\n');
    const blocks = [];
    let headingIdx = 0;
    let taskIndex = 0;

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // 1. Fenced code block
      if (trimmed.startsWith('```')) {
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(this.escapeHtml(lines[i]));
          i++;
        }
        i++; // skip closing ```
        blocks.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
        continue;
      }

      // 2. Dynamic Progress Callout: > [!progress] ... > [!end]
      if (/^>\s*\[!progress\]/i.test(trimmed)) {
        i++;
        const innerHtml = [];
        let totalTasks = 0;
        let doneTasks = 0;

        while (i < lines.length && !/^>\s*\[!end\]/i.test(lines[i].trim())) {
          const innerLine = lines[i];
          const taskMatch = innerLine.match(/^([ \t]*)- \[([ xX])\] (.*)$/);
          if (taskMatch) {
            const isChecked = taskMatch[2].toLowerCase() === 'x';
            const idx = taskIndex++;
            totalTasks++;
            if (isChecked) doneTasks++;
            innerHtml.push(
              `<div class="task-item callout-task-item"><input type="checkbox" class="task-checkbox" data-task-index="${idx}"${isChecked ? ' checked' : ''}> <span class="task-text${isChecked ? ' checked' : ''}">${this._renderInlineHtml(taskMatch[3])}</span></div>`
            );
          } else if (innerLine.trim()) {
            innerHtml.push(`<p>${this._renderInlineHtml(innerLine.replace(/^>\s?/, ''))}</p>`);
          }
          i++;
        }
        if (i < lines.length && /^>\s*\[!end\]/i.test(lines[i].trim())) {
          i++;
        }

        const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
        const completeCls = pct === 100 && totalTasks > 0 ? ' is-complete' : '';
        blocks.push(
          `<div class="callout-progress-card${completeCls}">` +
            `<div class="callout-progress-header">` +
              `<span class="callout-progress-title">Progress</span>` +
              `<span class="callout-progress-stats">${pct}% Complete (${doneTasks}/${totalTasks})</span>` +
            `</div>` +
            `<div class="callout-progress-track">` +
              `<div class="callout-progress-fill" style="width: ${pct}%"></div>` +
            `</div>` +
            `<div class="callout-progress-body">${innerHtml.join('')}</div>` +
          `</div>`
        );
        continue;
      }

      // 3. Markdown Pipe Table
      if (
        trimmed.includes('|') &&
        i + 1 < lines.length &&
        this._isTableSeparator(lines[i + 1])
      ) {
        const headers = this._splitTableRow(line);
        const alignments = this._splitTableRow(lines[i + 1]).map(cell => {
          const c = cell.trim();
          if (c.startsWith(':') && c.endsWith(':')) return 'center';
          if (c.endsWith(':')) return 'right';
          return 'left';
        });
        i += 2;

        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          bodyRows.push(this._splitTableRow(lines[i]));
          i++;
        }

        const thHtml = headers
          .map((h, col) => `<th style="text-align:${alignments[col] || 'left'}">${this._renderInlineHtml(h)}</th>`)
          .join('');

        const tbodyHtml = bodyRows
          .map(row => {
            const tds = headers
              .map((_, col) => {
                const cell = row[col] ?? '';
                return `<td style="text-align:${alignments[col] || 'left'}">${this._renderInlineHtml(cell)}</td>`;
              })
              .join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');

        blocks.push(
          `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${tbodyHtml}</tbody></table></div>`
        );
        continue;
      }

      // 4. Headings (#..###)
      const hMatch = line.match(/^(#{1,3})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const idx = headingIdx++;
        blocks.push(`<h${level} data-heading-index="${idx}">${this._renderInlineHtml(hMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // 5. Horizontal Rule
      if (/^\s*(?:---+|===+|\*\*\*+)\s*$/.test(line)) {
        blocks.push('<hr class="md-hr">');
        i++;
        continue;
      }

      // 6. Task item
      const taskMatch = line.match(/^([ \t]*)- \[([ xX])\] (.*)$/);
      if (taskMatch) {
        const isChecked = taskMatch[2].toLowerCase() === 'x';
        const idx = taskIndex++;
        blocks.push(
          `<p class="task-item"><input type="checkbox" class="task-checkbox" data-task-index="${idx}"${isChecked ? ' checked' : ''}> <span class="task-text${isChecked ? ' checked' : ''}">${this._renderInlineHtml(taskMatch[3])}</span></p>`
        );
        i++;
        continue;
      }

      // 7. Unordered list item
      const listMatch = line.match(/^[ \t]*[-*+]\s+(.*)$/);
      if (listMatch) {
        const listItems = [];
        while (i < lines.length) {
          const lm = lines[i].match(/^[ \t]*[-*+]\s+(.*)$/);
          if (!lm || /^([ \t]*)- \[([ xX])\] /.test(lines[i])) break;
          listItems.push(`<li>${this._renderInlineHtml(lm[1])}</li>`);
          i++;
        }
        blocks.push(`<ul class="md-list">${listItems.join('')}</ul>`);
        continue;
      }

      // 7b. Ordered list item
      const olMatch = line.match(/^[ \t]*(\d+)\.\s+(.*)$/);
      if (olMatch) {
        const startNum = parseInt(olMatch[1], 10);
        const listItems = [];
        while (i < lines.length) {
          const olm = lines[i].match(/^[ \t]*\d+\.\s+(.*)$/);
          if (!olm) break;
          listItems.push(`<li>${this._renderInlineHtml(olm[1])}</li>`);
          i++;
        }
        const startAttr = startNum !== 1 ? ` start="${startNum}"` : '';
        blocks.push(`<ol class="md-list md-ol-list"${startAttr}>${listItems.join('')}</ol>`);
        continue;
      }

      // 8. Blockquote
      if (/^>\s?/.test(trimmed)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(this._renderInlineHtml(lines[i].trim().replace(/^>\s?/, '')));
          i++;
        }
        blocks.push(`<blockquote class="md-blockquote">${quoteLines.join('<br>')}</blockquote>`);
        continue;
      }

      // 9. Blank line
      if (trimmed === '') {
        i++;
        continue;
      }

      // 10. Paragraph
      blocks.push(`<p>${this._renderInlineHtml(line)}</p>`);
      i++;
    }

    outputEl.innerHTML = blocks.join('\n');
    const isSecondary = outputEl === this.splitMarkdownOutput;

    // Resolve local vault asset images in View Mode
    outputEl.querySelectorAll('img[data-asset-src]').forEach(async img => {
      const assetRel = img.getAttribute('data-asset-src');
      if (!assetRel || assetRel.startsWith('http') || assetRel.startsWith('data:')) return;
      const cached = this.imageAssetCache.get(assetRel) || this.browserAssets[assetRel];
      if (cached) {
        img.src = cached;
        return;
      }
      if (this.isTauri && this.vaultDir) {
        try {
          const dataUri = await this.invoke('read_image_asset', {
            vaultDir: this.vaultDir,
            relPath: assetRel
          });
          this.imageAssetCache.set(assetRel, dataUri);
          img.src = dataUri;
        } catch (err) {
          console.warn('Could not load image asset:', assetRel, err);
        }
      }
    });

    // Attach click & middle-click events to rendered wikilinks
    outputEl.querySelectorAll('.wikilink').forEach(el => {
      el.addEventListener('click', e => {
        const target = el.getAttribute('data-target');
        if (isSecondary) {
          this.openSplitNoteByTarget(target, { newTab: e.ctrlKey || e.metaKey });
        } else {
          this.openNote(target, { newTab: e.ctrlKey || e.metaKey });
        }
      });
      el.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          const target = el.getAttribute('data-target');
          if (isSecondary) {
            this.openSplitNoteByTarget(target, { newTab: true });
          } else {
            this.openNote(target, { newTab: true });
          }
        }
      });
    });

    // Attach click events to external http(s) links
    outputEl.querySelectorAll('.md-link').forEach(el => {
      el.addEventListener('click', e => {
        e.preventDefault();
        const url = el.getAttribute('data-external-url');
        if (url) this.openExternalUrl(url);
      });
    });

    // Attach change events to rendered task checkboxes (with instant progress bar animation)
    outputEl.querySelectorAll('.task-checkbox').forEach(checkbox => {
      checkbox.addEventListener('change', e => {
        const idx = parseInt(e.target.getAttribute('data-task-index'), 10);
        if (!Number.isNaN(idx)) {
          this.toggleTaskCheckbox(idx, e.target, noteKey);
        }
      });
    });
  }

  toggleTaskCheckbox(targetIndex, checkboxEl = null, noteKey = this.activeNote) {
    if (!noteKey || !this.notes[noteKey]) return;
    const raw = this.notes[noteKey].content;
    let currentIndex = 0;
    const updated = raw.replace(/^([ \t]*)- \[([ xX])\] (.*$)/gim, (match, indent, state, text) => {
      if (currentIndex++ === targetIndex) {
        const nextState = state.toLowerCase() === 'x' ? ' ' : 'x';
        return `${indent}- [${nextState}] ${text}`;
      }
      return match;
    });

    if (updated !== raw) {
      this.notes[noteKey].content = updated;
      if (noteKey === this.activeNote && this.markdownInput) {
        this.markdownInput.value = updated;
        this.saveCurrentNote();
      } else if (noteKey === this.splitNote && this.splitEditor) {
        this.splitEditor.value = updated;
        this.saveSplitNote();
      }

      // Update UI in-place for smooth animated progress bar without full DOM flicker
      if (checkboxEl) {
        const textSpan = checkboxEl.parentElement?.querySelector('.task-text');
        if (textSpan) {
          textSpan.classList.toggle('checked', checkboxEl.checked);
        }
        const card = checkboxEl.closest('.callout-progress-card');
        if (card) {
          const allBoxes = card.querySelectorAll('.task-checkbox');
          const total = allBoxes.length;
          let done = 0;
          allBoxes.forEach(b => {
            if (b.checked) done++;
          });
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const statsEl = card.querySelector('.callout-progress-stats');
          const fillEl = card.querySelector('.callout-progress-fill');
          if (statsEl) statsEl.textContent = `${pct}% Complete (${done}/${total})`;
          if (fillEl) fillEl.style.width = `${pct}%`;
          card.classList.toggle('is-complete', pct === 100 && total > 0);
          return;
        }
      }
      if (noteKey === this.activeNote && !this.isEditMode) this.renderMarkdown();
      if (this.splitActive && noteKey === this.splitNote && this.getPaneNoteMode('secondary', noteKey) === 'view') {
        this.renderSplitMarkdown();
      }
    }
  }

  async handlePasteImage(file, dataUrl) {
    const mime = file?.type || 'image/png';
    const ext = mime.includes('jpeg') || mime.includes('jpg')
      ? 'jpg'
      : mime.includes('webp')
        ? 'webp'
        : mime.includes('gif')
          ? 'gif'
          : 'png';
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const filename = `pasted-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.floor(Math.random() * 1000)}.${ext}`;

    if (this.isTauri && this.vaultDir) {
      const relPath = await this.invoke('save_image_asset', {
        vaultDir: this.vaultDir,
        filename,
        base64Data: dataUrl
      });
      this.imageAssetCache.set(relPath, dataUrl);
      this.scheduleGitSnapshot(this.activeNote);
      return relPath;
    }

    const relPath = `assets/${filename}`;
    this.browserAssets[relPath] = dataUrl;
    this.imageAssetCache.set(relPath, dataUrl);
    this.persistBrowserVault();
    return relPath;
  }

  setFocusedPane(pane) {
    this.focusedPane = pane === 'secondary' && this.splitActive ? 'secondary' : 'primary';
    this.primaryPane?.classList.toggle('pane-focused', this.focusedPane === 'primary');
    this.secondaryPane?.classList.toggle('pane-focused', this.focusedPane === 'secondary');
  }

  getFocusedNoteKey() {
    if (this.focusedPane === 'secondary' && this.splitActive) {
      return this.splitNote;
    }
    return this.activeNote;
  }

  getFocusedEditor() {
    if (this.focusedPane === 'secondary' && this.splitActive) {
      return this.splitEditor || this.markdownInput;
    }
    return this.markdownInput;
  }

  getPaneNoteMode(pane, noteKey) {
    if (!noteKey) return 'edit';
    if (pane === 'secondary') {
      return this.splitNoteModes[noteKey] === 'view' ? 'view' : 'edit';
    }
    return this.getNoteMode(noteKey);
  }

  setPaneNoteMode(pane, noteKey, mode) {
    if (!noteKey) return;
    const normalized = mode === 'view' ? 'view' : 'edit';
    if (pane === 'secondary') {
      this.splitNoteModes[noteKey] = normalized;
    } else {
      this.setNoteMode(noteKey, normalized);
    }
  }

  applyModeUI(mode, { focusEditor = false } = {}) {
    const isEdit = mode !== 'view';
    if (isEdit) {
      this.editorView.classList.remove('hidden');
      this.renderedView.classList.add('hidden');
      this.modeIcon.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
      this.modeText.textContent = 'View';
      if (focusEditor) this.markdownInput.focus();
    } else {
      this.renderMarkdown();
      this.editorView.classList.add('hidden');
      this.renderedView.classList.remove('hidden');
      this.modeIcon.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
      this.modeText.textContent = 'Edit';
    }
  }

  toggleViewMode(pane = null) {
    const targetPane = pane || this.focusedPane || 'primary';
    if (targetPane === 'secondary' && this.splitActive) {
      if (!this.splitNote || !this.notes[this.splitNote]) return;
      const cur = this.getPaneNoteMode('secondary', this.splitNote);
      const next = cur === 'edit' ? 'view' : 'edit';
      if (next === 'view') this.saveSplitNote();
      this.setPaneNoteMode('secondary', this.splitNote, next);
      this.applySplitModeUI({ focusEditor: next === 'edit' });
      this.saveWorkspaceSession();
      return;
    }
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const nextMode = this.isEditMode ? 'view' : 'edit';
    if (nextMode === 'view') {
      this.saveCurrentNote();
    }
    this.setNoteMode(this.activeNote, nextMode);
    this.applyModeUI(nextMode, { focusEditor: nextMode === 'edit' });
  }

  openGraphView(pane = null) {
    const targetPane = pane || this.focusedPane || 'primary';
    if (targetPane === 'secondary' && this.splitActive) {
      this.saveSplitNote();
      if (!this.splitTabs.includes('__graph__')) {
        this.splitTabs.push('__graph__');
      }
      this.splitNote = '__graph__';
      this.splitNoteHeaderEl?.classList.add('hidden');
      this.splitEditorView?.classList.add('hidden');
      this.splitRenderedView?.classList.add('hidden');
      this.splitBlankTabView?.classList.add('hidden');
      this.splitGraphViewPanel?.classList.remove('hidden');

      if (!this.splitGraph) {
        const canvas = document.getElementById('split-graph-canvas');
        if (canvas) {
          this.splitGraph = new KnowledgeGraph(canvas);
          this.splitGraph.onSelectNode = (title, opts) => {
            this.openNote(title, { ...opts, pane: 'secondary' });
          };
        }
      }
      if (this.splitGraph) {
        if (this.splitGraphSearchInput) {
          this.splitGraph.setSearchQuery(this.splitGraphSearchInput.value);
        }
        this.splitGraph.setCustomTagColors(this.settings?.graphTagColors || {});
        this.splitGraph.setData(this.notes);
        this.renderGraphLegend('secondary');
        const centerKey =
          (this.activeNote && this.notes[this.activeNote] ? this.activeNote : null) ||
          Object.keys(this.notes)[0] ||
          null;
        this.splitGraph.setCenterNode(centerKey);
        if (this.splitGraphLocalToggle) {
          this.splitGraph.setLocalMode(this.splitGraphLocalToggle.checked, centerKey);
        }
        this.splitGraph.resize();
      }
      this.renderSplitTabs();
      this.saveWorkspaceSession();
      return;
    }

    this.saveCurrentNote();
    if (!this.openTabs.includes('__graph__')) {
      this.openTabs.push('__graph__');
    }
    const prevCenter = this.activeNote && this.notes[this.activeNote] ? this.activeNote : null;
    this.activeNote = '__graph__';
    this.editorView.classList.add('hidden');
    this.renderedView.classList.add('hidden');
    this.blankTabView?.classList.add('hidden');
    this.noteHeaderEl?.classList.add('hidden');
    this.graphViewPanel.classList.remove('hidden');

    if (!this.graph) {
      const canvas = document.getElementById('graph-canvas');
      this.graph = new KnowledgeGraph(canvas);
      this.graph.onSelectNode = (title, opts) => {
        this.openNote(title, { ...opts, pane: 'primary' });
      };
    }
    if (this.graphSearchInput) {
      this.graph.setSearchQuery(this.graphSearchInput.value);
    }
    this.graph.setData(this.notes);
    const centerKey =
      prevCenter ||
      (this.splitActive && this.splitNote && this.notes[this.splitNote] ? this.splitNote : null) ||
      Object.keys(this.notes)[0] ||
      null;
    this.graph.setCenterNode(centerKey);
    if (this.graphLocalToggle) {
      this.graph.setLocalMode(this.graphLocalToggle.checked, centerKey);
    }
    this.graph.resize();
    this.renderTabs();
    this.saveWorkspaceSession();
  }

  resolveAssetSrcSync(src) {
    if (!src) return '';
    if (src.startsWith('http') || src.startsWith('data:')) return src;
    const cached = this.imageAssetCache.get(src) || this.browserAssets[src];
    if (cached) return cached;
    if (this.isTauri && this.vaultDir) {
      this.invoke('read_image_asset', { vaultDir: this.vaultDir, relPath: src })
        .then(dataUri => {
          this.imageAssetCache.set(src, dataUri);
          document.querySelectorAll(`img.lp-inline-thumb[data-asset-src="${CSS.escape(src)}"]`).forEach(img => {
            img.src = dataUri;
          });
        })
        .catch(() => {});
    }
    return '';
  }

  async resolveAssetSrcAsync(src) {
    if (!src) return '';
    if (src.startsWith('http') || src.startsWith('data:')) return src;
    const cached = this.imageAssetCache.get(src) || this.browserAssets[src];
    if (cached) return cached;
    if (this.isTauri && this.vaultDir) {
      try {
        const dataUri = await this.invoke('read_image_asset', { vaultDir: this.vaultDir, relPath: src });
        this.imageAssetCache.set(src, dataUri);
        return dataUri;
      } catch {
        return '';
      }
    }
    return '';
  }

  toggleSplitMode(targetKey = null) {
    if (this.splitActive && !targetKey) {
      this.closeSplitMode();
    } else {
      const fallback =
        targetKey ||
        this.splitNote ||
        Object.keys(this.notes).find(k => k !== this.activeNote) ||
        this.activeNote ||
        '__blank__';
      if (fallback) this.openSplitMode(fallback, { focus: true });
    }
  }

  openSplitMode(noteKey, opts = {}) {
    if (!this.secondaryPane) return;
    if (!noteKey) noteKey = '__blank__';
    if (noteKey !== '__blank__' && noteKey !== '__graph__' && !this.notes[noteKey]) {
      return;
    }

    this.splitActive = true;
    this.secondaryPane.classList.remove('hidden');
    this.splitResizer?.classList.remove('hidden');
    this.handleResponsiveSidebars();

    if (noteKey === '__blank__') {
      if (!this.splitTabs.includes('__blank__')) this.splitTabs.push('__blank__');
      this.splitNote = '__blank__';
      this.openBlankTab({ pane: 'secondary' });
    } else if (noteKey === '__graph__') {
      if (!this.splitTabs.includes('__graph__')) this.splitTabs.push('__graph__');
      this.splitNote = '__graph__';
      this.openGraphView('secondary');
    } else {
      if (this.splitTabs.includes(noteKey)) {
        // already open
      } else if (!opts.newTab && this.splitNote && this.splitTabs.includes(this.splitNote)) {
        const idx = this.splitTabs.indexOf(this.splitNote);
        this.splitTabs[idx] = noteKey;
      } else {
        this.splitTabs.push(noteKey);
      }
      this.splitNote = noteKey;
      this.splitBlankTabView?.classList.add('hidden');
      this.splitGraphViewPanel?.classList.add('hidden');
      this.splitNoteHeaderEl?.classList.remove('hidden');
      if (this.splitEditor) {
        this.splitEditor.value = this.notes[noteKey].content;
      }
      this.updateSplitNoteHeader();
      this.renderSplitTabs();
      this.applySplitModeUI();
    }

    if (opts.focus !== false) {
      this.setFocusedPane('secondary');
    }
    if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
      this.graph.resize();
    }
    if (this.splitGraph && !this.splitGraphViewPanel?.classList.contains('hidden')) {
      this.splitGraph.resize();
    }
    this.saveWorkspaceSession();
  }

  async openNoteInSecondary(targetOrKey, opts = {}) {
    const initialContent = opts.initialContent ?? null;
    const explicitFolder = opts.folder;
    let noteKey = null;
    if (this.notes[targetOrKey]) {
      noteKey = targetOrKey;
    } else if (typeof explicitFolder === 'string') {
      const baseTitle = opts.title || targetOrKey.replace(/\.md$/i, '').split('/').pop();
      const candidate = this.makeRelPath(baseTitle, explicitFolder);
      if (this.notes[candidate]) noteKey = candidate;
    } else {
      noteKey = this.resolveNoteKey(targetOrKey);
    }

    if (!noteKey) {
      let folderRelPath = explicitFolder ?? '';
      let title = opts.title || targetOrKey.replace(/\.md$/i, '');
      if (!explicitFolder && title.includes('/')) {
        const parts = title.split('/').filter(Boolean);
        title = parts.pop() || 'Untitled';
        folderRelPath = parts.join('/');
      }
      noteKey = this.makeRelPath(title, folderRelPath);
      const content = initialContent ?? `# ${title}\n\nStart writing here...\n`;
      const { outlinks, tags } = this.parseMetadata(content);
      const now = Math.floor(Date.now() / 1000);
      if (this.isTauri && this.vaultDir) {
        try {
          const filePath = await this.invoke('create_note', {
            vaultDir: this.vaultDir,
            title,
            folderRelPath: folderRelPath || null
          });
          await this.invoke('save_note', { vaultDir: this.vaultDir, filePath, content });
          this.notes[noteKey] = {
            title,
            filePath,
            relPath: noteKey,
            folder: folderRelPath,
            modified: now,
            content,
            outlinks,
            backlinks: [],
            tags
          };
          if (folderRelPath) this.addFolderAncestors(folderRelPath);
          this.scheduleGitSnapshot(title);
        } catch (err) {
          console.error(`Failed to create note '${title}':`, err);
          return;
        }
      } else {
        this.notes[noteKey] = {
          title,
          folder: folderRelPath,
          relPath: noteKey,
          modified: now,
          content,
          outlinks,
          backlinks: [],
          tags
        };
        if (folderRelPath) this.addFolderAncestors(folderRelPath);
        this.recordBrowserSnapshot(noteKey, content);
        this.persistBrowserVault();
      }
      this.updateGraphLinks();
      this.renderFileList();
      this.renderCalendar();
    } else if (this.isTauri && this.notes[noteKey].filePath && !this.pendingSaves.has(noteKey)) {
      try {
        const diskContent = await this.invoke('read_note', {
          vaultDir: this.vaultDir,
          filePath: this.notes[noteKey].filePath
        });
        this.notes[noteKey].content = diskContent;
        const { outlinks, tags } = this.parseMetadata(diskContent);
        this.notes[noteKey].outlinks = outlinks;
        this.notes[noteKey].tags = tags;
        this.updateGraphLinks();
      } catch (err) {
        console.error(`Failed to read note '${noteKey}':`, err);
      }
    }

    this.recordRecentNote(noteKey);
    this.openSplitMode(noteKey, { newTab: Boolean(opts.newTab), focus: true });
  }

  closeSplitTab(noteKey) {
    this.splitTabs = this.splitTabs.filter(t => t !== noteKey);
    if (this.splitTabs.length === 0) {
      this.closeSplitMode();
      return;
    }
    if (this.splitNote === noteKey) {
      const next = this.splitTabs[this.splitTabs.length - 1];
      this.openSplitMode(next, { newTab: true, focus: this.focusedPane === 'secondary' });
      return;
    }
    this.renderSplitTabs();
    this.saveWorkspaceSession();
  }

  closeSplitMode() {
    this.splitActive = false;
    this.splitTabs = [];
    this.splitNote = null;
    this.secondaryPane?.classList.add('hidden');
    this.splitResizer?.classList.add('hidden');
    if (this.primaryPane) this.primaryPane.style.flex = '1';
    this.setFocusedPane('primary');
    if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
      this.graph.resize();
    }
    this.saveWorkspaceSession();
  }

  renderSplitTabs() {
    if (!this.splitTabsContainerEl) return;
    this.splitTabsContainerEl.innerHTML = '';
    this.splitTabs.forEach((noteKey, idx) => {
      const isBlank = noteKey === '__blank__';
      const isGraph = noteKey === '__graph__';
      const note = isBlank || isGraph ? null : this.notes[noteKey];
      const displayTitle = isBlank
        ? 'New Tab'
        : isGraph
        ? 'Graph View'
        : note
        ? note.title
        : noteKey.replace(/\.md$/i, '');

      const tab = document.createElement('div');
      tab.className = `tab ${this.splitNote === noteKey ? 'active' : ''}`;
      tab.title = isBlank ? 'New Blank Tab' : isGraph ? 'Knowledge Graph' : noteKey;
      tab.draggable = true;
      tab.innerHTML = `
        <span>${this.escapeHtml(displayTitle)}</span>
        <span class="tab-close" title="Close tab">×</span>
      `;

      tab.addEventListener('click', e => {
        this.setFocusedPane('secondary');
        if (e.target.classList.contains('tab-close')) {
          this.closeSplitTab(noteKey);
        } else {
          this.openSplitMode(noteKey, { newTab: true, focus: true });
        }
      });

      tab.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeSplitTab(noteKey);
        }
      });

      tab.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        this.showContextMenu(e.clientX, e.clientY, { type: 'tab', key: noteKey, pane: 'secondary' });
      });

      tab.addEventListener('dragstart', e => {
        tab.classList.add('tab-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/zen-split-tab', String(idx));
      });
      tab.addEventListener('dragend', () => {
        tab.classList.remove('tab-dragging');
        this.splitTabsContainerEl.querySelectorAll('.tab').forEach(t => {
          t.classList.remove('tab-drop-before', 'tab-drop-after');
        });
      });
      tab.addEventListener('dragover', e => {
        if (!e.dataTransfer.types.includes('text/zen-split-tab')) return;
        e.preventDefault();
        const rect = tab.getBoundingClientRect();
        const isBefore = e.clientX < rect.left + rect.width / 2;
        tab.classList.toggle('tab-drop-before', isBefore);
        tab.classList.toggle('tab-drop-after', !isBefore);
      });
      tab.addEventListener('dragleave', () => {
        tab.classList.remove('tab-drop-before', 'tab-drop-after');
      });
      tab.addEventListener('drop', e => {
        const fromRaw = e.dataTransfer.getData('text/zen-split-tab');
        if (fromRaw === '') return;
        e.preventDefault();
        tab.classList.remove('tab-drop-before', 'tab-drop-after');
        const fromIdx = parseInt(fromRaw, 10);
        if (Number.isNaN(fromIdx) || fromIdx === idx) return;
        const rect = tab.getBoundingClientRect();
        const isBefore = e.clientX < rect.left + rect.width / 2;
        const [moved] = this.splitTabs.splice(fromIdx, 1);
        let toIdx = fromIdx < idx ? idx - 1 : idx;
        if (!isBefore) toIdx++;
        this.splitTabs.splice(toIdx, 0, moved);
        this.renderSplitTabs();
        this.saveWorkspaceSession();
      });

      this.splitTabsContainerEl.appendChild(tab);
    });
  }

  updateSplitNoteHeader() {
    if (!this.splitNote || !this.notes[this.splitNote]) {
      this.splitNoteHeaderEl?.classList.add('hidden');
      return;
    }
    this.splitNoteHeaderEl?.classList.remove('hidden');
    const note = this.notes[this.splitNote];
    if (this.splitNoteTitleInput && document.activeElement !== this.splitNoteTitleInput) {
      this.splitNoteTitleInput.value = note.title;
    }
    if (this.splitBreadcrumbsEl) {
      this.splitBreadcrumbsEl.innerHTML = '';
      const vaultCrumb = document.createElement('span');
      vaultCrumb.className = 'breadcrumb-item';
      vaultCrumb.textContent = this.vaultLabel?.textContent || 'Zen Vault';
      vaultCrumb.addEventListener('click', () => this.openBlankTab({ pane: 'secondary' }));
      this.splitBreadcrumbsEl.appendChild(vaultCrumb);

      const folderParts = (note.folder || '').split('/').filter(Boolean);
      for (const part of folderParts) {
        const sep = document.createElement('span');
        sep.className = 'breadcrumb-sep';
        sep.textContent = '/';
        this.splitBreadcrumbsEl.appendChild(sep);
        const fCrumb = document.createElement('span');
        fCrumb.className = 'breadcrumb-item';
        fCrumb.textContent = part;
        this.splitBreadcrumbsEl.appendChild(fCrumb);
      }
      const sep = document.createElement('span');
      sep.className = 'breadcrumb-sep';
      sep.textContent = '/';
      this.splitBreadcrumbsEl.appendChild(sep);
      const cur = document.createElement('span');
      cur.className = 'breadcrumb-item current';
      cur.textContent = note.title;
      this.splitBreadcrumbsEl.appendChild(cur);
    }
    if (this.splitPropertiesBarEl) {
      this.splitPropertiesBarEl.innerHTML = '';
      const { props } = this.parseFrontmatter(note.content);
      for (const [k, v] of Object.entries(props)) {
        const chip = document.createElement('span');
        chip.className = 'prop-chip';
        chip.innerHTML = `<span class="prop-key">${this.escapeHtml(k)}:</span> <span class="prop-val">${this.escapeHtml(Array.isArray(v) ? v.join(', ') : String(v))}</span>`;
        this.splitPropertiesBarEl.appendChild(chip);
      }
    }
  }

  applySplitModeUI({ focusEditor = false } = {}) {
    if (!this.splitNote || this.splitNote === '__blank__' || this.splitNote === '__graph__') {
      if (this.splitModeBtn) this.splitModeBtn.textContent = 'View';
      return;
    }
    const mode = this.getPaneNoteMode('secondary', this.splitNote);
    if (mode === 'view') {
      this.renderSplitMarkdown();
      this.splitEditorView?.classList.add('hidden');
      this.splitRenderedView?.classList.remove('hidden');
      if (this.splitModeBtn) this.splitModeBtn.textContent = 'Edit';
    } else {
      this.splitEditorView?.classList.remove('hidden');
      this.splitRenderedView?.classList.add('hidden');
      if (this.splitModeBtn) this.splitModeBtn.textContent = 'View';
      if (focusEditor) this.splitEditor?.focus();
    }
  }

  renderSplitMarkdown() {
    if (!this.splitMarkdownOutput || !this.splitNote || !this.notes[this.splitNote]) return;
    this.renderMarkdownInto(
      this.notes[this.splitNote].content || '',
      this.splitMarkdownOutput,
      this.splitNote
    );
  }

  saveSplitNote() {
    if (!this.splitNote || !this.notes[this.splitNote] || !this.splitEditor) return;
    const key = this.splitNote;
    const note = this.notes[key];
    const content = this.splitEditor.value;
    note.content = content;
    note.modified = Math.floor(Date.now() / 1000);
    const { outlinks, tags } = this.parseMetadata(content);
    note.outlinks = outlinks;
    note.tags = tags;
    if (key === this.activeNote && this.markdownInput.value !== content) {
      this.markdownInput.value = content;
      if (!this.isEditMode) this.renderMarkdown();
      this.updateStats();
      this.renderPropertiesBar();
    }
    this.updateSplitNoteHeader();
    this.scheduleVaultRecalc();
    if (this.isTauri && note.filePath) {
      this.scheduleDiskSave(key, note.filePath, content);
    } else {
      this.recordBrowserSnapshot(key, content);
      this.persistBrowserVault();
    }
  }

  openSplitNoteByTarget(target, opts = {}) {
    const key = this.resolveNoteKey(target);
    if (key) {
      this.openSplitMode(key, { newTab: Boolean(opts?.newTab), focus: true });
    } else {
      this.openNoteInSecondary(target, { newTab: Boolean(opts?.newTab) });
    }
  }

  hideGraph(pane = 'primary') {
    if (pane === 'secondary') {
      this.splitGraphViewPanel?.classList.add('hidden');
      this.splitGraph?.stopAnimation();
      this.closeSplitTab('__graph__');
      return;
    }
    this.graphViewPanel.classList.add('hidden');
    this.graph?.stopAnimation();
    if (this.activeNote === '__graph__') {
      this.openTabs = this.openTabs.filter(t => t !== '__graph__');
      this.activeNote = this.openTabs[this.openTabs.length - 1] || null;
      this.renderTabs();
      if (this.activeNote === '__blank__') {
        this.openBlankTab({ pane: 'primary' });
        return;
      }
      if (this.activeNote && this.notes[this.activeNote]) {
        this.openNote(this.activeNote, { newTab: true, pane: 'primary', forcePrimary: true });
        return;
      }
      this.renderEmptyEditorState();
      return;
    }
    if (this.activeNote === '__blank__') {
      this.blankTabView?.classList.remove('hidden');
      return;
    }
    if (this.activeNote && this.notes[this.activeNote]) {
      this.noteHeaderEl?.classList.remove('hidden');
    }
    if (this.isEditMode) {
      this.editorView.classList.remove('hidden');
    } else {
      this.renderedView.classList.remove('hidden');
    }
  }

  // =========================================================================
  // Step 3: In-Note Find & Replace (Ctrl+F / Ctrl+H)
  // =========================================================================

  _getFindEls(pane) {
    const p = pane === 'secondary' ? 'secondary' : 'primary';
    return {
      bar: document.getElementById(`${p}-find-bar`),
      input: document.getElementById(`${p}-find-input`),
      count: document.getElementById(`${p}-find-count`),
      caseBtn: document.getElementById(`${p}-find-case-btn`),
      prevBtn: document.getElementById(`${p}-find-prev-btn`),
      nextBtn: document.getElementById(`${p}-find-next-btn`),
      toggleReplaceBtn: document.getElementById(`${p}-find-toggle-replace-btn`),
      closeBtn: document.getElementById(`${p}-find-close-btn`),
      replaceRow: document.getElementById(`${p}-replace-row`),
      replaceInput: document.getElementById(`${p}-replace-input`),
      replaceBtn: document.getElementById(`${p}-replace-btn`),
      replaceAllBtn: document.getElementById(`${p}-replace-all-btn`)
    };
  }

  openFindBar(pane = null, { replace = false } = {}) {
    const p = pane || this.focusedPane || 'primary';
    if (p === 'secondary' && !this.splitActive) return;
    const noteKey = p === 'secondary' ? this.splitNote : this.activeNote;
    if (!noteKey || noteKey === '__blank__' || noteKey === '__graph__') return;

    const els = this._getFindEls(p);
    if (!els.bar || !els.input) return;
    const st = this.findState[p];
    st.open = true;
    if (replace) st.replaceOpen = true;

    els.bar.classList.remove('hidden');
    els.replaceRow?.classList.toggle('hidden', !st.replaceOpen);
    els.toggleReplaceBtn?.classList.toggle('active', st.replaceOpen);

    const ed = p === 'secondary' ? this.splitEditor : this.markdownInput;
    const selected = ed ? ed.getSelectedText() : '';
    if (selected && !selected.includes('\n') && selected.length <= 120) {
      els.input.value = selected;
    }
    els.input.focus();
    els.input.select();
    this.runFind(p);
  }

  closeFindBar(pane = null) {
    const p = pane || this.focusedPane || 'primary';
    const els = this._getFindEls(p);
    const st = this.findState[p];
    st.open = false;
    st.matches = [];
    st.index = -1;
    els.bar?.classList.add('hidden');
    this._clearViewFindHighlights(p);
  }

  _clearViewFindHighlights(pane) {
    const outputEl = pane === 'secondary' ? this.splitMarkdownOutput : this.markdownOutput;
    if (!outputEl) return;
    const marks = outputEl.querySelectorAll('mark.find-highlight');
    if (marks.length === 0) return;
    marks.forEach(m => {
      const parent = m.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(m.textContent), m);
        parent.normalize();
      }
    });
  }

  runFind(pane = 'primary') {
    const els = this._getFindEls(pane);
    const st = this.findState[pane];
    if (!els.input || !els.count) return;
    const query = els.input.value;
    const noteKey = pane === 'secondary' ? this.splitNote : this.activeNote;
    const mode = this.getPaneNoteMode(pane, noteKey);

    this._clearViewFindHighlights(pane);
    st.matches = [];
    st.index = -1;

    if (!query || !noteKey || !this.notes[noteKey]) {
      els.count.textContent = '0 / 0';
      return;
    }

    if (mode === 'view') {
      const outputEl = pane === 'secondary' ? this.splitMarkdownOutput : this.markdownOutput;
      if (!outputEl) return;
      const flags = st.caseSensitive ? 'g' : 'gi';
      const re = new RegExp(this.escapeRegExp(query), flags);
      const walker = document.createTreeWalker(outputEl, NodeFilter.SHOW_TEXT, null);
      const textNodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue && re.test(node.nodeValue)) {
          textNodes.push(node);
        }
        re.lastIndex = 0;
      }
      for (const tNode of textNodes) {
        const val = tNode.nodeValue;
        const frag = document.createDocumentFragment();
        let lastIdx = 0;
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(val)) !== null) {
          if (m.index > lastIdx) {
            frag.appendChild(document.createTextNode(val.slice(lastIdx, m.index)));
          }
          const mark = document.createElement('mark');
          mark.className = 'find-highlight';
          mark.textContent = m[0];
          frag.appendChild(mark);
          st.matches.push(mark);
          lastIdx = m.index + m[0].length;
          if (m[0].length === 0) break;
        }
        if (lastIdx < val.length) {
          frag.appendChild(document.createTextNode(val.slice(lastIdx)));
        }
        tNode.parentNode.replaceChild(frag, tNode);
      }
      if (st.matches.length > 0) {
        st.index = 0;
        this._activateFindMatch(pane);
      } else {
        els.count.textContent = '0 / 0';
      }
      return;
    }

    const ed = pane === 'secondary' ? this.splitEditor : this.markdownInput;
    const text = ed ? ed.value : this.notes[noteKey].content;
    const haystack = st.caseSensitive ? text : text.toLowerCase();
    const needle = st.caseSensitive ? query : query.toLowerCase();
    let idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) !== -1) {
      st.matches.push({ start: idx, end: idx + needle.length });
      idx += Math.max(needle.length, 1);
    }

    if (st.matches.length > 0) {
      st.index = 0;
      this._activateFindMatch(pane);
    } else {
      els.count.textContent = '0 / 0';
    }
  }

  _activateFindMatch(pane) {
    const els = this._getFindEls(pane);
    const st = this.findState[pane];
    if (st.matches.length === 0 || st.index < 0) {
      if (els.count) els.count.textContent = '0 / 0';
      return;
    }
    if (els.count) els.count.textContent = `${st.index + 1} / ${st.matches.length}`;

    const noteKey = pane === 'secondary' ? this.splitNote : this.activeNote;
    const mode = this.getPaneNoteMode(pane, noteKey);
    if (mode === 'view') {
      st.matches.forEach((m, i) => m.classList.toggle('current', i === st.index));
      const curMark = st.matches[st.index];
      curMark?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const ed = pane === 'secondary' ? this.splitEditor : this.markdownInput;
    const match = st.matches[st.index];
    if (ed && match) {
      const { line } = ed._globalToLineCol(match.start);
      ed.scrollToLine(line);
      ed.setSelectionOffsets(match.start, match.end);
    }
  }

  jumpFindMatch(pane = 'primary', delta = 1) {
    const st = this.findState[pane];
    if (!st || st.matches.length === 0) return;
    st.index = (st.index + delta + st.matches.length) % st.matches.length;
    this._activateFindMatch(pane);
  }

  replaceCurrentMatch(pane = 'primary') {
    const els = this._getFindEls(pane);
    const st = this.findState[pane];
    if (!els.input || !els.replaceInput || st.matches.length === 0 || st.index < 0) return;
    const noteKey = pane === 'secondary' ? this.splitNote : this.activeNote;
    if (!noteKey || !this.notes[noteKey]) return;
    const mode = this.getPaneNoteMode(pane, noteKey);
    const replaceWith = els.replaceInput.value;

    if (mode === 'view') {
      const flags = st.caseSensitive ? '' : 'i';
      const re = new RegExp(this.escapeRegExp(els.input.value), flags);
      const updated = this.notes[noteKey].content.replace(re, replaceWith);
      const ed = pane === 'secondary' ? this.splitEditor : this.markdownInput;
      if (ed) ed.value = updated;
      if (pane === 'secondary') {
        this.saveSplitNote();
        this.renderSplitMarkdown();
      } else {
        this.saveCurrentNote();
        this.renderMarkdown();
      }
      this.runFind(pane);
      return;
    }

    const ed = pane === 'secondary' ? this.splitEditor : this.markdownInput;
    const match = st.matches[st.index];
    if (ed && match) {
      ed._spliceContent(match.start, match.end, replaceWith);
      this.runFind(pane);
    }
  }

  replaceAllMatches(pane = 'primary') {
    const els = this._getFindEls(pane);
    const st = this.findState[pane];
    if (!els.input || !els.replaceInput || !els.input.value) return;
    const noteKey = pane === 'secondary' ? this.splitNote : this.activeNote;
    if (!noteKey || !this.notes[noteKey]) return;
    const flags = st.caseSensitive ? 'g' : 'gi';
    const re = new RegExp(this.escapeRegExp(els.input.value), flags);
    const replaceWith = els.replaceInput.value;
    const ed = pane === 'secondary' ? this.splitEditor : this.markdownInput;
    const currentText = ed ? ed.value : this.notes[noteKey].content;
    const updated = currentText.replace(re, replaceWith);
    if (updated === currentText) return;
    if (ed) {
      ed.value = updated;
    }
    if (pane === 'secondary') {
      this.saveSplitNote();
      if (this.getPaneNoteMode('secondary', noteKey) === 'view') this.renderSplitMarkdown();
    } else {
      this.saveCurrentNote();
      if (!this.isEditMode) this.renderMarkdown();
    }
    this.runFind(pane);
  }

  // =========================================================================
  // Step 4: Command Palette (> in Quick Switcher / Ctrl+Shift+P)
  // =========================================================================

  getCommandPaletteCommands() {
    return [
      {
        id: 'toggle-theme',
        label: 'Toggle Theme (Dark / Warm Parchment)',
        keywords: 'theme dark light parchment appearance',
        shortcut: '',
        action: () => this.toggleTheme()
      },
      {
        id: 'toggle-split',
        label: 'Toggle Split Pane',
        keywords: 'split pane view tab group',
        shortcut: 'Alt+Shift+\\',
        action: () => this.toggleSplitMode()
      },
      {
        id: 'toggle-mode',
        label: 'Toggle View / Edit Mode',
        keywords: 'view edit preview mode toggle',
        shortcut: 'Ctrl+E',
        action: () => this.toggleViewMode()
      },
      {
        id: 'open-graph',
        label: 'Open Graph View',
        keywords: 'graph knowledge network links',
        shortcut: '',
        action: () => this.openGraphView()
      },
      {
        id: 'git-snapshot',
        label: 'Create Git Snapshot',
        keywords: 'git snapshot commit backup version',
        shortcut: '',
        action: () => this.runGitSnapshot(this.getFocusedNoteKey())
      },
      {
        id: 'export-html',
        label: 'Export Note as Standalone HTML',
        keywords: 'export html save share webpage',
        shortcut: '',
        action: () => this.exportNoteAsHtml()
      },
      {
        id: 'print-pdf',
        label: 'Print / Export PDF',
        keywords: 'print pdf export',
        shortcut: 'Ctrl+P',
        action: () => {
          const key = this.getFocusedNoteKey();
          if (key && this.notes[key] && this.isEditMode && this.focusedPane === 'primary') {
            this.applyModeUI('view');
          }
          setTimeout(() => window.print(), 60);
        }
      },
      {
        id: 'toggle-left-sidebar',
        label: 'Toggle Left Sidebar',
        keywords: 'sidebar files calendar toggle',
        shortcut: 'Ctrl+\\',
        action: () => this.toggleLeftSidebar()
      },
      {
        id: 'toggle-right-sidebar',
        label: 'Toggle Right Sidebar (Inspector)',
        keywords: 'sidebar inspector outline backlinks history',
        shortcut: 'Ctrl+Shift+\\',
        action: () => this.toggleRightSidebar()
      },
      {
        id: 'find-in-note',
        label: 'Find in Note',
        keywords: 'find search note',
        shortcut: 'Ctrl+F',
        action: () => this.openFindBar(this.focusedPane, { replace: false })
      },
      {
        id: 'find-replace-note',
        label: 'Find & Replace in Note',
        keywords: 'find replace note',
        shortcut: 'Ctrl+H',
        action: () => this.openFindBar(this.focusedPane, { replace: true })
      },
      {
        id: 'new-note',
        label: 'New Quick Note (New Tab)',
        keywords: 'new create note tab',
        shortcut: 'Ctrl+N',
        action: () => this.createNewNote({ newTab: true })
      },
      {
        id: 'zen-mode',
        label: 'Toggle Zen / Focus Mode',
        keywords: 'zen focus distraction free hide sidebars',
        shortcut: 'Ctrl+Shift+Z',
        action: () => this.toggleZenMode()
      },
      {
        id: 'open-settings',
        label: 'Open Settings',
        keywords: 'settings preferences templates folders colors vaults',
        shortcut: 'Ctrl+,',
        action: () => this.openSettingsModal()
      },
      {
        id: 'keyboard-shortcuts',
        label: 'Keyboard Shortcuts Cheatsheet',
        keywords: 'shortcuts hotkeys keybindings help',
        shortcut: 'Ctrl+/',
        action: () => this.openShortcutsModal()
      },
      {
        id: 'daily-note',
        label: "Open Today's Daily Note",
        keywords: 'daily today journal',
        shortcut: '',
        action: () => this.openDailyNoteForDate(this.getTodayDateString())
      },
      {
        id: 'new-from-template',
        label: 'New Note from Template',
        keywords: 'template meeting study guide',
        shortcut: '',
        action: () => this.openTemplatePicker({ mode: 'new' })
      }
    ];
  }

  // =========================================================================
  // Step 5: Standalone HTML Export
  // =========================================================================

  async exportNoteAsHtml(noteKey = null) {
    const key = noteKey || this.getFocusedNoteKey();
    if (!key || !this.notes[key]) {
      if (this.statusTime) this.statusTime.textContent = 'Open a note to export';
      return;
    }
    const note = this.notes[key];

    // Pre-resolve any embedded assets/ images in markdown
    const imgRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
    let m;
    while ((m = imgRegex.exec(note.content)) !== null) {
      const src = m[1].trim();
      if (src && !src.startsWith('http') && !src.startsWith('data:')) {
        await this.resolveAssetSrcAsync(src);
      }
    }

    // Render note HTML using existing markdown renderer
    const savedHtml = this.markdownOutput.innerHTML;
    const savedVal = this.markdownInput.value;
    const prevActive = this.activeNote;
    this.activeNote = key;
    this.markdownInput.value = note.content;
    this.renderMarkdown();
    const renderedBodyHtml = this.markdownOutput.innerHTML;
    this.activeNote = prevActive;
    this.markdownInput.value = savedVal;
    this.markdownOutput.innerHTML = savedHtml;

    const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const isLight = theme === 'light';
    const bg = isLight ? '#f4efe6' : '#000000';
    const surface = isLight ? '#ece4d5' : '#0a0c10';
    const elevated = isLight ? '#e4dac7' : '#12151c';
    const text = isLight ? '#1c1917' : '#f1f5f9';
    const muted = isLight ? '#57534e' : '#94a3b8';
    const border = isLight ? '#d6cbb8' : '#262b36';
    const accent = isLight ? '#7c3aed' : '#c084fc';
    const green = isLight ? '#15803d' : '#34d399';

    const docHtml = `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${this.escapeHtml(note.title)} — Zen Notes</title>
  <style>
    :root {
      --bg: ${bg};
      --surface: ${surface};
      --elevated: ${elevated};
      --text: ${text};
      --muted: ${muted};
      --border: ${border};
      --accent: ${accent};
      --green: ${green};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 40px 20px 64px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      line-height: 1.7;
    }
    main {
      max-width: 780px;
      margin: 0 auto;
    }
    h1.export-title {
      font-size: 2.1em;
      margin: 0 0 20px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
    }
    h1, h2, h3, h4 { line-height: 1.3; margin-top: 1.4em; }
    a, .wikilink { color: var(--accent); text-decoration: none; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: var(--elevated);
      padding: 2px 5px;
      border-radius: 4px;
      font-size: 0.9em;
    }
    pre {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px;
      overflow-x: auto;
    }
    pre code { background: transparent; padding: 0; }
    blockquote, .md-blockquote {
      border-left: 3px solid var(--accent);
      margin: 1em 0;
      padding: 4px 14px;
      color: var(--muted);
    }
    table.md-table {
      width: 100%;
      border-collapse: collapse;
      margin: 1.2em 0;
      border: 1px solid var(--border);
    }
    table.md-table th, table.md-table td {
      padding: 8px 12px;
      border: 1px solid var(--border);
      text-align: left;
    }
    table.md-table th { background: var(--surface); }
    img { max-width: 100%; border-radius: 8px; }
    .callout-progress-card {
      background: var(--elevated);
      border: 1px solid var(--border);
      border-left: 4px solid var(--accent);
      border-radius: 8px;
      padding: 14px 16px;
      margin: 1.2em 0;
    }
    .callout-progress-card.is-complete { border-left-color: var(--green); }
    .callout-progress-header { display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 700; margin-bottom: 8px; }
    .callout-progress-track { width: 100%; height: 8px; background: var(--surface); border-radius: 999px; overflow: hidden; margin-bottom: 10px; }
    .callout-progress-fill { height: 100%; background: var(--accent); }
    .callout-progress-card.is-complete .callout-progress-fill { background: var(--green); }
    .md-tag { color: var(--accent); font-weight: 600; }
    @media print {
      body { background: #ffffff; color: #111111; padding: 0; }
    }
  </style>
</head>
<body>
  <main>
    <h1 class="export-title">${this.escapeHtml(note.title)}</h1>
    <article>${renderedBodyHtml}</article>
  </main>
</body>
</html>`;

    const safeFileName = `${this.sanitizeTitle(note.title)}.html`;
    if (this.isTauri && window.__TAURI__?.dialog?.save) {
      try {
        const dest = await window.__TAURI__.dialog.save({
          defaultPath: safeFileName,
          filters: [{ name: 'HTML File', extensions: ['html'] }]
        });
        if (!dest) return;
        await this.invoke('export_html_file', { filePath: dest, content: docHtml });
        if (this.statusTime) this.statusTime.textContent = `Exported ${safeFileName}`;
        return;
      } catch (err) {
        console.warn('Tauri HTML save dialog failed, falling back to download:', err);
      }
    }

    const blob = new Blob([docHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeFileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (this.statusTime) this.statusTime.textContent = `Exported ${safeFileName}`;
  }

  // =========================================================================
  // Step 6: Note Templates (templates/ folder + built-in fallbacks)
  // =========================================================================

  getAvailableTemplates() {
    const vaultTemplates = [];
    const seenTitles = new Set();
    const tplFolder = (this.settings?.templatesFolder || 'templates').trim().toLowerCase();

    for (const [key, note] of Object.entries(this.notes)) {
      const folderLower = (note.folder || '').toLowerCase();
      if (tplFolder && (folderLower === tplFolder || folderLower.startsWith(`${tplFolder}/`))) {
        vaultTemplates.push({
          title: note.title,
          source: note.folder,
          content: note.content
        });
        seenTitles.add(note.title.toLowerCase());
      }
    }

    const customList = Array.isArray(this.settings?.customTemplates) ? this.settings.customTemplates : [];
    for (const tpl of customList) {
      if (!tpl || !tpl.title) continue;
      if (!seenTitles.has(tpl.title.toLowerCase())) {
        vaultTemplates.push({
          title: tpl.title,
          source: 'Custom',
          content: tpl.content || ''
        });
        seenTitles.add(tpl.title.toLowerCase());
      }
    }

    const builtIn = [
      {
        title: 'Meeting Notes',
        source: 'Built-in',
        content:
          '# Meeting Notes — {{date}}\n\n**Attendees:** \n**Agenda:** \n\n## Discussion\n- \n\n## Action Items\n> [!progress]\n- [ ] Follow up on key decisions\n- [ ] Share summary notes\n> [!end]\n\n#meeting'
      },
      {
        title: 'Study Guide',
        source: 'Built-in',
        content:
          '# {{title}} — Study Guide\n\n## Core Concepts\n- \n\n## Key Questions\n- [ ] \n\n## Summary\n\n#study'
      },
      {
        title: 'Project Brief',
        source: 'Built-in',
        content:
          '# {{title}}\n\n**Date:** {{date}}\n**Status:** Planning\n\n## Objective\n\n## Milestones\n> [!progress]\n- [ ] Scope requirements\n- [ ] Build prototype\n- [ ] Review & ship\n> [!end]\n\n#project'
      }
    ];

    for (const tpl of builtIn) {
      if (!seenTitles.has(tpl.title.toLowerCase())) {
        vaultTemplates.push(tpl);
      }
    }
    return vaultTemplates;
  }

  applyTemplatePlaceholders(raw, title = 'Untitled') {
    const today = this.getTodayDateString();
    return (raw || '')
      .replace(/\{\{\s*date\s*\}\}/gi, today)
      .replace(/\{\{\s*title\s*\}\}/gi, title);
  }

  openTemplatePicker({ mode = 'new', editor = null } = {}) {
    if (!this.templateModal || !this.templateListEl) return;
    this._templatePickerContext = { mode, editor };
    const templates = this.getAvailableTemplates();
    this.templateListEl.innerHTML = '';

    for (const tpl of templates) {
      const item = document.createElement('div');
      item.className = 'search-item';
      const preview = tpl.content.replace(/[#>*`]/g, '').trim().slice(0, 72);
      item.innerHTML = `
        <span class="search-item-title">${this.escapeHtml(tpl.title)}</span>
        <span class="search-item-preview"><span class="search-item-line">${this.escapeHtml(tpl.source)}</span>${this.escapeHtml(preview)}</span>
      `;
      item.addEventListener('click', async () => {
        this.closeTemplatePicker();
        const { mode: ctxMode, editor: ctxEd } = this._templatePickerContext;
        if (ctxMode === 'insert' && ctxEd) {
          const activeKey = this.getFocusedNoteKey();
          const activeTitle = (activeKey && this.notes[activeKey]?.title) || 'Untitled';
          const text = this.applyTemplatePlaceholders(tpl.content, activeTitle);
          ctxEd.insertAtCursor(text);
          ctxEd.focus();
        } else {
          const newTitle = `${tpl.title} ${this.getTimestampName().replace(/^Note\s+/, '')}`;
          const content = this.applyTemplatePlaceholders(tpl.content, newTitle);
          await this.openNote(newTitle, { initialContent: content });
          this.getFocusedEditor()?.focus();
        }
      });
      this.templateListEl.appendChild(item);
    }

    this.templateModal.classList.remove('hidden');
  }

  closeTemplatePicker() {
    this.templateModal?.classList.add('hidden');
  }

  updateStats() {
    if (!this.activeNote) return;
    const text = this.markdownInput.value;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const chars = text.length;

    const note = this.notes[this.activeNote];
    this.statusFilename.textContent = note?.relPath || this.activeNote;
    this.statusWords.textContent = `${words} words`;
    this.statusChars.textContent = `${chars} chars`;
  }

  // =========================================================================
  // Centered Hover Search / Quick Switcher
  // =========================================================================

  openSearchModal(initialQuery = '') {
    this.searchModal.classList.remove('hidden');
    this.searchInput.value = initialQuery;
    this.searchInput.focus();
    this.runSearch(initialQuery);
  }

  closeSearchModal() {
    this.searchModal.classList.add('hidden');
    this.searchInput.value = '';
  }

  runSearch(query) {
    const rawTrimmed = query.trimStart();
    if (rawTrimmed.startsWith('>')) {
      const cmdQuery = rawTrimmed.slice(1).trim().toLowerCase();
      this.searchResultsEl.innerHTML = '';
      const commands = this.getCommandPaletteCommands().filter(cmd => {
        if (!cmdQuery) return true;
        return (
          cmd.label.toLowerCase().includes(cmdQuery) ||
          cmd.keywords.toLowerCase().includes(cmdQuery)
        );
      });
      if (commands.length === 0) {
        this.searchResultsEl.innerHTML = '<li class="empty-state">No matching commands found.</li>';
        return;
      }
      commands.forEach((cmd, i) => {
        const li = document.createElement('li');
        li.className = `search-item search-item-cmd ${i === 0 ? 'selected' : ''}`;
        li.dataset.cmdId = cmd.id;
        li.innerHTML = `
          <span class="search-item-title"><span class="cmd-badge">CMD</span> ${this.escapeHtml(cmd.label)}</span>
          ${cmd.shortcut ? `<span class="search-item-cmd-shortcut">${this.escapeHtml(cmd.shortcut)}</span>` : ''}
        `;
        li.addEventListener('click', () => {
          this.closeSearchModal();
          cmd.action();
        });
        this.searchResultsEl.appendChild(li);
      });
      return;
    }

    const raw = query.trim();
    this.searchResultsEl.innerHTML = '';

    const tokens = raw ? raw.split(/\s+/) : [];
    const tagTokens = [];
    const wordTokens = [];
    let activeTagPrefix = null;

    tokens.forEach((tok, idx) => {
      if (tok.startsWith('#')) {
        const isLast = idx === tokens.length - 1 && !query.endsWith(' ');
        if (isLast) {
          activeTagPrefix = tok.slice(1).toLowerCase();
        } else if (tok.length > 1) {
          tagTokens.push(tok.slice(1).toLowerCase());
        }
      } else {
        wordTokens.push(tok.toLowerCase());
      }
    });

    const keywordQuery = wordTokens.join(' ');
    const allTags = this.getAllTagsWithCounts();

    // Show #tag autocomplete suggestions when typing a #tag token
    if (activeTagPrefix !== null) {
      const matchingTags = allTags.filter(item =>
        !activeTagPrefix || item.tag.slice(1).toLowerCase().includes(activeTagPrefix)
      );
      if (matchingTags.length > 0) {
        const hdr = document.createElement('li');
        hdr.className = 'search-tag-header';
        hdr.textContent = 'Tags';
        this.searchResultsEl.appendChild(hdr);

        matchingTags.slice(0, 8).forEach((item, idx) => {
          const li = document.createElement('li');
          li.className = `search-item search-tag-item ${idx === 0 ? 'selected' : ''}`;
          li.dataset.tagInsert = item.tag;
          li.innerHTML = `
            <span class="search-tag-pill">${this.escapeHtml(item.tag)}</span>
            <span class="search-tag-count">${item.count} ${item.count === 1 ? 'note' : 'notes'}</span>
          `;
          li.addEventListener('click', () => {
            this.insertTagIntoSearch(item.tag);
          });
          this.searchResultsEl.appendChild(li);
        });
      }
    }

    const matches = [];
    const effectiveTags = [...tagTokens];
    if (activeTagPrefix && activeTagPrefix.length > 0) {
      effectiveTags.push(activeTagPrefix);
    }

    if (!raw) {
      const prioritized = [
        ...Array.from(this.pinnedNotes),
        ...this.recentNotes
      ].filter((k, i, arr) => arr.indexOf(k) === i && this.notes[k]);
      const rest = Object.keys(this.notes).filter(k => !prioritized.includes(k));
      for (const noteKey of [...prioritized, ...rest]) {
        matches.push({ noteKey, note: this.notes[noteKey], lineIndex: -1, lineSnippet: '' });
      }
    } else {
      for (const [noteKey, note] of Object.entries(this.notes)) {
        const noteTagsLower = (note.tags || []).map(t => t.slice(1).toLowerCase());
        const tagsOk = effectiveTags.every(req =>
          noteTagsLower.some(nt => nt === req || nt.includes(req))
        );
        if (!tagsOk) continue;

        let lineIndex = -1;
        let lineSnippet = '';
        if (keywordQuery) {
          const titleMatch = note.title.toLowerCase().includes(keywordQuery);
          const folderMatch = note.folder && note.folder.toLowerCase().includes(keywordQuery);
          const lines = (note.content || '').split('\n');
          for (let idx = 0; idx < lines.length; idx++) {
            if (lines[idx].toLowerCase().includes(keywordQuery)) {
              lineIndex = idx;
              lineSnippet = lines[idx].trim();
              break;
            }
          }
          if (!titleMatch && !folderMatch && lineIndex === -1) continue;
        }
        matches.push({ noteKey, note, lineIndex, lineSnippet });
      }
    }

    if (matches.length === 0 && this.searchResultsEl.children.length === 0) {
      this.searchResultsEl.innerHTML =
        '<li class="empty-state">No matching notes found. Press Enter to create.</li>';
      return;
    }

    matches.forEach(({ noteKey, note, lineIndex, lineSnippet }, i) => {
      const li = document.createElement('li');
      li.className = `search-item ${i === 0 && !this.searchResultsEl.querySelector('.search-item.selected') ? 'selected' : ''}`;
      li.dataset.key = noteKey;
      if (lineIndex >= 0) li.dataset.line = String(lineIndex);

      const folderPrefix = note.folder ? `[${note.folder}] ` : '';
      const previewText =
        lineIndex >= 0 && lineSnippet
          ? lineSnippet.slice(0, 72)
          : note.content.replace(/#|\*|`|\[\[|\]\]/g, '').slice(0, 64);
      const lineBadge =
        lineIndex >= 0 ? `<span class="search-item-line">L${lineIndex + 1}</span>` : '';

      li.innerHTML = `
        <span class="search-item-title">${this.escapeHtml(note.title)}</span>
        <span class="search-item-preview">${lineBadge}${this.escapeHtml(folderPrefix + previewText)}</span>
      `;
      li.addEventListener('click', e => {
        this.closeSearchModal();
        this.openNote(noteKey, {
          newTab: e.ctrlKey || e.metaKey,
          lineIndex: lineIndex >= 0 ? lineIndex : undefined
        });
      });
      li.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeSearchModal();
          this.openNote(noteKey, {
            newTab: true,
            lineIndex: lineIndex >= 0 ? lineIndex : undefined
          });
        }
      });
      this.searchResultsEl.appendChild(li);
    });
  }

  escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  escapeAttr(str) {
    return this.escapeHtml(str).replace(/"/g, '&quot;');
  }

  // =========================================================================
  // Event Wiring & Keyboard Shortcuts
  // =========================================================================

  initEvents() {
    if (this.chooseVaultBtn) {
      this.chooseVaultBtn.addEventListener('click', () => this.chooseVaultFolder());
    }

    // Theme Toggle
    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
      this.toggleTheme();
    });

    // History Back / Forward
    this.navBackBtn?.addEventListener('click', () => this.navigateBack());
    this.navForwardBtn?.addEventListener('click', () => this.navigateForward());

    // Daily Calendar Widget
    document.getElementById('calendar-collapse-toggle')?.addEventListener('click', () => {
      this.calendarCollapsed = !this.calendarCollapsed;
      this.calendarBodyEl?.classList.toggle('collapsed', this.calendarCollapsed);
      if (this.calendarChevronEl) {
        this.calendarChevronEl.textContent = this.calendarCollapsed ? '▸' : '▾';
      }
      localStorage.setItem('zen_notes_cal_collapsed', this.calendarCollapsed ? '1' : '0');
    });

    document.getElementById('cal-prev-btn')?.addEventListener('click', () => {
      this.calendarMonth--;
      if (this.calendarMonth < 0) {
        this.calendarMonth = 11;
        this.calendarYear--;
      }
      this.renderCalendar();
    });

    document.getElementById('cal-next-btn')?.addEventListener('click', () => {
      this.calendarMonth++;
      if (this.calendarMonth > 11) {
        this.calendarMonth = 0;
        this.calendarYear++;
      }
      this.renderCalendar();
    });

    // Right Sidebar Tabs & Snapshot Button
    this.rsTabInspector?.addEventListener('click', () => this.switchRightSidebarTab('inspector'));
    this.rsTabHistory?.addEventListener('click', () => this.switchRightSidebarTab('history'));
    document.getElementById('git-snapshot-now-btn')?.addEventListener('click', () => {
      this.runGitSnapshot(this.activeNote);
    });

    // Editor Right-Click Context Menu
    this.editorContainer?.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      this.showContextMenu(e.clientX, e.clientY, { type: 'editor' });
    });

    // File Tree Root Drop Zone
    if (this.fileListEl) {
      this.fileListEl.addEventListener('dragover', e => {
        if (e.target === this.fileListEl) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          this.fileListEl.classList.add('drop-target-root');
        }
      });
      this.fileListEl.addEventListener('dragleave', e => {
        if (e.target === this.fileListEl) {
          this.fileListEl.classList.remove('drop-target-root');
        }
      });
      this.fileListEl.addEventListener('drop', e => {
        if (e.target === this.fileListEl) {
          e.preventDefault();
          this.fileListEl.classList.remove('drop-target-root');
          try {
            const payload = JSON.parse(e.dataTransfer.getData('text/plain') || '{}');
            if (payload.relPath) {
              this.moveItem(payload.relPath, '');
            }
          } catch (err) {
            console.warn('Invalid root drop payload:', err);
          }
        }
      });
    }

    // Tree Toolbar
    document.getElementById('new-folder-btn')?.addEventListener('click', () => {
      this.createSubfolder('');
    });
    document.getElementById('expand-all-btn')?.addEventListener('click', () => {
      this.expandAllFolders();
    });
    document.getElementById('collapse-all-btn')?.addEventListener('click', () => {
      this.collapseAllFolders();
    });
    this.sortSelect?.addEventListener('change', e => {
      this.sortBy = e.target.value;
      localStorage.setItem('zen_notes_sort', this.sortBy);
      this.renderFileList();
    });

    // Dedicated Editable Note Title
    if (this.noteTitleInput) {
      this.noteTitleInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.noteTitleInput.blur();
          this.markdownInput.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.noteTitleInput.value = (this.activeNote && this.notes[this.activeNote]?.title) || '';
          this.noteTitleInput.blur();
        }
      });
      this.noteTitleInput.addEventListener('blur', () => {
        if (this.activeNote) {
          this.renameCurrentNote(this.noteTitleInput.value);
        }
      });
    }

    // Daily Note Button
    document.getElementById('daily-note-btn').addEventListener('click', async () => {
      const today = this.getTodayDateString();
      await this.openDailyNoteForDate(today);
    });

    // New Note (Configured folder & naming rule, opens in new tab)
    document.getElementById('new-note-btn').addEventListener('click', () => {
      this.createNewNote({ newTab: true });
    });

    // Graph Button & Search Filter
    document.getElementById('graph-view-btn').addEventListener('click', () => {
      this.openGraphView();
    });
    document.getElementById('close-graph-btn').addEventListener('click', () => {
      this.hideGraph('primary');
    });
    this.graphSearchInput?.addEventListener('input', e => {
      this.handleGraphSearchInput('primary', e.target.value);
    });

    // Mode Toggle
    this.modeToggleBtn.addEventListener('click', () => this.toggleViewMode());

    // Search Trigger
    document.getElementById('search-trigger').addEventListener('click', () => {
      this.openSearchModal();
    });

    // Modal Search Input
    this.searchInput.addEventListener('input', e => {
      this.runSearch(e.target.value);
    });

    this.searchInput.addEventListener('keydown', async e => {
      const items = this.searchResultsEl.querySelectorAll('.search-item');
      let currentIndex = -1;
      items.forEach((item, idx) => {
        if (item.classList.contains('selected')) currentIndex = idx;
      });

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (items.length > 0) {
          if (currentIndex >= 0) items[currentIndex].classList.remove('selected');
          const next = (currentIndex + 1) % items.length;
          items[next].classList.add('selected');
          items[next].scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (items.length > 0) {
          if (currentIndex >= 0) items[currentIndex].classList.remove('selected');
          const prev = (currentIndex - 1 + items.length) % items.length;
          items[prev].classList.add('selected');
          items[prev].scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const openInNewTab = e.ctrlKey || e.metaKey;
        const selected = this.searchResultsEl.querySelector('.search-item.selected');
        if (selected) {
          if (selected.dataset.tagInsert) {
            this.insertTagIntoSearch(selected.dataset.tagInsert);
            return;
          }
          if (selected.dataset.cmdId) {
            const cmd = this.getCommandPaletteCommands().find(c => c.id === selected.dataset.cmdId);
            this.closeSearchModal();
            if (cmd) cmd.action();
            return;
          }
          const noteKey = selected.dataset.key || selected.querySelector('.search-item-title').textContent;
          const lineAttr = selected.dataset.line;
          const lineIdx = lineAttr !== undefined ? parseInt(lineAttr, 10) : undefined;
          this.closeSearchModal();
          await this.openNote(noteKey, {
            newTab: openInNewTab,
            lineIndex: Number.isNaN(lineIdx) ? undefined : lineIdx
          });
        } else if (this.searchInput.value.trim()) {
          const newTitle = this.searchInput.value.trim();
          this.closeSearchModal();
          await this.openNote(newTitle, { newTab: openInNewTab });
        }
      } else if (e.key === 'Escape') {
        this.closeSearchModal();
      }
    });

    this.searchModal.addEventListener('click', e => {
      if (e.target === this.searchModal) this.closeSearchModal();
    });

    // Dismiss context menu on global click
    document.addEventListener('click', e => {
      if (this.contextMenuEl && !this.contextMenuEl.contains(e.target)) {
        this.hideContextMenu();
      }
    });

    // Sidebars toggles
    document.getElementById('toggle-left-sidebar-btn').addEventListener('click', () => {
      this.toggleLeftSidebar();
    });
    document.getElementById('toggle-right-sidebar-btn').addEventListener('click', () => {
      this.toggleRightSidebar();
    });

    window.addEventListener('beforeunload', () => {
      if (this.isTauri) {
        this.flushAllSaves();
      }
    });

    if (this.isTauri && window.__TAURI__?.window?.getCurrentWindow) {
      try {
        const win = window.__TAURI__.window.getCurrentWindow();
        win.onCloseRequested(async event => {
          if (this._isClosingWindow) return;
          if (this.pendingSaves.size > 0 || this.saveTimers.size > 0) {
            event.preventDefault();
            this._isClosingWindow = true;
            try {
              await this.flushAllSaves();
            } finally {
              win.close();
            }
          }
        });
      } catch (err) {
        console.warn('Could not attach Tauri onCloseRequested handler:', err);
      }
    }

    window.addEventListener('resize', () => this.handleResponsiveSidebars());

    // Pane Focus Tracking
    this.primaryPane?.addEventListener('mousedown', () => this.setFocusedPane('primary'));
    this.primaryPane?.addEventListener('focusin', () => this.setFocusedPane('primary'));
    this.secondaryPane?.addEventListener('mousedown', () => this.setFocusedPane('secondary'));
    this.secondaryPane?.addEventListener('focusin', () => this.setFocusedPane('secondary'));

    // Secondary Editor Context Menu & Title Rename
    this.splitEditorContainer?.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      this.setFocusedPane('secondary');
      this.showContextMenu(e.clientX, e.clientY, { type: 'editor', editor: this.splitEditor });
    });
    if (this.splitNoteTitleInput) {
      this.splitNoteTitleInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.splitNoteTitleInput.blur();
          this.splitEditor?.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.splitNoteTitleInput.value = (this.splitNote && this.notes[this.splitNote]?.title) || '';
          this.splitNoteTitleInput.blur();
        }
      });
      this.splitNoteTitleInput.addEventListener('blur', () => {
        if (this.splitNote && this.notes[this.splitNote]) {
          this.renameNoteByTitle(this.splitNote, this.splitNoteTitleInput.value);
        }
      });
    }

    // Blank Tab, Split Tab Groups & Graph Controls
    this.newTabBtn?.addEventListener('click', () => this.openBlankTab({ reuse: false, pane: 'primary' }));
    this.splitNewTabBtn?.addEventListener('click', () => this.openBlankTab({ reuse: false, pane: 'secondary' }));

    document.getElementById('blank-new-note-btn')?.addEventListener('click', () => {
      this.createNewNote({ newTab: true, pane: 'primary' });
    });
    document.getElementById('blank-daily-btn')?.addEventListener('click', () => {
      this.setFocusedPane('primary');
      this.openDailyNoteForDate(this.getTodayDateString());
    });
    document.getElementById('blank-template-btn')?.addEventListener('click', () => {
      this.setFocusedPane('primary');
      this.openTemplatePicker({ mode: 'new' });
    });
    document.getElementById('blank-graph-btn')?.addEventListener('click', () => {
      this.openGraphView('primary');
    });
    document.getElementById('blank-search-btn')?.addEventListener('click', () => {
      this.setFocusedPane('primary');
      this.openSearchModal();
    });

    document.getElementById('split-blank-new-note-btn')?.addEventListener('click', () => {
      this.createNewNote({ newTab: true, pane: 'secondary' });
    });
    document.getElementById('split-blank-daily-btn')?.addEventListener('click', () => {
      this.setFocusedPane('secondary');
      this.openDailyNoteForDate(this.getTodayDateString());
    });
    document.getElementById('split-blank-template-btn')?.addEventListener('click', () => {
      this.setFocusedPane('secondary');
      this.openTemplatePicker({ mode: 'new' });
    });
    document.getElementById('split-blank-graph-btn')?.addEventListener('click', () => {
      this.openGraphView('secondary');
    });
    document.getElementById('split-blank-search-btn')?.addEventListener('click', () => {
      this.setFocusedPane('secondary');
      this.openSearchModal();
    });

    this.splitToggleBtn?.addEventListener('click', () => this.toggleSplitMode());
    this.splitCloseBtn?.addEventListener('click', () => this.closeSplitMode());
    this.splitModeBtn?.addEventListener('click', () => this.toggleViewMode('secondary'));

    this.graphLocalToggle?.addEventListener('change', e => {
      const centerKey =
        (this.splitActive && this.splitNote && this.notes[this.splitNote] ? this.splitNote : null) ||
        Object.keys(this.notes)[0] ||
        null;
      this.graph?.setLocalMode(e.target.checked, this.graph.centerNodeId || centerKey);
    });
    this.graphOrphansToggle?.addEventListener('change', e => {
      this.graph?.setShowOrphans(e.target.checked);
    });
    this.graphRepelSlider?.addEventListener('input', e => {
      this.graph?.setPhysicsParams({ repelStrength: parseFloat(e.target.value) });
    });
    this.graphDistSlider?.addEventListener('input', e => {
      this.graph?.setPhysicsParams({ linkDistance: parseInt(e.target.value, 10) });
    });
    this.graphCenterSlider?.addEventListener('input', e => {
      this.graph?.setPhysicsParams({ centerForce: parseFloat(e.target.value) });
    });
    this.graphFadeSlider?.addEventListener('input', e => {
      this.graph?.setPhysicsParams({ textFadeThreshold: parseFloat(e.target.value) });
    });
    this.graphFitBtn?.addEventListener('click', () => {
      this.graph?.zoomToFit();
    });
    this.graphSettingsBtn?.addEventListener('click', e => {
      e.stopPropagation();
      const open = this.graphSettingsPopover?.classList.toggle('hidden') === false;
      this.graphSettingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    document.getElementById('split-close-graph-btn')?.addEventListener('click', () => {
      this.hideGraph('secondary');
    });
    this.splitGraphSearchInput?.addEventListener('input', e => {
      this.handleGraphSearchInput('secondary', e.target.value);
    });
    this.splitGraphLocalToggle?.addEventListener('change', e => {
      const centerKey =
        (this.activeNote && this.notes[this.activeNote] ? this.activeNote : null) ||
        Object.keys(this.notes)[0] ||
        null;
      this.splitGraph?.setLocalMode(e.target.checked, this.splitGraph.centerNodeId || centerKey);
    });
    this.splitGraphOrphansToggle?.addEventListener('change', e => {
      this.splitGraph?.setShowOrphans(e.target.checked);
    });
    this.splitGraphRepelSlider?.addEventListener('input', e => {
      this.splitGraph?.setPhysicsParams({ repelStrength: parseFloat(e.target.value) });
    });
    this.splitGraphDistSlider?.addEventListener('input', e => {
      this.splitGraph?.setPhysicsParams({ linkDistance: parseInt(e.target.value, 10) });
    });
    this.splitGraphCenterSlider?.addEventListener('input', e => {
      this.splitGraph?.setPhysicsParams({ centerForce: parseFloat(e.target.value) });
    });
    this.splitGraphFadeSlider?.addEventListener('input', e => {
      this.splitGraph?.setPhysicsParams({ textFadeThreshold: parseFloat(e.target.value) });
    });
    this.splitGraphFitBtn?.addEventListener('click', () => {
      this.splitGraph?.zoomToFit();
    });
    this.splitGraphSettingsBtn?.addEventListener('click', e => {
      e.stopPropagation();
      const open = this.splitGraphSettingsPopover?.classList.toggle('hidden') === false;
      this.splitGraphSettingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    document.addEventListener('click', e => {
      if (
        this.graphSettingsPopover &&
        !this.graphSettingsPopover.classList.contains('hidden') &&
        !this.graphSettingsPopover.contains(e.target) &&
        e.target !== this.graphSettingsBtn &&
        !this.graphSettingsBtn?.contains(e.target)
      ) {
        this.graphSettingsPopover.classList.add('hidden');
        this.graphSettingsBtn?.setAttribute('aria-expanded', 'false');
      }
      if (
        this.splitGraphSettingsPopover &&
        !this.splitGraphSettingsPopover.classList.contains('hidden') &&
        !this.splitGraphSettingsPopover.contains(e.target) &&
        e.target !== this.splitGraphSettingsBtn &&
        !this.splitGraphSettingsBtn?.contains(e.target)
      ) {
        this.splitGraphSettingsPopover.classList.add('hidden');
        this.splitGraphSettingsBtn?.setAttribute('aria-expanded', 'false');
      }
    });

    // Find & Replace Bar Wiring (Primary & Secondary)
    for (const p of ['primary', 'secondary']) {
      const els = this._getFindEls(p);
      els.input?.addEventListener('input', () => this.runFind(p));
      els.input?.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.jumpFindMatch(p, e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.closeFindBar(p);
        }
      });
      els.replaceInput?.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.replaceCurrentMatch(p);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.closeFindBar(p);
        }
      });
      els.caseBtn?.addEventListener('click', () => {
        this.findState[p].caseSensitive = !this.findState[p].caseSensitive;
        els.caseBtn.classList.toggle('active', this.findState[p].caseSensitive);
        this.runFind(p);
      });
      els.prevBtn?.addEventListener('click', () => this.jumpFindMatch(p, -1));
      els.nextBtn?.addEventListener('click', () => this.jumpFindMatch(p, 1));
      els.toggleReplaceBtn?.addEventListener('click', () => {
        this.findState[p].replaceOpen = !this.findState[p].replaceOpen;
        els.replaceRow?.classList.toggle('hidden', !this.findState[p].replaceOpen);
        els.toggleReplaceBtn.classList.toggle('active', this.findState[p].replaceOpen);
      });
      els.closeBtn?.addEventListener('click', () => this.closeFindBar(p));
      els.replaceBtn?.addEventListener('click', () => this.replaceCurrentMatch(p));
      els.replaceAllBtn?.addEventListener('click', () => this.replaceAllMatches(p));
    }

    this.templateModal?.addEventListener('click', e => {
      if (e.target === this.templateModal) this.closeTemplatePicker();
    });

    // Global Keyboard Shortcuts
    window.addEventListener('keydown', async e => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        await this.createNewNote({ newTab: true });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this.toggleZenMode();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        this.toggleShortcutsModal();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        this.openSettingsModal();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        this.openBlankTab({ reuse: false });
        return;
      }

      if (e.altKey && e.shiftKey && e.key === '\\') {
        e.preventDefault();
        this.toggleSplitMode();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        this.openSearchModal('>');
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        this.openFindBar(this.focusedPane, { replace: false });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        this.openFindBar(this.focusedPane, { replace: true });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        this.openSearchModal();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'o' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        if (this.searchModal.classList.contains('hidden')) {
          this.openSearchModal();
        } else {
          this.closeSearchModal();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        this.toggleViewMode();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        if (e.shiftKey) {
          this.toggleRightSidebar();
        } else {
          this.toggleLeftSidebar();
        }
        return;
      }

      if ((e.altKey && e.key === 'ArrowLeft') || ((e.ctrlKey || e.metaKey) && e.key === '[')) {
        e.preventDefault();
        this.navigateBack();
        return;
      }

      if ((e.altKey && e.key === 'ArrowRight') || ((e.ctrlKey || e.metaKey) && e.key === ']')) {
        e.preventDefault();
        this.navigateForward();
        return;
      }

      if (e.key === 'Escape') {
        if (!this.searchModal.classList.contains('hidden')) {
          this.closeSearchModal();
        }
        if (this.templateModal && !this.templateModal.classList.contains('hidden')) {
          this.closeTemplatePicker();
        }
        this.closeSettingsModal();
        this.closeShortcutsModal();
        this.closeVaultSwitcherMenu();
        if (this.findState.primary.open) this.closeFindBar('primary');
        if (this.findState.secondary.open) this.closeFindBar('secondary');
        this.hideContextMenu();
      }
    });

    this.initV11Events();
  }

  // =========================================================================
  // Zen Notes v1.1.0: Settings, Custom Templates, Multi-Vault, Graph & QoL
  // =========================================================================

  getDefaultSettings() {
    return {
      defaultFolder: '',
      dailyFolder: 'Daily',
      templatesFolder: 'templates',
      namingRule: 'timestamp',
      customNamingPattern: '{{xx}} - {{title}}',
      dailyNamingPattern: 'Daily {{date}}',
      graphTagColors: {},
      editorFontSize: 15,
      editorLineHeight: 1.65,
      editorMaxWidth: 780,
      editorTabSize: 2,
      defaultNoteMode: 'edit',
      spellcheck: false,
      showAssetsFolder: false,
      customTemplates: [],
      vaults: [],
      activeBrowserVaultId: 'default'
    };
  }

  loadSettings() {
    const defaults = this.getDefaultSettings();
    try {
      const raw = localStorage.getItem('zen_notes_settings');
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      return defaults;
    }
  }

  saveSettings() {
    try {
      localStorage.setItem('zen_notes_settings', JSON.stringify(this.settings));
    } catch (err) {
      console.warn('Could not persist settings:', err);
    }
  }

  applyEditorPreferences() {
    const root = document.documentElement;
    const fs = Math.min(24, Math.max(12, Number(this.settings.editorFontSize) || 15));
    const lh = Math.min(2.2, Math.max(1.2, Number(this.settings.editorLineHeight) || 1.65));
    const mw = Math.min(1400, Math.max(520, Number(this.settings.editorMaxWidth) || 780));
    const ts = Number(this.settings.editorTabSize) === 4 ? 4 : 2;
    root.style.setProperty('--editor-font-size', `${fs}px`);
    root.style.setProperty('--editor-line-height', String(lh));
    root.style.setProperty('--editor-max-width', `${mw}px`);
    root.style.setProperty('--editor-tab-size', String(ts));

    const spell = Boolean(this.settings.spellcheck);
    if (this.editorContainer) this.editorContainer.setAttribute('spellcheck', spell ? 'true' : 'false');
    const splitEdEl = document.getElementById('split-markdown-editor');
    if (splitEdEl) splitEdEl.setAttribute('spellcheck', spell ? 'true' : 'false');

    const nextShowAssets = Boolean(this.settings.showAssetsFolder);
    if (this.showAssetsFolder !== nextShowAssets) {
      this.showAssetsFolder = nextShowAssets;
      this.renderFileList?.();
    }
  }

  getNextTwoDigitPrefix(folderPath = '') {
    const normFolder = (folderPath || '').trim();
    let maxNum = 0;
    for (const note of Object.values(this.notes)) {
      if ((note.folder || '') !== normFolder) continue;
      const m = (note.title || '').match(/^(\d{2})\s*-\s*/);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
    return String(maxNum + 1).padStart(2, '0');
  }

  generateNewNoteSpec({ folderOverride = null, titleOverride = null } = {}) {
    const folder = folderOverride !== null
      ? folderOverride
      : (this.settings?.defaultFolder || '').trim();
    if (titleOverride) {
      return { title: this.sanitizeTitle(titleOverride), folder };
    }

    const d = new Date();
    const dateStr = this.getTodayDateString();
    const timeStr = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const rule = this.settings?.namingRule || 'timestamp';

    let title = '';
    if (rule === 'xx-prefix') {
      const xx = this.getNextTwoDigitPrefix(folder);
      title = `${xx} - Note`;
    } else if (rule === 'date-title') {
      title = `${dateStr} - Note`;
    } else if (rule === 'untitled') {
      let idx = 1;
      let candidate = 'Untitled';
      while (this.notes[this.makeRelPath(candidate, folder)]) {
        idx++;
        candidate = `Untitled ${idx}`;
      }
      title = candidate;
    } else if (rule === 'custom') {
      const xx = this.getNextTwoDigitPrefix(folder);
      const pattern = (this.settings?.customNamingPattern || '{{xx}} - {{title}}').trim();
      title = pattern
        .replace(/\{\{\s*xx\s*\}\}/gi, xx)
        .replace(/\{\{\s*date\s*\}\}/gi, dateStr)
        .replace(/\{\{\s*time\s*\}\}/gi, timeStr)
        .replace(/\{\{\s*title\s*\}\}/gi, 'Note');
    } else {
      title = `Note ${dateStr} ${timeStr}`;
    }

    title = this.sanitizeTitle(title) || `Note ${dateStr} ${timeStr}`;
    if (this.notes[this.makeRelPath(title, folder)]) {
      let suffix = 2;
      while (this.notes[this.makeRelPath(`${title} (${suffix})`, folder)]) {
        suffix++;
      }
      title = `${title} (${suffix})`;
    }
    return { title, folder };
  }

  async createNewNote({ newTab = true, folderOverride = null, pane = null } = {}) {
    const { title, folder } = this.generateNewNoteSpec({ folderOverride });
    const targetPane = pane || this.focusedPane || 'primary';
    await this.openNote(title, { newTab, folder, pane: targetPane });
    if (targetPane === 'secondary' && this.splitEditor) {
      this.splitEditor.focus();
    } else {
      this.markdownInput?.focus();
    }
  }

  getAllTagsWithCounts() {
    const counts = new Map();
    for (const note of Object.values(this.notes)) {
      const seenInNote = new Set();
      for (const raw of note.tags || []) {
        const tag = raw.startsWith('#') ? raw : `#${raw}`;
        const lower = tag.toLowerCase();
        if (seenInNote.has(lower)) continue;
        seenInNote.add(lower);
        if (!counts.has(lower)) {
          counts.set(lower, { tag, count: 0 });
        }
        counts.get(lower).count++;
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  insertTagIntoSearch(tag) {
    if (!this.searchInput) return;
    const val = this.searchInput.value;
    const tokens = val.trimStart().split(/\s+/);
    if (tokens.length > 0 && tokens[tokens.length - 1].startsWith('#') && !val.endsWith(' ')) {
      tokens[tokens.length - 1] = tag;
    } else {
      tokens.push(tag);
    }
    const nextVal = tokens.filter(Boolean).join(' ') + ' ';
    this.searchInput.value = nextVal;
    this.searchInput.focus();
    this.runSearch(nextVal);
  }

  handleGraphSearchInput(pane, value) {
    const graphObj = pane === 'secondary' ? this.splitGraph : this.graph;
    const dropdown = document.getElementById(
      pane === 'secondary' ? 'split-graph-tag-dropdown' : 'graph-tag-dropdown'
    );
    const inputEl = pane === 'secondary' ? this.splitGraphSearchInput : this.graphSearchInput;

    graphObj?.setSearchQuery(value);

    if (!dropdown) return;
    const trimmed = (value || '').trim();
    if (!trimmed.startsWith('#')) {
      dropdown.classList.add('hidden');
      dropdown.innerHTML = '';
      return;
    }

    const needle = trimmed.slice(1).toLowerCase();
    const tags = this.getAllTagsWithCounts().filter(item =>
      !needle || item.tag.slice(1).toLowerCase().includes(needle)
    );

    if (tags.length === 0) {
      dropdown.classList.add('hidden');
      dropdown.innerHTML = '';
      return;
    }

    dropdown.innerHTML = '';
    for (const item of tags.slice(0, 12)) {
      const row = document.createElement('div');
      row.className = 'graph-tag-option';
      row.innerHTML = `<span>${this.escapeHtml(item.tag)}</span><span class="search-tag-count">${item.count}</span>`;
      row.addEventListener('mousedown', e => {
        e.preventDefault();
        if (inputEl) {
          inputEl.value = item.tag;
          inputEl.focus();
        }
        graphObj?.setSearchQuery(item.tag);
        dropdown.classList.add('hidden');
      });
      dropdown.appendChild(row);
    }
    dropdown.classList.remove('hidden');
  }

  renderGraphLegend(pane = 'primary') {
    const graphObj = pane === 'secondary' ? this.splitGraph : this.graph;
    const bodyEl = document.getElementById(
      pane === 'secondary' ? 'split-graph-legend-body' : 'graph-legend-body'
    );
    if (!graphObj || !bodyEl) return;
    const entries = graphObj.getLegendEntries();
    bodyEl.innerHTML = '';
    for (const item of entries) {
      const row = document.createElement('div');
      row.className = 'graph-legend-item';
      row.innerHTML = `<span class="graph-legend-dot" style="background:${this.escapeAttr(item.color)}"></span><span>${this.escapeHtml(item.label)}</span>`;
      bodyEl.appendChild(row);
    }
  }

  toggleGraphAnimation(pane = 'primary') {
    const graphObj = pane === 'secondary' ? this.splitGraph : this.graph;
    const btn = document.getElementById(
      pane === 'secondary' ? 'split-graph-animate-btn' : 'graph-animate-btn'
    );
    const statusEl = document.getElementById(
      pane === 'secondary' ? 'split-graph-animate-status' : 'graph-animate-status'
    );
    if (!graphObj || !btn) return;

    if (graphObj._timelineTimer) {
      graphObj.stopTimelineAnimation(true);
      btn.textContent = '▶ Animate';
      btn.classList.remove('playing');
      statusEl?.classList.add('hidden');
      return;
    }

    btn.textContent = '⏹ Stop';
    btn.classList.add('playing');
    statusEl?.classList.remove('hidden');

    graphObj.startTimelineAnimation({
      onProgress: (idx, total, dateLabel) => {
        if (statusEl) {
          statusEl.textContent = dateLabel ? `${idx}/${total} • ${dateLabel}` : `${idx}/${total}`;
        }
      },
      onComplete: () => {
        btn.textContent = '▶ Animate';
        btn.classList.remove('playing');
        setTimeout(() => {
          statusEl?.classList.add('hidden');
        }, 1200);
      }
    });
  }

  toggleZenMode(force = null) {
    this.zenMode = force !== null ? Boolean(force) : !this.zenMode;
    document.body.classList.toggle('zen-mode', this.zenMode);
    const exitBtn = document.getElementById('exit-zen-btn');
    exitBtn?.classList.toggle('hidden', !this.zenMode);
    if (this.graph && !this.graphViewPanel?.classList.contains('hidden')) {
      setTimeout(() => this.graph.resize(), 40);
    }
    if (this.splitGraph && !this.splitGraphViewPanel?.classList.contains('hidden')) {
      setTimeout(() => this.splitGraph.resize(), 40);
    }
  }

  openShortcutsModal() {
    document.getElementById('shortcuts-modal-backdrop')?.classList.remove('hidden');
  }

  closeShortcutsModal() {
    document.getElementById('shortcuts-modal-backdrop')?.classList.add('hidden');
  }

  toggleShortcutsModal() {
    const el = document.getElementById('shortcuts-modal-backdrop');
    if (el?.classList.contains('hidden')) this.openShortcutsModal();
    else this.closeShortcutsModal();
  }

  getActiveBrowserVault() {
    const id = this.settings?.activeBrowserVaultId || 'default';
    const found = (this.settings?.vaults || []).find(v => v.type === 'browser' && v.id === id);
    return found || { name: 'Zen Vault (Browser)', id, type: 'browser', path: id };
  }

  getBrowserVaultStorageKey() {
    const id = this.settings?.activeBrowserVaultId || 'default';
    return id === 'default' ? 'zen_notes_browser_vault' : `zen_notes_browser_vault_${id}`;
  }

  registerVault(vaultObj) {
    if (!vaultObj || !vaultObj.id) return;
    if (!Array.isArray(this.settings.vaults)) this.settings.vaults = [];
    const existing = this.settings.vaults.find(v => v.id === vaultObj.id && v.type === vaultObj.type);
    if (existing) {
      existing.name = vaultObj.name;
      existing.path = vaultObj.path;
    } else {
      this.settings.vaults.push(vaultObj);
    }
    this.saveSettings();
  }

  async switchToVault(vaultObj) {
    if (!vaultObj) return;
    this.closeVaultSwitcherMenu();
    if (vaultObj.type === 'tauri' && this.isTauri) {
      await this.flushAllSaves();
      await this.loadVaultFromDisk(vaultObj.path);
    } else if (vaultObj.type === 'browser') {
      this.settings.activeBrowserVaultId = vaultObj.id;
      this.saveSettings();
      this.initBrowserFallback();
    }
    this.renderSettingsVaultsList();
  }

  async addOrCreateVault() {
    if (this.isTauri) {
      await this.chooseVaultFolder();
      this.renderSettingsVaultsList();
      return;
    }
    const name = await this.promptInputModal('New Browser Vault', 'Vault name...', 'Work Vault');
    if (!name || !name.trim()) return;
    const id = `vault_${Date.now()}`;
    const v = { name: name.trim(), path: id, type: 'browser', id };
    this.registerVault(v);
    await this.switchToVault(v);
  }

  renderVaultSwitcherMenu() {
    const menu = document.getElementById('vault-switcher-menu');
    if (!menu) return;
    menu.innerHTML = '';
    const vaults = Array.isArray(this.settings?.vaults) ? this.settings.vaults : [];
    const activeId = this.isTauri ? this.vaultDir : (this.settings?.activeBrowserVaultId || 'default');

    for (const v of vaults) {
      const btn = document.createElement('button');
      btn.className = `vault-switcher-item ${v.id === activeId ? 'active' : ''}`;
      btn.innerHTML = `
        <div>
          <div>${this.escapeHtml(v.name)}</div>
          <span class="vault-switcher-sub">${this.escapeHtml(v.type === 'tauri' ? v.path : 'Browser Vault')}</span>
        </div>
        ${v.id === activeId ? '<span>✓</span>' : ''}
      `;
      btn.addEventListener('click', () => this.switchToVault(v));
      menu.appendChild(btn);
    }

    const div = document.createElement('div');
    div.className = 'vault-switcher-divider';
    menu.appendChild(div);

    const addBtn = document.createElement('button');
    addBtn.className = 'vault-switcher-item';
    addBtn.textContent = this.isTauri ? '+ Open Vault Folder...' : '+ New Browser Vault...';
    addBtn.addEventListener('click', () => {
      this.closeVaultSwitcherMenu();
      this.addOrCreateVault();
    });
    menu.appendChild(addBtn);
  }

  closeVaultSwitcherMenu() {
    document.getElementById('vault-switcher-menu')?.classList.add('hidden');
  }

  openSettingsModal(section = 'folders') {
    const backdrop = document.getElementById('settings-modal-backdrop');
    if (!backdrop) return;
    this.populateSettingsUI();
    this.switchSettingsSection(section);
    backdrop.classList.remove('hidden');
  }

  closeSettingsModal() {
    document.getElementById('settings-modal-backdrop')?.classList.add('hidden');
  }

  switchSettingsSection(section) {
    document.querySelectorAll('#settings-nav .settings-nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.section === section);
    });
    document.querySelectorAll('#settings-content .settings-section').forEach(sec => {
      sec.classList.toggle('hidden', sec.dataset.section !== section);
    });
    if (section === 'templates') this.renderSettingsTemplatesList();
    if (section === 'graph') this.renderSettingsTagColorsList();
    if (section === 'vaults') this.renderSettingsVaultsList();
  }

  populateSettingsUI() {
    const s = this.settings;
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val;
    };
    const setCheck = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(val);
    };

    setVal('setting-default-folder', s.defaultFolder || '');
    setVal('setting-daily-folder', s.dailyFolder || 'Daily');
    setVal('setting-templates-folder', s.templatesFolder || 'templates');
    setVal('setting-naming-rule', s.namingRule || 'timestamp');
    setVal('setting-custom-pattern', s.customNamingPattern || '{{xx}} - {{title}}');
    setVal('setting-daily-pattern', s.dailyNamingPattern || 'Daily {{date}}');
    setVal('setting-font-size', s.editorFontSize || 15);
    setVal('setting-line-height', s.editorLineHeight || 1.65);
    setVal('setting-max-width', s.editorMaxWidth || 780);
    setVal('setting-tab-size', String(s.editorTabSize || 2));
    setVal('setting-default-mode', s.defaultNoteMode || 'edit');
    setCheck('setting-spellcheck', s.spellcheck);
    setCheck('setting-show-assets', s.showAssetsFolder);

    const customWrap = document.getElementById('setting-custom-pattern-wrap');
    if (customWrap) {
      customWrap.classList.toggle('hidden', (s.namingRule || 'timestamp') !== 'custom');
    }
  }

  renderSettingsTemplatesList() {
    const listEl = document.getElementById('settings-templates-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    const custom = Array.isArray(this.settings.customTemplates) ? this.settings.customTemplates : [];
    for (const tpl of custom) {
      const row = document.createElement('div');
      row.className = 'settings-list-item';
      row.innerHTML = `
        <div class="settings-list-meta">
          <span class="settings-list-title">${this.escapeHtml(tpl.title)}</span>
          <span class="settings-list-sub">Custom Template • ${this.escapeHtml((tpl.content || '').slice(0, 60))}</span>
        </div>
        <div class="settings-list-actions">
          <button class="pill-btn small" data-edit="${this.escapeAttr(tpl.id)}">Edit</button>
          <button class="pill-btn small" data-del="${this.escapeAttr(tpl.id)}">Delete</button>
        </div>
      `;
      row.querySelector('[data-edit]')?.addEventListener('click', () => {
        this.openSettingsTemplateEditor(tpl);
      });
      row.querySelector('[data-del]')?.addEventListener('click', () => {
        this.settings.customTemplates = this.settings.customTemplates.filter(t => t.id !== tpl.id);
        this.saveSettings();
        this.renderSettingsTemplatesList();
      });
      listEl.appendChild(row);
    }

    const tplFolder = (this.settings.templatesFolder || 'templates').trim().toLowerCase();
    for (const note of Object.values(this.notes)) {
      const f = (note.folder || '').toLowerCase();
      if (tplFolder && (f === tplFolder || f.startsWith(`${tplFolder}/`))) {
        const row = document.createElement('div');
        row.className = 'settings-list-item';
        row.innerHTML = `
          <div class="settings-list-meta">
            <span class="settings-list-title">${this.escapeHtml(note.title)}</span>
            <span class="settings-list-sub">Vault Folder (${this.escapeHtml(note.folder)})</span>
          </div>
          <div class="settings-list-actions">
            <button class="pill-btn small">Open Note</button>
          </div>
        `;
        row.querySelector('button')?.addEventListener('click', () => {
          this.closeSettingsModal();
          this.openNote(note.relPath, { newTab: true });
        });
        listEl.appendChild(row);
      }
    }

    if (listEl.children.length === 0) {
      listEl.innerHTML = '<div class="settings-hint">No custom templates yet. Click "+ New Template" to create one.</div>';
    }
  }

  openSettingsTemplateEditor(tpl = null) {
    const box = document.getElementById('settings-template-editor');
    const nameEl = document.getElementById('settings-tpl-name');
    const contentEl = document.getElementById('settings-tpl-content');
    if (!box || !nameEl || !contentEl) return;
    this._editingTemplateId = tpl ? tpl.id : null;
    nameEl.value = tpl ? tpl.title : '';
    contentEl.value = tpl ? tpl.content : '# {{title}}\nDate: {{date}}\n\n';
    box.classList.remove('hidden');
    nameEl.focus();
  }

  saveSettingsTemplate() {
    const box = document.getElementById('settings-template-editor');
    const nameEl = document.getElementById('settings-tpl-name');
    const contentEl = document.getElementById('settings-tpl-content');
    const title = (nameEl?.value || '').trim();
    if (!title) return;
    const content = contentEl?.value || '';

    if (!Array.isArray(this.settings.customTemplates)) this.settings.customTemplates = [];
    if (this._editingTemplateId) {
      const existing = this.settings.customTemplates.find(t => t.id === this._editingTemplateId);
      if (existing) {
        existing.title = title;
        existing.content = content;
      }
    } else {
      this.settings.customTemplates.push({
        id: `tpl_${Date.now()}`,
        title,
        content
      });
    }
    this._editingTemplateId = null;
    this.saveSettings();
    box?.classList.add('hidden');
    this.renderSettingsTemplatesList();
  }

  renderSettingsTagColorsList() {
    const listEl = document.getElementById('settings-tag-colors-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    const customColors = this.settings.graphTagColors || {};
    const tagNames = new Set(Object.keys(customColors));
    for (const item of this.getAllTagsWithCounts()) {
      tagNames.add(item.tag.slice(1).toLowerCase());
    }

    if (tagNames.size === 0) {
      listEl.innerHTML = '<div class="settings-hint">No tags found in vault yet. Add a custom tag color above.</div>';
      return;
    }

    for (const tagName of Array.from(tagNames).sort()) {
      const currentColor = customColors[tagName] || (this.graph ? this.graph.getNodeColor('', { tags: [tagName] }) : '#c084fc');
      const isCustom = Boolean(customColors[tagName]);
      const row = document.createElement('div');
      row.className = 'settings-list-item';
      row.innerHTML = `
        <div class="settings-list-meta">
          <span class="settings-list-title">#${this.escapeHtml(tagName)}</span>
          <span class="settings-list-sub">${isCustom ? 'Custom color' : 'Default color'}</span>
        </div>
        <div class="settings-list-actions">
          <input type="color" class="settings-color-input" value="${this.escapeAttr(currentColor)}">
          ${isCustom ? '<button class="pill-btn small">Reset</button>' : ''}
        </div>
      `;
      const colorInput = row.querySelector('input[type="color"]');
      colorInput?.addEventListener('input', e => {
        if (!this.settings.graphTagColors) this.settings.graphTagColors = {};
        this.settings.graphTagColors[tagName] = e.target.value;
        this.saveSettings();
        this.syncGraphTagColors();
      });
      colorInput?.addEventListener('change', () => this.renderSettingsTagColorsList());
      row.querySelector('button')?.addEventListener('click', () => {
        delete this.settings.graphTagColors[tagName];
        this.saveSettings();
        this.syncGraphTagColors();
        this.renderSettingsTagColorsList();
      });
      listEl.appendChild(row);
    }
  }

  syncGraphTagColors() {
    const colors = this.settings?.graphTagColors || {};
    this.graph?.setCustomTagColors(colors);
    this.splitGraph?.setCustomTagColors(colors);
    this.renderGraphLegend('primary');
    this.renderGraphLegend('secondary');
  }

  renderSettingsVaultsList() {
    const listEl = document.getElementById('settings-vaults-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    const vaults = Array.isArray(this.settings.vaults) ? this.settings.vaults : [];
    const activeId = this.isTauri ? this.vaultDir : (this.settings.activeBrowserVaultId || 'default');

    for (const v of vaults) {
      const isActive = v.id === activeId;
      const row = document.createElement('div');
      row.className = 'settings-list-item';
      row.innerHTML = `
        <div class="settings-list-meta">
          <span class="settings-list-title">${this.escapeHtml(v.name)} ${isActive ? '(Active)' : ''}</span>
          <span class="settings-list-sub">${this.escapeHtml(v.type === 'tauri' ? v.path : 'Browser Vault')}</span>
        </div>
        <div class="settings-list-actions">
          ${isActive ? '' : '<button class="pill-btn small primary" data-switch>Switch</button>'}
          ${vaults.length > 1 && !isActive ? '<button class="pill-btn small" data-remove>Remove</button>' : ''}
        </div>
      `;
      row.querySelector('[data-switch]')?.addEventListener('click', () => this.switchToVault(v));
      row.querySelector('[data-remove]')?.addEventListener('click', () => {
        this.settings.vaults = this.settings.vaults.filter(item => !(item.id === v.id && item.type === v.type));
        this.saveSettings();
        this.renderSettingsVaultsList();
      });
      listEl.appendChild(row);
    }
  }

  initV11Events() {
    document.getElementById('zen-mode-btn')?.addEventListener('click', () => this.toggleZenMode());
    document.getElementById('exit-zen-btn')?.addEventListener('click', () => this.toggleZenMode(false));
    document.getElementById('shortcuts-btn')?.addEventListener('click', () => this.openShortcutsModal());
    document.getElementById('shortcuts-close-btn')?.addEventListener('click', () => this.closeShortcutsModal());
    document.getElementById('shortcuts-modal-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'shortcuts-modal-backdrop') this.closeShortcutsModal();
    });

    document.getElementById('settings-btn')?.addEventListener('click', () => this.openSettingsModal());
    document.getElementById('settings-close-btn')?.addEventListener('click', () => this.closeSettingsModal());
    document.getElementById('settings-modal-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'settings-modal-backdrop') this.closeSettingsModal();
    });

    document.querySelectorAll('#settings-nav .settings-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => this.switchSettingsSection(btn.dataset.section));
    });

    const vaultBtn = document.getElementById('vault-switcher-btn');
    const vaultMenu = document.getElementById('vault-switcher-menu');
    vaultBtn?.addEventListener('click', e => {
      e.stopPropagation();
      if (vaultMenu?.classList.contains('hidden')) {
        this.renderVaultSwitcherMenu();
        vaultMenu.classList.remove('hidden');
      } else {
        this.closeVaultSwitcherMenu();
      }
    });
    document.addEventListener('click', e => {
      if (vaultMenu && !vaultMenu.classList.contains('hidden') && !vaultMenu.contains(e.target) && !vaultBtn?.contains(e.target)) {
        this.closeVaultSwitcherMenu();
      }
      const gDrop = document.getElementById('graph-tag-dropdown');
      if (gDrop && !gDrop.classList.contains('hidden') && e.target !== this.graphSearchInput && !gDrop.contains(e.target)) {
        gDrop.classList.add('hidden');
      }
      const sgDrop = document.getElementById('split-graph-tag-dropdown');
      if (sgDrop && !sgDrop.classList.contains('hidden') && e.target !== this.splitGraphSearchInput && !sgDrop.contains(e.target)) {
        sgDrop.classList.add('hidden');
      }
    });

    const bindInput = (id, key, transform = v => v) => {
      document.getElementById(id)?.addEventListener('change', e => {
        this.settings[key] = transform(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
        this.saveSettings();
        this.applyEditorPreferences();
        if (id === 'setting-naming-rule') {
          document.getElementById('setting-custom-pattern-wrap')?.classList.toggle('hidden', e.target.value !== 'custom');
        }
      });
    };
    bindInput('setting-default-folder', 'defaultFolder', v => v.trim());
    bindInput('setting-daily-folder', 'dailyFolder', v => v.trim() || 'Daily');
    bindInput('setting-templates-folder', 'templatesFolder', v => v.trim() || 'templates');
    bindInput('setting-naming-rule', 'namingRule');
    bindInput('setting-custom-pattern', 'customNamingPattern', v => v.trim() || '{{xx}} - {{title}}');
    bindInput('setting-daily-pattern', 'dailyNamingPattern', v => v.trim() || 'Daily {{date}}');
    bindInput('setting-font-size', 'editorFontSize', v => Number(v) || 15);
    bindInput('setting-line-height', 'editorLineHeight', v => Number(v) || 1.65);
    bindInput('setting-max-width', 'editorMaxWidth', v => Number(v) || 780);
    bindInput('setting-tab-size', 'editorTabSize', v => Number(v) || 2);
    bindInput('setting-default-mode', 'defaultNoteMode');
    bindInput('setting-spellcheck', 'spellcheck');
    bindInput('setting-show-assets', 'showAssetsFolder');

    document.getElementById('settings-new-template-btn')?.addEventListener('click', () => {
      this.openSettingsTemplateEditor(null);
    });
    document.getElementById('settings-tpl-cancel-btn')?.addEventListener('click', () => {
      document.getElementById('settings-template-editor')?.classList.add('hidden');
      this._editingTemplateId = null;
    });
    document.getElementById('settings-tpl-save-btn')?.addEventListener('click', () => {
      this.saveSettingsTemplate();
    });

    document.getElementById('settings-add-tag-color-btn')?.addEventListener('click', () => {
      const nameEl = document.getElementById('settings-new-tag-name');
      const colorEl = document.getElementById('settings-new-tag-color');
      const raw = (nameEl?.value || '').trim().replace(/^#/, '').toLowerCase();
      if (!raw) return;
      if (!this.settings.graphTagColors) this.settings.graphTagColors = {};
      this.settings.graphTagColors[raw] = colorEl?.value || '#38bdf8';
      this.saveSettings();
      this.syncGraphTagColors();
      if (nameEl) nameEl.value = '';
      this.renderSettingsTagColorsList();
    });
    document.getElementById('settings-reset-tag-colors-btn')?.addEventListener('click', () => {
      this.settings.graphTagColors = {};
      this.saveSettings();
      this.syncGraphTagColors();
      this.renderSettingsTagColorsList();
    });

    document.getElementById('settings-add-vault-btn')?.addEventListener('click', () => {
      this.addOrCreateVault();
    });

    document.getElementById('graph-legend-toggle')?.addEventListener('click', () => {
      const body = document.getElementById('graph-legend-body');
      const btn = document.getElementById('graph-legend-toggle');
      const chev = btn?.querySelector('.graph-legend-chevron');
      const hidden = body?.classList.toggle('hidden');
      btn?.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (chev) chev.textContent = hidden ? '▸' : '▾';
      if (!hidden) this.renderGraphLegend('primary');
    });
    document.getElementById('split-graph-legend-toggle')?.addEventListener('click', () => {
      const body = document.getElementById('split-graph-legend-body');
      const btn = document.getElementById('split-graph-legend-toggle');
      const chev = btn?.querySelector('.graph-legend-chevron');
      const hidden = body?.classList.toggle('hidden');
      btn?.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (chev) chev.textContent = hidden ? '▸' : '▾';
      if (!hidden) this.renderGraphLegend('secondary');
    });

    document.getElementById('graph-animate-btn')?.addEventListener('click', () => {
      this.toggleGraphAnimation('primary');
    });
    document.getElementById('split-graph-animate-btn')?.addEventListener('click', () => {
      this.toggleGraphAnimation('secondary');
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.app = new ZenApp();
});
