#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isAuthorizedMessage,
  matchTrigger,
  parseAliases,
  splitTelegramMessage
} from './router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

export function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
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
  return out;
}

export function parseBotEntriesFromEnv(envMap) {
  const prefixes = new Set();
  for (const key of Object.keys(envMap)) {
    const m = key.match(/^(BOT_[A-Z0-9]+)_TOKEN$/);
    if (m) prefixes.add(m[1]);
  }

  const bots = [];
  for (const prefix of [...prefixes].sort()) {
    const token = (envMap[`${prefix}_TOKEN`] || '').trim();
    const username = (envMap[`${prefix}_USERNAME`] || '').trim();
    const displayName = (envMap[`${prefix}_NAME`] || username || prefix).trim();
    const aliases = parseAliases(envMap[`${prefix}_ALIASES`] || displayName);
    const explicitId = (envMap[`${prefix}_AGENT_ID`] || '').trim().toLowerCase();
    const derivedId =
      explicitId ||
      (username.match(/^([a-z0-9]+)_/i)?.[1] || aliases.find((a) => /^[a-z0-9_-]+$/i.test(a)) || prefix).toLowerCase();

    if (!token) continue;
    bots.push({
      prefix,
      agentId: derivedId,
      username,
      displayName,
      aliases: aliases.length > 0 ? aliases : [displayName, derivedId],
      token
    });
  }
  return bots;
}

