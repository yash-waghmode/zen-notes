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
    this.splitActive = false;
    this.splitNote = null;
    this.splitMode = 'edit';
    this.splitEditor = null;
    this.graph = null;

    this.isTauri = this.detectTauri();
    this.vaultDir = null;
    this.saveTimers = new Map();
    this.pendingSaves = new Map();
    this.gitSnapshotTimer = null;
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

    this.initTheme();
    this.initElements();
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
    return this.noteModes[noteKey] === 'view' ? 'view' : 'edit';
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
      iconEl.textContent = valid === 'light' ? '🌙' : '☀️';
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
      onOpenWikilink: (target, opts) => this.openNote(target, opts),
      getNoteTitles: () => this.getWikilinkSuggestions(),
      onPasteImage: (file, dataUrl) => this.handlePasteImage(file, dataUrl),
      resolveAssetSrc: src => this.resolveAssetSrcSync(src)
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

    this.splitToggleBtn = document.getElementById('split-toggle-btn');
    this.splitResizer = document.getElementById('split-resizer');
    this.primaryPane = document.getElementById('primary-pane');
    this.secondaryPane = document.getElementById('secondary-pane');
    this.splitNoteSelect = document.getElementById('split-note-select');
    this.splitModeBtn = document.getElementById('split-mode-btn');
    this.splitCloseBtn = document.getElementById('split-close-btn');
    this.splitEditorView = document.getElementById('split-editor-view');
    this.splitRenderedView = document.getElementById('split-rendered-view');
    this.splitMarkdownOutput = document.getElementById('split-markdown-output');
    this.splitEditorContainer = document.getElementById('split-markdown-editor');
    if (this.splitEditorContainer) {
      this.splitEditor = new LivePreviewEditor(this.splitEditorContainer, {
        onInput: () => this.saveSplitNote(),
        onOpenWikilink: (target, opts) => this.openSplitNoteByTarget(target, opts),
        getNoteTitles: () => this.getWikilinkSuggestions(),
        onPasteImage: (file, dataUrl) => this.handlePasteImage(file, dataUrl),
        resolveAssetSrc: src => this.resolveAssetSrcSync(src)
      });
    }

    this.graphOrphansToggle = document.getElementById('graph-orphans-toggle');
    this.graphRepelSlider = document.getElementById('graph-repel-slider');
    this.graphDistSlider = document.getElementById('graph-dist-slider');
    this.graphFitBtn = document.getElementById('graph-fit-btn');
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
    if (this.vaultLabel) {
      this.vaultLabel.textContent = 'Zen Vault (Browser)';
      this.vaultLabel.title = 'In-browser fallback storage (localStorage)';
    }
    this.setGitStatus('✓ Synced', 'synced', 'Browser Snapshot Sync');

    const loaded = this.loadBrowserVault();
    if (!loaded) {
      this.loadSampleVault();
      this.persistBrowserVault();
    }

    for (const f of this.folders) {
      if (!f.startsWith('_archive')) {
        this.expandedFolders.add(f);
      }
    }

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
      const raw = localStorage.getItem('zen_notes_browser_vault');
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
    } catch (err) {
      console.warn('Could not persist browser vault to localStorage:', err);
    }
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

    // Initialize Git repository automatically
    try {
      await this.invoke('init_git_repo', { vaultDir });
      this.setGitStatus('✓ Synced', 'synced', 'Git repository initialized');
    } catch (err) {
      console.warn('Git init warning:', err);
      this.setGitStatus('Git N/A', 'warn', String(err));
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
      await this.invoke('save_note', { filePath, content: welcomeContent });
      localStorage.setItem('zen_notes_vault_seeded', '1');
      [metadataList, folderList] = await Promise.all([
        this.invoke('list_vault_notes', { vaultDir }),
        this.invoke('list_vault_folders', { vaultDir })
      ]);
      this.scheduleGitSnapshot(welcomeTitle);
    }

    this.folders = new Set(Array.isArray(folderList) ? folderList : []);
    for (const f of this.folders) {
      if (!f.startsWith('_archive')) {
        this.expandedFolders.add(f);
      }
    }

    const loadedNotes = {};
    await Promise.all(
      metadataList.map(async meta => {
        try {
          const content = await this.invoke('read_note', { filePath: meta.file_path });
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
    this.statusFilename.textContent = 'No note open';
    this.statusWords.textContent = '0 words';
    this.statusChars.textContent = '0 chars';
    if (this.statusTime) this.statusTime.textContent = 'Vault empty';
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
              const content = await this.invoke('read_note', { filePath: meta.file_path });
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
        this.graph.setData(this.notes);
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
  }

  async openDailyNoteForDate(dateStr) {
    const dailyTitle = `Daily ${dateStr}`;
    const template = `# Daily Note — ${dateStr}\n\n## Tasks\n- [ ] \n\n## Notes\n\n#daily`;
    await this.openNote(dailyTitle, { initialContent: template, folder: 'Daily' });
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

  parseMetadata(content) {
    const wikilinkRegex = /\[\[(.*?)\]\]/g;
    const tagRegex = /(?:^|\s)(#[a-zA-Z0-9_\-]+)/g;

    const outlinks = [];
    let match;
    while ((match = wikilinkRegex.exec(content)) !== null) {
      const link = match[1].split('|')[0].trim();
      if (link && !outlinks.includes(link)) outlinks.push(link);
    }

    const tags = [];
    const { props } = this.parseFrontmatter(content);
    if (props.tags) {
      const fmTags = Array.isArray(props.tags) ? props.tags : String(props.tags).split(/[\s,]+/);
      for (const rawT of fmTags) {
        const clean = rawT.trim();
        if (!clean) continue;
        const t = clean.startsWith('#') ? clean : `#${clean}`;
        if (!tags.includes(t)) tags.push(t);
      }
    }

    while ((match = tagRegex.exec(content)) !== null) {
      const tag = match[1].trim();
      if (!tags.includes(tag)) tags.push(tag);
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
          splitNote: this.splitNote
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
        const valid = s.openTabs.filter(t => t === '__blank__' || Boolean(this.notes[t]));
        if (valid.length > 0) this.openTabs = valid;
      }
      if (s.activeNote && (s.activeNote === '__blank__' || this.notes[s.activeNote])) {
        this.activeNote = s.activeNote;
      }
      if (Array.isArray(s.expandedFolders)) {
        for (const f of s.expandedFolders) {
          if (this.folders.has(f)) this.expandedFolders.add(f);
        }
      }
      if (s.splitActive && s.splitNote && this.notes[s.splitNote]) {
        this.openSplitMode(s.splitNote);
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

  resolveNoteKey(target) {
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

    // Match by title (prefer active note's folder, then root, then first match)
    const activeFolder = this.activeNote && this.notes[this.activeNote] ? this.notes[this.activeNote].folder : '';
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
    for (const key of Object.keys(this.notes)) {
      this.notes[key].backlinks = [];
    }

    for (const [srcKey, note] of Object.entries(this.notes)) {
      for (const target of note.outlinks) {
        const targetKey = this.resolveNoteKey(target);
        if (targetKey && this.notes[targetKey]) {
          if (!this.notes[targetKey].backlinks.includes(srcKey)) {
            this.notes[targetKey].backlinks.push(srcKey);
          }
        }
      }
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

    for (const folderPath of this.folders) {
      ensureFolderNode(folderPath);
    }

    for (const note of Object.values(this.notes)) {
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
      li.innerHTML = `<span class="tree-chevron">📌</span><span class="tree-label">${this.escapeHtml(note.title)}</span>`;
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
          archBtn.textContent = '📦';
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
          archBtn.textContent = '📦';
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
        { label: '📄 New Note Here', onClick: () => this.createNoteInFolder(target.path) },
        { label: '📁 New Folder Here', onClick: () => this.createSubfolder(target.path) },
        { label: '✏️ Rename Folder', onClick: () => this.renameFolderPrompt(target.path, target.name) },
        { divider: true },
        {
          label: '📋 Copy Path',
          onClick: () =>
            this.copyToClipboard(
              this.vaultDir ? `${this.vaultDir}/${target.path}` : target.path,
              'Path copied'
            )
        },
        {
          label: '📋 Copy Relative Path',
          onClick: () => this.copyToClipboard(target.path, 'Relative path copied')
        },
        { divider: true }
      );
      if (!target.isArchive) {
        items.push({
          label: '📦 Move to Archive',
          onClick: () => this.archiveFolder(target.path)
        });
      }
      items.push({
        label: '🗑️ Delete Permanently',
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
        { label: '📑 Open in New Tab', onClick: () => this.openNote(noteKey, { newTab: true }) },
        { label: '◫ Open in Split Pane', onClick: () => this.openSplitMode(noteKey) },
        { label: isPinned ? '📌 Unpin Note' : '📌 Pin Note', onClick: () => this.togglePinNote(noteKey) },
        { label: '✏️ Rename Note', onClick: () => this.renameNotePrompt(noteKey) },
        { label: '🧬 Duplicate Note', onClick: () => this.duplicateNote(noteKey) },
        { divider: true },
        { label: '📋 Copy Path', onClick: () => this.copyToClipboard(fullPath, 'Path copied') },
        { label: '📋 Copy Relative Path', onClick: () => this.copyToClipboard(relPath, 'Relative path copied') },
        { divider: true }
      );
      if (!target.isArchive) {
        items.push({
          label: '📦 Move to Archive',
          onClick: () => this.archiveNote(noteKey)
        });
      }
      items.push({
        label: '🗑️ Delete Permanently',
        danger: true,
        onClick: () => this.deleteItemPermanently('note', noteKey)
      });
    } else if (target.type === 'editor') {
      const selected = this.markdownInput.getSelectedText();
      items.push(
        {
          label: '✂️ Cut',
          shortcut: 'Ctrl+X',
          onClick: async () => {
            if (selected) {
              await this.copyToClipboard(selected, 'Cut');
              this.markdownInput.insertAtCursor('');
            }
          }
        },
        {
          label: '📋 Copy',
          shortcut: 'Ctrl+C',
          onClick: async () => {
            if (selected) await this.copyToClipboard(selected, 'Copied');
          }
        },
        {
          label: '📥 Paste',
          shortcut: 'Ctrl+V',
          onClick: async () => {
            try {
              const text = await navigator.clipboard.readText();
              if (text) this.markdownInput.insertAtCursor(text.replace(/\r\n/g, '\n'));
            } catch (err) {
              console.warn('Clipboard read failed:', err);
            }
          }
        },
        { divider: true },
        {
          label: '✏️ Format',
          shortcut: '▸',
          submenu: [
            { label: 'B  Bold', shortcut: 'Ctrl+B', onClick: () => this.markdownInput.wrapSelection('**', '**', 'bold') },
            { label: 'I  Italic', shortcut: 'Ctrl+I', onClick: () => this.markdownInput.wrapSelection('*', '*', 'italic') },
            { label: 'S  Strikethrough', onClick: () => this.markdownInput.wrapSelection('~~', '~~', 'text') },
            { label: '<> Code', onClick: () => this.markdownInput.wrapSelection('`', '`', 'code') }
          ]
        },
        {
          label: '¶  Paragraph',
          shortcut: '▸',
          submenu: [
            { label: 'H1  Heading 1', onClick: () => this.markdownInput.applyBlockFormat('h1') },
            { label: 'H2  Heading 2', onClick: () => this.markdownInput.applyBlockFormat('h2') },
            { label: 'H3  Heading 3', onClick: () => this.markdownInput.applyBlockFormat('h3') },
            { label: '•  Bullet List', onClick: () => this.markdownInput.applyBlockFormat('bullet') },
            { label: '☑  Checklist', onClick: () => this.markdownInput.applyBlockFormat('checklist') },
            { label: '❝  Blockquote', onClick: () => this.markdownInput.applyBlockFormat('blockquote') },
            { label: '¶  Plain Paragraph', onClick: () => this.markdownInput.applyBlockFormat('paragraph') }
          ]
        },
        {
          label: '➕ Insert',
          shortcut: '▸',
          submenu: [
            { label: '🔗 Wikilink', shortcut: '[[...]]', onClick: () => this.markdownInput.wrapSelection('[[', ']]', '') },
            {
              label: '📊 Table (3×3)',
              onClick: () =>
                this.markdownInput.insertAtCursor(
                  '\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n| Cell 4 | Cell 5 | Cell 6 |\n'
                )
            },
            {
              label: '⚡ Progress Callout',
              onClick: () =>
                this.markdownInput.insertAtCursor(
                  '\n> [!progress]\n- [x] Completed task\n- [ ] Pending task\n- [ ] Another task\n> [!end]\n'
                )
            },
            { label: '📅 Today’s Date', onClick: () => this.markdownInput.insertAtCursor(this.getTodayDateString()) }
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
    const allTags = new Set();
    for (const note of Object.values(this.notes)) {
      (note.tags || []).forEach(t => allTags.add(t));
    }

    this.globalTagsEl.innerHTML = '';
    for (const tag of allTags) {
      const badge = document.createElement('span');
      badge.className = 'tag-badge';
      badge.textContent = tag;
      badge.addEventListener('click', () => {
        this.openSearchModal(tag);
      });
      this.globalTagsEl.appendChild(badge);
    }
  }

  renderTabs() {
    this.tabsContainerEl.innerHTML = '';
    this.openTabs.forEach((noteKey, idx) => {
      const isBlank = noteKey === '__blank__';
      const note = isBlank ? null : this.notes[noteKey];
      const displayTitle = isBlank ? 'New Tab' : note ? note.title : noteKey.replace(/\.md$/i, '');
      const tab = document.createElement('div');
      tab.className = `tab ${this.activeNote === noteKey ? 'active' : ''}`;
      tab.title = isBlank ? 'New Blank Tab' : noteKey;
      tab.draggable = true;
      tab.innerHTML = `
        <span>${this.escapeHtml(displayTitle)}</span>
        <span class="tab-close" title="Close tab">×</span>
      `;

      tab.addEventListener('click', e => {
        if (e.target.classList.contains('tab-close')) {
          this.closeTab(noteKey);
        } else if (isBlank) {
          this.openBlankTab({ reuse: false });
        } else {
          this.openNote(noteKey, { newTab: true });
        }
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


  openBlankTab({ reuse = false } = {}) {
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
    this.renderBlankTabView();
    this.renderRightSidebar();
    this.saveWorkspaceSession();
  }

  renderBlankTabView() {
    if (!this.blankRecentListEl) return;
    this.blankRecentListEl.innerHTML = '';
    const keys = [
      ...Array.from(this.pinnedNotes),
      ...this.recentNotes
    ].filter((k, i, arr) => arr.indexOf(k) === i && this.notes[k]).slice(0, 8);

    if (keys.length === 0) {
      this.blankRecentListEl.innerHTML = '<span class="empty-state">No recent notes yet</span>';
      return;
    }
    for (const key of keys) {
      const note = this.notes[key];
      const btn = document.createElement('button');
      btn.className = 'blank-recent-chip';
      btn.textContent = `${this.pinnedNotes.has(key) ? '📌 ' : ''}${note.title}`;
      btn.title = key;
      btn.addEventListener('click', () => this.openNote(key));
      this.blankRecentListEl.appendChild(btn);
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
          await this.invoke('save_note', { filePath, content });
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
    if (this.activeNote === title) {
      this.activeNote = this.openTabs[this.openTabs.length - 1] || null;
      if (this.activeNote) {
        this.openNote(this.activeNote, { newTab: true });
      } else {
        this.renderEmptyEditorState();
      }
    }
    this.renderTabs();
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

      // Auto-Link Refactoring across all notes in vault: [[Old Title]] -> [[New Title]]
      const linkPattern = new RegExp(
        `\\[\\[\\s*${this.escapeRegExp(oldTitle)}\\s*(\\|[^\\]]*)?\\]\\]`,
        'g'
      );

      const modifiedSaves = [];
      for (const [nTitle, nObj] of Object.entries(this.notes)) {
        if (!nObj.content) continue;
        const updatedContent = nObj.content.replace(linkPattern, (match, aliasPart) => {
          return aliasPart ? `[[${finalTitle}${aliasPart}]]` : `[[${finalTitle}]]`;
        });
        if (updatedContent !== nObj.content) {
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
    if (!this.isTauri || !this.vaultDir) return;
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
        this.setGitStatus('✓ Synced', 'synced', 'Browser Snapshot Saved');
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
      this.setGitStatus('✓ Synced', 'synced', 'All changes committed to Git');
      if (this.rightSidebarTab === 'history') {
        this.renderHistoryPanel();
      }
    } catch (err) {
      console.warn('Git snapshot failed:', err);
      this.setGitStatus('⚠ Git Error', 'warn', String(err));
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

    this.updateGraphLinks();
    this.renderRightSidebar();
    this.renderGlobalTags();
    this.renderPropertiesBar();
    this.updateStats();
    if (this.splitActive && this.splitNote === title && this.splitEditor) {
      if (this.splitEditor.value !== content) this.splitEditor.value = content;
      if (this.splitMode === 'view') this.renderSplitMarkdown();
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
        const restoredContent = await this.invoke('read_note', { filePath: note.filePath });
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
        this.setGitStatus('✓ Synced', 'synced', 'Version restored and committed');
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
      await this.invoke('save_note', { filePath: srcNote.filePath, content: srcNote.content });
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

    // Images ![alt](src) (protect from wikilink/italic regexes)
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

    // Restore images & inline code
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
    const raw = (this.markdownInput.value || '').replace(/\r\n/g, '\n');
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

    this.markdownOutput.innerHTML = blocks.join('\n');

    // Resolve local vault asset images in View Mode
    this.markdownOutput.querySelectorAll('img[data-asset-src]').forEach(async img => {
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
    this.markdownOutput.querySelectorAll('.wikilink').forEach(el => {
      el.addEventListener('click', e => {
        const target = el.getAttribute('data-target');
        this.openNote(target, { newTab: e.ctrlKey || e.metaKey });
      });
      el.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          const target = el.getAttribute('data-target');
          this.openNote(target, { newTab: true });
        }
      });
    });

    // Attach change events to rendered task checkboxes (with instant progress bar animation)
    this.markdownOutput.querySelectorAll('.task-checkbox').forEach(checkbox => {
      checkbox.addEventListener('change', e => {
        const idx = parseInt(e.target.getAttribute('data-task-index'), 10);
        if (!Number.isNaN(idx)) {
          this.toggleTaskCheckbox(idx, e.target);
        }
      });
    });
  }

  toggleTaskCheckbox(targetIndex, checkboxEl = null) {
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const raw = this.notes[this.activeNote].content;
    let currentIndex = 0;
    const updated = raw.replace(/^([ \t]*)- \[([ xX])\] (.*$)/gim, (match, indent, state, text) => {
      if (currentIndex++ === targetIndex) {
        const nextState = state.toLowerCase() === 'x' ? ' ' : 'x';
        return `${indent}- [${nextState}] ${text}`;
      }
      return match;
    });

    if (updated !== raw) {
      this.notes[this.activeNote].content = updated;
      this.markdownInput.value = updated;
      this.saveCurrentNote();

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
      this.renderMarkdown();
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

  applyModeUI(mode, { focusEditor = false } = {}) {
    const isEdit = mode !== 'view';
    if (isEdit) {
      this.editorView.classList.remove('hidden');
      this.renderedView.classList.add('hidden');
      this.modeIcon.textContent = '👁️';
      this.modeText.textContent = 'View';
      if (focusEditor) this.markdownInput.focus();
    } else {
      this.renderMarkdown();
      this.editorView.classList.add('hidden');
      this.renderedView.classList.remove('hidden');
      this.modeIcon.textContent = '✏️';
      this.modeText.textContent = 'Edit';
    }
  }

  toggleViewMode() {
    if (!this.activeNote) return;
    const nextMode = this.isEditMode ? 'view' : 'edit';
    if (nextMode === 'view') {
      this.saveCurrentNote();
    }
    this.setNoteMode(this.activeNote, nextMode);
    this.applyModeUI(nextMode, { focusEditor: nextMode === 'edit' });
  }

  openGraphView() {
    this.saveCurrentNote();
    this.editorView.classList.add('hidden');
    this.renderedView.classList.add('hidden');
    this.noteHeaderEl?.classList.add('hidden');
    this.graphViewPanel.classList.remove('hidden');

    if (!this.graph) {
      const canvas = document.getElementById('graph-canvas');
      this.graph = new KnowledgeGraph(canvas);
      this.graph.onSelectNode = (title, opts) => {
        this.openNote(title, opts);
      };
    }
    if (this.graphSearchInput) {
      this.graph.setSearchQuery(this.graphSearchInput.value);
    }
    this.graph.setData(this.notes);
    this.graph.resize();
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

  toggleSplitMode(targetKey = null) {
    if (this.splitActive && !targetKey) {
      this.closeSplitMode();
    } else {
      const fallback =
        targetKey ||
        this.splitNote ||
        Object.keys(this.notes).find(k => k !== this.activeNote) ||
        this.activeNote;
      if (fallback) this.openSplitMode(fallback);
    }
  }

  openSplitMode(noteKey) {
    if (!noteKey || !this.notes[noteKey] || !this.secondaryPane) return;
    this.splitActive = true;
    this.splitNote = noteKey;
    this.secondaryPane.classList.remove('hidden');
    this.splitResizer?.classList.remove('hidden');
    this.renderSplitNoteSelect();
    if (this.splitEditor) {
      this.splitEditor.value = this.notes[noteKey].content;
    }
    this.applySplitModeUI();
    if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
      this.graph.resize();
    }
    this.saveWorkspaceSession();
  }

  closeSplitMode() {
    this.splitActive = false;
    this.secondaryPane?.classList.add('hidden');
    this.splitResizer?.classList.add('hidden');
    if (this.primaryPane) this.primaryPane.style.flex = '1';
    if (this.graph && !this.graphViewPanel.classList.contains('hidden')) {
      this.graph.resize();
    }
    this.saveWorkspaceSession();
  }

  renderSplitNoteSelect() {
    if (!this.splitNoteSelect) return;
    this.splitNoteSelect.innerHTML = '';
    for (const [key, note] of Object.entries(this.notes)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = note.folder ? `${note.folder}/${note.title}` : note.title;
      if (key === this.splitNote) opt.selected = true;
      this.splitNoteSelect.appendChild(opt);
    }
  }

  applySplitModeUI() {
    if (this.splitMode === 'view') {
      this.renderSplitMarkdown();
      this.splitEditorView?.classList.add('hidden');
      this.splitRenderedView?.classList.remove('hidden');
      if (this.splitModeBtn) this.splitModeBtn.textContent = 'Edit';
    } else {
      this.splitEditorView?.classList.remove('hidden');
      this.splitRenderedView?.classList.add('hidden');
      if (this.splitModeBtn) this.splitModeBtn.textContent = 'View';
    }
  }

  renderSplitMarkdown() {
    if (!this.splitMarkdownOutput || !this.splitNote || !this.notes[this.splitNote]) return;
    const savedHtml = this.markdownOutput.innerHTML;
    const savedVal = this.markdownInput.value;
    // Temporarily render using existing markdown engine
    const prevActive = this.activeNote;
    this.activeNote = this.splitNote;
    this.markdownInput.value = this.notes[this.splitNote].content;
    this.renderMarkdown();
    this.splitMarkdownOutput.innerHTML = this.markdownOutput.innerHTML;
    this.activeNote = prevActive;
    this.markdownInput.value = savedVal;
    this.markdownOutput.innerHTML = savedHtml;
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
    }
    this.updateGraphLinks();
    if (this.isTauri && note.filePath) {
      this.scheduleDiskSave(key, note.filePath, content);
    } else {
      this.recordBrowserSnapshot(key, content);
      this.persistBrowserVault();
    }
  }

  openSplitNoteByTarget(target) {
    const key = this.resolveNoteKey(target);
    if (key) this.openSplitMode(key);
  }

  hideGraph() {
    this.graphViewPanel.classList.add('hidden');
    this.graph?.stopAnimation();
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
    const q = query.toLowerCase().trim();
    this.searchResultsEl.innerHTML = '';

    const matches = [];
    if (!q) {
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
      const titleMatch = note.title.toLowerCase().includes(q);
      const folderMatch = note.folder && note.folder.toLowerCase().includes(q);
      let lineIndex = -1;
      let lineSnippet = '';

      if (q) {
        const lines = (note.content || '').split('\n');
        for (let idx = 0; idx < lines.length; idx++) {
          if (lines[idx].toLowerCase().includes(q)) {
            lineIndex = idx;
            lineSnippet = lines[idx].trim();
            break;
          }
        }
      }

        if (titleMatch || folderMatch || lineIndex !== -1) {
          matches.push({ noteKey, note, lineIndex, lineSnippet });
        }
      }
    }

    if (matches.length === 0) {
      this.searchResultsEl.innerHTML =
        '<li class="empty-state">No matching notes found. Press Enter to create.</li>';
      return;
    }

    matches.forEach(({ noteKey, note, lineIndex, lineSnippet }, i) => {
      const li = document.createElement('li');
      li.className = `search-item ${i === 0 ? 'selected' : ''}`;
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

    // New Note (Zero Fatigue Auto-Name)
    document.getElementById('new-note-btn').addEventListener('click', async () => {
      const newName = this.getTimestampName();
      await this.openNote(newName);
      this.markdownInput.focus();
    });

    // Graph Button & Search Filter
    document.getElementById('graph-view-btn').addEventListener('click', () => {
      this.openGraphView();
    });
    document.getElementById('close-graph-btn').addEventListener('click', () => {
      this.hideGraph();
    });
    this.graphSearchInput?.addEventListener('input', e => {
      this.graph?.setSearchQuery(e.target.value);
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

    // v0.5 Blank Tab, Split Mode & Graph Controls
    this.newTabBtn?.addEventListener('click', () => this.openBlankTab({ reuse: false }));
    document.getElementById('blank-new-note-btn')?.addEventListener('click', async () => {
      const newName = this.getTimestampName();
      await this.openNote(newName);
      this.markdownInput.focus();
    });
    document.getElementById('blank-daily-btn')?.addEventListener('click', () => {
      this.openDailyNoteForDate(this.getTodayDateString());
    });
    document.getElementById('blank-graph-btn')?.addEventListener('click', () => {
      this.openGraphView();
    });
    document.getElementById('blank-search-btn')?.addEventListener('click', () => {
      this.openSearchModal();
    });

    this.splitToggleBtn?.addEventListener('click', () => this.toggleSplitMode());
    this.splitCloseBtn?.addEventListener('click', () => this.closeSplitMode());
    this.splitNoteSelect?.addEventListener('change', e => this.openSplitMode(e.target.value));
    this.splitModeBtn?.addEventListener('click', () => {
      this.splitMode = this.splitMode === 'edit' ? 'view' : 'edit';
      this.applySplitModeUI();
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
    this.graphFitBtn?.addEventListener('click', () => {
      this.graph?.zoomToFit();
    });

    // Global Keyboard Shortcuts
    window.addEventListener('keydown', async e => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        const newName = this.getTimestampName();
        await this.openNote(newName);
        this.markdownInput.focus();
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
        this.hideContextMenu();
      }
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.app = new ZenApp();
});
