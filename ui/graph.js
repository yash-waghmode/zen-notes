// Zen Notes v0.3 - High-Performance Canvas 2D Knowledge Graph (Zero WebGL overhead)
// Features: Label collision avoidance, hover neighborhood highlighting, tag cluster coloring, live search filter.

class KnowledgeGraph {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.nodes = [];
    this.links = [];
    this.adjacency = new Map(); // id -> Set<id>
    this.bidirectionalPairs = new Set();
    this.width = canvas.clientWidth || 800;
    this.height = canvas.clientHeight || 600;

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.isDragging = false;
    this.draggedNode = null;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.didDragNode = false;
    this.hoveredNode = null;
    this.searchQuery = '';
    this.lastMouseX = 0;
    this.lastMouseY = 0;

    // Obsidian-style Graph Controls & Smooth Physics Loop
    this.showOrphans = true;
    this.localMode = false;
    this.centerNodeId = null;
    this.repelStrength = 1.0;
    this.linkDistance = 160;
    this.centerForce = 1.0;
    this.textFadeThreshold = 0.55;
    this.alpha = 0;
    this._rafId = null;
    this.customTagColors = {};
    this._searchReheatTimer = null;
    this.timelineVisibleIds = null;
    this._timelineTimer = null;

    this.onSelectNode = null;

