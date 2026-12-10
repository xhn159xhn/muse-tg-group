#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const INBOX_PATH = process.env.MUSE_INBOX_PATH || path.join(process.cwd(), 'inbox.jsonl');
const OFFSET_PATH = `${INBOX_PATH}.offset`;

export function popUnreadMessages(inboxPath = INBOX_PATH, offsetPath = `${inboxPath}.offset`) {
  if (!fs.existsSync(inboxPath)) {
    return [];
  }

  let lastCount = 0;
  if (fs.existsSync(offsetPath)) {
    const rawOffset = fs.readFileSync(offsetPath, 'utf8').trim();
    const parsed = Number.parseInt(rawOffset, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      lastCount = parsed;
    }
  }

  const lines = fs
    .readFileSync(inboxPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lastCount > lines.length) {
    lastCount = 0;
  }

  const unreadLines = lines.slice(lastCount);
  if (unreadLines.length === 0) {
    return [];
  }

  fs.writeFileSync(offsetPath, `${lines.length}\n`, 'utf8');

  const items = [];
  for (const line of unreadLines) {
    try {
      items.push(JSON.parse(line));
    } catch {
      // 忽略损坏行
    }
  }
  return items;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  const cmd = (process.argv[2] || 'pop').toLowerCase();
  if (cmd === 'pop') {
    const unread = popUnreadMessages(INBOX_PATH, OFFSET_PATH);
    if (unread.length === 0) {
      console.log('NO_NEW_MESSAGES');
    } else {
      console.log(JSON.stringify(unread, null, 2));
    }
  } else {
    console.error('用法: node src/tg-inbox.mjs pop');
    process.exit(1);
  }
}
