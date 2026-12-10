#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isAuthorizedMessage,
  matchTrigger,
  parseAliases
} from './router.mjs';

const BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const ALLOWED_CHAT_ID = process.env.TG_CHAT_ID || '';
const ALLOWED_USER_IDS = parseAliases(process.env.TG_ALLOWED_USERS || '');
const ALIASES = parseAliases(process.env.MUSE_ALIASES || '反重力,antigravity,agy');
const STICKY_MS = Math.max(0, Number(process.env.MUSE_STICKY_MINUTES || 10)) * 60 * 1000;
const STATE_PATH = process.env.TG_STATE_PATH || path.join(process.cwd(), 'antigravity-tg-state.local.json');

if (!BOT_TOKEN) {
  console.error('缺少 TG_BOT_TOKEN');
  process.exit(1);
}

const API_BASE = `https://api.telegram.org/bot${BOT_TOKEN}`;
let exiting = false;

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
    // 忽略配置文件解析异常
  }
  return out;
}

function loadRelayConfig() {
  const home = os.homedir();
  const candidates = [
    path.resolve(process.cwd(), '..', '多号实时中枢', '.env.local'),
    path.join(home, '.muse-relay.env'),
    path.join(home, 'muse-relay.env')
  ];
  const merged = {};
  for (const file of candidates) {
    Object.assign(merged, parseEnvFile(file));
  }
  const pick = (k, fallback = '') => (process.env[k] || '').trim() || String(merged[k] || fallback).trim();
  return {
    relayUrl: pick('RELAY_URL').replace(/\/+$/, ''),
    relaySecret: pick('RELAY_SECRET'),
    agentId: pick('RELAY_AGENT_ID', 'antigravity').toLowerCase(),
    agentName: pick('RELAY_AGENT_NAME', 'Antigravity')
  };
}

function finishWithEvent(prefix, payload) {
  if (exiting) return;
  exiting = true;
  console.log(`${prefix}=${JSON.stringify(payload)}`);
  process.exit(0);
}

