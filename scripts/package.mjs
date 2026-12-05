#!/usr/bin/env node
/**
 * Builds the single-zip release: release/ArshiaRouter-v<version>.zip
 *
 *   index.js        whole server bundled with esbuild (all JS deps inlined, CommonJS, Node >= 20)
 *   sql-wasm.wasm   SQLite WebAssembly build used on Node versions without node:sqlite
 *   public/         prebuilt React panel
 *   package.json    main/start = index.js, no dependencies
 *   .env.example, README-INSTALL.md, LICENSE, NOTICE.md
 *
 * The zip never contains data/ (database, keys), so extracting a new release over an old one keeps all data.
 * Usage: node scripts/package.mjs [--skip-web]
 *   ARSHIA_PACKAGE_VERSION=x.y.z ARSHIA_PACKAGE_OUT=dir  → test build with another version number
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import yazl from 'yazl';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
// ARSHIA_PACKAGE_VERSION / ARSHIA_PACKAGE_OUT: build a test package with another version into another folder
// (used by scripts/e2e-update.mjs); normal releases use package.json and release/.
const version = process.env.ARSHIA_PACKAGE_VERSION || pkg.version;
const releaseDir = process.env.ARSHIA_PACKAGE_OUT ? path.resolve(process.env.ARSHIA_PACKAGE_OUT) : path.join(root, 'release');
const stage = path.join(releaseDir, 'stage');
const zipName = `ArshiaRouter-v${version}.zip`;
const zipPath = path.join(releaseDir, zipName);

const log = (m) => console.log(`[package] ${m}`);

// 1. panel
if (!process.argv.includes('--skip-web')) {
  log('building panel (vite)…');
  execSync('npx vite build --config web/vite.config.ts', { cwd: root, stdio: 'inherit' });
}
const webDist = path.join(root, 'dist', 'web');
if (!fs.existsSync(path.join(webDist, 'index.html'))) throw new Error('dist/web/index.html missing — panel build failed');

// 2. stage dir
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// 3. server bundle
log('bundling server (esbuild)…');
const result = await esbuild.build({
  entryPoints: [path.join(root, 'server/src/index.ts')],
  outfile: path.join(stage, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  minify: true,
  legalComments: 'eof',
  sourcemap: false,
  logLevel: 'warning',
  metafile: true,
  define: {
    __ARSHIA_BUNDLE__: 'true',
    __ARSHIA_VERSION__: JSON.stringify(version),
    'import.meta.url': '__arshia_import_meta_url'
  },
  banner: {
    js: `/*! ArshiaRouter v${version} | MIT | https://github.com/arshia8058/ArshiaRouter */\n"use strict";var __arshia_import_meta_url=require("url").pathToFileURL(__filename).href;`
  }
});
const inputs = Object.keys(result.metafile.inputs);
if (inputs.some((f) => f.includes('better-sqlite3') || f.endsWith('.node'))) throw new Error('native module found in bundle');

// 4. assets
fs.cpSync(webDist, path.join(stage, 'public'), { recursive: true });
fs.copyFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'), path.join(stage, 'sql-wasm.wasm'));
for (const f of ['LICENSE', 'NOTICE.md', '.env.example']) fs.copyFileSync(path.join(root, f), path.join(stage, f));
fs.copyFileSync(path.join(root, 'scripts', 'README-INSTALL.md'), path.join(stage, 'README-INSTALL.md'));
const relPkg = {
  name: 'arshiarouter',
  version,
  description: pkg.description,
  private: true,
  license: pkg.license,
  main: 'index.js',
  scripts: { start: 'node index.js' },
  engines: { node: '>=20' },
  dependencies: {}
};
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(relPkg, null, 2) + '\n');

// 5. zip (files at the zip root, deterministic order and timestamps)
log('zipping…');
fs.rmSync(zipPath, { force: true });
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs);
    else files.push(abs);
  }
})(stage);
if (files.some((f) => path.relative(stage, f).split(path.sep)[0] === 'data')) throw new Error('data/ must never be packaged');
const zip = new yazl.ZipFile();
const mtime = new Date('2026-01-01T00:00:00Z');
for (const abs of files) {
  const rel = path.relative(stage, abs).split(path.sep).join('/');
  zip.addFile(abs, rel, { mtime, mode: 0o100644, compress: !rel.endsWith('.woff2') });
}
zip.end();
await new Promise((resolve, reject) => {
  zip.outputStream.pipe(fs.createWriteStream(zipPath)).on('close', resolve).on('error', reject);
});

const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
log(`index.js ${kb(fs.statSync(path.join(stage, 'index.js')).size)}, ${files.length} files`);
log(`done: ${path.relative(root, zipPath)} (${kb(fs.statSync(zipPath).size)})`);
