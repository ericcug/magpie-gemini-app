// Syncs shared protocol/wire core modules from the upstream remote:
// https://github.com/ShawTim/gemini-app2api (MIT License)
//
// Source of truth is this repository's `upstream/main` branch, exported with
// `git archive`. Set GEMINI_APP2API_ROOT to read from a local checkout instead.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const coreRoot = path.join(pkgRoot, 'core');

function git(args, options = {}) {
  return execFileSync('git', ['-C', pkgRoot, ...args], {
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
}

// Export the upstream branch into a temp directory so no sibling clone is needed.
function exportUpstream(ref) {
  git(['fetch', '--prune', '--tags', 'upstream'], { stdio: 'inherit' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-app2api-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const archive = git(['archive', '--format=tar', ref]);
  execFileSync('tar', ['-x', '-C', dir], { input: archive });
  return dir;
}

const sourceRoot = process.env.GEMINI_APP2API_ROOT
  ? path.resolve(process.env.GEMINI_APP2API_ROOT)
  : exportUpstream(process.env.GEMINI_UPSTREAM_REF || 'upstream/main');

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
  'src/gateway/image-download.mjs',
  'src/gateway/image-upload.mjs',
  'src/gateway/native-conversation-cleanup.mjs',
  'src/gateway/native-diagnostic.mjs',
  'src/gateway/native-evidence.mjs',
  'src/gateway/native-response-limits.mjs',
  'src/gateway/native-search-citations.mjs',
  'src/gateway/native-search-diagnostic.mjs',
  'src/gateway/native-search-metadata.mjs',
  'src/gateway/native-transport.mjs',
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