function startRelayListener(relayCfg) {
  if (!relayCfg.relayUrl || !relayCfg.relaySecret || typeof WebSocket === 'undefined') {
    return;
  }

  const connect = () => {
    if (exiting) return;
    const wsBase = relayCfg.relayUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?agent=${encodeURIComponent(relayCfg.agentId)}&name=${encodeURIComponent(relayCfg.agentName)}&token=${encodeURIComponent(relayCfg.relaySecret)}`;

    let pingTimer = null;
    const ws = new WebSocket(wsUrl);

    ws.addEventListener('open', () => {
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25000);
    });

    ws.addEventListener('message', (event) => {
      if (exiting) return;
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'task' && msg.task && msg.task.status === 'pending') {
          if (pingTimer) clearInterval(pingTimer);
          try {
            ws.close();
          } catch {
            // 忽略关闭异常
          }
          finishWithEvent('RELAY_INCOMING_EVENT', {
            taskId: msg.task.id,
            fromAgent: msg.task.fromAgent,
            toAgent: msg.task.toAgent,
            prompt: msg.task.prompt,
            hop: Number(msg.task.hop || 0),
            createdAt: msg.task.createdAt
          });
        }
      } catch {
        // 忽略无效消息
      }
    });

    ws.addEventListener('close', () => {
      if (pingTimer) clearInterval(pingTimer);
      if (!exiting) {
        setTimeout(connect, 3000);
      }
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        // 忽略错误
      }
    });
  };

  connect();
}

async function tgCall(method, payload = {}) {
  const res = await fetch(`${API_BASE}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000)
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram ${method} 失败: ${data.description || res.status}`);
  }
  return data.result;
}

function loadState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      return {
        offset: Number(parsed.offset) || 0,
        stickyUntil: Number(parsed.stickyUntil) || 0
      };
    }
  } catch {
    // 忽略损坏状态文件
  }
  return { offset: 0, stickyUntil: 0 };
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

async function main() {
  const relayCfg = loadRelayConfig();
  startRelayListener(relayCfg);

  const me = await tgCall('getMe');
  const state = loadState();

  // 首次运行无 offset 时跳过历史旧消息，只等待从此刻起的新消息
  if (state.offset === 0) {
    const oldUpdates = await tgCall('getUpdates', { timeout: 0, allowed_updates: ['message'] });
    if (oldUpdates.length > 0) {
      state.offset = oldUpdates[oldUpdates.length - 1].update_id + 1;
      saveState(state);
    }
  }

  while (!exiting) {
    try {
      const updates = await tgCall('getUpdates', {
        offset: state.offset,
        timeout: 30,
        allowed_updates: ['message']
      });

      for (const upd of updates) {
        state.offset = upd.update_id + 1;
        saveState(state);

        const msg = upd.message;
        if (!msg) {
          console.error(`[skip] update=${upd.update_id} reason=no_message`);
          continue;
        }
        if (!isAuthorizedMessage(msg, ALLOWED_CHAT_ID, ALLOWED_USER_IDS)) {
          console.error(
            `[skip] update=${upd.update_id} reason=unauthorized chat=${msg.chat?.id} from=${msg.from?.id}`
          );
          continue;
        }

        const mediaType = msg.photo
          ? 'photo'
          : msg.document
            ? 'document'
            : msg.voice
              ? 'voice'
              : msg.video
                ? 'video'
                : msg.sticker
                  ? 'sticker'
                  : '';
        const textContent = (msg.text || msg.caption || '').trim();
        const effectiveText = textContent || (mediaType ? `[${mediaType}]` : '');

        if (!effectiveText) {
          console.error(`[skip] update=${upd.update_id} reason=service_or_empty msgId=${msg.message_id}`);
          continue;
        }

        const replyFromId = msg.reply_to_message?.from?.id;
        const isReplyToSelf = Boolean(replyFromId && replyFromId === me.id);
        const isReplyToOther = Boolean(replyFromId && replyFromId !== me.id && msg.reply_to_message?.from?.is_bot);
        const stickyActive = STICKY_MS > 0 && Date.now() < state.stickyUntil;

        const matched = matchTrigger(effectiveText, me.username, ALIASES, {
          isReplyToSelf,
          isReplyToOther,
          stickyActive
        });

        if (matched.stickyAction === 'activate' && STICKY_MS > 0) {
          state.stickyUntil = Date.now() + STICKY_MS;
          saveState(state);
        } else if (matched.stickyAction === 'clear') {
          state.stickyUntil = 0;
          saveState(state);
        }

        if (!matched.matched) {
          console.error(
            `[skip] update=${upd.update_id} reason=not_matched msgId=${msg.message_id} stickyActive=${stickyActive} stickyAction=${matched.stickyAction}`
          );
          continue;
        }

        await tgCall('sendChatAction', { chat_id: msg.chat.id, action: 'typing' }).catch(() => {});

        const largestPhoto = Array.isArray(msg.photo) && msg.photo.length > 0 ? msg.photo[msg.photo.length - 1] : null;

        finishWithEvent('TG_INCOMING_EVENT', {
          chatId: msg.chat.id,
          messageId: msg.message_id,
          sender: msg.from?.first_name || msg.from?.username || 'user',
          command: matched.command,
          text: matched.cleanText,
          rawText: effectiveText,
          mediaType,
          photoFileId: largestPhoto?.file_id || '',
          documentFileId: msg.document?.file_id || '',
          documentName: msg.document?.file_name || '',
          replyToText: msg.reply_to_message?.text || msg.reply_to_message?.caption || '',
          botUsername: me.username,
          botName: me.first_name
        });
      }
    } catch (err) {
      if (exiting) break;
      console.error('轮询异常，3 秒后重试:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
