// Zen Notes - Main Application Logic, Tauri v2 Disk Storage & Wikilink/Backlink Engine

class ZenApp {
  constructor() {
    this.notes = {};
    this.openTabs = [];
    this.activeNote = null;
    this.isEditMode = true;
    this.graph = null;

    this.isTauri = this.detectTauri();
    this.vaultDir = null;
    this.saveTimers = new Map();
    this.pendingSaves = new Map();
    this.vaultUnlisten = null;
    this.isSyncingVault = false;
    this.syncQueued = false;

    this.initElements();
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

  initElements() {
    this.fileListEl = document.getElementById('file-list');
    this.tabsContainerEl = document.getElementById('tabs-container');
    this.editorContainer = document.getElementById('markdown-editor');
    this.markdownInput = new LivePreviewEditor(this.editorContainer, {
      onInput: () => this.saveCurrentNote(),
      onOpenWikilink: target => this.openNote(target)
    });
    this.markdownOutput = document.getElementById('markdown-output');
    this.editorView = document.getElementById('editor-view');
    this.renderedView = document.getElementById('rendered-view');
    this.graphViewPanel = document.getElementById('graph-view-panel');

    this.outgoingListEl = document.getElementById('outgoing-links-list');
    this.backlinksListEl = document.getElementById('backlinks-list');
    this.noteTagsListEl = document.getElementById('note-tags-list');
    this.globalTagsEl = document.getElementById('tags-cloud');

    this.searchModal = document.getElementById('search-modal-backdrop');
    this.searchInput = document.getElementById('modal-search-input');
    this.searchResultsEl = document.getElementById('search-results-list');

    this.statusFilename = document.getElementById('status-filename');
    this.statusWords = document.getElementById('status-words');
    this.statusChars = document.getElementById('status-chars');
    this.statusTime = document.getElementById('status-time');

    this.vaultLabel = document.getElementById('vault-label');
    this.chooseVaultBtn = document.getElementById('choose-vault-btn');

    this.leftSidebar = document.getElementById('left-sidebar');
    this.rightSidebar = document.getElementById('right-sidebar');
    this.modeToggleBtn = document.getElementById('mode-toggle-btn');
    this.modeIcon = document.getElementById('mode-icon');
    this.modeText = document.getElementById('mode-text');
  }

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

    this.renderFileList();
    this.renderTabs();
    if (this.openTabs.length > 0) {
      this.openNote(this.openTabs[0]);
    }
  }

