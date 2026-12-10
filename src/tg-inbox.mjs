#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const INBOX_PATH = process.env.MUSE_INBOX_PATH || path.join(process.cwd(), 'inbox.jsonl');
const HUB_DIR = process.env.MUSE_HUB_DIR || path.join(process.env.HOME || process.env.USERPROFILE || '.', 'muse-team-hub');
const AGENT_ID = (process.env.MUSE_AGENT_ID || process.env.MUSE_DISPLAY_NAME || '').trim().toLowerCase();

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

export function popHubDispatches(hubDir, agentId, offsetDir) {
  const results = [];
  const dispatchDir = path.join(hubDir, 'dispatch');
  if (!fs.existsSync(dispatchDir)) {
    return results;
  }

  const stateDir = offsetDir || path.join(path.dirname(INBOX_PATH), '.dispatch-offsets');
  fs.mkdirSync(stateDir, { recursive: true });

  const targets = ['all'];
  if (agentId) {
    targets.push(agentId);
  }

  for (const name of targets) {
    const file = path.join(dispatchDir, `${name}.jsonl`);
    if (!fs.existsSync(file)) continue;
    const offsetFile = path.join(stateDir, `${name}.offset`);
    const msgs = popUnreadMessages(file, offsetFile);
    for (const m of msgs) {
      results.push({ source: `hub:${name}`, ...m });
    }
  }
  return results;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  const cmd = (process.argv[2] || 'pop').toLowerCase();
  if (cmd === 'pop') {
    if (fs.existsSync(path.join(HUB_DIR, '.git'))) {
      try {
        execFileSync('git', ['-C', HUB_DIR, 'pull', '--rebase', '--autostash', '--quiet', 'origin', 'main'], {
          timeout: 15000,
          stdio: 'ignore'
        });
      } catch {
        // 拉取失败不阻塞本地 Telegram 收件箱读取
      }
    }

    const tgUnread = popUnreadMessages(INBOX_PATH, `${INBOX_PATH}.offset`).map((m) => ({
      source: 'telegram',
      ...m
    }));
    const hubUnread = popHubDispatches(HUB_DIR, AGENT_ID);
    const allUnread = [...tgUnread, ...hubUnread];

    if (allUnread.length === 0) {
      console.log('NO_NEW_MESSAGES');
    } else {
      console.log(JSON.stringify(allUnread, null, 2));
    }
  } else {
    console.error('用法: node src/tg-inbox.mjs pop');
    process.exit(1);
  }
}
