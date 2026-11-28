// Zen Notes v0.3 - Lightweight Live Preview Markdown Editor (Zero build steps)
// Designed for zero-lag, zero-stutter typing on low-spec hardware.

class LivePreviewEditor {
  constructor(containerEl, options = {}) {
    this.el = containerEl;
    this.onInput = options.onInput || null;
    this.onOpenWikilink = options.onOpenWikilink || null;
    this.onOpenExternalLink = options.onOpenExternalLink || null;
    this.getNoteTitles = options.getNoteTitles || (() => []);
    this.onPasteImage = options.onPasteImage || null;
    this.resolveAssetSrc = options.resolveAssetSrc || null;
    this.onSlashTemplate = options.onSlashTemplate || null;

    this._content = '';
    this._lines = [''];
    this._blockStates = [{ type: 'normal' }];
    this._activeStartLine = -1;
    this._activeEndLine = -1;
    this._isSyncing = false;
    this._isComposing = false;
    this._isPointerSelecting = false;

    // Lightweight Undo/Redo history
    this._history = [];
    this._historyIndex = -1;
    this._lastHistoryTime = 0;

    // Wikilink Autocomplete state
    this._acPopup = null;
    this._acMatches = [];
    this._acSelectedIndex = 0;
    this._acRange = null; // { line, startCol, endCol }

    // Slash Command Menu state
    this._slashPopup = null;
    this._slashMatches = [];
    this._slashSelectedIndex = 0;
    this._slashRange = null; // { line, startCol, endCol }

    this._initDOM();
    this._initAutocomplete();
    this._initEvents();
  }

  _initDOM() {
    this.el.setAttribute('contenteditable', 'true');
    this.el.setAttribute('spellcheck', 'false');
    this.el.setAttribute('role', 'textbox');
    this.el.setAttribute('aria-multiline', 'true');
    if (!this.el.classList.contains('lp-editor')) {
      this.el.classList.add('lp-editor');
    }
  }

  _initAutocomplete() {
    let popup = document.getElementById('wikilink-autocomplete');
    if (!popup) {
      popup = document.createElement('div');
      popup.id = 'wikilink-autocomplete';
      popup.className = 'wikilink-autocomplete hidden';
      document.body.appendChild(popup);
    }
    this._acPopup = popup;

    let slashPopup = document.getElementById('slash-command-menu');
    if (!slashPopup) {
      slashPopup = document.createElement('div');
      slashPopup.id = 'slash-command-menu';
      slashPopup.className = 'slash-command-menu hidden';
      document.body.appendChild(slashPopup);
    }
    this._slashPopup = slashPopup;
  }

  get value() {
    return this._content;
  }

  set value(newText) {
    const normalized = (newText || '').replace(/\r\n/g, '\n');
    this._content = normalized;
    this._lines = normalized.split('\n');
    this._blockStates = this._computeBlockStates(this._lines);
    this._activeStartLine = -1;
    this._activeEndLine = -1;
    this._hideAutocomplete();
    this._hideSlashMenu();
    this._resetHistory(normalized);
    this._renderAllLines();
  }

  focus() {
    this.el.focus();
    this._updateActiveLinesFromSelection();
  }

  // --- Public Editing Helpers (used by Context Menu & Shortcuts) ---

  getSelectedText() {
    const { start, end } = this.getSelectionOffsets();
    return this._content.slice(start, end);
  }

  insertAtCursor(text) {
    const { start, end } = this.getSelectionOffsets();
    this._spliceContent(start, end, text);
    this.el.focus();
  }

  wrapSelection(prefix, suffix = prefix, placeholder = '') {
    const { start, end } = this.getSelectionOffsets();
    const selected = this._content.slice(start, end);
    const inner = selected || placeholder;
    const inserted = `${prefix}${inner}${suffix}`;
    this._spliceContent(start, end, inserted);

    if (!selected && placeholder) {
      this.setSelectionOffsets(
        start + prefix.length,
        start + prefix.length + placeholder.length
      );
    } else if (!selected) {
      this.setSelectionOffsets(start + prefix.length, start + prefix.length);
    } else {
      this.setSelectionOffsets(start + inserted.length, start + inserted.length);
    }
    this.el.focus();
  }

  applyBlockFormat(formatType) {
    const prefixMap = {
      h1: '# ',
      h2: '## ',
      h3: '### ',
      bullet: '- ',
      checklist: '- [ ] ',
      blockquote: '> ',
      paragraph: ''
    };
    if (!(formatType in prefixMap)) return;

    const { start, end } = this.getSelectionOffsets();
    const { line: sLine } = this._globalToLineCol(start);
    const { line: eLine } = this._globalToLineCol(end);
    const startLine = Math.min(sLine, eLine);
    const endLine = Math.max(sLine, eLine);
    const nextPrefix = prefixMap[formatType];

    const updatedLines = [...this._lines];
    for (let i = startLine; i <= endLine; i++) {
      const raw = updatedLines[i] ?? '';
      const stripped = raw.replace(
        /^[ \t]*(?:#{1,6}\s+|-\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s?)/,
        ''
      );
      updatedLines[i] = nextPrefix + stripped;
    }

    const newContent = updatedLines.join('\n');
    this._content = newContent;
    this._lines = updatedLines;
    this._blockStates = this._computeBlockStates(this._lines);

    const selStart = this._lineColToGlobal(startLine, 0);
    const selEnd = this._lineColToGlobal(endLine, this._lines[endLine].length);

    this._activeStartLine = startLine;
    this._activeEndLine = endLine;

    this._isSyncing = true;
    this._renderAllLines();
    this.setSelectionOffsets(
      start === end ? selEnd : selStart,
      selEnd
    );
    this._isSyncing = false;

    this._pushHistory(newContent, selEnd, selEnd, true);
    this._emitInput();
    this.el.focus();
  }

  insertProgressCallout() {
    const { start, end } = this.getSelectionOffsets();
    if (start !== end) {
      const posA = this._globalToLineCol(Math.min(start, end));
      const posB = this._globalToLineCol(Math.max(start, end));
      const startLine = posA.line;
      const endLine = (posB.col === 0 && posB.line > startLine) ? posB.line - 1 : posB.line;
      const blockStart = this._lineColToGlobal(startLine, 0);
      const blockEnd = this._lineColToGlobal(endLine, (this._lines[endLine] ?? '').length);
      const selectedBlock = this._content.slice(blockStart, blockEnd);
      const wrapped = `> [!progress]\n${selectedBlock}\n> [!end]`;
      this._spliceContent(blockStart, blockEnd, wrapped);
      const cursorEnd = blockStart + wrapped.length;
      this.setSelectionOffsets(cursorEnd, cursorEnd);
      this.el.focus();
      return;
    }

    const template = '> [!progress]\n- [x] Completed task\n- [ ] Pending task\n> [!end]';
    const { line } = this._globalToLineCol(start);
    const lineText = this._lines[line] ?? '';
    const needsLeadingNewline =
      lineText.trim().length > 0 && start === this._lineColToGlobal(line, lineText.length);
    const insertText = (needsLeadingNewline ? '\n' : '') + template;
    this._spliceContent(start, end, insertText);
    this.el.focus();
  }

  // --- Undo / Redo ---

  _resetHistory(content) {
    this._history = [{ content, start: 0, end: 0 }];
    this._historyIndex = 0;
    this._lastHistoryTime = Date.now();
  }

  _pushHistory(content, start, end, force = false) {
    const now = Date.now();
    if (this._historyIndex < this._history.length - 1) {
      this._history = this._history.slice(0, this._historyIndex + 1);
    }

    const current = this._history[this._historyIndex];
    if (current && current.content === content) return;

    const shouldCoalesce =
      !force &&
      current &&
      now - this._lastHistoryTime < 450 &&
      Math.abs(content.length - current.content.length) <= 2 &&
      !content.slice(Math.max(0, start - 1), start + 1).includes('\n');

    if (shouldCoalesce) {
      this._history[this._historyIndex] = { content, start, end };
    } else {
      this._history.push({ content, start, end });
      if (this._history.length > 100) {
        this._history.shift();
      }
      this._historyIndex = this._history.length - 1;
    }
    this._lastHistoryTime = now;
  }

  undo() {
    if (this._historyIndex <= 0) return;
    this._historyIndex--;
    const snap = this._history[this._historyIndex];
    this._applySnapshot(snap);
  }

  redo() {
    if (this._historyIndex >= this._history.length - 1) return;
    this._historyIndex++;
    const snap = this._history[this._historyIndex];
    this._applySnapshot(snap);
  }

  _applySnapshot(snap) {
    this._isSyncing = true;
    this._content = snap.content;
    this._lines = snap.content.split('\n');
    this._blockStates = this._computeBlockStates(this._lines);

    const { line: startLine } = this._globalToLineCol(snap.start);
    const { line: endLine } = this._globalToLineCol(snap.end);
    this._activeStartLine = Math.min(startLine, endLine);
    this._activeEndLine = Math.max(startLine, endLine);

    this._renderAllLines();
    this.setSelectionOffsets(snap.start, snap.end);
    this._isSyncing = false;
    this._hideAutocomplete();
    this._emitInput();
  }

  _emitInput() {
    if (this.onInput) {
      this.onInput(this._content);
    }
  }

  // Compute block states (fenced code, progress callouts, markdown tables) in O(N)
  _computeBlockStates(lines) {
    const states = new Array(lines.length);
    let inCode = false;
    let lang = '';
    let inProgress = false;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();

      if (trimmed.startsWith('```')) {
        if (!inCode) {
          inCode = true;
          lang = trimmed.slice(3).trim();
          states[i] = { type: 'code-fence-open', lang };
        } else {
          inCode = false;
          states[i] = { type: 'code-fence-close', lang };
          lang = '';
        }
        continue;
      }

      if (inCode) {
        states[i] = { type: 'code-body', lang };
        continue;
      }

      if (/^>\s*\[!progress\]/i.test(trimmed)) {
        inProgress = true;
        states[i] = { type: 'progress-open' };
        continue;
      }

      if (inProgress && /^>\s*\[!end\]/i.test(trimmed)) {
        inProgress = false;
        states[i] = { type: 'progress-close' };
        continue;
      }

      // Markdown table detection: pipe row
      if (/^\|.*\|$/.test(trimmed)) {
        if (/^\|[\s:|-]+\|$/.test(trimmed) && trimmed.includes('-')) {
          states[i] = { type: 'table-sep', inProgress };
        } else {
          states[i] = { type: 'table-row', inProgress };
        }
        continue;
      }

      states[i] = { type: 'normal', inProgress };
    }
    return states;
  }

