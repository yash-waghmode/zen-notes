// Zen Notes - High-Performance Canvas 2D Knowledge Graph (Zero WebGL overhead)

class KnowledgeGraph {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.nodes = [];
    this.links = [];
    this.bidirectionalPairs = new Set();
    this.width = canvas.clientWidth || 800;
    this.height = canvas.clientHeight || 600;

    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.isDragging = false;
    this.draggedNode = null;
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
      linkStroke: isLight ? '#b3a794' : '#3b475c',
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

  getNodeColor(title, note) {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const tags = (note && Array.isArray(note.tags) ? note.tags : []).map(t =>
      t.toLowerCase().replace(/^#/, '')
    );

    // Daily notes in amber
    if (tags.includes('daily') || title.toLowerCase().startsWith('daily')) {
      return isLight ? '#b45309' : '#fbbf24';
    }

    // Domain-specific tag colors for instant visual grouping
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
          zen: '#7c3aed',
          productivity: '#7c3aed',
          general: '#7c3aed'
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
          zen: '#c084fc',
          productivity: '#c084fc',
          general: '#c084fc'
        };

    for (const tag of tags) {
      if (tagColorMap[tag]) {
        return tagColorMap[tag];
      }
    }

    if (tags.length > 0) {
      const palette = isLight
        ? ['#0f766e', '#be185d', '#c2410c', '#6d28d9', '#1d4ed8']
        : ['#2dd4bf', '#f472b6', '#fb923c', '#a78bfa', '#60a5fa'];
      let hash = 0;
      const primary = tags[0];
      for (let i = 0; i < primary.length; i++) {
        hash = (hash * 31 + primary.charCodeAt(i)) >>> 0;
      }
      return palette[hash % palette.length];
    }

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
    this.bidirectionalPairs = new Set();

    const entries = Object.entries(notesMap);
    const count = Math.max(entries.length, 1);
    const nodeIndex = {};

    this.ctx.font = 'bold 12px sans-serif';

    entries.forEach(([title, note], idx) => {
      const angle = (idx / count) * 2 * Math.PI;
      const baseRadius = Math.max(180, count * 30);
      const radiusOffset = baseRadius + (idx % 3) * 35;
      const nodeRadius = 7 + Math.min(note.backlinks ? note.backlinks.length * 2 : 0, 12);
      const labelWidth = this.ctx.measureText(title).width;
      const color = this.getNodeColor(title, note);

      const node = {
        id: title,
        title,
        note,
        x: this.width / 2 + Math.cos(angle) * radiusOffset,
        y: this.height / 2 + Math.sin(angle) * radiusOffset,
        vx: 0,
        vy: 0,
        radius: nodeRadius,
        labelWidth,
        halfW: Math.max(nodeRadius + 12, labelWidth / 2 + 16),
        halfH: nodeRadius + 24,
        color,
        glowColor: this.hexToRgba(color, 0.18)
      };

      this.nodes.push(node);
      nodeIndex[title] = node;
    });

    const linkKeys = new Set();
    for (const [title, note] of entries) {
      if (!note.outlinks) continue;
      for (const target of note.outlinks) {
        if (title !== target && nodeIndex[title] && nodeIndex[target]) {
          const key = `${title}\0${target}`;
          if (!linkKeys.has(key)) {
            linkKeys.add(key);
            this.links.push({
              source: nodeIndex[title],
              target: nodeIndex[target]
            });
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

    this.simulate(160);
  }

  resolveLabelCollisions(pinnedNode = null, iterations = 18) {
    const padding = 4;
    for (let iter = 0; iter < iterations; iter++) {
      let moved = false;
      for (let i = 0; i < this.nodes.length; i++) {
        for (let j = i + 1; j < this.nodes.length; j++) {
          const a = this.nodes[i];
          const b = this.nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;

          const minW = a.halfW + b.halfW + padding;
          const minH = a.halfH + b.halfH + padding;
          const overlapX = minW - Math.abs(dx);
          const overlapY = minH - Math.abs(dy);

          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            let pushX = 0;
            let pushY = 0;

            if (overlapX < overlapY) {
              const signX = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
              pushX = signX * overlapX;
            } else {
              const signY = dy === 0 ? (j % 2 === 0 ? 1 : -1) : Math.sign(dy);
              pushY = signY * overlapY;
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
          const repulsionRange = 360;
          if (dist < repulsionRange) {
            const force = ((repulsionRange - dist) / dist) * 0.08;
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
        const restLength = 175;
        const force = (dist - restLength) * 0.025;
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

    this.resolveLabelCollisions(pinnedNode, 18);
    this.render();
  }

  render() {
    const theme = this.getThemeColors();
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.save();
    this.ctx.translate(this.panX, this.panY);
    this.ctx.scale(this.zoom, this.zoom);

    const headLen = 8;
    const headAngle = Math.PI / 6;

    for (const link of this.links) {
      const { source, target } = link;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const dist = Math.hypot(dx, dy);
      if (dist < source.radius + target.radius + 6) continue;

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

      this.ctx.strokeStyle = theme.linkStroke;
      this.ctx.lineWidth = 1.4;
      this.ctx.beginPath();
      this.ctx.moveTo(startX, startY);
      this.ctx.lineTo(endX, endY);
      this.ctx.stroke();

      const angle = Math.atan2(endY - startY, endX - startX);
      this.ctx.fillStyle = theme.arrowFill;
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
    }

    this.ctx.font = 'bold 12px sans-serif';
    this.ctx.textAlign = 'center';

    for (const node of this.nodes) {
      const color = this.getNodeColor(node.title, node.note);
      const glowColor = this.hexToRgba(color, 0.18);

      this.ctx.beginPath();
      this.ctx.arc(node.x, node.y, node.radius + 3, 0, Math.PI * 2);
      this.ctx.fillStyle = glowColor;
      this.ctx.fill();

      this.ctx.beginPath();
      this.ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      this.ctx.fillStyle = color;
      this.ctx.fill();

      this.ctx.fillStyle = theme.labelColor;
      this.ctx.fillText(node.title, node.x, node.y + node.radius + 16);
    }

    this.ctx.restore();
  }

  initEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousedown', e => {
      const rect = this.canvas.getBoundingClientRect();
      const mouseX = (e.clientX - rect.left - this.panX) / this.zoom;
      const mouseY = (e.clientY - rect.top - this.panY) / this.zoom;

      for (const node of this.nodes) {
        const dx = node.x - mouseX;
        const dy = node.y - mouseY;
        if (Math.sqrt(dx * dx + dy * dy) < node.radius + 4) {
          this.draggedNode = node;
          if (this.onSelectNode) {
            this.onSelectNode(node.title, { newTab: e.ctrlKey || e.metaKey || e.button === 1 });
          }
          return;
        }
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
      } else if (this.isDragging) {
        this.panX += e.clientX - this.lastMouseX;
        this.panY += e.clientY - this.lastMouseY;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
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
      this.zoom = Math.min(Math.max(this.zoom * zoomFactor, 0.4), 2.5);
      this.render();
    });
  }
}

window.KnowledgeGraph = KnowledgeGraph;