  loadBrowserVault() {
    try {
      const raw = localStorage.getItem('zen_notes_browser_vault');
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.notes !== 'object') return false;

      this.notes = parsed.notes;
      this.openTabs = Array.isArray(parsed.openTabs)
        ? parsed.openTabs.filter(t => Boolean(this.notes[t]))
        : Object.keys(this.notes).slice(0, 2);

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
          openTabs: this.openTabs
        })
      );
    } catch (err) {
      console.warn('Could not persist browser vault to localStorage:', err);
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

    let metadataList = await this.invoke('list_vault_notes', { vaultDir });

    // Seed an empty vault on first launch so the user has an immediate starting note
    if (metadataList.length === 0 && !localStorage.getItem('zen_notes_vault_seeded')) {
      const today = this.getTodayDateString();
      const welcomeTitle = 'Welcome to Zen Notes';
      const welcomeContent = `# Welcome to Zen Notes\n\nYour notes are saved directly as Markdown (\`.md\`) files in:\n\`${vaultDir}\`\n\n### Core Features Available:\n- **Instant Wikilinks**: Jump between notes using [[Daily ${today}]].\n- **Zero-Fatigue Notes**: Click **New Note** to immediately start writing without naming fatigue.\n- **Interactive Graph**: Press the **Graph** button to see your knowledge network.\n- **Backlink Detection**: Check the right sidebar to see which notes link to each other.\n\n#zen #productivity\n`;
      const filePath = await this.invoke('create_note', { vaultDir, title: welcomeTitle });
      await this.invoke('save_note', { filePath, content: welcomeContent });
      localStorage.setItem('zen_notes_vault_seeded', '1');
      metadataList = await this.invoke('list_vault_notes', { vaultDir });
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
            modified: meta.modified,
            content,
            outlinks,
            backlinks: [],
            tags
          };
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

    this.renderFileList();
    this.renderTabs();

    if (this.openTabs.length > 0) {
      await this.openNote(this.openTabs[0]);
    } else {
      this.markdownInput.value = '';
      this.statusFilename.textContent = 'No note open';
      this.statusWords.textContent = '0 words';
      this.statusChars.textContent = '0 chars';
      if (this.statusTime) this.statusTime.textContent = 'Vault empty';
      this.renderRightSidebar();
    }

    await this.startVaultWatcher(vaultDir);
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
      const metadataList = await this.invoke('list_vault_notes', { vaultDir: this.vaultDir });
      const diskByTitle = new Map(metadataList.map(meta => [meta.title, meta]));
      let changed = false;
      let activeNoteModifiedExternally = false;

      // Remove notes deleted externally
      for (const existingTitle of Object.keys(this.notes)) {
        if (!diskByTitle.has(existingTitle) && !this.pendingSaves.has(existingTitle)) {
          delete this.notes[existingTitle];
          changed = true;
        }
      }

      // Add newly created notes or reload externally modified notes
      await Promise.all(
        metadataList.map(async meta => {
          const existing = this.notes[meta.title];
          if (this.pendingSaves.has(meta.title)) {
            return;
          }

          if (!existing || existing.filePath !== meta.file_path || existing.modified !== meta.modified) {
            try {
              const content = await this.invoke('read_note', { filePath: meta.file_path });
              if (!existing || existing.content !== content || existing.filePath !== meta.file_path) {
                const { outlinks, tags } = this.parseMetadata(content);
                this.notes[meta.title] = {
                  title: meta.title,
                  filePath: meta.file_path,
                  modified: meta.modified,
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
        } else {
          this.markdownInput.value = '';
          this.statusFilename.textContent = 'No note open';
          this.statusWords.textContent = '0 words';
          this.statusChars.textContent = '0 chars';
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
    this.notes = {
      'Welcome to Zen Notes': {
        title: 'Welcome to Zen Notes',
        content: `# Welcome to Zen Notes\n\nA lightning-fast, high-contrast note-taking app crafted for Arch Linux.\n\n### Core Features Available:\n- **Instant Wikilinks**: Jump between notes using [[Architecture Overview]] or [[Daily ${today}]].\n- **Zero-Fatigue Notes**: Click **New Note** to immediately start writing without naming fatigue.\n- **Interactive Graph**: Press the **Graph** button to see your knowledge network.\n- **Backlink Detection**: Check the right sidebar to see which notes link to each other.\n\n### Keyboard Shortcuts:\n- \`Ctrl+O\` or \`Ctrl+K\`: Centered quick-switcher & vault search\n- \`Ctrl+E\`: Toggle Edit / Rendered View\n- \`Ctrl+\\\`: Toggle Left Sidebar\n- \`Ctrl+Shift+\\\`: Toggle Right Sidebar\n\n#zen #productivity #archlinux\n`,
        outlinks: ['Architecture Overview', `Daily ${today}`],
        backlinks: [],
        tags: ['#zen', '#productivity', '#archlinux']
      },
      'Architecture Overview': {
        title: 'Architecture Overview',
        content: `# Architecture Overview\n\nUnlike Obsidian which bundles a 24MB ASAR with Chromium and WebGL overhead, Zen Notes is built for maximum responsiveness on dual-core hardware.\n\n- [[Welcome to Zen Notes]]\n- [[Hardware Optimization]]\n\n#architecture #performance`,
        outlinks: ['Welcome to Zen Notes', 'Hardware Optimization'],
        backlinks: ['Welcome to Zen Notes'],
        tags: ['#architecture', '#performance']
      },
      'Hardware Optimization': {
        title: 'Hardware Optimization',
        content: `# Hardware Optimization\n\nTuned for **1366x768** WLED TN panel:\n- Pitch black background (\`#000000\`) prevents backlight glow bleed.\n- High-contrast crisp white typography for effortless readability.\n- Zero unnecessary background polling or CPU churn.\n\nBack to [[Architecture Overview]]\n\n#hardware #display`,
        outlinks: ['Architecture Overview'],
        backlinks: ['Architecture Overview'],
        tags: ['#hardware', '#display']
      },
      [`Daily ${today}`]: {
        title: `Daily ${today}`,
        content: `# Daily Note — ${today}\n\n## Tasks for today\n- [ ] Explore Zen Notes\n- [ ] Link notes together with [[Welcome to Zen Notes]]\n\n## Quick Log\n- App created with custom dark palette\n\n#daily`,
        outlinks: ['Welcome to Zen Notes'],
        backlinks: ['Welcome to Zen Notes'],
        tags: ['#daily']
      }
    };

    this.openTabs = ['Welcome to Zen Notes', `Daily ${today}`];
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

  // Parses [[wikilinks]] and #tags
  parseMetadata(content) {
    const wikilinkRegex = /\[\[(.*?)\]\]/g;
    const tagRegex = /(?:^|\s)(#[a-zA-Z0-9_\-]+)/g;

    const outlinks = [];
    let match;
    while ((match = wikilinkRegex.exec(content)) !== null) {
      const link = match[1].split('|')[0].trim();
      if (!outlinks.includes(link)) outlinks.push(link);
    }

    const tags = [];
    while ((match = tagRegex.exec(content)) !== null) {
      const tag = match[1].trim();
      if (!tags.includes(tag)) tags.push(tag);
    }

    return { outlinks, tags };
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

  renderFileList() {
    this.fileListEl.innerHTML = '';
    for (const title of Object.keys(this.notes)) {
      const li = document.createElement('li');
      li.className = `tree-item ${this.activeNote === title ? 'active' : ''}`;
      li.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span>${title}</span>
      `;
      li.addEventListener('click', () => this.openNote(title));
      this.fileListEl.appendChild(li);
    }

    this.renderGlobalTags();
  }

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
        <span>${title}</span>
        <span class="tab-close" title="Close tab">×</span>
      `;

      tab.addEventListener('click', e => {
        if (e.target.classList.contains('tab-close')) {
          this.closeTab(title);
        } else {
          this.openNote(title);
        }
      });
      this.tabsContainerEl.appendChild(tab);
    }
  }

  async openNote(title, initialContent = null) {
    if (!title) return;

    if (!this.notes[title]) {
      const content = initialContent ?? `# ${title}\n\nStart writing here...\n`;
      const { outlinks, tags } = this.parseMetadata(content);

      if (this.isTauri && this.vaultDir) {
        try {
          const filePath = await this.invoke('create_note', {
            vaultDir: this.vaultDir,
            title
          });
          await this.invoke('save_note', { filePath, content });
          this.notes[title] = {
            title,
            filePath,
            content,
            outlinks,
            backlinks: [],
            tags
          };
        } catch (err) {
          console.error(`Failed to create note '${title}' on disk:`, err);
          return;
        }
      } else {
        this.notes[title] = {
          title,
          content,
          outlinks,
          backlinks: [],
          tags
        };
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

    if (!this.openTabs.includes(title)) {
      this.openTabs.push(title);
    }

    this.activeNote = title;
    this.markdownInput.value = this.notes[title].content;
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
        this.openNote(this.activeNote);
      } else {
        this.markdownInput.value = '';
        this.statusFilename.textContent = 'No note open';
        this.statusWords.textContent = '0 words';
        this.statusChars.textContent = '0 chars';
        this.renderRightSidebar();
      }
    }
    this.renderTabs();
    if (!this.isTauri) {
      this.persistBrowserVault();
    }
  }

  saveCurrentNote() {
    if (!this.activeNote || !this.notes[this.activeNote]) return;
    const title = this.activeNote;
    const note = this.notes[title];
    const content = this.markdownInput.value;
    note.content = content;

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

  renderRightSidebar() {
    if (!this.activeNote || !this.notes[this.activeNote]) {
      this.outgoingListEl.innerHTML = '<li class="empty-state">No links in note</li>';
      this.backlinksListEl.innerHTML = '<li class="empty-state">No backlinks yet</li>';
      this.noteTagsListEl.innerHTML = '<span class="empty-state">No tags</span>';
      return;
    }

    const note = this.notes[this.activeNote];

    // Outgoing
    this.outgoingListEl.innerHTML = '';
    if (note.outlinks.length === 0) {
      this.outgoingListEl.innerHTML = '<li class="empty-state">No links in note</li>';
    } else {
      for (const target of note.outlinks) {
        const li = document.createElement('li');
        li.className = 'link-item';
        li.innerHTML = `→ <span>${target}</span>`;
        li.addEventListener('click', () => this.openNote(target));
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
        li.innerHTML = `← <span>${source}</span>`;
        li.addEventListener('click', () => this.openNote(source));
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

  renderMarkdown() {
    const raw = this.markdownInput.value;
    let html = raw;

    // Headings
    html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
    html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
    html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');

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
      return `<span class="wikilink" data-target="${target}">[[${label}]]</span>`;
    });

    // Paragraphs
    html = html.replace(/\n\n/g, '</p><p>');

    this.markdownOutput.innerHTML = `<p>${html}</p>`;

    // Attach click events to rendered wikilinks
    this.markdownOutput.querySelectorAll('.wikilink').forEach(el => {
      el.addEventListener('click', () => {
        const target = el.getAttribute('data-target');
        this.openNote(target);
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
    this.graphViewPanel.classList.remove('hidden');

    if (!this.graph) {
      const canvas = document.getElementById('graph-canvas');
      this.graph = new KnowledgeGraph(canvas);
      this.graph.onSelectNode = title => {
        this.openNote(title);
      };
    }
    this.graph.setData(this.notes);
    this.graph.resize();
  }

  hideGraph() {
    this.graphViewPanel.classList.add('hidden');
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

    this.statusFilename.textContent = this.activeNote;
    this.statusWords.textContent = `${words} words`;
    this.statusChars.textContent = `${chars} chars`;
  }

  // Centered Hover Search / Quick Switcher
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
      return title.toLowerCase().includes(q) || note.content.toLowerCase().includes(q);
    });

    if (results.length === 0) {
      this.searchResultsEl.innerHTML = '<li class="empty-state">No matching notes found. Press Enter to create.</li>';
      return;
    }

    results.forEach((title, i) => {
      const li = document.createElement('li');
      li.className = `search-item ${i === 0 ? 'selected' : ''}`;
      const preview = this.notes[title].content.replace(/#|\*|`|\[\[|\]\]/g, '').slice(0, 60);
      li.innerHTML = `
        <span class="search-item-title">${title}</span>
        <span class="search-item-preview">${preview}...</span>
      `;
      li.addEventListener('click', () => {
        this.closeSearchModal();
        this.openNote(title);
      });
      this.searchResultsEl.appendChild(li);
    });
  }

  initEvents() {
    // Choose Local Vault Folder (Tauri)
    if (this.chooseVaultBtn) {
      this.chooseVaultBtn.addEventListener('click', () => this.chooseVaultFolder());
    }

    // Daily Note Button
    document.getElementById('daily-note-btn').addEventListener('click', async () => {
      const today = this.getTodayDateString();
      const dailyTitle = `Daily ${today}`;
      const template = `# Daily Note — ${today}\n\n## Tasks\n- [ ] \n\n## Notes\n\n#daily`;
      await this.openNote(dailyTitle, template);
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

    // Search Trigger (Center Bar click)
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
        const selected = this.searchResultsEl.querySelector('.search-item.selected');
        if (selected) {
          const title = selected.querySelector('.search-item-title').textContent;
          this.closeSearchModal();
          await this.openNote(title);
        } else if (this.searchInput.value.trim()) {
          const newTitle = this.searchInput.value.trim();
          this.closeSearchModal();
          await this.openNote(newTitle);
        }
      } else if (e.key === 'Escape') {
        this.closeSearchModal();
      }
    });

    // Dismiss search modal on outside click
    this.searchModal.addEventListener('click', e => {
      if (e.target === this.searchModal) this.closeSearchModal();
    });

    // Sidebars toggles
    document.getElementById('toggle-left-sidebar-btn').addEventListener('click', () => {
      this.leftSidebar.classList.toggle('collapsed');
    });
    document.getElementById('toggle-right-sidebar-btn').addEventListener('click', () => {
      this.rightSidebar.classList.toggle('collapsed');
    });

    // Flush pending disk writes before window unloads
    window.addEventListener('beforeunload', () => {
      if (this.isTauri) {
        this.flushAllSaves();
      }
    });

    // Keyboard Shortcuts
    window.addEventListener('keydown', e => {
      // Ctrl+O or Ctrl+K -> Quick Switcher
      if ((e.ctrlKey || e.metaKey) && (e.key === 'o' || e.key === 'k')) {
        e.preventDefault();
        if (this.searchModal.classList.contains('hidden')) {
          this.openSearchModal();
        } else {
          this.closeSearchModal();
        }
      }
      // Ctrl+E -> Toggle View/Edit
      if ((e.ctrlKey || e.metaKey) && e.key === 'e') {
        e.preventDefault();
        this.toggleViewMode();
      }
      // Ctrl+\ -> Toggle Left Sidebar
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        if (e.shiftKey) {
          this.rightSidebar.classList.toggle('collapsed');
        } else {
          this.leftSidebar.classList.toggle('collapsed');
        }
      }
      // Escape -> close modal or graph
      if (e.key === 'Escape') {
        if (!this.searchModal.classList.contains('hidden')) {
          this.closeSearchModal();
        }
      }
    });
  }
}

// Launch app when DOM is ready
window.addEventListener('DOMContentLoaded', () => {
  window.app = new ZenApp();
});