  _isLineActive(index) {
    return index >= this._activeStartLine && index <= this._activeEndLine;
  }

  _renderAllLines() {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this._lines.length; i++) {
      frag.appendChild(this._createLineElement(i));
    }
    this.el.innerHTML = '';
    this.el.appendChild(frag);
    this._updateEmptyClass();
  }

  _updateEmptyClass() {
    if (this._content.length === 0) {
      this.el.classList.add('is-empty');
    } else {
      this.el.classList.remove('is-empty');
    }
  }

  _createLineElement(index) {
    const div = document.createElement('div');
    if (this._isLineActive(index)) {
      this._populateActivePlainLine(div, index);
    } else {
      this._populateLineElement(div, index);
    }
    return div;
  }

  // Compute CSS classes for a line without touching its childNodes
  _computeLineClassName(index, isActive) {
    const raw = this._lines[index] ?? '';
    const state = this._blockStates[index] || { type: 'normal' };
    const classes = ['lp-line'];
    if (isActive) classes.push('lp-line-active');
    if (state.inProgress) classes.push('lp-progress-body');

    if (state.type === 'code-fence-open') {
      classes.push('lp-code-fence', 'lp-code-fence-open');
    } else if (state.type === 'code-fence-close') {
      classes.push('lp-code-fence', 'lp-code-fence-close');
    } else if (state.type === 'code-body') {
      classes.push('lp-code-body');
    } else if (state.type === 'progress-open') {
      classes.push('lp-callout-header');
    } else if (state.type === 'progress-close') {
      classes.push('lp-callout-end');
    } else if (state.type === 'table-sep') {
      classes.push('lp-table-line', 'lp-table-sep');
    } else if (state.type === 'table-row') {
      classes.push('lp-table-line');
    } else if (raw.length > 0) {
      const headingMatch = raw.match(/^(#{1,6})(\s+)(.*)$/);
      if (headingMatch) {
        classes.push('lp-heading', `lp-h${headingMatch[1].length}`);
      } else if (/^(\s*>\s?)(.*)$/.test(raw)) {
        classes.push('lp-blockquote');
      } else if (/^([ \t]*-\s+\[)([ xX])(\]\s+)(.*)$/.test(raw)) {
        const m = raw.match(/^([ \t]*-\s+\[)([ xX])(\]\s+)(.*)$/);
        classes.push('lp-task-line');
        if (m && m[2].toLowerCase() === 'x') classes.push('lp-task-checked');
      } else if (/^([ \t]*)([-*+])(\s+)(.*)$/.test(raw)) {
        classes.push('lp-list-line');
      } else if (/^([ \t]*)(\d+\.\s+)(.*)$/.test(raw)) {
        classes.push('lp-ol-line');
      } else if (/^\s*(?:---+|===+|\*\*\*+)\s*$/.test(raw)) {
        classes.push('lp-hr');
      }
    }

    return classes.join(' ');
  }

  // Active line uses a single plain text node (or <br> if empty) so native typing NEVER fights DOM re-renders
  _populateActivePlainLine(div, index) {
    const raw = this._lines[index] ?? '';
    const state = this._blockStates[index] || { type: 'normal' };
    div.className = this._computeLineClassName(index, true);
    div.dataset.line = String(index);
    if (state.type === 'code-fence-open' && state.lang) {
      div.dataset.lang = state.lang;
    } else {
      delete div.dataset.lang;
    }
    if (raw.length === 0) {
      div.innerHTML = '<br>';
    } else {
      div.textContent = raw;
    }
  }

  _populateLineElement(div, index) {
    const raw = this._lines[index] ?? '';
    const state = this._blockStates[index] || { type: 'normal' };
    const isActive = this._isLineActive(index);

    div.className = this._computeLineClassName(index, isActive);
    div.dataset.line = String(index);

    // Fenced Code Block lines
    if (state.type === 'code-fence-open') {
      if (state.lang) div.dataset.lang = state.lang;
      else delete div.dataset.lang;
      if (raw.length === 0) {
        div.innerHTML = '<br>';
      } else {
        const match = raw.match(/^(\s*```)(.*)$/);
        if (match) {
          const [, ticks, rest] = match;
          div.innerHTML = `<span class="lp-syntax">${this._escapeHtml(ticks)}</span><span class="lp-code-lang">${this._escapeHtml(rest)}</span>`;
        } else {
          div.textContent = raw;
        }
      }
      return;
    }

    if (state.type === 'code-fence-close') {
      delete div.dataset.lang;
      div.innerHTML = `<span class="lp-syntax">${this._escapeHtml(raw)}</span>`;
      return;
    }

    if (state.type === 'code-body') {
      delete div.dataset.lang;
      if (raw.length === 0) {
        div.innerHTML = '<br>';
      } else {
        div.textContent = raw;
      }
      return;
    }

    delete div.dataset.lang;

    if (raw.length === 0) {
      div.innerHTML = '<br>';
      return;
    }

    if (state.type === 'progress-open' || state.type === 'progress-close') {
      div.innerHTML = `<span class="lp-syntax">${this._escapeHtml(raw)}</span>`;
      return;
    }

    if (state.type === 'table-sep' || state.type === 'table-row') {
      // Clean monospace pipe formatting
      const parts = raw.split('|');
      let html = '';
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) html += '<span class="lp-table-pipe">|</span>';
        html += this._renderInlineMarkdown(parts[p]);
      }
      div.innerHTML = html;
      return;
    }

    // Headings: # through ######
    const headingMatch = raw.match(/^(#{1,6})(\s+)(.*)$/);
    if (headingMatch) {
      const [, hashes, space, body] = headingMatch;
      div.innerHTML =
        `<span class="lp-syntax lp-heading-mark">${this._escapeHtml(hashes + space)}</span>` +
        this._renderInlineMarkdown(body);
      return;
    }

    // Blockquote: > text
    const quoteMatch = raw.match(/^(\s*>\s?)(.*)$/);
    if (quoteMatch) {
      const [, prefix, body] = quoteMatch;
      div.innerHTML =
        `<span class="lp-syntax lp-quote-mark">${this._escapeHtml(prefix)}</span>` +
        this._renderInlineMarkdown(body);
      return;
    }

    // Task list item: - [ ] text or - [x] text
    const taskMatch = raw.match(/^([ \t]*-\s+\[)([ xX])(\]\s+)(.*)$/);
    if (taskMatch) {
      const [, pre, checkChar, post, body] = taskMatch;
      const isChecked = checkChar.toLowerCase() === 'x';
      div.innerHTML =
        `<span class="lp-task-prefix" data-checked="${isChecked}"><span class="lp-syntax">${this._escapeHtml(pre + checkChar + post)}</span></span>` +
        `<span class="lp-task-body">${this._renderInlineMarkdown(body)}</span>`;
      return;
    }

    // Unordered list item: - text or * text
    const listMatch = raw.match(/^([ \t]*)([-*+])(\s+)(.*)$/);
    if (listMatch) {
      const [, indent, bullet, space] = listMatch;
      const body = listMatch[4];
      div.innerHTML =
        `<span class="lp-list-indent">${this._escapeHtml(indent)}</span>` +
        `<span class="lp-list-bullet"><span class="lp-syntax">${this._escapeHtml(bullet + space)}</span></span>` +
        this._renderInlineMarkdown(body);
      return;
    }

    // Ordered list item: 1. text
    const olMatch = raw.match(/^([ \t]*)(\d+\.\s+)(.*)$/);
    if (olMatch) {
      const [, indent, numMark, body] = olMatch;
      div.innerHTML =
        `<span class="lp-ol-indent">${this._escapeHtml(indent)}</span>` +
        `<span class="lp-ol-num">${this._escapeHtml(numMark)}</span>` +
        this._renderInlineMarkdown(body);
      return;
    }

    // Horizontal rule: --- or ***
    if (/^\s*(?:---+|===+|\*\*\*+)\s*$/.test(raw)) {
      div.innerHTML = `<span class="lp-syntax">${this._escapeHtml(raw)}</span>`;
      return;
    }

    // Standard paragraph line
    div.innerHTML = this._renderInlineMarkdown(raw);
  }

  // Inline markdown tokenizer: preserves exact character-for-character textContent!
  _renderInlineMarkdown(text) {
    if (!text) return '';

    const tokenRegex =
      /(`[^`]+`)|(!\[[^\]]*\]\([^)]+\))|(\[[^\]\n]+\]\((?:[^()\s\n]+|\([^()\s\n]*\))+\))|(\[\[[^\]]+\]\])|(\*\*\*[^*]+?\*\*\*)|(\*\*[^*]+?\*\*|__[^_]+?__)|(~~[^~]+?~~)|(\*[^*\s][^*]*?\*|\*[^*\s]\*|(?:^|(?<=\s))_[^_\s][^_]*?_(?=\s|$|[.,!?;:]))|((?:^|(?<=\s))#[a-zA-Z0-9_\-]+)/g;

    let result = '';
    let lastIndex = 0;
    let match;

    while ((match = tokenRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        result += this._escapeHtml(text.slice(lastIndex, match.index));
      }

      const full = match[0];

      if (match[1]) {
        const inner = full.slice(1, -1);
        result +=
          `<span class="lp-inline-code">` +
          `<span class="lp-syntax">\`</span>` +
          `${this._escapeHtml(inner)}` +
          `<span class="lp-syntax">\`</span>` +
          `</span>`;
      } else if (match[2]) {
        const imgMatch = full.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
        const alt = imgMatch ? imgMatch[1] : 'image';
        const imgPath = imgMatch ? imgMatch[2] : '';
        const resolved = this.resolveAssetSrc ? this.resolveAssetSrc(imgPath) : '';
        const thumbHtml = resolved
          ? `<img class="lp-inline-thumb" src="${this._escapeAttr(resolved)}" alt="${this._escapeAttr(alt)}">`
          : '';
        result +=
          `<span class="lp-image-token">` +
          `<span class="lp-syntax">![${this._escapeHtml(alt)}](</span>` +
          `<span class="lp-image-badge"><svg class="lp-inline-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg> ${this._escapeHtml(alt || imgPath)}</span>` +
          `${thumbHtml}` +
          `<span class="lp-syntax">${this._escapeHtml(imgPath)})</span>` +
          `</span>`;
      } else if (match[3]) {
        const linkMatch = full.match(/^\[([^\]]+)\]\((.+)\)$/);
        const label = linkMatch ? linkMatch[1] : full;
        const url = linkMatch ? linkMatch[2].trim() : '';
        if (/^https?:\/\//i.test(url)) {
          result +=
            `<span class="lp-link" data-href="${this._escapeAttr(url)}" title="${this._escapeAttr(url)}">` +
            `<span class="lp-syntax">[</span>` +
            `<span class="lp-link-text">${this._escapeHtml(label)}</span>` +
            `<span class="lp-syntax">](${this._escapeHtml(url)})</span>` +
            `</span>`;
        } else {
          result += this._escapeHtml(full);
        }
      } else if (match[4]) {
        const inner = full.slice(2, -2);
        const pipeIdx = inner.indexOf('|');
        if (pipeIdx !== -1) {
          const target = inner.slice(0, pipeIdx);
          const alias = inner.slice(pipeIdx + 1);
          result +=
            `<span class="lp-wikilink" data-target="${this._escapeAttr(target.trim())}">` +
            `<span class="lp-syntax">[[${this._escapeHtml(target)}|</span>` +
            `<span class="lp-wikilink-text">${this._escapeHtml(alias)}</span>` +
            `<span class="lp-syntax">]]</span>` +
            `</span>`;
        } else {
          result +=
            `<span class="lp-wikilink" data-target="${this._escapeAttr(inner.trim())}">` +
            `<span class="lp-syntax">[[</span>` +
            `<span class="lp-wikilink-text">${this._escapeHtml(inner)}</span>` +
            `<span class="lp-syntax">]]</span>` +
            `</span>`;
        }
      } else if (match[5]) {
        const inner = full.slice(3, -3);
        result +=
          `<span class="lp-bold lp-italic">` +
          `<span class="lp-syntax">***</span>` +
          `${this._renderInlineMarkdown(inner)}` +
          `<span class="lp-syntax">***</span>` +
          `</span>`;
      } else if (match[6]) {
        const marker = full.slice(0, 2);
        const inner = full.slice(2, -2);
        result +=
          `<span class="lp-bold">` +
          `<span class="lp-syntax">${this._escapeHtml(marker)}</span>` +
          `${this._renderInlineMarkdown(inner)}` +
          `<span class="lp-syntax">${this._escapeHtml(marker)}</span>` +
          `</span>`;
      } else if (match[7]) {
        const inner = full.slice(2, -2);
        result +=
          `<span class="lp-strike">` +
          `<span class="lp-syntax">~~</span>` +
          `${this._renderInlineMarkdown(inner)}` +
          `<span class="lp-syntax">~~</span>` +
          `</span>`;
      } else if (match[8]) {
        const marker = full[0];
        const inner = full.slice(1, -1);
        result +=
          `<span class="lp-italic">` +
          `<span class="lp-syntax">${this._escapeHtml(marker)}</span>` +
          `${this._renderInlineMarkdown(inner)}` +
          `<span class="lp-syntax">${this._escapeHtml(marker)}</span>` +
          `</span>`;
      } else if (match[9]) {
        const body = full.slice(1);
        const isHexColor =
          !/[a-zA-Z]/.test(body) ||
          /^(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8}|0{3,4}|[fF]{3,4}|(?:[0-9]+[a-fA-F]|[a-fA-F]+[0-9])[0-9a-fA-F]{1,2})$/.test(body);
        if (isHexColor) {
          result += this._escapeHtml(full);
        } else {
          result += `<span class="lp-tag">${this._escapeHtml(full)}</span>`;
        }
      }

      lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < text.length) {
      result += this._escapeHtml(text.slice(lastIndex));
    }

    return result;
  }

  _escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  _escapeAttr(str) {
    return this._escapeHtml(str).replace(/"/g, '&quot;');
  }

  // --- Selection & Offset Mapping ---

  _globalToLineCol(globalOffset) {
    let remaining = Math.max(0, globalOffset);
    for (let i = 0; i < this._lines.length; i++) {
      const len = this._lines[i].length;
      if (remaining <= len || i === this._lines.length - 1) {
        return { line: i, col: Math.min(remaining, len) };
      }
      remaining -= len + 1;
    }
    return { line: 0, col: 0 };
  }

  _lineColToGlobal(lineIndex, col) {
    let offset = 0;
    const clampedLine = Math.max(0, Math.min(lineIndex, this._lines.length - 1));
    for (let i = 0; i < clampedLine; i++) {
      offset += this._lines[i].length + 1;
    }
    return offset + Math.max(0, Math.min(col, this._lines[clampedLine].length));
  }

  _findLineElement(node) {
    let curr = node;
    while (curr && curr !== this.el) {
      if (curr.nodeType === Node.ELEMENT_NODE && curr.classList.contains('lp-line')) {
        return curr;
      }
      curr = curr.parentNode;
    }
    return null;
  }

  _getLineOffsetFromDomPoint(lineEl, targetNode, targetOffset) {
    if (targetNode === lineEl) {
      let count = 0;
      for (let i = 0; i < Math.min(targetOffset, lineEl.childNodes.length); i++) {
        count += lineEl.childNodes[i].textContent.length;
      }
      return count;
    }

    let total = 0;
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node === targetNode) {
        if (node.nodeType === Node.TEXT_NODE) {
          return total + Math.min(targetOffset, node.textContent.length);
        }
        let sub = 0;
        for (let i = 0; i < Math.min(targetOffset, node.childNodes.length); i++) {
          sub += node.childNodes[i].textContent.length;
        }
        return total + sub;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        total += node.textContent.length;
      }
    }
    return total;
  }

  getSelectionOffsets() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      return { start: 0, end: 0, isBackward: false };
    }
    const range = sel.getRangeAt(0);
    if (!this.el.contains(range.startContainer) || !this.el.contains(range.endContainer)) {
      return { start: 0, end: 0, isBackward: false };
    }

    const start = this._domPointToGlobal(range.startContainer, range.startOffset);
    const end = range.collapsed ? start : this._domPointToGlobal(range.endContainer, range.endOffset);
    let isBackward = false;
    if (!range.collapsed && sel.anchorNode && sel.focusNode && this.el.contains(sel.anchorNode) && this.el.contains(sel.focusNode)) {
      const anchorOff = this._domPointToGlobal(sel.anchorNode, sel.anchorOffset);
      const focusOff = this._domPointToGlobal(sel.focusNode, sel.focusOffset);
      isBackward = anchorOff > focusOff;
    }
    return { start, end, isBackward };
  }

  _domPointToGlobal(node, offset) {
    if (node === this.el) {
      const idx = Math.min(offset, this._lines.length - 1);
      if (offset >= this.el.children.length) {
        return this._content.length;
      }
      return this._lineColToGlobal(idx, 0);
    }

    const lineEl = this._findLineElement(node);
    if (!lineEl) return 0;

    const lineIndex = Array.prototype.indexOf.call(this.el.children, lineEl);
    if (lineIndex === -1) return 0;

    const col = this._getLineOffsetFromDomPoint(lineEl, node, offset);
    return this._lineColToGlobal(lineIndex, col);
  }

  setSelectionOffsets(start, end = start, isBackward = false) {
    const sel = window.getSelection();
    if (!sel) return;

    const startPt = this._globalToDomPoint(start);
    const endPt = start === end ? startPt : this._globalToDomPoint(end);
    if (!startPt || !endPt) return;

    if (isBackward && start !== end && typeof sel.setBaseAndExtent === 'function') {
      sel.setBaseAndExtent(endPt.node, endPt.offset, startPt.node, startPt.offset);
      return;
    }

    const range = document.createRange();
    range.setStart(startPt.node, startPt.offset);
    range.setEnd(endPt.node, endPt.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  _globalToDomPoint(globalOffset) {
    const { line, col } = this._globalToLineCol(globalOffset);
    const lineEl = this.el.children[line];
    if (!lineEl) return null;

    const lineText = this._lines[line] || '';
    if (lineText.length === 0) {
      return { node: lineEl, offset: 0 };
    }

    let remaining = col;
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let textNode;
    let lastTextNode = null;

    while ((textNode = walker.nextNode())) {
      lastTextNode = textNode;
      const len = textNode.textContent.length;
      if (remaining <= len) {
        return { node: textNode, offset: remaining };
      }
      remaining -= len;
    }

    if (lastTextNode) {
      return { node: lastTextNode, offset: lastTextNode.textContent.length };
    }
    return { node: lineEl, offset: 0 };
  }

  // --- Active Line Rule (Only re-renders lines on line-change, NEVER while typing) ---

  _updateActiveLinesFromSelection() {
    if (this._isSyncing || this._isComposing || this._isPointerSelecting) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const range = sel.getRangeAt(0);
    if (!this.el.contains(range.startContainer) || !this.el.contains(range.endContainer)) return;

    const startLineEl =
      range.startContainer === this.el
        ? this.el.children[Math.min(range.startOffset, Math.max(0, this.el.children.length - 1))]
        : this._findLineElement(range.startContainer);
    const endLineEl =
      range.endContainer === this.el
        ? this.el.children[Math.min(Math.max(0, range.endOffset - 1), Math.max(0, this.el.children.length - 1))]
        : this._findLineElement(range.endContainer);

    if (!startLineEl || !endLineEl) return;

    const sIdx = Array.prototype.indexOf.call(this.el.children, startLineEl);
    const eIdx = Array.prototype.indexOf.call(this.el.children, endLineEl);
    if (sIdx === -1 || eIdx === -1) return;

    const newStart = Math.min(sIdx, eIdx);
    const newEnd = Math.max(sIdx, eIdx);

    if (newStart === this._activeStartLine && newEnd === this._activeEndLine) {
      this._checkAutocomplete();
      this._checkSlashCommand();
      return;
    }

    const { start, end, isBackward } = this.getSelectionOffsets();
    const prevStart = this._activeStartLine;
    const prevEnd = this._activeEndLine;

    this._activeStartLine = newStart;
    this._activeEndLine = newEnd;

    this._isSyncing = true;
    // Conceal previously active lines
    if (prevStart !== -1) {
      for (let i = prevStart; i <= prevEnd; i++) {
        if (i < newStart || i > newEnd) {
          const el = this.el.children[i];
          if (el) this._populateLineElement(el, i);
        }
      }
    }
    // Reveal newly active lines as clean plain text (no nested spans to fight caret!)
    for (let i = newStart; i <= newEnd; i++) {
      if (i < prevStart || i > prevEnd || prevStart === -1) {
        const el = this.el.children[i];
        if (el) this._populateActivePlainLine(el, i);
      }
    }

    this.setSelectionOffsets(start, end, isBackward);
    this._isSyncing = false;
    this._checkAutocomplete();
    this._checkSlashCommand();
  }

  _spliceContent(start, end, insertText) {
    const newContent = this._content.slice(0, start) + insertText + this._content.slice(end);
    const newCursor = start + insertText.length;

    this._content = newContent;
    this._lines = newContent.split('\n');
    this._blockStates = this._computeBlockStates(this._lines);

    const { line } = this._globalToLineCol(newCursor);
    this._activeStartLine = line;
    this._activeEndLine = line;

    this._isSyncing = true;
    this._renderAllLines();
    this.setSelectionOffsets(newCursor, newCursor);
    this._isSyncing = false;

    this._pushHistory(newContent, newCursor, newCursor, insertText.includes('\n'));
    this._emitInput();
    this._checkAutocomplete();
    this._checkSlashCommand();
  }

  _handleDomInput() {
    if (this._isSyncing || this._isComposing) return;

    const { start, end } = this.getSelectionOffsets();

    // Read lines from DOM without destroying active line DOM
    const domLines = [];
    for (let i = 0; i < this.el.children.length; i++) {
      const child = this.el.children[i];
      if (child.nodeType === Node.ELEMENT_NODE) {
        domLines.push(child.textContent.replace(/\u00A0/g, ' '));
      }
    }
    if (domLines.length === 0) domLines.push('');

    const newContent = domLines.join('\n');
    if (newContent === this._content) {
      this._updateActiveLinesFromSelection();
      return;
    }

    const lineCountChanged = domLines.length !== this._lines.length;
    const prevStates = this._blockStates;

    this._content = newContent;
    this._lines = domLines;
    this._blockStates = this._computeBlockStates(this._lines);

    const { line: curStartLine } = this._globalToLineCol(start);
    const { line: curEndLine } = this._globalToLineCol(end);
    this._activeStartLine = Math.min(curStartLine, curEndLine);
    this._activeEndLine = Math.max(curStartLine, curEndLine);

    if (lineCountChanged) {
      // Only rebuild if browser natively split/merged lines unexpectedly
      this._isSyncing = true;
      this._renderAllLines();
      this.setSelectionOffsets(start, end);
      this._isSyncing = false;
    } else {
      // CRITICAL FIX: NEVER destroy or re-create DOM nodes of the active line(s)!
      // Only update className on active line(s) for visual cues (e.g., heading size),
      // and update non-active lines ONLY if a multi-line block state (code fence / progress) changed.
      for (let i = this._activeStartLine; i <= this._activeEndLine; i++) {
        const el = this.el.children[i];
        if (el) {
          const nextCls = this._computeLineClassName(i, true);
          if (el.className !== nextCls) el.className = nextCls;
        }
      }

      for (let i = 0; i < this._blockStates.length; i++) {
        if (i >= this._activeStartLine && i <= this._activeEndLine) continue;
        const prevT = prevStates[i]?.type;
        const nextT = this._blockStates[i]?.type;
        const prevP = prevStates[i]?.inProgress;
        const nextP = this._blockStates[i]?.inProgress;
        if (prevT !== nextT || prevP !== nextP) {
          const el = this.el.children[i];
          if (el) this._populateLineElement(el, i);
        }
      }
      this._updateEmptyClass();
    }

    this._pushHistory(newContent, start, end);
    this._emitInput();
    this._checkAutocomplete();
    this._checkSlashCommand();
  }

  // --- Wikilink Autocomplete ([[) ---

  _checkAutocomplete() {
    if (!this._acPopup || document.activeElement !== this.el) {
      this._hideAutocomplete();
      return;
    }

    const { start, end } = this.getSelectionOffsets();
    if (start !== end) {
      this._hideAutocomplete();
      return;
    }

    const { line, col } = this._globalToLineCol(start);
    const lineText = this._lines[line] ?? '';
    const beforeCursor = lineText.slice(0, col);
    const openIdx = beforeCursor.lastIndexOf('[[');

    if (openIdx === -1) {
      this._hideAutocomplete();
      return;
    }

    const between = beforeCursor.slice(openIdx + 2);
    if (between.includes(']]') || between.includes('|')) {
      this._hideAutocomplete();
      return;
    }

    const query = between;
    const allTitles = this.getNoteTitles() || [];
    const matches = this._fuzzyFilterTitles(allTitles, query);

    if (matches.length === 0) {
      this._hideAutocomplete();
      return;
    }

    this._acMatches = matches.slice(0, 10);
    this._acSelectedIndex = Math.min(this._acSelectedIndex, this._acMatches.length - 1);
    if (this._acSelectedIndex < 0) this._acSelectedIndex = 0;
    this._acRange = { line, startCol: openIdx, endCol: col };

    this._renderAutocompletePopup();
  }

  _fuzzyFilterTitles(titles, query) {
    const q = query.trim().toLowerCase();
    if (!q) return [...titles];

    const scored = [];
    for (const title of titles) {
      const lower = title.toLowerCase();
      if (lower.startsWith(q)) {
        scored.push({ title, score: 300 - title.length });
      } else if (lower.includes(q)) {
        scored.push({ title, score: 200 - lower.indexOf(q) });
      } else {
        // Fuzzy subsequence match
        let qi = 0;
        let lastMatch = -1;
        let gaps = 0;
        for (let ti = 0; ti < lower.length && qi < q.length; ti++) {
          if (lower[ti] === q[qi]) {
            if (lastMatch !== -1) gaps += ti - lastMatch - 1;
            lastMatch = ti;
            qi++;
          }
        }
        if (qi === q.length) {
          scored.push({ title, score: 100 - gaps });
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return scored.map(s => s.title);
  }

  _renderAutocompletePopup() {
    this._acPopup.innerHTML = '';
    this._acMatches.forEach((title, idx) => {
      const item = document.createElement('div');
      item.className = `wikilink-ac-item ${idx === this._acSelectedIndex ? 'selected' : ''}`;
      item.textContent = title;
      item.addEventListener('mousedown', e => {
        e.preventDefault();
        this._acceptAutocomplete(title);
      });
      this._acPopup.appendChild(item);
    });

    this._acPopup.classList.remove('hidden');

    // Position near caret
    const sel = window.getSelection();
    let rect = null;
    if (sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0).cloneRange();
      r.collapse(true);
      const rects = r.getClientRects();
      if (rects.length > 0) {
        rect = rects[0];
      } else {
        rect = r.getBoundingClientRect();
      }
    }
    if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
      const lineEl = this.el.children[this._acRange.line];
      if (lineEl) rect = lineEl.getBoundingClientRect();
    }

    if (rect) {
      const popupRect = this._acPopup.getBoundingClientRect();
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - popupRect.width - 12);
      let top = rect.bottom + 6;
      if (top + popupRect.height > window.innerHeight - 12) {
        top = Math.max(8, rect.top - popupRect.height - 6);
      }
      this._acPopup.style.left = `${left}px`;
      this._acPopup.style.top = `${top}px`;
    }
  }

  _acceptAutocomplete(selectedTitle) {
    if (!this._acRange) return;
    const { line, startCol, endCol } = this._acRange;
    const lineStartGlobal = this._lineColToGlobal(line, 0);
    const replaceStart = lineStartGlobal + startCol;
    let replaceEnd = lineStartGlobal + endCol;

    // Consume auto-closed ']]' if already right after cursor
    if (this._content.slice(replaceEnd, replaceEnd + 2) === ']]') {
      replaceEnd += 2;
    }

    this._hideAutocomplete();
    this._spliceContent(replaceStart, replaceEnd, `[[${selectedTitle}]]`);
    this.el.focus();
  }

  _hideAutocomplete() {
    if (this._acPopup) {
      this._acPopup.classList.add('hidden');
    }
    this._acMatches = [];
    this._acSelectedIndex = 0;
    this._acRange = null;
  }

  _isAutocompleteOpen() {
    return Boolean(this._acPopup && !this._acPopup.classList.contains('hidden') && this._acMatches.length > 0);
  }


  // --- Slash Commands (/) ---

  _getSlashCommands() {
    const today = new Date();
    const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return [
      { id: 'h1', label: 'Heading 1', hint: '# ', keywords: 'h1 heading 1 title', type: 'prefix', value: '# ' },
      { id: 'h2', label: 'Heading 2', hint: '## ', keywords: 'h2 heading 2 subtitle', type: 'prefix', value: '## ' },
      { id: 'h3', label: 'Heading 3', hint: '### ', keywords: 'h3 heading 3', type: 'prefix', value: '### ' },
      { id: 'bullet', label: 'Bullet List', hint: '- ', keywords: 'bullet list ul', type: 'prefix', value: '- ' },
      { id: 'checklist', label: 'Checklist', hint: '- [ ] ', keywords: 'todo task checklist checkbox', type: 'prefix', value: '- [ ] ' },
      {
        id: 'table',
        label: '3×3 Table',
        hint: '| Col |',
        keywords: 'table grid markdown',
        type: 'insert',
        value: '| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Cell 1 | Cell 2 | Cell 3 |\n| Cell 4 | Cell 5 | Cell 6 |'
      },
      {
        id: 'code',
        label: 'Code Block',
        hint: '```',
        keywords: 'code block fence',
        type: 'insert',
        value: '```\n\n```',
        cursorBack: 4
      },
      {
        id: 'progress',
        label: 'Progress Callout',
        hint: '[!progress]',
        keywords: 'progress callout tracker',
        type: 'action',
        onSelect: () => this.insertProgressCallout()
      },
      {
        id: 'template',
        label: 'Insert Template',
        hint: 'templates/',
        keywords: 'template meeting study guide snippet',
        type: 'action',
        onSelect: replaceStart => {
          if (this.onSlashTemplate) {
            this.onSlashTemplate(this, replaceStart);
          }
        }
      },
      {
        id: 'date',
        label: "Today's Date",
        hint: dateStr,
        keywords: 'date today time',
        type: 'insert',
        value: dateStr
      }
    ];
  }

  _checkSlashCommand() {
    if (!this._slashPopup || document.activeElement !== this.el || this._isAutocompleteOpen()) {
      this._hideSlashMenu();
      return;
    }

    const { start, end } = this.getSelectionOffsets();
    if (start !== end) {
      this._hideSlashMenu();
      return;
    }

    const { line, col } = this._globalToLineCol(start);
    const lineText = this._lines[line] ?? '';
    const beforeCursor = lineText.slice(0, col);
    const match = beforeCursor.match(/(?:^|\s)(\/([^\s/]*))$/);
    if (!match) {
      this._hideSlashMenu();
      return;
    }

    const fullSlash = match[1];
    const query = (match[2] || '').toLowerCase();
    const startCol = col - fullSlash.length;

    const commands = this._getSlashCommands().filter(cmd => {
      if (!query) return true;
      return (
        cmd.label.toLowerCase().includes(query) ||
        cmd.keywords.includes(query) ||
        cmd.id.includes(query)
      );
    });

    if (commands.length === 0) {
      this._hideSlashMenu();
      return;
    }

    this._slashMatches = commands;
    this._slashSelectedIndex = Math.min(this._slashSelectedIndex, commands.length - 1);
    if (this._slashSelectedIndex < 0) this._slashSelectedIndex = 0;
    this._slashRange = { line, startCol, endCol: col };

    this._renderSlashPopup();
  }

  _renderSlashPopup() {
    this._slashPopup.innerHTML = '';
    this._slashMatches.forEach((cmd, idx) => {
      const item = document.createElement('div');
      item.className = `slash-cmd-item ${idx === this._slashSelectedIndex ? 'selected' : ''}`;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'slash-cmd-label';
      labelSpan.textContent = cmd.label;

      const hintSpan = document.createElement('span');
      hintSpan.className = 'slash-cmd-hint';
      hintSpan.textContent = cmd.hint;

      item.append(labelSpan, hintSpan);
      item.addEventListener('mousedown', e => {
        e.preventDefault();
        this._acceptSlashCommand(cmd);
      });
      this._slashPopup.appendChild(item);
    });

    this._slashPopup.classList.remove('hidden');

    const sel = window.getSelection();
    let rect = null;
    if (sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0).cloneRange();
      r.collapse(true);
      const rects = r.getClientRects();
      rect = rects.length > 0 ? rects[0] : r.getBoundingClientRect();
    }
    if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
      const lineEl = this.el.children[this._slashRange.line];
      if (lineEl) rect = lineEl.getBoundingClientRect();
    }

    if (rect) {
      const popupRect = this._slashPopup.getBoundingClientRect();
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - popupRect.width - 12);
      let top = rect.bottom + 6;
      if (top + popupRect.height > window.innerHeight - 12) {
        top = Math.max(8, rect.top - popupRect.height - 6);
      }
      this._slashPopup.style.left = `${left}px`;
      this._slashPopup.style.top = `${top}px`;
    }
  }

  _acceptSlashCommand(cmd) {
    if (!this._slashRange || !cmd) return;
    const { line, startCol, endCol } = this._slashRange;
    const lineStartGlobal = this._lineColToGlobal(line, 0);
    const replaceStart = lineStartGlobal + startCol;
    const replaceEnd = lineStartGlobal + endCol;

    this._hideSlashMenu();
    if (typeof cmd.onSelect === 'function') {
      this._spliceContent(replaceStart, replaceEnd, '');
      cmd.onSelect(replaceStart);
      this.el.focus();
      return;
    }
    this._spliceContent(replaceStart, replaceEnd, cmd.value);
    if (cmd.cursorBack) {
      const pos = replaceStart + cmd.value.length - cmd.cursorBack;
      this.setSelectionOffsets(pos, pos);
    }
    this.el.focus();
  }

  _hideSlashMenu() {
    if (this._slashPopup) {
      this._slashPopup.classList.add('hidden');
    }
    this._slashMatches = [];
    this._slashSelectedIndex = 0;
    this._slashRange = null;
  }

  _isSlashMenuOpen() {
    return Boolean(this._slashPopup && !this._slashPopup.classList.contains('hidden') && this._slashMatches.length > 0);
  }


  _handleTableTab(shiftKey) {
    const { start } = this.getSelectionOffsets();
    const { line, col } = this._globalToLineCol(start);
    const st = this._blockStates[line];
    if (!st || (st.type !== 'table-row' && st.type !== 'table-sep')) return false;

    let tStart = line;
    while (tStart > 0 && (this._blockStates[tStart - 1]?.type === 'table-row' || this._blockStates[tStart - 1]?.type === 'table-sep')) {
      tStart--;
    }
    let tEnd = line;
    while (tEnd + 1 < this._lines.length && (this._blockStates[tEnd + 1]?.type === 'table-row' || this._blockStates[tEnd + 1]?.type === 'table-sep')) {
      tEnd++;
    }

    const splitCells = raw => {
      let s = raw.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|')) s = s.slice(0, -1);
      return s.split('|').map(c => c.trim());
    };

    const rows = [];
    let colCount = 0;
    for (let r = tStart; r <= tEnd; r++) {
      const cells = splitCells(this._lines[r]);
      colCount = Math.max(colCount, cells.length);
      rows.push({ isSep: this._blockStates[r].type === 'table-sep', cells });
    }
    if (colCount === 0) return false;

    const widths = new Array(colCount).fill(3);
    for (const row of rows) {
      if (row.isSep) continue;
      for (let c = 0; c < colCount; c++) {
        widths[c] = Math.max(widths[c], (row.cells[c] || '').length);
      }
    }

    // Determine current cell index from cursor col
    const rawCur = this._lines[line] || '';
    const beforeCur = rawCur.slice(0, col);
    let curCell = Math.max(0, (beforeCur.match(/\|/g) || []).length - 1);
    if (curCell >= colCount) curCell = colCount - 1;

    let targetRow = line - tStart;
    let targetCell = curCell + (shiftKey ? -1 : 1);
    if (targetCell >= colCount) {
      targetCell = 0;
      targetRow++;
      if (targetRow < rows.length && rows[targetRow].isSep) targetRow++;
    } else if (targetCell < 0) {
      targetCell = colCount - 1;
      targetRow--;
      if (targetRow >= 0 && rows[targetRow].isSep) targetRow--;
    }

    // Format all rows in the table
    const formattedLines = rows.map(row => {
      const parts = [];
      for (let c = 0; c < colCount; c++) {
        if (row.isSep) {
          parts.push('-'.repeat(widths[c]));
        } else {
          const val = row.cells[c] || '';
          parts.push(val.padEnd(widths[c], ' '));
        }
      }
      return `| ${parts.join(' | ')} |`;
    });

    const updatedLines = [...this._lines];
    for (let i = 0; i < formattedLines.length; i++) {
      updatedLines[tStart + i] = formattedLines[i];
    }

    this._content = updatedLines.join('\n');
    this._lines = updatedLines;
    this._blockStates = this._computeBlockStates(this._lines);

    // Clamp targetRow
    if (targetRow < 0) targetRow = 0;
    if (targetRow >= formattedLines.length) targetRow = formattedLines.length - 1;
    const destLineIdx = tStart + targetRow;
    let cellCol = 2;
    for (let c = 0; c < targetCell; c++) {
      cellCol += widths[c] + 3;
    }
    const newCursor = this._lineColToGlobal(destLineIdx, cellCol);

    this._activeStartLine = destLineIdx;
    this._activeEndLine = destLineIdx;
    this._isSyncing = true;
    this._renderAllLines();
    this.setSelectionOffsets(newCursor, newCursor);
    this._isSyncing = false;

    this._pushHistory(this._content, newCursor, newCursor, false);
    this._emitInput();
    return true;
  }

  _indentOrOutdent(shiftKey) {
    const { start, end, isBackward } = this.getSelectionOffsets();
    const { line: sLine } = this._globalToLineCol(start);
    const { line: eLine } = this._globalToLineCol(end);
    const startLine = Math.min(sLine, eLine);
    const endLine = Math.max(sLine, eLine);

    const isListLike = raw =>
      /^[ \t]*(?:[-*+]\s+|\d+\.\s+|-\s+\[[ xX]\]\s+|>\s?)/.test(raw);

    if (start === end && !shiftKey && !isListLike(this._lines[startLine] || '')) {
      this._spliceContent(start, end, '  ');
      return;
    }

    const updatedLines = [...this._lines];
    let startDelta = 0;
    let totalDelta = 0;

    for (let i = startLine; i <= endLine; i++) {
      const raw = updatedLines[i] ?? '';
      let delta = 0;
      if (!shiftKey) {
        updatedLines[i] = '  ' + raw;
        delta = 2;
      } else {
        if (raw.startsWith('  ')) {
          updatedLines[i] = raw.slice(2);
          delta = -2;
        } else if (raw.startsWith(' ') || raw.startsWith('\t')) {
          updatedLines[i] = raw.slice(1);
          delta = -1;
        }
      }
      if (i === startLine) startDelta = delta;
      totalDelta += delta;
    }

    const newContent = updatedLines.join('\n');
    const nextStart = Math.max(this._lineColToGlobal(startLine, 0), start + startDelta);
    const nextEnd = Math.max(nextStart, end + totalDelta);

    this._content = newContent;
    this._lines = updatedLines;
    this._blockStates = this._computeBlockStates(this._lines);
    this._activeStartLine = startLine;
    this._activeEndLine = endLine;

    this._isSyncing = true;
    this._renderAllLines();
    this.setSelectionOffsets(nextStart, nextEnd, isBackward);
    this._isSyncing = false;

    this._pushHistory(newContent, nextStart, nextEnd, false);
    this._emitInput();
  }

  _initEvents() {
    this.el.addEventListener('compositionstart', () => {
      this._isComposing = true;
    });

    this.el.addEventListener('compositionend', () => {
      this._isComposing = false;
      this._handleDomInput();
    });

    this.el.addEventListener('input', () => {
      this._handleDomInput();
    });

    this.el.addEventListener('keydown', e => {
      this._isPointerSelecting = false;

      // Slash Command Menu navigation
      if (this._isSlashMenuOpen()) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          this._slashSelectedIndex = (this._slashSelectedIndex + 1) % this._slashMatches.length;
          this._renderSlashPopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          this._slashSelectedIndex =
            (this._slashSelectedIndex - 1 + this._slashMatches.length) % this._slashMatches.length;
          this._renderSlashPopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = this._slashMatches[this._slashSelectedIndex];
          if (chosen) this._acceptSlashCommand(chosen);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          this._hideSlashMenu();
          return;
        }
      }

      // Wikilink Autocomplete navigation takes priority when open
      if (this._isAutocompleteOpen()) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          this._acSelectedIndex = (this._acSelectedIndex + 1) % this._acMatches.length;
          this._renderAutocompletePopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          this._acSelectedIndex =
            (this._acSelectedIndex - 1 + this._acMatches.length) % this._acMatches.length;
          this._renderAutocompletePopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = this._acMatches[this._acSelectedIndex];
          if (chosen) this._acceptAutocomplete(chosen);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          this._hideAutocomplete();
          return;
        }
      }

      // Undo / Redo & Formatting shortcuts
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          this.redo();
          return;
        }
        if (k === 'b') {
          e.preventDefault();
          this.wrapSelection('**', '**', 'bold');
          return;
        }
        if (k === 'i') {
          e.preventDefault();
          this.wrapSelection('*', '*', 'italic');
          return;
        }
      }

      // Enter: smart list & checklist continuation (Shift+Enter inserts plain newline)
      if (e.key === 'Enter') {
        e.preventDefault();
        const { start, end } = this.getSelectionOffsets();
        if (e.shiftKey) {
          this._spliceContent(start, end, '\n');
          return;
        }

        const { line, col } = this._globalToLineCol(start);
        const lineText = this._lines[line] ?? '';
        const lineStartGlobal = this._lineColToGlobal(line, 0);

        // 1. Checklist: - [ ] or - [x]
        const taskMatch = lineText.match(/^([ \t]*-\s+\[)([ xX])(\]\s+)(.*)$/);
        if (taskMatch && col >= taskMatch[1].length + taskMatch[2].length + taskMatch[3].length) {
          const body = taskMatch[4];
          if (body.trim().length === 0 && start === end) {
            this._spliceContent(lineStartGlobal, lineStartGlobal + lineText.length, '');
          } else {
            this._spliceContent(start, end, `\n${taskMatch[1]} ${taskMatch[3]}`);
          }
          return;
        }

        // 2. Unordered list: -, *, +
        const ulMatch = lineText.match(/^([ \t]*[-*+]\s+)(.*)$/);
        if (ulMatch && col >= ulMatch[1].length) {
          const body = ulMatch[2];
          if (body.trim().length === 0 && start === end) {
            this._spliceContent(lineStartGlobal, lineStartGlobal + lineText.length, '');
          } else {
            this._spliceContent(start, end, `\n${ulMatch[1]}`);
          }
          return;
        }

        // 3. Ordered list: 1. 2. etc.
        const olMatch = lineText.match(/^([ \t]*)(\d+)(\.\s+)(.*)$/);
        if (olMatch && col >= olMatch[1].length + olMatch[2].length + olMatch[3].length) {
          const nextNum = parseInt(olMatch[2], 10) + 1;
          const body = olMatch[4];
          if (body.trim().length === 0 && start === end) {
            this._spliceContent(lineStartGlobal, lineStartGlobal + lineText.length, '');
          } else {
            this._spliceContent(start, end, `\n${olMatch[1]}${nextNum}${olMatch[3]}`);
          }
          return;
        }

        this._spliceContent(start, end, '\n');
        return;
      }

      // Tab / Shift+Tab: Table cell navigation + auto-align, or smart indent/outdent
      if (e.key === 'Tab') {
        e.preventDefault();
        if (this._handleTableTab(e.shiftKey)) {
          return;
        }
        this._indentOrOutdent(e.shiftKey);
        return;
      }

      // Backspace / Delete across lines or non-collapsed selection
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const { start, end } = this.getSelectionOffsets();
        if (start !== end) {
          e.preventDefault();
          this._spliceContent(start, end, '');
          return;
        }
        if (e.key === 'Backspace' && start > 0) {
          const { col } = this._globalToLineCol(start);
          if (col === 0) {
            e.preventDefault();
            this._spliceContent(start - 1, start, '');
            return;
          }
        }
        if (e.key === 'Delete' && start < this._content.length) {
          const { line, col } = this._globalToLineCol(start);
          if (col === this._lines[line].length) {
            e.preventDefault();
            this._spliceContent(start, start + 1, '');
            return;
          }
        }
      }
    });

    // Exact Markdown Copy & Cut across concealed/multi-line selections
    this.el.addEventListener('copy', e => {
      const { start, end } = this.getSelectionOffsets();
      if (start !== end && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData('text/plain', this._content.slice(start, end));
      }
    });

    this.el.addEventListener('cut', e => {
      const { start, end } = this.getSelectionOffsets();
      if (start !== end && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData('text/plain', this._content.slice(start, end));
        this._spliceContent(start, end, '');
      }
    });

    // Plain-text & Image paste
    this.el.addEventListener('paste', e => {
      const items = e.clipboardData?.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              const { start, end } = this.getSelectionOffsets();
              const reader = new FileReader();
              reader.onload = async () => {
                const dataUrl = reader.result;
                let imgSrc = dataUrl;
                if (this.onPasteImage) {
                  try {
                    const saved = await this.onPasteImage(file, dataUrl);
                    if (saved) imgSrc = saved;
                  } catch (err) {
                    console.error('Failed to save pasted image:', err);
                  }
                }
                this._spliceContent(start, end, `![image](${imgSrc})`);
              };
              reader.readAsDataURL(file);
              return;
            }
          }
        }
      }

      e.preventDefault();
      const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n/g, '\n');
      const { start, end } = this.getSelectionOffsets();
      this._spliceContent(start, end, text);
    });

    // Click handling & drag-selection guard
    this.el.addEventListener('mousedown', e => {
      const wikilinkEl = e.target.closest('.lp-wikilink');
      if (wikilinkEl) {
        const lineEl = this._findLineElement(wikilinkEl);
        const isLineActive = lineEl && lineEl.classList.contains('lp-line-active');
        if (!isLineActive || e.ctrlKey || e.metaKey || e.button === 1) {
          e.preventDefault();
          const target = wikilinkEl.dataset.target;
          if (target && this.onOpenWikilink) {
            this.onOpenWikilink(target, { newTab: e.ctrlKey || e.metaKey || e.button === 1 });
          }
          return;
        }
      }

      const linkEl = e.target.closest('.lp-link');
      if (linkEl) {
        const lineEl = this._findLineElement(linkEl);
        const isLineActive = lineEl && lineEl.classList.contains('lp-line-active');
        if (!isLineActive || e.ctrlKey || e.metaKey || e.button === 1) {
          e.preventDefault();
          const href = linkEl.dataset.href;
          if (href && this.onOpenExternalLink) {
            this.onOpenExternalLink(href);
          }
          return;
        }
      }

      const taskPrefixEl = e.target.closest('.lp-task-prefix');
      if (taskPrefixEl) {
        const lineEl = this._findLineElement(taskPrefixEl);
        if (lineEl && !lineEl.classList.contains('lp-line-active')) {
          e.preventDefault();
          const lineIdx = Array.prototype.indexOf.call(this.el.children, lineEl);
          if (lineIdx !== -1) {
            this._toggleTaskOnLine(lineIdx);
          }
        }
      }
      if (e.button === 0) {
        this._isPointerSelecting = true;
      }
    });

    window.addEventListener('mouseup', () => {
      if (this._isPointerSelecting) {
        this._isPointerSelecting = false;
        if (document.activeElement === this.el) {
          this._updateActiveLinesFromSelection();
        }
      }
    });

    // Active Line Rule via selectionchange (deferred while mouse drag is in progress)
    document.addEventListener('selectionchange', () => {
      if (document.activeElement === this.el && !this._isPointerSelecting) {
        this._updateActiveLinesFromSelection();
      }
    });

    // Conceal all lines when editor loses focus
    this.el.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== this.el) {
          this._hideAutocomplete();
          this._hideSlashMenu();
        }
      }, 150);

      if (this._activeStartLine === -1 && this._activeEndLine === -1) return;
      const prevStart = this._activeStartLine;
      const prevEnd = this._activeEndLine;
      this._activeStartLine = -1;
      this._activeEndLine = -1;
      this._isSyncing = true;
      for (let i = prevStart; i <= prevEnd; i++) {
        const el = this.el.children[i];
        if (el) this._populateLineElement(el, i);
      }
      this._isSyncing = false;
    });
  }

  scrollToLine(lineIdx) {
    const lineEl = this.el.children[lineIdx];
    if (!lineEl) return;
    lineEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    lineEl.classList.remove('lp-flash');
    void lineEl.offsetWidth;
    lineEl.classList.add('lp-flash');
  }

  _toggleTaskOnLine(lineIdx) {
    const raw = this._lines[lineIdx];
    if (!raw) return;
    const updated = raw.replace(/^([ \t]*-\s+\[)([ xX])(\]\s+.*)$/, (m, pre, state, rest) => {
      const next = state.toLowerCase() === 'x' ? ' ' : 'x';
      return `${pre}${next}${rest}`;
    });
    if (updated !== raw) {
      this._lines[lineIdx] = updated;
      this._content = this._lines.join('\n');
      const el = this.el.children[lineIdx];
      if (el) this._populateLineElement(el, lineIdx);
      this._pushHistory(this._content, 0, 0, true);
      this._emitInput();
    }
  }
}

window.LivePreviewEditor = LivePreviewEditor;
