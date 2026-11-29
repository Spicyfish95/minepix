# MinePix

A Windows desktop editor for pixel art, frame-by-frame animation and game assets. Keep references, drawing, terrain connection previews, normal maps and engine exports in one workspace.

[简体中文](README.md) · [User guide (Chinese)](docs/USER_GUIDE.md)

**Free and open source · Windows x64 · Chinese / English · Source version 2.0.14**

[Download the Windows x64 installer](https://github.com/Spicyfish95/minepix/releases/latest)

![MinePix dark workspace with the pixel canvas, palette, preview, layers and a four-frame animation timeline](docs/images/workspace-en.png)

*The “Forest glow” example shows drawing and animation together. All screenshots were captured from the alpha.4 desktop app; the feature screenshots below use the Chinese interface.*

## MinePix highlights

### A lightweight Windows installer

Built with Tauri 2, Rust and system WebView2, with Rust handling file operations, project storage and format codecs. The installer reuses system WebView2 instead of bundling a separate browser runtime. See the matching release assets for its size; the installer is also cached for updates.

### Check terrain connections as you draw tiles

Assign tile terrain and neighbor rules in the Tileset panel, then inspect connections in Terrain Preview. Pixel-based automatic annotation helps check corners and seams while creating assets. The preview is for checking assets and does not enter artwork composition or exports.

![Dirt atlas in the center, connected terrain on the left and 32×32 corner-matching tile rules on the right](docs/images/terrain-preview.png)

*Slice dirt.ase into 32×32 tiles, automatically annotate corner rules, then paint terrain in the preview to check connections. Try the [dirt corner-matching example](examples/dirt-corners.pix).*

### Deliver assets to game engines

Export images, animations and sprite sheets, with presets for **Phaser 3 atlases and animations** and **Godot 4 SpriteFrames**. Configure trimming, packing and edge extrusion. Normal map export includes object, character, architecture and terrain presets, with a lighting preview to inspect the result.

![Normal map export showing the generated normals beside an interactive lighting preview](docs/images/normal-map.png)

*Inspect the normals and lighting before exporting a PNG with transparency. The [user guide](docs/USER_GUIDE.md) also illustrates engine atlas export settings.*

### Link references to your artwork

Import multiple reference images, move and scale them, pick colors and change their stacking order. PIX stores source paths and display transforms, then reloads the images when opened. References stay out of exported artwork, and missing files can be relinked. Legacy embedded references without paths are cleared on opening; the original file changes only when you save.

![Character and palette references beside the editable pixel canvas](docs/images/reference-board.png)

*Keep character studies and palette samples beside the canvas without including them in exports. Import local images to try moving, scaling and picking colors.*

### Keep editable projects and export for each purpose

Compressed binary **PIX** projects retain layers, frames, palettes and reference paths. Use **ASE / Aseprite** for exchange with other editors. The default save format also supports PNG, WebP, JPG, JPEG, SVG, ICO and GIF as a single image of the current visible frame; GIF saves one frame too. Separate exports support animation, PNG sequences and engine atlases.

### Capture and collect references

On Windows, hold `Alt` to pick a screen color even when MinePix is in the background and the pointer is already outside its window. Click with the eyedropper cursor to sample, or release Alt or press Esc to cancel.

On Windows, press `Ctrl+1` to enter capture mode on the monitor under the pointer. Drag a selection, then double-click inside it or press Enter to copy. Double-click before selecting to capture the full monitor. Linux disables screen capture and global screen color picking. The canvas eyedropper and Alt color picking on the canvas are available. Hover over the reference panel and press `Ctrl+V` to import clipboard images. Detached reference, preview and terrain preview windows can be pinned on top.

## Drawing and animation tools

| Task | Tools |
| --- | --- |
| Pixel drawing | Pencil, eraser, fill, shapes, symmetry and pattern brushes |
| Project size | No fixed 32M total-pixel cap; practical sizes depend on memory and target formats, with layer/frame and file-size limits retained |
| Selections and adjustments | Rectangle, ellipse, lasso, magic wand, cross-project paste preserving irregular masks, new canvas sized from copied bounds, scale and rotation, color adjustments and outlines |
| Layers and color | Groups, blend modes, RGBA, grayscale, true indexed color and palette editing |
| Animation | Frame durations, tags, onion skinning, linked cels and cel range editing |
| Export paths | Confirm to save directly into the configured directory; quick export remembers exact destinations per project |
| Data paths | Binary recovery, export and window transfer; typed pixel buffers and on-demand indexed-color caches |
| ASE loading | Source-sized cels, independent positions, index-only transfer for indexed sprites and visible loading status |
| Workspace | Adjustable panels, multiple windows, configurable shortcuts and project recovery |

## Install and get started

Use the download above for a per-user installation. The installer offers English, Simplified Chinese and Traditional Chinese; the editor interface offers Chinese and English. WebView2 Runtime is required; follow the installer prompts if it is missing. Choose MinePix in Windows “Open with” to change a file's default application.

On Arch Linux x64, build and install `minepix-bin` with `makepkg -si` from the [AUR packaging directory](packaging/aur). Once listed on the AUR, install with `paru -S minepix-bin` and update with `paru -Syu`.

1. Press `Ctrl+N` to create a canvas, then `B` to draw with the pencil.
2. Press `Ctrl+S` to save a `.pix` project for further editing.
3. Add frames in the timeline and use File → Export to create delivery files.

You can also open the [mushroom example](examples/mushroom.pix). See the [user guide](docs/USER_GUIDE.md) for more workflows.

## Updates

Keep copies of important artwork. Startup checks are enabled by default for new settings and automatically download new versions. Change this in Help → About; existing choices are preserved. Help → Check for updates also offers manual checks. Verified packages survive application restarts without another download. Click the theme-colored update icon at the bottom right (tooltip: “Update available”) to restart and update, following the prompts for unsaved projects. Successful updates remove downloaded packages and temporary installer files.

For manual downloads, choose `MinePix_<version>_x64-setup.exe` on Windows, or `MinePix_<version>_amd64.AppImage` (supports signed auto-updates) / `MinePix_<version>_amd64.deb` on Linux x64 from the matching `minepix-v<version>` release. `.sig` files are used by the updater. The `tauri-latest` release hosts the update channel manifest.

## Development

Windows requires Node.js 24, stable Rust MSVC, Windows SDK and C++ Build Tools; Linux requires Node.js 24, stable Rust and WebKitGTK 4.1 / GTK 3 development libraries (see [Build, signing, releases and updates](docs/RELEASING.md)).

```powershell
npm ci
npm run desktop
```

Ordinary main pushes and pull requests do not trigger Actions. Only `minepix-v*` tag pushes run Windows x64 and Linux x64 tests, build signed installers in parallel and publish updates. Run relevant tests locally during development.

- [User guide](docs/USER_GUIDE.md)
- [Development and verification](docs/DEVELOPMENT.md)
- [Build, signing, releases and updates](docs/RELEASING.md)
- [Binary PIX format](docs/PROJECT_FORMAT.md)
- [Differential update protocol](docs/DIFFERENTIAL_UPDATES.md)
- [Examples](examples/README.md)
- [Third-party licenses](THIRD_PARTY_NOTICES.md)

Operational guides are currently in Chinese. Report issues with reproduction steps and a minimal example. MinePix uses the [MIT License](LICENSE); third-party licenses are listed separately.
