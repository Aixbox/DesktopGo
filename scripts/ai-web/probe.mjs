// Optional isolated check; the main crate also compiles and tests this module.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const dir = 'ai-web/check/'
mkdirSync(dir, { recursive: true })
const deps = readFileSync('../../src-tauri/Cargo.toml', 'utf8')
  .split(/\r?\n/)
  .filter(l =>
    /^(serde|serde_json|tauri|tauri-plugin-dialog|regex|tokio|tokio-util|uuid|sha2|reqwest|tempfile) =/.test(
      l
    )
  )
  .join('\n')
writeFileSync(
  dir + 'Cargo.toml',
  '[package]\nname="ai-web-probe"\nversion="0.0.0"\nedition="2021"\n[lib]\npath="probe.rs"\n[dependencies]\n' +
    deps
)
writeFileSync(
  dir + 'probe.rs',
  '#[path="../../../../src-tauri/src/agent/web/mod.rs"] pub mod web;\n'
)
copyFileSync('../../src-tauri/Cargo.lock', dir + 'Cargo.lock')
execFileSync(
  'cargo',
  ['test', '--offline', '--manifest-path', dir + 'Cargo.toml', '--', '--include-ignored'],
  {
    stdio: 'inherit',
    env: { ...process.env, DESKTOPGO_WEB_PROBE_DIR: process.cwd() + '/ai-web' },
  }
)
