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
    this.hoveredNode = null;
    this.searchQuery = '';
    this.lastMouseX = 0;
    this.lastMouseY = 0;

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

  setSearchQuery(query) {
    this.searchQuery = (query || '').trim().toLowerCase();
    this.render();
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

  hexToRgba(hex, alpha) {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return `rgba(192, 132, 252, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  setData(notesMap) {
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

    this.ctx.font = 'bold 12px sans-serif';

    entries.forEach(([noteKey, note], idx) => {
      const title = note.title || noteKey;
      const angle = (idx / count) * 2 * Math.PI;
      const baseRadius = Math.max(190, count * 34);
      const radiusOffset = baseRadius + (idx % 3) * 40;
      const nodeRadius = 7 + Math.min(note.backlinks ? note.backlinks.length * 2 : 0, 12);
      const labelWidth = this.ctx.measureText(title).width;
      const color = this.getNodeColor(title, note);

      const node = {
        id: noteKey,
        title,
        note,
        x: this.width / 2 + Math.cos(angle) * radiusOffset,
        y: this.height / 2 + Math.sin(angle) * radiusOffset,
        vx: 0,
        vy: 0,
        radius: nodeRadius,
        labelWidth,
        halfW: Math.max(nodeRadius + 14, labelWidth / 2 + 18),
        halfH: nodeRadius + 24,
        color,
        glowColor: this.hexToRgba(color, 0.2)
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

    this.simulate(180);
  }

  // Strict AABB collision avoidance so node label texts NEVER overlap or collide
  resolveLabelCollisions(pinnedNode = null, iterations = 28) {
    const paddingX = 12;
    const paddingY = 10;
    for (let iter = 0; iter < iterations; iter++) {
      let moved = false;
      for (let i = 0; i < this.nodes.length; i++) {
        for (let j = i + 1; j < this.nodes.length; j++) {
          const a = this.nodes[i];
          const b = this.nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;

          const minW = a.halfW + b.halfW + paddingX;
          const minH = a.halfH + b.halfH + paddingY;
          const overlapX = minW - Math.abs(dx);
          const overlapY = minH - Math.abs(dy);

          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            let pushX = 0;
            let pushY = 0;

            if (overlapX < overlapY) {
              const signX = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
              pushX = signX * (overlapX + 0.5);
            } else {
              const signY = dy === 0 ? (j % 2 === 0 ? 1 : -1) : Math.sign(dy);
              pushY = signY * (overlapY + 0.5);
            }

            if (a === pinnedNode) {
              b.x += pushX;
              b.y += pushY;
            } else if (b === pinnedNode) {
              a.x -= pushX;
              a.y -= pushY;
            } else {
              a.x -= pushX * 0.5;
              a.y -= pushY * 0.5;
              b.x += pushX * 0.5;
              b.y += pushY * 0.5;
            }
          }
        }
      }
      if (!moved) break;
    }
  }

  simulate(steps = 1, pinnedNode = null) {
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < this.nodes.length; i++) {
        for (let j = i + 1; j < this.nodes.length; j++) {
          const a = this.nodes[i];
          const b = this.nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const repulsionRange = Math.max(380, a.halfW + b.halfW + 140);
          if (dist < repulsionRange) {
            const force = ((repulsionRange - dist) / dist) * 0.085;
            a.vx -= dx * force;
            a.vy -= dy * force;
            b.vx += dx * force;
            b.vy += dy * force;
          }
        }
      }

      for (const link of this.links) {
        const dx = link.target.x - link.source.x;
        const dy = link.target.y - link.source.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const restLength = 195;
        const force = (dist - restLength) * 0.024;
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
        node.vx += (cx - node.x) * 0.004;
        node.vy += (cy - node.y) * 0.004;
        node.vx *= 0.82;
        node.vy *= 0.82;
        node.x += node.vx;
        node.y += node.vy;
      }
    }

    this.resolveLabelCollisions(pinnedNode, 28);
    this.render();
  }

  _nodeMatchesSearch(node) {
    if (!this.searchQuery) return true;
    if (node.title.toLowerCase().includes(this.searchQuery)) return true;
    const tags = node.note && Array.isArray(node.note.tags) ? node.note.tags : [];
    return tags.some(t => t.toLowerCase().includes(this.searchQuery));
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
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const dist = Math.hypot(dx, dy);
      if (dist < source.radius + target.radius + 6) continue;

      const isConnectedToHover =
        hovered && (source.id === hovered.id || target.id === hovered.id);
      const isSearchRelevant =
        !hasSearch || (this._nodeMatchesSearch(source) && this._nodeMatchesSearch(target));

      let alpha = 1;
      if (hovered) {
        alpha = isConnectedToHover ? 1 : 0.14;
      } else if (hasSearch && !isSearchRelevant) {
        alpha = 0.14;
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
      const color = this.getNodeColor(node.title, node.note);
      const isHovered = hovered && node.id === hovered.id;
      const isNeighbor = hoveredNeighbors && hoveredNeighbors.has(node.id);
      const isSearchMatch = this._nodeMatchesSearch(node);

      let alpha = 1;
      if (hovered) {
        alpha = isHovered || isNeighbor ? 1 : 0.18;
      } else if (hasSearch) {
        alpha = isSearchMatch ? 1 : 0.18;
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

      if (isHovered || (hasSearch && isSearchMatch)) {
        this.ctx.lineWidth = 2;
        this.ctx.strokeStyle = theme.labelColor;
        this.ctx.stroke();
      }

      // Label pill background for crisp readability
      const labelY = node.y + node.radius + 16;
      const pad = 4;
      const pillW = node.labelWidth + pad * 2;
      this.ctx.fillStyle = theme.labelBg;
      this.ctx.fillRect(node.x - pillW / 2, labelY - 11, pillW, 15);

      this.ctx.fillStyle = theme.labelColor;
      this.ctx.fillText(node.title, node.x, labelY);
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
      const dx = node.x - mouseX;
      const dy = node.y - mouseY;
      if (Math.sqrt(dx * dx + dy * dy) < node.radius + 5) {
        return node;
      }
    }
    return null;
  }

  initEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousedown', e => {
      const hit = this._hitTestNode(e.clientX, e.clientY);
      if (hit) {
        this.draggedNode = hit;
        if (this.onSelectNode) {
          this.onSelectNode(hit.id, { newTab: e.ctrlKey || e.metaKey || e.button === 1 });
        }
        return;
      }

      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    window.addEventListener('mousemove', e => {
      if (this.draggedNode) {
        const rect = this.canvas.getBoundingClientRect();
        this.draggedNode.x = (e.clientX - rect.left - this.panX) / this.zoom;
        this.draggedNode.y = (e.clientY - rect.top - this.panY) / this.zoom;
        this.simulate(1, this.draggedNode);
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

    window.addEventListener('mouseup', () => {
      this.draggedNode = null;
      this.isDragging = false;
    });

    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      this.zoom = Math.min(Math.max(this.zoom * zoomFactor, 0.35), 2.8);
      this.render();
    });
  }
}

window.KnowledgeGraph = KnowledgeGraph;
