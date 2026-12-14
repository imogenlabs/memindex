#!/usr/bin/env node
'use strict';

// Announces a MemIndex release in the Imogen Labs Discord announcements channel: one message per release,
// built from the GitHub release's notes (the changelog section). Same wire as Eight.ly OS, the Eight.ly
// Agent and the Backup Server (their scripts/announce-release.py). Run by .github/workflows/announce-release.yml.
//
//   announce-release.cjs --tag v1.8.7 --notes-file notes.md --url <release page>          post it
//   announce-release.cjs --tag v1.8.7 --notes-file notes.md --url <release page> --print  print, post nothing
//
// The webhook comes from DISCORD_WEBHOOK_URL and is never printed. A missing webhook is a failure, never a
// skip. On a post it prints "message-id=<id>" for the receipt.

const fs = require('fs');
const { TICKET_KEYS } = require('./old-name-allowlist.cjs');

const STABLE_TAG = /^v\d+\.\d+\.\d+$/;
const DISCORD_LIMIT = 2000;
// A hash has both letters and digits, so a plain number (10000000) is not one.
const COMMIT_HASH = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g;
// An all-digit hash still counts when the text calls it a commit.
const NAMED_COMMIT = /\bcommits?\s+[0-9a-f]{7,40}\b/gi;
const RECEIPT = /<!-- announced in Discord:[^>]*-->/g;

// The release notes' bullet lines, one note each (continuation lines join the note above).
function notesFrom(body) {
  const notes = [];
  for (const raw of body.replace(RECEIPT, '').split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*[-*] /.test(line)) notes.push(line.replace(/^\s*[-*] /, '').trim());
    else if (notes.length && /^\s{2,}\S/.test(line)) notes[notes.length - 1] += ' ' + line.trim();
  }
  return notes.filter(Boolean);
}

function compose(tag, notes, url) {
  const head = `**MemIndex ${tag.slice(1)} is out.**\n\nWhat changed:\n`;
  const tail = `\n\nUpdate with \`npx memindex update\`. Full notes: ${url}`;
  const lines = notes.map(n => `- ${n}`);
  // Discord refuses a message over 2000 characters: drop whole notes from the end and say how many.
  for (let keep = lines.length; keep >= 0; keep--) {
    const body = lines.slice(0, keep);
    if (keep < lines.length) body.push(`- And ${lines.length - keep} more in the full notes.`);
    const text = head + body.join('\n') + tail;
    if (text.length <= DISCORD_LIMIT) return text;
  }
  throw new Error('the message cannot fit in one Discord post');
}

// Anything in the message a customer should not read: our ticket keys (the repository's own list, so
// UTF-8 or SHA-256 pass) and commit hashes.
function problems(text) {
  const words = text.replace(/https?:\/\/\S+/g, '');
  return [...new Set([...(words.match(TICKET_KEYS) || []), ...(words.match(COMMIT_HASH) || []), ...(words.match(NAMED_COMMIT) || [])])].sort();
}

function build(tag, body, url) {
  if (!STABLE_TAG.test(tag)) return { reason: `${JSON.stringify(tag)} is not a release tag like v1.8.7` };
  const notes = notesFrom(body);
  if (notes.length === 0) return { reason: 'the release notes have no entries, so there is nothing to tell customers' };
  const message = compose(tag, notes, url);
  const bad = problems(message);
  if (bad.length) return { reason: `the message carries words a customer should not read: ${bad.join(', ')}` };
  return { message };
}

async function post(webhook, message) {
  const sep = webhook.includes('?') ? '&' : '?';
  try {
    const res = await fetch(`${webhook}${sep}wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'memindex-release-announcer' },
      body: JSON.stringify({ content: message, allowed_mentions: { parse: [] } }),
    });
    const text = await res.text();
    if (!res.ok) return { status: res.status, detail: text.slice(0, 300) };
    return { status: res.status, id: JSON.parse(text || '{}').id || '' };
  } catch (error) {
    // The error text can carry the webhook host; its type is enough.
    return { status: 0, detail: error?.name || 'Error' };
  }
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  const value = i >= 0 ? argv[i + 1] : undefined;
  return value === undefined || value.startsWith('--') ? undefined : value;
}

async function main(argv) {
  const tag = arg(argv, '--tag');
  const notesFile = arg(argv, '--notes-file');
  const url = arg(argv, '--url');
  const printOnly = argv.includes('--print');
  if (!tag || !notesFile || !url || !/^https?:\/\/\S+$/.test(url)) {
    console.error('usage: announce-release.cjs --tag vX.Y.Z --notes-file <file> --url <release page> [--print]');
    return 1;
  }
  const webhook = (process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (!webhook && !printOnly) {
    console.error(`::error::${tag} was NOT announced: the DISCORD_IMOGENLABS_WEBHOOK secret is not set on imogenlabs/memindex. ` +
      'Create a webhook in the Imogen Labs announcements channel, add it as that repository secret, then run the ' +
      "'Announce release' workflow with this tag.");
    return 1;
  }
  const { message, reason } = build(tag, fs.readFileSync(notesFile, 'utf8'), url);
  if (reason) {
    console.error(`::error::${tag} was NOT announced: ${reason}`);
    return 1;
  }
  if (printOnly) {
    console.log(message);
    return 0;
  }
  const { status, id, detail } = await post(webhook, message);
  if (status === 0) {
    // No answer is not a refusal: Discord may have saved the message. A blind re-run would post it twice.
    console.error(`::error::${tag} may or may not have been announced: Discord did not answer (${detail}). ` +
      'Look in the announcements channel before running this again.');
    return 1;
  }
  if (status < 200 || status >= 300) {
    console.error(`::error::${tag} was NOT announced: Discord answered ${status}: ${detail}`);
    return 1;
  }
  console.log(`Announced ${tag} in the Imogen Labs announcements channel.`);
  console.log(`message-id=${id}`);
  return 0;
}

module.exports = { notesFrom, compose, problems, build };

if (require.main === module) main(process.argv.slice(2)).then(code => process.exit(code));
