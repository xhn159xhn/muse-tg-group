#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const INBOX_PATH = process.env.MUSE_INBOX_PATH || path.join(process.cwd(), 'inbox.jsonl');
const HUB_DIR = process.env.MUSE_HUB_DIR || path.join(process.env.HOME || process.env.USERPROFILE || '.', 'muse-team-hub');
const AGENT_ID = (process.env.MUSE_AGENT_ID || process.env.RELAY_AGENT_ID || process.env.MUSE_DISPLAY_NAME || '').trim().toLowerCase();

function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  try {
    for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
      const idx = cleaned.indexOf('=');
      if (idx <= 0) continue;
      const key = cleaned.slice(0, idx).trim();
      let val = cleaned.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // 忽略异常
  }
  return out;
}

export function loadRelaySettings(extraPaths = []) {
  const home = os.homedir();
  const candidates = [
    ...extraPaths,
    path.join(home, 'muse-agent-relay', '.env.local'),
    path.join(home, '.muse-relay.env'),
    path.join(home, 'muse-relay.env')
  ];
  const merged = {};
  for (const file of candidates) {
    Object.assign(merged, parseEnvFile(file));
  }
  const pick = (key, fallback = '') => (process.env[key] || '').trim() || String(merged[key] || fallback).trim();
  const aliasMap = { 蕾赛: 'leisai', 玛奇玛: 'mkm', 帕瓦: 'pawa', power: 'pawa', 反重力: 'antigravity', agy: 'antigravity' };
  const rawId = (pick('RELAY_AGENT_ID') || pick('MUSE_AGENT_ID') || AGENT_ID).toLowerCase();
  return {
    relayUrl: pick('RELAY_URL').replace(/\/+$/, ''),
    relaySecret: pick('RELAY_SECRET'),
    agentId: aliasMap[rawId] || rawId
  };
}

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

export async function popRelayTasks(relayCfg, seenPath, fetchImpl = fetch) {
  if (!relayCfg || !relayCfg.relayUrl || !relayCfg.relaySecret || !relayCfg.agentId) {
    return [];
  }

  const stateFile = seenPath || path.join(path.dirname(INBOX_PATH), '.relay-seen.json');
  let seenIds = [];
  try {
    if (fs.existsSync(stateFile)) {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (Array.isArray(parsed)) seenIds = parsed;
    }
  } catch {
    seenIds = [];
  }
  const seenSet = new Set(seenIds);

  try {
    const res = await fetchImpl(
      `${relayCfg.relayUrl}/api/poll?agent=${encodeURIComponent(relayCfg.agentId)}`,
      {
        headers: { Authorization: `Bearer ${relayCfg.relaySecret}` }
      }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];

    const fresh = [];
    for (const t of tasks) {
      if (!t || !t.id || seenSet.has(t.id)) continue;
      seenSet.add(t.id);
      seenIds.push(t.id);
      fresh.push({
        source: 'relay',
        taskId: t.id,
        from: t.fromAgent,
        to: t.toAgent,
        task: t.prompt,
        hop: Number(t.hop || 0),
        createdAt: t.createdAt
      });
    }

    if (fresh.length > 0) {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(seenIds.slice(-200), null, 2), 'utf8');
    }
    return fresh;
  } catch {
    return [];
  }
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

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

    const relayCfg = loadRelaySettings();
    const effectiveAgentId = AGENT_ID || relayCfg.agentId;

    const tgUnread = popUnreadMessages(INBOX_PATH, `${INBOX_PATH}.offset`).map((m) => ({
      source: 'telegram',
      ...m
    }));
    const hubUnread = popHubDispatches(HUB_DIR, effectiveAgentId);
    const relayUnread = await popRelayTasks(relayCfg);
    const allUnread = [...tgUnread, ...hubUnread, ...relayUnread];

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
