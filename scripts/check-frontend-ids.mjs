// Verifies that index.html still contains every DOM id the frontend JS depends on.
// Usage: node scripts/check-frontend-ids.mjs [path-to-index.html]
import { readFileSync } from 'node:fs';

const path = process.argv[2] || 'src/main/resources/static/index.html';
const html = readFileSync(path, 'utf8');

const REQUIRED = [
  'auth-form', 'auth-fields', 'auth-username', 'auth-password', 'auth-login',
  'auth-register', 'auth-logout', 'auth-user', 'auth-message',
  'doc-form', 'doc-input', 'doc-open', 'doc-new', 'doc-current', 'doc-role', 'doc-message',
  'statusbar', 'status-connection', 'status-doc', 'status-role', 'status-site',
  'status-chars', 'status-error',
  'rail-presence', 'presence-toggle', 'rail-presence-avatars',
  'editor', 'members-panel', 'members-list', 'grant-form', 'grant-username',
  'grant-role', 'grant-submit', 'grant-message',
  'style-toolbar', 'style-bold', 'style-italic', 'style-underline',
  'style-size', 'style-color',
  'paragraph-align', 'paragraph-indent', 'paragraph-space-before',
  'paragraph-space-after', 'paragraph-line-height',
];

const present = new Set([...html.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map(m => m[1]));
const missing = REQUIRED.filter(id => !present.has(id));

if (missing.length) {
  console.error(`MISSING ${missing.length} id(s): ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`OK: all ${REQUIRED.length} required ids present in ${path}`);
