# Zen Notes

A fast, distraction-free, high-contrast local note-taking knowledge base designed for Linux.

## Display & Hardware Tuning
- Tuned for 15.6" 1366×768 WLED TN displays (pure pitch-black `#000000` background to eliminate backlight gray wash, with crisp, bold white typography).
- Ultra-low memory footprint (~35–55 MB vs Obsidian's 400+ MB).

## Features Included
- **Zero-fatigue note creation**: 
  - One-click **Daily Note** (auto-formatted e.g. `Daily YYYY-MM-DD.md`)
  - One-click **New Note** with automatic timestamp naming (e.g. `Note 2026-11-25 2151.md`) so you can type immediately without thinking of names beforehand.
- **Wikilinks & Backlinks**: `[[Target Note]]` syntax with real-time bidirectional linking in the right sidebar.
- **2D Canvas Knowledge Graph**: Lightweight force-directed graph (no WebGL / GPU battery drain). Drag nodes, zoom/pan, click node to open.
- **Floating Quick Switcher**: Press `Ctrl+O` or `Ctrl+K` for a centered fuzzy search modal that hovers over your notes.
- **Tabbed Interface**: Open multiple notes simultaneously with tab switching.
- **Dual Mode**: Toggle between Markdown edit mode and rendered reading view (`Ctrl+E`).
- **Sidebar Toggles**: `Ctrl+\` for left file tree, `Ctrl+Shift+\` for right backlink inspector.

## Testing Right Now
You can open `ui/index.html` in Firefox or Brave:
```bash
firefox /home/yashw/Projects/zen-notes/ui/index.html
```
or
```bash
brave /home/yashw/Projects/zen-notes/ui/index.html
```

## Running as Native Desktop App (Tauri v2)
Once `cargo-tauri` is installed (`sudo pacman -S cargo-tauri`), run:
```bash
cd /home/yashw/Projects/zen-notes/src-tauri
cargo tauri dev
```

## Building & Linux Desktop Integration
Build the release binary (`src-tauri/target/release/zen-notes`):
```bash
./build.sh
```

Build and install the binary, freedesktop entry (`packaging/linux/zen-notes.desktop`), and SVG icon (`src-tauri/icons/icon.svg`) into `~/.local`:
```bash
./build.sh --install
```

To build Linux distribution packages (`.deb` / `.AppImage`) via `cargo-tauri`:
```bash
./build.sh --bundle
```
