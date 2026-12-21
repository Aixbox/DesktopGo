import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '@tauri-apps/cli'

// Tauri renames Cargo's main executable and recreates the NSIS output directory.
// Keep both operations outside the production release tree.
const root = fileURLToPath(new URL('../', import.meta.url))
process.env.CARGO_TARGET_DIR = path.join(root, 'src-tauri', 'target', 'installer-test')
await run(['build', '--bundles', 'nsis', '--ci', '--config', 'src-tauri/tauri.nsis.test.conf.json'])
