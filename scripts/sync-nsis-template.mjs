import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nsisDirectory = path.join(repositoryRoot, "src-tauri", "nsis");
const sourceManifestPath = path.join(nsisDirectory, "installer-template-source.json");
const upstreamTemplatePath = path.join(nsisDirectory, "installer.nsi.upstream");
const customTemplatePath = path.join(nsisDirectory, "installer.nsi");
const packageJsonPath = path.join(repositoryRoot, "package.json");

const generatedHeader = `; This file is generated from installer.nsi.upstream.
; Project behavior belongs in installer-hooks.nsh. Run pnpm nsis:template:sync after updating Tauri.

`;

const patches = [
  {
    name: "installer language initialization hook",
    upstream: `  !if "\${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif`,
    custom: `  !if "\${DISPLAYLANGUAGESELECTOR}" == "true"
    ; DesktopGo extension: passive updates reuse the stored language without opening a dialog.
    !ifmacrodef NSIS_HOOK_SELECT_INSTALLER_LANGUAGE
      !insertmacro NSIS_HOOK_SELECT_INSTALLER_LANGUAGE
    !else
      !insertmacro MUI_LANGDLL_DISPLAY
    !endif
  !endif`,
  },
  {
    name: "capture autostart choice before upgrade",
    upstream: `  !insertmacro SetContext\n\n  \${If} $INSTDIR == "\${PLACEHOLDER_INSTALL_DIR}"`,
    custom: `  !insertmacro SetContext
  !ifmacrodef NSIS_HOOK_CAPTURE_AUTOSTART
    !insertmacro NSIS_HOOK_CAPTURE_AUTOSTART
  !endif

  \${If} $INSTDIR == "\${PLACEHOLDER_INSTALL_DIR}"`,
  },
  {
    name: "direct overwrite for NSIS upgrades",
    upstream: `  ; Upgrading
  \${ElseIf} $R0 = 1`,
    custom: `  ; Upgrading
  \${ElseIf} $R0 = 1
    ; Skip the maintenance page for in-place NSIS upgrades. WiX still needs migration.
    \${IfThen} $WixMode <> 1 \${|} Abort \${|}`,
  },
  {
    name: "never uninstall NSIS on upgrade when leaving the maintenance page",
    upstream: `  \${ElseIf} $R0 = 1 ; Upgrading
    \${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    \${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    \${EndIf}`,
    custom: `  \${ElseIf} $R0 = 1 ; Upgrading
    Goto reinst_done`,
  },
  {
    name: "custom installer pages hook",
    upstream: `; 6. Start menu shortcut page
Var AppStartMenuFolder`,
    custom: `; DesktopGo extension: project pages are declared by installer-hooks.nsh at this position.
!ifmacrodef NSIS_HOOK_INSTALLER_PAGES
  !insertmacro NSIS_HOOK_INSTALLER_PAGES
!endif

; 6. Start menu shortcut page
Var AppStartMenuFolder`,
  },
  {
    name: "finish page auto-start hook",
    upstream: `!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH`,
    custom: `!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
; DesktopGo extension: the finish page gains an auto-start checkbox, wired by
; installer-hooks.nsh through the NSIS_HOOK_FINISH_PAGE macro.
!ifmacrodef NSIS_HOOK_FINISH_PAGE
  !insertmacro NSIS_HOOK_FINISH_PAGE
!endif
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH`,
  },
  {
    name: "silent bulk app data deletion",
    upstream: `    SetShellVarContext current
    RmDir /r "$APPDATA\\\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\\\${BUNDLEID}"`,
    custom: `    SetShellVarContext current
    ; DesktopGo extension: the data directory holds thousands of small icon cache
    ; files (icons\\library\\*.img). RmDir /r prints one "Delete file:" line per
    ; file, and the detail window (a RichEdit) re-renders per line — the UI crawl
    ; is orders of magnitude slower than the actual IO (3000 files: ~0.2s raw).
    ; Silence the per-file output so uninstall finishes at filesystem speed.
    SetDetailsPrint none
    RmDir /r "$APPDATA\\\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\\\${BUNDLEID}"
    SetDetailsPrint lastused`,
  },
];

function normalizeLineEndings(value) {
  return value.replace(/\r\n/g, "\n");
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function replaceExactlyOnce(template, patch) {
  const firstIndex = template.indexOf(patch.upstream);
  const lastIndex = template.lastIndexOf(patch.upstream);
  if (firstIndex === -1 || firstIndex !== lastIndex) {
    throw new Error(
      `Cannot apply ${patch.name}: expected its upstream anchor exactly once. ` +
        "Review the new Tauri template before regenerating.",
    );
  }
  return template.replace(patch.upstream, patch.custom);
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function buildExpectedTemplate() {
  const [sourceManifest, packageJson, upstreamFile] = await Promise.all([
    readJson(sourceManifestPath),
    readJson(packageJsonPath),
    readFile(upstreamTemplatePath, "utf8"),
  ]);
  const upstreamTemplate = normalizeLineEndings(upstreamFile);
  const configuredCliVersion = packageJson.devDependencies?.["@tauri-apps/cli"];

  if (configuredCliVersion !== sourceManifest.tauriCliVersion) {
    throw new Error(
      `Tauri CLI ${configuredCliVersion ?? "is not configured"} does not match the NSIS template source ` +
        `${sourceManifest.tauriCliVersion}. Download the matching upstream template first.`,
    );
  }
  if (sha256(upstreamTemplate) !== sourceManifest.sha256) {
    throw new Error(
      "installer.nsi.upstream does not match installer-template-source.json. " +
        "Verify the source URL and update its SHA-256 intentionally.",
    );
  }

  return patches.reduce(replaceExactlyOnce, generatedHeader + upstreamTemplate);
}

async function main() {
  const expectedTemplate = await buildExpectedTemplate();
  const writeMode = process.argv.includes("--write");
  if (writeMode) {
    await writeFile(customTemplatePath, expectedTemplate, "utf8");
    console.log("Updated src-tauri/nsis/installer.nsi from the verified upstream template.");
    return;
  }

  const currentTemplate = normalizeLineEndings(await readFile(customTemplatePath, "utf8"));
  if (currentTemplate !== expectedTemplate) {
    throw new Error(
      "src-tauri/nsis/installer.nsi is out of sync. Run pnpm nsis:template:sync and review the diff.",
    );
  }
  console.log("NSIS custom template matches its verified upstream source and allowed patches.");
}

await main();
