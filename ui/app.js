// Zen Notes v0.2 - Main Application Logic, Tauri v2 Disk Storage & Wikilink/Backlink Engine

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
    this.isEditMode = true;
    this.graph = null;

    this.isTauri = this.detectTauri();
    this.vaultDir = null;
    this.saveTimers = new Map();
    this.pendingSaves = new Map();
    this.vaultUnlisten = null;
    this.isSyncingVault = false;
    this.syncQueued = false;
    this.isRenaming = false;

    this.initTheme();
    this.initElements();
    this.initResizers();
    this.initEvents();
    this.initStorage();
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

    this.tabsContainerEl = document.getElementById('tabs-container');
    this.noteHeaderEl = document.getElementById('note-header');
    this.breadcrumbsEl = document.getElementById('note-breadcrumbs');
    this.noteTitleInput = document.getElementById('note-title-input');

    this.editorContainer = document.getElementById('markdown-editor');
    this.markdownInput = new LivePreviewEditor(this.editorContainer, {
      onInput: () => this.saveCurrentNote(),
      onOpenWikilink: (target, opts) => this.openNote(target, opts)
    });
    this.markdownOutput = document.getElementById('markdown-output');
    this.editorView = document.getElementById('editor-view');
    this.renderedView = document.getElementById('rendered-view');
    this.graphViewPanel = document.getElementById('graph-view-panel');

    this.outlineListEl = document.getElementById('outline-list');
    this.outgoingListEl = document.getElementById('outgoing-links-list');
    this.backlinksListEl = document.getElementById('backlinks-list');
    this.noteTagsListEl = document.getElementById('note-tags-list');
    this.globalTagsEl = document.getElementById('tags-cloud');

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

    const loaded = this.loadBrowserVault();
    if (!loaded) {
      this.loadSampleVault();
      this.persistBrowserVault();
    }

    // Expand non-archive top-level folders by default
    for (const f of this.folders) {
      if (!f.startsWith('_archive')) {
        this.expandedFolders.add(f);
      }
    }

    this.renderFileList();
    this.renderTabs();
    if (this.openTabs.length > 0) {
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

      this.notes = parsed.notes;
      this.folders = new Set(Array.isArray(parsed.folders) ? parsed.folders : []);

      // Ensure folder entries exist for all notes
      for (const note of Object.values(this.notes)) {
        if (note.folder) {
          this.addFolderAncestors(note.folder);
        } else {
          note.folder = '';
        }
        if (!note.modified) {
          note.modified = Math.floor(Date.now() / 1000);
        }
      }

      this.openTabs = Array.isArray(parsed.openTabs)
        ? parsed.openTabs.filter(t => Boolean(this.notes[t]))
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
          openTabs: this.openTabs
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

    let [metadataList, folderList] = await Promise.all([
      this.invoke('list_vault_notes', { vaultDir }),
      this.invoke('list_vault_folders', { vaultDir })
    ]);

    if (metadataList.length === 0 && !localStorage.getItem('zen_notes_vault_seeded')) {
      const today = this.getTodayDateString();
      const welcomeTitle = 'Welcome to Zen Notes';
      const welcomeContent = `# Welcome to Zen Notes\n\nYour notes are saved directly as Markdown (\`.md\`) files in:\n\`${vaultDir}\`\n\n## Core Features Available\n- **Instant Wikilinks**: Jump between notes using [[Daily ${today}]].\n- **Zero-Fatigue Notes**: Click **New Note** to immediately start writing without naming fatigue.\n- **Interactive Graph**: Press the **Graph** button to see your knowledge network.\n- **Backlink Detection**: Check the right sidebar to see which notes link to each other.\n\n#zen #productivity\n`;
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
          loadedNotes[meta.title] = {
            title: meta.title,
            filePath: meta.file_path,
            relPath: meta.rel_path || `${meta.title}.md`,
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
    this.updateNavButtons();

    this.renderFileList();
    this.renderTabs();

    if (this.openTabs.length > 0) {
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
      const diskByTitle = new Map(metadataList.map(meta => [meta.title, meta]));
      let changed = false;
      let activeNoteModifiedExternally = false;

      const nextFolders = new Set(Array.isArray(folderList) ? folderList : []);
      if (nextFolders.size !== this.folders.size || [...nextFolders].some(f => !this.folders.has(f))) {
        this.folders = nextFolders;
        changed = true;
      }

      for (const existingTitle of Object.keys(this.notes)) {
        if (!diskByTitle.has(existingTitle) && !this.pendingSaves.has(existingTitle)) {
          delete this.notes[existingTitle];
          changed = true;
        }
      }

      await Promise.all(
        metadataList.map(async meta => {
          const existing = this.notes[meta.title];
          if (this.pendingSaves.has(meta.title)) {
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
                this.notes[meta.title] = {
                  title: meta.title,
                  filePath: meta.file_path,
                  relPath: meta.rel_path || `${meta.title}.md`,
                  folder: meta.folder || '',
                  modified: meta.modified || 0,
                  content,
                  outlinks,
                  backlinks: [],
                  tags
                };
                changed = true;
                if (this.activeNote === meta.title) {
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
      'Welcome to Zen Notes': {
        title: 'Welcome to Zen Notes',
        folder: '',
        modified: now,
        content: `# Welcome to Zen Notes\n\nA lightning-fast, high-contrast note-taking app crafted for Arch Linux.\n\n## Core Features Available\n- **Instant Wikilinks**: Jump between notes using [[Architecture Overview]] or [[Daily ${today}]].\n- **Zero-Fatigue Notes**: Click **New Note** to immediately start writing without naming fatigue.\n- **Interactive Graph**: Press the **Graph** button to see your knowledge network.\n- **Backlink Detection**: Check the right sidebar to see which notes link to each other.\n\n## Keyboard Shortcuts\n- \`Ctrl+O\` or \`Ctrl+K\`: Centered quick-switcher & vault search\n- \`Ctrl+E\`: Toggle Edit / Rendered View\n- \`Alt+Left\` / \`Ctrl+[\`: Navigate Back\n- \`Alt+Right\` / \`Ctrl+]\`: Navigate Forward\n- \`Ctrl+\\\`: Toggle Left Sidebar\n- \`Ctrl+Shift+\\\`: Toggle Right Sidebar\n\n#zen #productivity #archlinux\n`,
        outlinks: ['Architecture Overview', `Daily ${today}`],
        backlinks: [],
        tags: ['#zen', '#productivity', '#archlinux']
      },
      'Architecture Overview': {
        title: 'Architecture Overview',
        folder: 'Projects/Core',
        modified: now - 120,
        content: `# Architecture Overview\n\nUnlike Obsidian which bundles a 24MB ASAR with Chromium and WebGL overhead, Zen Notes is built for maximum responsiveness on dual-core hardware.\n\n## Links\n- [[Welcome to Zen Notes]]\n- [[Hardware Optimization]]\n\n#architecture #performance`,
        outlinks: ['Welcome to Zen Notes', 'Hardware Optimization'],
        backlinks: ['Welcome to Zen Notes'],
        tags: ['#architecture', '#performance']
      },
      'Hardware Optimization': {
        title: 'Hardware Optimization',
        folder: 'Projects',
        modified: now - 240,
        content: `# Hardware Optimization\n\nTuned for **1366x768** WLED TN panel:\n- Pitch black background (\`#000000\`) prevents backlight glow bleed.\n- Warm parchment light mode (\`#f4efe6\`) for glare-free daytime reading.\n- Zero unnecessary background polling or CPU churn.\n\nBack to [[Architecture Overview]]\n\n#hardware #display`,
        outlinks: ['Architecture Overview'],
        backlinks: ['Architecture Overview'],
        tags: ['#hardware', '#display']
      },
      [`Daily ${today}`]: {
        title: `Daily ${today}`,
        folder: 'Daily',
        modified: now - 60,
        content: `# Daily Note — ${today}\n\n## Tasks for today\n- [ ] Explore Zen Notes v0.2\n- [ ] Link notes together with [[Welcome to Zen Notes]]\n\n## Quick Log\n- Organized notes into nested folders\n\n#daily`,
        outlinks: ['Welcome to Zen Notes'],
        backlinks: ['Welcome to Zen Notes'],
        tags: ['#daily']
      }
    };

    this.openTabs = ['Welcome to Zen Notes'];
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
  // Metadata, Wikilinks & Outline Parsing
  // =========================================================================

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
    while ((match = tagRegex.exec(content)) !== null) {
      const tag = match[1].trim();
      if (!tags.includes(tag)) tags.push(tag);
    }

    return { outlinks, tags };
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

  updateGraphLinks() {
    for (const title of Object.keys(this.notes)) {
      this.notes[title].backlinks = [];
    }

    for (const [title, note] of Object.entries(this.notes)) {
      for (const target of note.outlinks) {
        if (this.notes[target]) {
          if (!this.notes[target].backlinks.includes(title)) {
            this.notes[target].backlinks.push(title);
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
      // Always keep _archive at the bottom for clarity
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
            isArchive
          });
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
        li.className = `tree-row tree-item ${this.activeNote === note.title ? 'active' : ''}`;
        li.style.paddingLeft = `${8 + depth * 14}px`;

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
            this.archiveNote(note.title);
          });
          actions.appendChild(archBtn);
          li.appendChild(actions);
        }

        li.addEventListener('click', e => {
          this.openNote(note.title, { newTab: e.ctrlKey || e.metaKey });
        });

        li.addEventListener('auxclick', e => {
          if (e.button === 1) {
            e.preventDefault();
            this.openNote(note.title, { newTab: true });
          }
        });

        li.addEventListener('contextmenu', e => {
          e.preventDefault();
          e.stopPropagation();
          this.showContextMenu(e.clientX, e.clientY, {
            type: 'note',
            title: note.title,
            isArchive: isArchived
          });
        });

        containerEl.appendChild(li);
      }
    };

    renderFolderChildren(tree, this.fileListEl, 0);
    this.renderGlobalTags();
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
    const label = parentFolder ? `New Subfolder in "${parentFolder}"` : 'New Folder';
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

    await this.openNote(cleanTitle, { folder: folderPath });
    this.markdownInput.focus();
  }

  async archiveNote(title) {
    const note = this.notes[title];
    if (!note) return;

    if (this.isTauri && this.vaultDir) {
      try {
        await this.flushNoteSave(title);
        const relPath = note.relPath || (note.folder ? `${note.folder}/${title}.md` : `${title}.md`);
        await this.invoke('archive_item', { vaultDir: this.vaultDir, relPath });
        await this.syncVaultFromDisk();
      } catch (err) {
        console.error('Failed to archive note:', err);
      }
      return;
    }

    // Browser fallback
    const archiveFolder = '_archive';
    this.addFolderAncestors(archiveFolder);
    note.folder = archiveFolder;
    note.modified = Math.floor(Date.now() / 1000);
    this.persistBrowserVault();
    this.renderFileList();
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

    // Browser fallback: move folder & descendant folders/notes under _archive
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

    for (const note of Object.values(this.notes)) {
      if (note.folder === folderPath) {
        note.folder = targetPrefix;
      } else if (note.folder && note.folder.startsWith(`${folderPath}/`)) {
        note.folder = `${targetPrefix}${note.folder.slice(folderPath.length)}`;
      }
    }

    this.persistBrowserVault();
    this.renderFileList();
    this.updateNoteHeader();
  }

  // =========================================================================
  // Context Menu & Input Modal
  // =========================================================================

  showContextMenu(x, y, target) {
    this.contextMenuEl.innerHTML = '';
    const items = [];

    if (target.type === 'folder') {
      items.push({
        label: '📄 New Note Here',
        onClick: () => this.createNoteInFolder(target.path)
      });
      items.push({
        label: '📁 New Subfolder',
        onClick: () => this.createSubfolder(target.path)
      });
      if (!target.isArchive) {
        items.push({
          label: '📦 Move to Archive',
          danger: true,
          onClick: () => this.archiveFolder(target.path)
        });
      }
    } else if (target.type === 'note') {
      items.push({
        label: '📑 Open in New Tab',
        onClick: () => this.openNote(target.title, { newTab: true })
      });
      if (!target.isArchive) {
        items.push({
          label: '📦 Move to Archive',
          danger: true,
          onClick: () => this.archiveNote(target.title)
        });
      }
    }

    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = `context-menu-item ${item.danger ? 'danger' : ''}`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.hideContextMenu();
        item.onClick();
      });
      this.contextMenuEl.appendChild(btn);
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
    for (const title of this.openTabs) {
      const tab = document.createElement('div');
      tab.className = `tab ${this.activeNote === title ? 'active' : ''}`;
      tab.innerHTML = `
        <span>${this.escapeHtml(title)}</span>
        <span class="tab-close" title="Close tab">×</span>
      `;

      tab.addEventListener('click', e => {
        if (e.target.classList.contains('tab-close')) {
          this.closeTab(title);
        } else {
          this.openNote(title, { newTab: true });
        }
      });

      tab.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeTab(title);
        }
      });

      this.tabsContainerEl.appendChild(tab);
    }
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

  async openNote(title, optionsOrContent = {}) {
    if (!title) return;

    const opts =
      typeof optionsOrContent === 'string'
        ? { initialContent: optionsOrContent }
        : optionsOrContent || {};

    const initialContent = opts.initialContent ?? null;
    const newTab = Boolean(opts.newTab);
    const recordHistory = opts.recordHistory !== false;
    const folderRelPath = opts.folder ?? '';

    if (!this.notes[title]) {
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
          const relPath = folderRelPath ? `${folderRelPath}/${title}.md` : `${title}.md`;
          this.notes[title] = {
            title,
            filePath,
            relPath,
            folder: folderRelPath,
            modified: now,
            content,
            outlinks,
            backlinks: [],
            tags
          };
          if (folderRelPath) this.addFolderAncestors(folderRelPath);
        } catch (err) {
          console.error(`Failed to create note '${title}' on disk:`, err);
          return;
        }
      } else {
        this.notes[title] = {
          title,
          folder: folderRelPath,
          modified: now,
          content,
          outlinks,
          backlinks: [],
          tags
        };
        if (folderRelPath) this.addFolderAncestors(folderRelPath);
        this.persistBrowserVault();
      }

      this.updateGraphLinks();
      this.renderFileList();
    } else if (
      this.isTauri &&
      this.notes[title].filePath &&
      !this.pendingSaves.has(title)
    ) {
      try {
        const diskContent = await this.invoke('read_note', {
          filePath: this.notes[title].filePath
        });
        this.notes[title].content = diskContent;
        const { outlinks, tags } = this.parseMetadata(diskContent);
        this.notes[title].outlinks = outlinks;
        this.notes[title].tags = tags;
        this.updateGraphLinks();
      } catch (err) {
        console.error(`Failed to read note '${title}' from disk:`, err);
      }
    }

    // Browser-style single-tab workflow vs New Tab
    if (this.openTabs.includes(title)) {
      // Already open in a tab: activate it
    } else if (!newTab && this.activeNote && this.openTabs.includes(this.activeNote)) {
      // Replace the current active tab in-place
      const idx = this.openTabs.indexOf(this.activeNote);
      this.openTabs[idx] = title;
    } else {
      this.openTabs.push(title);
    }

    this.activeNote = title;
    if (recordHistory) {
      this.recordNavigationHistory(title);
    } else {
      this.updateNavButtons();
    }

    // Expand parent folders so active note is visible in tree
    if (this.notes[title].folder) {
      const parts = this.notes[title].folder.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        this.expandedFolders.add(acc);
      }
    }

    this.markdownInput.value = this.notes[title].content;
    this.updateNoteHeader();
    this.updateStats();
    this.renderTabs();
    this.renderFileList();
    this.renderRightSidebar();

    if (!this.isEditMode) {
      this.renderMarkdown();
    }

    this.hideGraph();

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
    if (this.isRenaming || !this.activeNote || !this.notes[this.activeNote]) return;

    const oldTitle = this.activeNote;
    const cleanNewTitle = this.sanitizeTitle(rawNewTitle);

    if (!rawNewTitle.trim() || cleanNewTitle === oldTitle) {
      if (this.noteTitleInput) this.noteTitleInput.value = oldTitle;
      return;
    }

    if (this.notes[cleanNewTitle]) {
      if (this.noteTitleInput) this.noteTitleInput.value = oldTitle;
      if (this.statusTime) this.statusTime.textContent = `Note "${cleanNewTitle}" already exists`;
      return;
    }

    this.isRenaming = true;
    try {
      const note = this.notes[oldTitle];
      await this.flushNoteSave(oldTitle);

      let finalTitle = cleanNewTitle;

      if (this.isTauri && this.vaultDir && note.filePath) {
        const meta = await this.invoke('rename_note', {
          vaultDir: this.vaultDir,
          oldFilePath: note.filePath,
          newTitle: cleanNewTitle
        });
        finalTitle = meta.title;
        note.filePath = meta.file_path;
        note.relPath = meta.rel_path;
        note.folder = meta.folder;
        note.modified = meta.modified;
      } else {
        note.modified = Math.floor(Date.now() / 1000);
      }

      // Move note entry in map
      delete this.notes[oldTitle];
      note.title = finalTitle;
      this.notes[finalTitle] = note;

      // Update tabs, history, activeNote
      this.openTabs = this.openTabs.map(t => (t === oldTitle ? finalTitle : t));
      this.history = this.history.map(t => (t === oldTitle ? finalTitle : t));
      this.activeNote = finalTitle;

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
          if (nTitle === finalTitle) {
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
      this.renderRightSidebar();

      if (!this.isEditMode) {
        this.renderMarkdown();
      }
      if (!this.isTauri) {
        this.persistBrowserVault();
      }
      if (this.statusTime) {
        this.statusTime.textContent = 'Renamed & links updated';
      }
    } catch (err) {
      console.error('Failed to rename note:', err);
      if (this.noteTitleInput) this.noteTitleInput.value = oldTitle;
      if (this.statusTime) this.statusTime.textContent = 'Rename failed';
    } finally {
      this.isRenaming = false;
    }
  }

  // =========================================================================
  // Saving
  // =========================================================================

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
    this.updateStats();

    if (this.isTauri && note.filePath) {
      this.scheduleDiskSave(title, note.filePath, content);
    } else {
      this.persistBrowserVault();
      if (this.statusTime) this.statusTime.textContent = 'Saved';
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
  // Right Sidebar: Document Outline, Outgoing Links, Backlinks, Tags
  // =========================================================================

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

    // Document Outline (TOC)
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

    // Outgoing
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

    // Backlinks
    this.backlinksListEl.innerHTML = '';
    if (note.backlinks.length === 0) {
      this.backlinksListEl.innerHTML = '<li class="empty-state">No backlinks yet</li>';
    } else {
      for (const source of note.backlinks) {
        const li = document.createElement('li');
        li.className = 'link-item';
        li.innerHTML = `← <span>${this.escapeHtml(source)}</span>`;
        li.addEventListener('click', e => this.openNote(source, { newTab: e.ctrlKey || e.metaKey }));
        li.addEventListener('auxclick', e => {
          if (e.button === 1) {
            e.preventDefault();
            this.openNote(source, { newTab: true });
          }
        });
        this.backlinksListEl.appendChild(li);
      }
    }

    // Tags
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
  // Markdown View Mode Renderer
  // =========================================================================

  renderMarkdown() {
    const raw = this.markdownInput.value;
    let html = raw;

    // Headings with sequential index for Outline TOC scrolling
    let headingIdx = 0;
    html = html.replace(/^(#{1,3}) (.*$)/gim, (match, hashes, text) => {
      const level = hashes.length;
      const idx = headingIdx++;
      return `<h${level} data-heading-index="${idx}">${text}</h${level}>`;
    });

    // Bold & italic
    html = html.replace(/\*\*(.*?)\*\*/gim, '<strong>$1</strong>');
    html = html.replace(/\*(.*?)\*/gim, '<em>$1</em>');

    // Code blocks & inline code
    html = html.replace(/```([\s\S]*?)```/gim, '<pre><code>$1</code></pre>');
    html = html.replace(/`([^`]+)`/gim, '<code>$1</code>');

    // Checkboxes (interactive in View Mode)
    let taskIndex = 0;
    html = html.replace(/^([ \t]*)- \[([ xX])\] (.*$)/gim, (match, indent, state, text) => {
      const isChecked = state.toLowerCase() === 'x';
      const idx = taskIndex++;
      return `<p class="task-item"><input type="checkbox" class="task-checkbox" data-task-index="${idx}"${isChecked ? ' checked' : ''}> <span class="task-text${isChecked ? ' checked' : ''}">${text}</span></p>`;
    });

    // Wikilinks [[target]]
    html = html.replace(/\[\[(.*?)\]\]/gim, (match, p1) => {
      const parts = p1.split('|');
      const target = parts[0].trim();
      const label = parts[1] ? parts[1].trim() : target;
      return `<span class="wikilink" data-target="${this.escapeAttr(target)}">[[${this.escapeHtml(label)}]]</span>`;
    });

    // Paragraphs
    html = html.replace(/\n\n/g, '</p><p>');

    this.markdownOutput.innerHTML = `<p>${html}</p>`;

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

    // Attach change events to rendered task checkboxes
    this.markdownOutput.querySelectorAll('.task-checkbox').forEach(checkbox => {
      checkbox.addEventListener('change', e => {
        const idx = parseInt(e.target.getAttribute('data-task-index'), 10);
        if (!Number.isNaN(idx)) {
          this.toggleTaskCheckbox(idx);
        }
      });
    });
  }

  toggleTaskCheckbox(targetIndex) {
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
      this.renderMarkdown();
    }
  }

  toggleViewMode() {
    this.isEditMode = !this.isEditMode;
    if (this.isEditMode) {
      this.editorView.classList.remove('hidden');
      this.renderedView.classList.add('hidden');
      this.modeIcon.textContent = '👁️';
      this.modeText.textContent = 'View';
      this.markdownInput.focus();
    } else {
      this.saveCurrentNote();
      this.renderMarkdown();
      this.editorView.classList.add('hidden');
      this.renderedView.classList.remove('hidden');
      this.modeIcon.textContent = '✏️';
      this.modeText.textContent = 'Edit';
    }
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
    this.graph.setData(this.notes);
    this.graph.resize();
  }

  hideGraph() {
    this.graphViewPanel.classList.add('hidden');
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

    const results = Object.keys(this.notes).filter(title => {
      const note = this.notes[title];
      return (
        title.toLowerCase().includes(q) ||
        note.content.toLowerCase().includes(q) ||
        (note.folder && note.folder.toLowerCase().includes(q))
      );
    });

    if (results.length === 0) {
      this.searchResultsEl.innerHTML =
        '<li class="empty-state">No matching notes found. Press Enter to create.</li>';
      return;
    }

    results.forEach((title, i) => {
      const note = this.notes[title];
      const li = document.createElement('li');
      li.className = `search-item ${i === 0 ? 'selected' : ''}`;
      const preview = note.content.replace(/#|\*|`|\[\[|\]\]/g, '').slice(0, 64);
      const folderPrefix = note.folder ? `[${note.folder}] ` : '';
      li.innerHTML = `
        <span class="search-item-title">${this.escapeHtml(title)}</span>
        <span class="search-item-preview">${this.escapeHtml(folderPrefix + preview)}...</span>
      `;
      li.addEventListener('click', e => {
        this.closeSearchModal();
        this.openNote(title, { newTab: e.ctrlKey || e.metaKey });
      });
      li.addEventListener('auxclick', e => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeSearchModal();
          this.openNote(title, { newTab: true });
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
          this.noteTitleInput.value = this.activeNote || '';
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
      const dailyTitle = `Daily ${today}`;
      const template = `# Daily Note — ${today}\n\n## Tasks\n- [ ] \n\n## Notes\n\n#daily`;
      await this.openNote(dailyTitle, { initialContent: template, folder: 'Daily' });
    });

    // New Note (Zero Fatigue Auto-Name)
    document.getElementById('new-note-btn').addEventListener('click', async () => {
      const newName = this.getTimestampName();
      await this.openNote(newName);
      this.markdownInput.focus();
    });

    // Graph Button
    document.getElementById('graph-view-btn').addEventListener('click', () => {
      this.openGraphView();
    });
    document.getElementById('close-graph-btn').addEventListener('click', () => {
      this.hideGraph();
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
          const title = selected.querySelector('.search-item-title').textContent;
          this.closeSearchModal();
          await this.openNote(title, { newTab: openInNewTab });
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

    // Global Keyboard Shortcuts
    window.addEventListener('keydown', e => {
      // Ctrl+O or Ctrl+K -> Quick Switcher
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'o' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        if (this.searchModal.classList.contains('hidden')) {
          this.openSearchModal();
        } else {
          this.closeSearchModal();
        }
        return;
      }

      // Ctrl+E -> Toggle View/Edit
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        this.toggleViewMode();
        return;
      }

      // Ctrl+\ -> Toggle Left / Right Sidebar
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        if (e.shiftKey) {
          this.toggleRightSidebar();
        } else {
          this.toggleLeftSidebar();
        }
        return;
      }

      // Alt+Left or Ctrl+[ -> Back
      if ((e.altKey && e.key === 'ArrowLeft') || ((e.ctrlKey || e.metaKey) && e.key === '[')) {
        e.preventDefault();
        this.navigateBack();
        return;
      }

      // Alt+Right or Ctrl+] -> Forward
      if ((e.altKey && e.key === 'ArrowRight') || ((e.ctrlKey || e.metaKey) && e.key === ']')) {
        e.preventDefault();
        this.navigateForward();
        return;
      }

      // Escape -> close modal / context menu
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