async function tgCall(token, method, payload = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram ${method} 失败: ${data.description || res.status}`);
  }
  return data.result;
}

async function replyText(token, chatId, text, replyToMessageId) {
  const chunks = splitTelegramMessage(text);
  for (let i = 0; i < chunks.length; i += 1) {
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: chunks[i],
      reply_to_message_id: i === 0 ? replyToMessageId : undefined,
      disable_web_page_preview: true
    });
  }
}

function loadBotState(statePath) {
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      return {
        offset: Number(parsed.offset) || 0,
        stickyUntil: Number(parsed.stickyUntil) || 0
      };
    }
  } catch {
    // 忽略损坏状态
  }
  return { offset: 0, stickyUntil: 0 };
}

function saveBotState(statePath, state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
}

function isAuthorizedMultiChat(msg, allowedChats, allowedUsers) {
  if (!msg || !msg.chat || !msg.from) return false;
  if (allowedChats.length === 0) {
    return isAuthorizedMessage(msg, '', allowedUsers);
  }
  return allowedChats.some((chatId) => isAuthorizedMessage(msg, chatId, allowedUsers));
}

async function startGateway() {
  const bridgeEnv = parseEnvFile(path.join(REPO_ROOT, '.env.local'));
  const relayEnvCandidates = [
    path.resolve(REPO_ROOT, '..', '多号实时中枢', '.env.local'),
    path.join(os.homedir(), '.muse-relay.env'),
    path.join(os.homedir(), 'muse-relay.env')
  ];
  const relayEnv = {};
  for (const file of relayEnvCandidates) {
    Object.assign(relayEnv, parseEnvFile(file));
  }

  const RELAY_URL = (process.env.RELAY_URL || relayEnv.RELAY_URL || '').trim().replace(/\/+$/, '');
  const RELAY_SECRET = (process.env.RELAY_SECRET || relayEnv.RELAY_SECRET || '').trim();
  const ALLOWED_CHATS = parseAliases(process.env.TG_CHAT_ID || bridgeEnv.TG_CHAT_ID || '');
  const ALLOWED_USERS = parseAliases(process.env.TG_ALLOWED_USERS || bridgeEnv.TG_ALLOWED_USERS || '');
  const STICKY_MS = Math.max(0, Number(process.env.MUSE_STICKY_MINUTES || 10)) * 60 * 1000;

  if (!RELAY_URL || !RELAY_SECRET) {
    console.error('缺少 RELAY_URL 或 RELAY_SECRET，请检查多号实时中枢/.env.local');
    process.exit(1);
  }

  const args = process.argv.slice(2);
  let rawAgents = process.env.GATEWAY_AGENTS || '';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--agents' && args[i + 1]) {
      rawAgents = args[++i];
    }
  }
  const wantedAgents = parseAliases(rawAgents).map((s) => s.toLowerCase());
  if (wantedAgents.length === 0) {
    console.error('请通过 --agents pawa 或 GATEWAY_AGENTS 指定要代理的机器人代号（避免与现有机器人冲突）');
    process.exit(1);
  }

  const allBots = parseBotEntriesFromEnv(bridgeEnv);
  const activeBots = allBots.filter((b) => wantedAgents.includes(b.agentId));
  if (activeBots.length === 0) {
    console.error(`未在 .env.local 找到匹配机器人: ${wantedAgents.join(', ')}`);
    process.exit(1);
  }

  const pendingTasks = new Map();
  let wsConnected = false;

  async function deliverTaskReply(task) {
    if (!task || !task.id) return;
    if (task.status !== 'done' && task.status !== 'error') return;
    const meta = pendingTasks.get(task.id);
    if (!meta) return;
    pendingTasks.delete(task.id);

    const text = (task.reply || '').trim() || `[${meta.bot.displayName}] 已处理完成。`;
    try {
      await replyText(meta.bot.token, meta.chatId, text, meta.messageId);
      console.log(`[回发群聊成功] ${meta.bot.displayName} (${task.id})`);
    } catch (err) {
      console.error(`[回发群聊失败] ${meta.bot.displayName} (${task.id}):`, err.message);
    }
  }

  function connectRelayWs() {
    const wsBase = RELAY_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?agent=tg_gateway&name=${encodeURIComponent('Telegram免密钥网关')}&token=${encodeURIComponent(RELAY_SECRET)}`;
    const ws = new WebSocket(wsUrl);
    let pingTimer = null;

    ws.addEventListener('open', () => {
      wsConnected = true;
      console.log(`已连上多号实时中枢 WebSocket: ${RELAY_URL}`);
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25000);
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'task_replied' && msg.task) {
          deliverTaskReply(msg.task);
        }
      } catch {
        // 忽略非法消息
      }
    });

    ws.addEventListener('close', () => {
      wsConnected = false;
      if (pingTimer) clearInterval(pingTimer);
      console.log('中枢 WebSocket 断开，3 秒后重连...');
      setTimeout(connectRelayWs, 3000);
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        // 忽略
      }
    });
  }

  // 兜底轮询挂起任务，防止 WebSocket 闪断丢回传
  setInterval(async () => {
    const now = Date.now();
    for (const [taskId, meta] of [...pendingTasks.entries()]) {
      if (now - meta.createdAt > 15 * 60 * 1000) {
        pendingTasks.delete(taskId);
        continue;
      }
      try {
        const res = await fetch(`${RELAY_URL}/api/tasks/${encodeURIComponent(taskId)}`, {
          headers: { Authorization: `Bearer ${RELAY_SECRET}` }
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (data.ok && data.task && (data.task.status === 'done' || data.task.status === 'error')) {
          await deliverTaskReply(data.task);
        }
      } catch {
        // 忽略单次兜底查询失败
      }
    }
  }, 8000);

  async function forwardToRelay(bot, msg, cleanText) {
    if (!cleanText) {
      await replyText(bot.token, msg.chat.id, `[${bot.displayName}] 在呢，直接说事就行。`, msg.message_id);
      return;
    }

    await tgCall(bot.token, 'sendChatAction', { chat_id: msg.chat.id, action: 'typing' }).catch(() => {});

    const res = await fetch(`${RELAY_URL}/api/invoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${RELAY_SECRET}`
      },
      body: JSON.stringify({
        from: 'tg_gateway',
        to: bot.agentId,
        prompt: cleanText,
        waitMs: 0,
        hop: 0
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.task?.id) {
      throw new Error(data.error || `中枢投递失败 (${res.status})`);
    }

    pendingTasks.set(data.task.id, {
      bot,
      chatId: msg.chat.id,
      messageId: msg.message_id,
      createdAt: Date.now()
    });
    console.log(`[已转交云端中枢] ${bot.displayName} (${bot.agentId}) <- taskId=${data.task.id}`);
  }

  async function runBotLoop(bot) {
    const me = await tgCall(bot.token, 'getMe');
    const statePath = path.join(REPO_ROOT, `.gateway-state-${bot.agentId}.local.json`);
    const state = loadBotState(statePath);

    console.log(
      `[本机代理已上线] ${bot.displayName} (@${me.username} / agentId=${bot.agentId} / 隐私模式关闭=${Boolean(me.can_read_all_group_messages)})`
    );

    if (state.offset === 0) {
      const oldUpdates = await tgCall(bot.token, 'getUpdates', { timeout: 0, allowed_updates: ['message'] });
      if (oldUpdates.length > 0) {
        state.offset = oldUpdates[oldUpdates.length - 1].update_id + 1;
        saveBotState(statePath, state);
      }
    }

    while (true) {
      try {
        const updates = await tgCall(bot.token, 'getUpdates', {
          offset: state.offset,
          timeout: 30,
          allowed_updates: ['message']
        });

        for (const upd of updates) {
          state.offset = upd.update_id + 1;
          saveBotState(statePath, state);

          const msg = upd.message;
          if (!msg || !msg.text) continue;
          if (!isAuthorizedMultiChat(msg, ALLOWED_CHATS, ALLOWED_USERS)) continue;

          const replyFromId = msg.reply_to_message?.from?.id;
          const isReplyToSelf = Boolean(replyFromId && replyFromId === me.id);
          const isReplyToOther = Boolean(replyFromId && replyFromId !== me.id && msg.reply_to_message?.from?.is_bot);
          const stickyActive = STICKY_MS > 0 && Date.now() < state.stickyUntil;

          const matched = matchTrigger(msg.text, me.username, bot.aliases, {
            isReplyToSelf,
            isReplyToOther,
            stickyActive
          });

          if (matched.stickyAction === 'activate' && STICKY_MS > 0) {
            state.stickyUntil = Date.now() + STICKY_MS;
            saveBotState(statePath, state);
          } else if (matched.stickyAction === 'clear') {
            state.stickyUntil = 0;
            saveBotState(statePath, state);
          }

          if (!matched.matched) continue;

          if (matched.command === 'status') {
            await replyText(
              bot.token,
              msg.chat.id,
              `[${bot.displayName}] 本机免密钥网关在线 | 中枢连接: ${wsConnected ? '已连通' : '重连中'} | 别名: ${bot.aliases.join(', ')}`,
              msg.message_id
            );
          } else if (matched.command === 'stop') {
            await replyText(bot.token, msg.chat.id, `[${bot.displayName}] 已退出连续对话锁定。`, msg.message_id);
          } else if (matched.command === 'help') {
            await replyText(
              bot.token,
              msg.chat.id,
              `[${bot.displayName}] 用法：开头 @${bot.aliases[0]} 或直接回复我即可连续对话 10 分钟；@别人 会自动安静；/status 查看状态；/stop 退出连续对话。`,
              msg.message_id
            );
          } else if (matched.command === 'task') {
            await forwardToRelay(bot, msg, matched.cleanText);
          }
        }
      } catch (err) {
        console.error(`[${bot.displayName}] 轮询异常，3 秒后重试:`, err.message);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  connectRelayWs();
  await Promise.all(activeBots.map((bot) => runBotLoop(bot)));
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  startGateway().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
