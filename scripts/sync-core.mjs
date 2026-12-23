// Syncs shared protocol/wire core modules from upstream:
// https://github.com/ShawTim/gemini-app2api (MIT License, last synced: 36effec / v1.20.0)

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const sourceRoot = path.resolve(
  process.env.GEMINI_APP2API_ROOT || path.join(pkgRoot, '..', 'gemini-app2api'),
);
const coreRoot = path.join(pkgRoot, 'core');

export const CORE_FILES = [
  'native-wire/consumer-tool-codec.mjs',
  'native-wire/oauth-loopback.mjs',
  'native-wire/protobuf.mjs',
  'native-wire/robin-current.mjs',
  'src/native-provider.mjs',
  'src/openai-contract.mjs',
  'src/openai-usage.mjs',
  'src/prompt-tool-schema.mjs',
  'src/responses-tool-namespaces.mjs',
  'src/tool-protocol.mjs',
  'src/image-input.mjs',
  'src/image-url.mjs',
  'src/gateway/oauth-client-defaults.mjs',
  'src/gateway/outbound-proxy.mjs',
  'src/gateway/automatic-recovery.mjs',
  'src/gateway/continuation-cache.mjs',
  'src/gateway/continuation-prompt.mjs',
  'src/gateway/image-download.mjs',
  'src/gateway/image-upload.mjs',
  'src/gateway/native-conversation-cleanup.mjs',
  'src/gateway/native-diagnostic.mjs',
  'src/gateway/native-evidence.mjs',
  'src/gateway/native-frame.mjs',
  'src/gateway/native-idle.mjs',
  'src/gateway/native-response-limits.mjs',
  'src/gateway/native-search-citations.mjs',
  'src/gateway/native-search-diagnostic.mjs',
  'src/gateway/native-search-metadata.mjs',
  'src/gateway/native-stream-buffer.mjs',
  'src/gateway/native-tool-guidance.mjs',
  'src/gateway/native-transport.mjs',
  'src/gateway/native-unary.mjs',
  'src/gateway/output-recovery.mjs',
  'src/gateway/quota-failover.mjs',
  'src/gateway/quota-transport.mjs',
  'src/gateway/quota.mjs',
  'src/gateway/response-delivery.mjs',
  'src/gateway/soft-error.mjs',
  'src/gateway/structured-output.mjs',
  'src/gateway/subscription.mjs',
  'src/gateway/subscription-transport.mjs',
  'src/gateway/terms.mjs',
];

export const DOC_FILES = ['LICENSE', 'DISCLAIMER.md'];

if (!fs.existsSync(sourceRoot)) {
  throw new Error(`Source repository not found: ${sourceRoot}`);
}

for (const rel of CORE_FILES) {
  const src = path.join(sourceRoot, rel);
  const dst = path.join(coreRoot, rel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source file: ${src}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

for (const rel of DOC_FILES) {
  const src = path.join(sourceRoot, rel);
  const dst = path.join(pkgRoot, rel);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
  }
}

console.log(`Synced ${CORE_FILES.length} core files and ${DOC_FILES.length} root files into ${pkgRoot}`);

// The plugin version follows the upstream gemini-app2api release it was synced from.
function upstreamSha() {
  try {
    return execFileSync('git', ['-C', sourceRoot, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function syncVersion(sha) {
  const upstreamPkgPath = path.join(sourceRoot, 'package.json');
  if (!fs.existsSync(upstreamPkgPath)) {
    console.warn('No upstream package.json found, keeping the current version');
    return null;
  }
  const version = JSON.parse(fs.readFileSync(upstreamPkgPath, 'utf8')).version;
  if (!version) throw new Error('Upstream package.json has no version field');

  const pkgPath = path.join(pkgRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (pkg.version !== version) {
    pkg.version = version;
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  }

  const ref = sha ?? 'unknown';
  // Keep the "last synced" note in this file's header current.
  const selfPath = path.join(__dirname, 'sync-core.mjs');
  const self = fs.readFileSync(selfPath, 'utf8');
  const updatedSelf = self.replace(
    /last synced: [0-9a-z]+ \/ v[0-9A-Za-z.\-+]+/,
    `last synced: ${ref} / v${version}`,
  );
  if (updatedSelf !== self) fs.writeFileSync(selfPath, updatedSelf);

  // ...and the provenance line in the README.
  const readmePath = path.join(pkgRoot, 'README.md');
  if (fs.existsSync(readmePath)) {
    const readme = fs.readFileSync(readmePath, 'utf8');
    const updatedReadme = readme.replace(
      /synced from commit \[`[0-9a-z]+`\]\(([^)]*\/commit\/)[0-9a-z]+\) \(`v[^`]+`\)/,
      `synced from commit [\`${ref}\`]($1${ref}) (\`v${version}\`)`,
    );
    if (updatedReadme !== readme) fs.writeFileSync(readmePath, updatedReadme);
  }

  return version;
}

const version = syncVersion(upstreamSha());
if (version) console.log(`Version now tracks upstream v${version}`);
