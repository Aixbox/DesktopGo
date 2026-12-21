# DesktopGo NSIS template maintenance

DesktopGo owns a custom Tauri NSIS template so interactive installs can always ask for a
language while passive updater installs keep the native progress window without opening that
dialog.

## File ownership

- `installer.nsi.upstream` is an unmodified copy of Tauri's upstream template. Its exact source,
  CLI version, and normalized SHA-256 are recorded in `installer-template-source.json`.
- `installer.nsi` is generated from the upstream copy. Do not edit it manually.
- `installer-hooks.nsh` handles language selection, the Everything and auto-start options, and
  the directory check that protects DesktopGo when installing or uninstalling DesktopGo Test.
- NSIS upgrades skip the maintenance page and overwrite the existing installation. Same-version
  maintenance, downgrade handling, and WiX migration use Tauri's original paths.
- `scripts/sync-nsis-template.mjs` is the only place that describes allowed template changes.

`pnpm nsis:template:check` verifies the pinned CLI version, upstream hash, patch anchors, and
generated output. Every Tauri build runs this check through `beforeBuildCommand`.

## Running both editions

DesktopGo Test uses `Ctrl+Alt+Space` to open the launchpad. The main window and the settings
window receive the same default from Rust at startup. DesktopGo uses `Ctrl+Space`.

After installing the CLI in each edition's settings, open a new terminal. Run
`desktopgo-test-cli layout get` for DesktopGo Test and `desktopgo-cli layout get` for DesktopGo.
Each command reads the `cli.pipe` next to its own executable in `%LOCALAPPDATA%\<productName>\bin`.

## Updating Tauri

1. Pin the new `@tauri-apps/cli` version in `package.json` and update `pnpm-lock.yaml`.
2. Download that CLI tag's `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi` to
   `installer.nsi.upstream`.
3. Update `installer-template-source.json` with the matching tag URL, version, and normalized
   SHA-256.
4. Run `pnpm nsis:template:sync`. If an anchor changed, review the upstream `.onInit` and page
   ordering before updating the patch definitions.
5. Review the generated template diff, then run `pnpm nsis:template:check` and
   `pnpm build:installer`.

## Branding bitmaps

The header and welcome/finish sidebar use 3x-density BMP files so MUI2 can scale from a sharp
source at common Windows DPI settings. Regenerate all native icon assets from `public/logo.svg`
with:

```powershell
pnpm branding:generate
```

The generated PNG, ICO, ICNS, and BMP files under `src-tauri/icons` are build artifacts and are
not committed. `public/logo.svg` is the single source of truth for DesktopGo branding.

The script preserves the logical MUI2 aspect ratios (`150x57` and `164x314`); the committed
bitmaps are `450x171` and `492x942`. `installer-hooks.nsh` selects `AspectFitHeight` instead of
MUI2's default `FitControl`, preventing independent horizontal and vertical stretching. Keep
these bitmaps free of text: NSIS scales the complete raster image, while native installer labels
remain sharp and DPI-aware.