    this.initEvents();
    this.resize();
  }

  getThemeColors() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    return {
      labelColor: isLight ? '#12151a' : '#ffffff',
      labelBg: isLight ? 'rgba(244, 239, 230, 0.86)' : 'rgba(0, 0, 0, 0.78)',
      linkStroke: isLight ? '#b3a794' : '#3b475c',
      linkHighlight: isLight ? '#7c3aed' : '#c084fc',
      arrowFill: isLight ? '#6e737c' : '#94a3b8'
    };
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    if (cw > 0 && ch > 0) {
      this.width = cw;
      this.height = ch;
    }
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  setCustomTagColors(map) {
    this.customTagColors = map && typeof map === 'object' ? { ...map } : {};
    for (const node of this.nodes) {
      node.color = this.getNodeColor(node.title, node.note);
      node.glowColor = this.hexToRgba(node.color, 0.2);
    }
    this.render();
  }

  setSearchQuery(query) {
    this.searchQuery = (query || '').trim().toLowerCase();
    if (this._searchReheatTimer) {
      clearTimeout(this._searchReheatTimer);
      this._searchReheatTimer = null;
    }
    this._animateFilterTransition();
    this._searchReheatTimer = setTimeout(() => {
      this._searchReheatTimer = null;
      this.reheat(0.55);
    }, 320);
  }

  _animateFilterTransition() {
    if (this._rafId) return;
    let needsMore = false;
    for (const node of this.nodes) {
      const targetAlpha = this._nodeMatchesSearch(node) ? 1 : 0;
      const cur = typeof node.visAlpha === 'number' ? node.visAlpha : 1;
      const next = cur + (targetAlpha - cur) * 0.28;
      if (Math.abs(targetAlpha - next) > 0.02) {
        node.visAlpha = next;
        needsMore = true;
      } else {
        node.visAlpha = targetAlpha;
      }
    }
    this.render();
    if (needsMore) {
      requestAnimationFrame(() => this._animateFilterTransition());
    }
  }

  getNodeColor(title, note) {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const tags = (note && Array.isArray(note.tags) ? note.tags : []).map(t =>
      t.toLowerCase().replace(/^#/, '')
    );

    // Daily notes in amber
    if (tags.includes('daily') || title.toLowerCase().startsWith('daily')) {
      return isLight ? '#b45309' : '#fbbf24';
    }

    // Domain-specific tag cluster colors
    const tagColorMap = isLight
      ? {
          architecture: '#0369a1',
          performance: '#0369a1',
          code: '#0369a1',
          dev: '#0369a1',
          hardware: '#15803d',
          display: '#15803d',
          linux: '#15803d',
          archlinux: '#15803d',
          todo: '#be123c',
          tasks: '#be123c',
          project: '#be123c',
          idea: '#4338ca',
          research: '#4338ca',
          reference: '#4338ca',
          zen: '#0f766e',
          productivity: '#0f766e',
          general: '#0f766e'
        }
      : {
          architecture: '#38bdf8',
          performance: '#38bdf8',
          code: '#38bdf8',
          dev: '#38bdf8',
          hardware: '#34d399',
          display: '#34d399',
          linux: '#34d399',
          archlinux: '#34d399',
          todo: '#fb7185',
          tasks: '#fb7185',
          project: '#fb7185',
          idea: '#818cf8',
          research: '#818cf8',
          reference: '#818cf8',
          zen: '#2dd4bf',
          productivity: '#2dd4bf',
          general: '#2dd4bf'
        };

    for (const tag of tags) {
      if (this.customTagColors && this.customTagColors[tag]) {
        return this.customTagColors[tag];
      }
    }

    for (const tag of tags) {
      if (tagColorMap[tag]) {
        return tagColorMap[tag];
      }
    }

    if (tags.length > 0) {
      const palette = isLight
        ? ['#0f766e', '#be185d', '#c2410c', '#1d4ed8', '#0e7490']
        : ['#2dd4bf', '#f472b6', '#fb923c', '#60a5fa', '#22d3ee'];
      let hash = 0;
      const primary = tags[0];
      for (let i = 0; i < primary.length; i++) {
        hash = (hash * 31 + primary.charCodeAt(i)) >>> 0;
      }
      return palette[hash % palette.length];
    }

    // Untagged notes in purple
    return isLight ? '#7c3aed' : '#c084fc';
  }

  getLegendEntries() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const entries = [
      { label: 'Daily Notes (#daily)', color: isLight ? '#b45309' : '#fbbf24' },
      { label: 'Code / Dev / Architecture', color: isLight ? '#0369a1' : '#38bdf8' },
      { label: 'Hardware / Linux', color: isLight ? '#15803d' : '#34d399' },
      { label: 'Tasks / Projects', color: isLight ? '#be123c' : '#fb7185' },
      { label: 'Ideas / Research', color: isLight ? '#4338ca' : '#818cf8' },
      { label: 'Zen / General', color: isLight ? '#0f766e' : '#2dd4bf' },
      { label: 'Untagged Notes', color: isLight ? '#7c3aed' : '#c084fc' }
    ];
    if (this.customTagColors) {
      for (const [tag, color] of Object.entries(this.customTagColors)) {
        if (tag && color) {
          entries.unshift({ label: `Custom: #${tag}`, color });
        }
      }
    }
    return entries;
  }

  hexToRgba(hex, alpha) {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return `rgba(192, 132, 252, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  setData(notesMap) {
    const prevPos = new Map();
    for (const n of this.nodes) {
      prevPos.set(n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy });
    }

    this.nodes = [];
    this.links = [];
    this.adjacency = new Map();
    this.bidirectionalPairs = new Set();
    this.hoveredNode = null;

    const entries = Object.entries(notesMap);
    const count = Math.max(entries.length, 1);
    const nodeIndex = {};
    const byRelNoExt = {};
    const byTitle = {};

    this.ctx.font = '600 12px sans-serif';

    entries.forEach(([noteKey, note], idx) => {
      const title = note.title || noteKey;
      const angle = (idx / count) * 2 * Math.PI;
      const baseRadius = Math.max(120, Math.sqrt(count) * 42);
      const radiusOffset = baseRadius + (idx % 3) * 24;
      const degree = (note.backlinks ? note.backlinks.length : 0) + (note.outlinks ? note.outlinks.length : 0);
      const nodeRadius = 5.5 + Math.min(degree * 1.4, 12);
      const labelWidth = this.ctx.measureText(title).width;
      const color = this.getNodeColor(title, note);
      const prev = prevPos.get(noteKey);

      const node = {
        id: noteKey,
        title,
        note,
        x: prev ? prev.x : this.width / 2 + Math.cos(angle) * radiusOffset,
        y: prev ? prev.y : this.height / 2 + Math.sin(angle) * radiusOffset,
        vx: prev ? prev.vx : 0,
        vy: prev ? prev.vy : 0,
        radius: nodeRadius,
        labelWidth,
        color,
        glowColor: this.hexToRgba(color, 0.2),
        visAlpha: 1
      };

      this.nodes.push(node);
      nodeIndex[noteKey] = node;
      byRelNoExt[noteKey.replace(/\.md$/i, '').toLowerCase()] = node;
      if (!byTitle[title.toLowerCase()]) {
        byTitle[title.toLowerCase()] = node;
      }
      this.adjacency.set(noteKey, new Set());
    });

    const resolveTargetNode = target => {
      if (!target) return null;
      const t = target.trim();
      if (nodeIndex[t]) return nodeIndex[t];
      if (nodeIndex[`${t}.md`]) return nodeIndex[`${t}.md`];
      const lower = t.replace(/\.md$/i, '').toLowerCase();
      if (byRelNoExt[lower]) return byRelNoExt[lower];
      if (byTitle[t.toLowerCase()]) return byTitle[t.toLowerCase()];
      return null;
    };

    const linkKeys = new Set();
    for (const [noteKey, note] of entries) {
      if (!note.outlinks) continue;
      const srcNode = nodeIndex[noteKey];
      for (const target of note.outlinks) {
        const tgtNode = resolveTargetNode(target);
        if (srcNode && tgtNode && srcNode.id !== tgtNode.id) {
          const key = `${srcNode.id}\0${tgtNode.id}`;
          if (!linkKeys.has(key)) {
            linkKeys.add(key);
            this.links.push({
              source: srcNode,
              target: tgtNode
            });
            this.adjacency.get(srcNode.id).add(tgtNode.id);
            this.adjacency.get(tgtNode.id).add(srcNode.id);
          }
        }
      }
    }

    for (const link of this.links) {
      const reverseKey = `${link.target.id}\0${link.source.id}`;
      if (linkKeys.has(reverseKey)) {
        this.bidirectionalPairs.add(`${link.source.id}\0${link.target.id}`);
      }
    }

    if (prevPos.size > 0) {
      this.alpha = 0.35;
      this.simulate(4);
    } else {
      this.alpha = 1.0;
      this.simulate(45);
    }
    this.startAnimation();
  }


  setShowOrphans(show) {
    this.showOrphans = Boolean(show);
    this.render();
  }

  setLocalMode(enabled, centerNodeId = null) {
    this.localMode = Boolean(enabled);
    if (centerNodeId !== null) {
      this.centerNodeId = centerNodeId;
    }
    this.zoomToFit();
    this.render();
  }

  setCenterNode(centerNodeId) {
    this.centerNodeId = centerNodeId || null;
    if (this.localMode) {
      this.zoomToFit();
      this.render();
    }
  }

  setPhysicsParams({ repelStrength, linkDistance, centerForce, textFadeThreshold } = {}) {
    if (typeof repelStrength === 'number') this.repelStrength = repelStrength;
    if (typeof linkDistance === 'number') this.linkDistance = linkDistance;
    if (typeof centerForce === 'number') this.centerForce = centerForce;
    if (typeof textFadeThreshold === 'number') {
      this.textFadeThreshold = textFadeThreshold;
      this.render();
      return;
    }
    this.reheat(0.55);
  }

  reheat(alpha = 0.6) {
    this.alpha = Math.max(this.alpha, alpha);
    this.startAnimation();
  }

  startAnimation() {
    if (this._rafId) return;
    const tick = () => {
      if (this.alpha > 0.008 || this.draggedNode) {
        this.simulate(1, this.draggedNode);
        this.alpha *= 0.982;
        this._rafId = requestAnimationFrame(tick);
      } else {
        this.alpha = 0;
        this._rafId = null;
        this.render();
      }
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stopAnimation() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  zoomToFit() {
    const visible = this.nodes.filter(n => this._isNodeVisible(n));
    if (visible.length === 0) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of visible) {
      const pad = n.radius + 24;
      minX = Math.min(minX, n.x - pad);
      maxX = Math.max(maxX, n.x + pad);
      minY = Math.min(minY, n.y - pad);
      maxY = Math.max(maxY, n.y + pad);
    }
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const scale = Math.min(Math.max(Math.min((this.width - 80) / bw, (this.height - 80) / bh), 0.15), 2.0);
    this.zoom = scale;
    this.panX = this.width / 2 - ((minX + maxX) / 2) * scale;
    this.panY = this.height / 2 - ((minY + maxY) / 2) * scale;
    this.render();
  }

  _isNodeVisible(node) {
    if (this.timelineVisibleIds && !this.timelineVisibleIds.has(node.id)) {
      return false;
    }
    if (this.searchQuery && this.searchQuery !== '#' && !this._nodeMatchesSearch(node)) {
      if (typeof node.visAlpha === 'number' && node.visAlpha <= 0.03) {
        return false;
      }
    }
    if (this.localMode && this.centerNodeId) {
      if (node.id === this.centerNodeId) return true;
      const adj = this.adjacency.get(this.centerNodeId);
      return Boolean(adj && adj.has(node.id));
    }
    if (this.showOrphans) return true;
    const adj = this.adjacency.get(node.id);
    return adj && adj.size > 0;
  }

  resolveNodeCollisions(pinnedNode = null) {
    const padding = 6;
    for (let i = 0; i < this.nodes.length; i++) {
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        const minDist = a.radius + b.radius + padding;
        if (dist < minDist) {
          if (dist < 0.01) {
            dx = i % 2 === 0 ? 1 : -1;
            dy = j % 2 === 0 ? 1 : -1;
            dist = Math.hypot(dx, dy);
          }
          const overlap = minDist - dist;
          const ux = dx / dist;
          const uy = dy / dist;
          if (a === pinnedNode) {
            b.x += ux * overlap;
            b.y += uy * overlap;
          } else if (b === pinnedNode) {
            a.x -= ux * overlap;
            a.y -= uy * overlap;
          } else {
            a.x -= ux * overlap * 0.5;
            a.y -= uy * overlap * 0.5;
            b.x += ux * overlap * 0.5;
            b.y += uy * overlap * 0.5;
          }
        }
      }
    }
  }

  simulate(steps = 1, pinnedNode = null) {
    const repulsionRange = 260;
    const centerPull = 0.004 * this.centerForce;
    for (const node of this.nodes) {
      const targetAlpha = this._nodeMatchesSearch(node) ? 1 : 0;
      const cur = typeof node.visAlpha === 'number' ? node.visAlpha : 1;
      node.visAlpha = Math.abs(targetAlpha - cur) < 0.02 ? targetAlpha : cur + (targetAlpha - cur) * 0.25;
    }
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < this.nodes.length; i++) {
        const a = this.nodes[i];
        if (!this._isNodeVisible(a) || !this._nodeMatchesSearch(a)) continue;
        for (let j = i + 1; j < this.nodes.length; j++) {
          const b = this.nodes[j];
          if (!this._isNodeVisible(b) || !this._nodeMatchesSearch(b)) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 1;
          if (dist < repulsionRange) {
            const force = ((repulsionRange - dist) / dist) * 0.065 * this.repelStrength;
            a.vx -= dx * force;
            a.vy -= dy * force;
            b.vx += dx * force;
            b.vy += dy * force;
          }
        }
      }

      for (const link of this.links) {
        if (
          !this._isNodeVisible(link.source) ||
          !this._isNodeVisible(link.target) ||
          !this._nodeMatchesSearch(link.source) ||
          !this._nodeMatchesSearch(link.target)
        ) {
          continue;
        }
        const dx = link.target.x - link.source.x;
        const dy = link.target.y - link.source.y;
        const dist = Math.hypot(dx, dy) || 1;
        const restLength = this.linkDistance;
        const force = (dist - restLength) * 0.028;
        link.source.vx += (dx / dist) * force;
        link.source.vy += (dy / dist) * force;
        link.target.vx -= (dx / dist) * force;
        link.target.vy -= (dy / dist) * force;
      }

      const cx = this.width / 2;
      const cy = this.height / 2;
      for (const node of this.nodes) {
        if (node === pinnedNode) {
          node.vx = 0;
          node.vy = 0;
          continue;
        }
        node.vx += (cx - node.x) * centerPull;
        node.vy += (cy - node.y) * centerPull;
        node.vx *= 0.86;
        node.vy *= 0.86;
        node.x += node.vx;
        node.y += node.vy;
      }
      this.resolveNodeCollisions(pinnedNode);
    }

    this.render();
  }

  _nodeMatchesSearch(node) {
    if (!this.searchQuery || this.searchQuery === '#') return true;
    if (this.searchQuery.startsWith('#')) {
      const tagNeedle = this.searchQuery.slice(1).trim();
      if (!tagNeedle) return true;
      const tags = node.note && Array.isArray(node.note.tags) ? node.note.tags : [];
      return tags.some(t => t.toLowerCase().replace(/^#/, '').includes(tagNeedle));
    }
    return node.title.toLowerCase().includes(this.searchQuery);
  }

  render() {
    const theme = this.getThemeColors();
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.save();
    this.ctx.translate(this.panX, this.panY);
    this.ctx.scale(this.zoom, this.zoom);

    const headLen = 8;
    const headAngle = Math.PI / 6;
    const hovered = this.hoveredNode;
    const hoveredNeighbors = hovered ? this.adjacency.get(hovered.id) : null;
    const hasSearch = Boolean(this.searchQuery);

    for (const link of this.links) {
      const { source, target } = link;
      if (!this._isNodeVisible(source) || !this._isNodeVisible(target)) continue;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const dist = Math.hypot(dx, dy);
      if (dist < source.radius + target.radius + 6) continue;

      const isConnectedToHover =
        hovered && (source.id === hovered.id || target.id === hovered.id);
      const isSearchRelevant =
        !hasSearch || (this._nodeMatchesSearch(source) && this._nodeMatchesSearch(target));

      const srcVis = typeof source.visAlpha === 'number' ? source.visAlpha : 1;
      const tgtVis = typeof target.visAlpha === 'number' ? target.visAlpha : 1;
      let alpha = Math.min(srcVis, tgtVis);
      if (alpha <= 0.02) continue;
      if (hovered) {
        alpha *= isConnectedToHover ? 1 : 0.14;
      }

      const ux = dx / dist;
      const uy = dy / dist;

      const isBidi = this.bidirectionalPairs.has(`${source.id}\0${target.id}`);
      const perpOffset = isBidi ? 4.5 : 0;
      const ox = -uy * perpOffset;
      const oy = ux * perpOffset;

      const startX = source.x + ux * (source.radius + 3) + ox;
      const startY = source.y + uy * (source.radius + 3) + oy;
      const endX = target.x - ux * (target.radius + 5) + ox;
      const endY = target.y - uy * (target.radius + 5) + oy;

      this.ctx.save();
      this.ctx.globalAlpha = alpha;
      this.ctx.strokeStyle = isConnectedToHover ? theme.linkHighlight : theme.linkStroke;
      this.ctx.lineWidth = isConnectedToHover ? 2.1 : 1.4;
      this.ctx.beginPath();
      this.ctx.moveTo(startX, startY);
      this.ctx.lineTo(endX, endY);
      this.ctx.stroke();

      const angle = Math.atan2(endY - startY, endX - startX);
      this.ctx.fillStyle = isConnectedToHover ? theme.linkHighlight : theme.arrowFill;
      this.ctx.beginPath();
      this.ctx.moveTo(endX, endY);
      this.ctx.lineTo(
        endX - headLen * Math.cos(angle - headAngle),
        endY - headLen * Math.sin(angle - headAngle)
      );
      this.ctx.lineTo(
        endX - headLen * Math.cos(angle + headAngle),
        endY - headLen * Math.sin(angle + headAngle)
      );
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.restore();
    }

    this.ctx.font = 'bold 12px sans-serif';
    this.ctx.textAlign = 'center';

    for (const node of this.nodes) {
      if (!this._isNodeVisible(node)) continue;
      const color = this.getNodeColor(node.title, node.note);
      const isHovered = hovered && node.id === hovered.id;
      const isNeighbor = hoveredNeighbors && hoveredNeighbors.has(node.id);
      const isSearchMatch = this._nodeMatchesSearch(node);

      let alpha = typeof node.visAlpha === 'number' ? node.visAlpha : 1;
      if (alpha <= 0.02) continue;
      if (hovered) {
        alpha *= isHovered || isNeighbor ? 1 : 0.18;
      }

      this.ctx.save();
      this.ctx.globalAlpha = alpha;

      // Outer glow / highlight ring
      const glowRadius = isHovered || (hasSearch && isSearchMatch) ? node.radius + 7 : node.radius + 3.5;
      this.ctx.beginPath();
      this.ctx.arc(node.x, node.y, glowRadius, 0, Math.PI * 2);
      this.ctx.fillStyle = this.hexToRgba(color, isHovered ? 0.35 : 0.2);
      this.ctx.fill();

      // Core node circle
      this.ctx.beginPath();
      this.ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      this.ctx.fillStyle = color;
      this.ctx.fill();

      const isLocalCenter = this.localMode && this.centerNodeId === node.id;
      if (isHovered || isLocalCenter || (hasSearch && isSearchMatch)) {
        this.ctx.lineWidth = 2;
        this.ctx.strokeStyle = theme.labelColor;
        this.ctx.stroke();
      }

      let labelAlpha = 0;
      if (isHovered || isNeighbor || (hasSearch && isSearchMatch)) {
        labelAlpha = 1;
      } else {
        const fadeStart = this.textFadeThreshold - 0.2;
        const fadeEnd = this.textFadeThreshold + 0.25;
        labelAlpha = Math.max(0, Math.min(1, (this.zoom - fadeStart) / Math.max(0.05, fadeEnd - fadeStart)));
        if (hovered || (hasSearch && !isSearchMatch)) {
          labelAlpha *= 0.18;
        }
      }
      if (labelAlpha > 0.02) {
        const labelY = node.y + node.radius + 15;
        const pad = 4;
        const pillW = node.labelWidth + pad * 2;
        this.ctx.globalAlpha = alpha * labelAlpha;
        this.ctx.fillStyle = theme.labelBg;
        this.ctx.fillRect(node.x - pillW / 2, labelY - 11, pillW, 15);

        this.ctx.fillStyle = theme.labelColor;
        this.ctx.fillText(node.title, node.x, labelY);
      }
      this.ctx.restore();
    }

    this.ctx.restore();
  }

  _hitTestNode(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const mouseX = (clientX - rect.left - this.panX) / this.zoom;
    const mouseY = (clientY - rect.top - this.panY) / this.zoom;

    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const node = this.nodes[i];
      if (!this._isNodeVisible(node)) continue;
      const dx = node.x - mouseX;
      const dy = node.y - mouseY;
      if (Math.sqrt(dx * dx + dy * dy) < node.radius + 5) {
        return node;
      }
    }
    return null;
  }

  _getNodeChronoTimestamp(node) {
    const note = node.note || {};
    if (typeof note.created === 'number' && note.created > 0) return note.created;
    const titleDate = (node.title || '').match(/(\d{4}-\d{2}-\d{2})/);
    if (titleDate) {
      const ts = Date.parse(titleDate[1]);
      if (!Number.isNaN(ts)) return Math.floor(ts / 1000);
    }
    if (typeof note.modified === 'number' && note.modified > 0) return note.modified;
    return 0;
  }

  startTimelineAnimation({ onProgress, onComplete } = {}) {
    this.stopTimelineAnimation(false);
    if (this.nodes.length === 0) {
      if (onComplete) onComplete();
      return;
    }
    const ordered = [...this.nodes].sort(
      (a, b) => this._getNodeChronoTimestamp(a) - this._getNodeChronoTimestamp(b)
    );
    this.timelineVisibleIds = new Set();
    let idx = 0;
    const stepMs = Math.max(120, Math.min(420, Math.floor(4500 / ordered.length)));

    const step = () => {
      if (idx >= ordered.length) {
        this.timelineVisibleIds = null;
        this._timelineTimer = null;
        this.render();
        if (onComplete) onComplete();
        return;
      }
      const node = ordered[idx];
      this.timelineVisibleIds.add(node.id);
      node.visAlpha = 0.2;
      this.reheat(0.28);
      const ts = this._getNodeChronoTimestamp(node);
      const dateLabel = ts ? new Date(ts * 1000).toISOString().slice(0, 10) : '';
      if (onProgress) onProgress(idx + 1, ordered.length, dateLabel, node.title);
      idx++;
      this._timelineTimer = setTimeout(step, stepMs);
    };
    step();
  }

  stopTimelineAnimation(reset = true) {
    if (this._timelineTimer) {
      clearTimeout(this._timelineTimer);
      this._timelineTimer = null;
    }
    if (reset) {
      this.timelineVisibleIds = null;
      for (const n of this.nodes) n.visAlpha = 1;
      this.render();
    }
  }

  initEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousedown', e => {
      const hit = this._hitTestNode(e.clientX, e.clientY);
      if (hit) {
        this.draggedNode = hit;
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        this.didDragNode = false;
        this.reheat(0.35);
        return;
      }

      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    window.addEventListener('mousemove', e => {
      if (this.draggedNode) {
        if (Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) > 4) {
          this.didDragNode = true;
        }
        const rect = this.canvas.getBoundingClientRect();
        this.draggedNode.x = (e.clientX - rect.left - this.panX) / this.zoom;
        this.draggedNode.y = (e.clientY - rect.top - this.panY) / this.zoom;
        this.reheat(0.32);
        return;
      }

      if (this.isDragging) {
        this.panX += e.clientX - this.lastMouseX;
        this.panY += e.clientY - this.lastMouseY;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.render();
        return;
      }

      if (e.target === this.canvas) {
        const hit = this._hitTestNode(e.clientX, e.clientY);
        if (hit !== this.hoveredNode) {
          this.hoveredNode = hit;
          this.canvas.style.cursor = hit ? 'pointer' : 'grab';
          this.render();
        }
      } else if (this.hoveredNode) {
        this.hoveredNode = null;
        this.canvas.style.cursor = 'grab';
        this.render();
      }
    });

    this.canvas.addEventListener('mouseleave', () => {
      if (this.hoveredNode) {
        this.hoveredNode = null;
        this.canvas.style.cursor = 'grab';
        this.render();
      }
    });

    window.addEventListener('mouseup', e => {
      if (this.draggedNode && !this.didDragNode && this.onSelectNode) {
        this.onSelectNode(this.draggedNode.id, {
          newTab: e.ctrlKey || e.metaKey || e.button === 1
        });
      }
      this.draggedNode = null;
      this.didDragNode = false;
      this.isDragging = false;
    });

    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const worldX = (mouseX - this.panX) / this.zoom;
      const worldY = (mouseY - this.panY) / this.zoom;
      const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.min(Math.max(this.zoom * zoomFactor, 0.15), 4.5);
      this.zoom = nextZoom;
      this.panX = mouseX - worldX * nextZoom;
      this.panY = mouseY - worldY * nextZoom;
      this.render();
    }, { passive: false });
  }
}

window.KnowledgeGraph = KnowledgeGraph;
