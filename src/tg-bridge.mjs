#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isAuthorizedMessage,
  matchTrigger,
  parseAliases,
  splitTelegramMessage
} from './router.mjs';

const execFileAsync = promisify(execFile);

const BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const ROLE_NAME = process.env.MUSE_ROLE || 'worker';
const DISPLAY_NAME = process.env.MUSE_DISPLAY_NAME || ROLE_NAME;
const ALIASES = parseAliases(process.env.MUSE_ALIASES || `${ROLE_NAME},${DISPLAY_NAME}`);
const ALLOWED_CHAT_ID = process.env.TG_CHAT_ID || '';
const ALLOWED_USER_IDS = parseAliases(process.env.TG_ALLOWED_USERS || '');
const EXEC_CMD = process.env.MUSE_EXEC_CMD || '';
const AUTO_DETECT_MUSE_CLI = process.env.MUSE_AUTO_CLI !== 'false';
const SILENT_ACK = process.env.MUSE_SILENT_ACK !== 'false';
const INBOX_PATH = process.env.MUSE_INBOX_PATH || path.join(process.cwd(), 'inbox.jsonl');
const HUB_DIR = process.env.MUSE_HUB_DIR || path.join(process.env.HOME || process.env.USERPROFILE || '.', 'muse-team-hub');
const STICKY_MS = Math.max(0, Number(process.env.MUSE_STICKY_MINUTES || 10)) * 60 * 1000;
const DISCOVER_MODE = process.argv.includes('--discover');

if (!BOT_TOKEN) {
  console.error('缺少环境变量 TG_BOT_TOKEN');
  process.exit(1);
}

const API_BASE = `https://api.telegram.org/bot${BOT_TOKEN}`;

async function tgCall(method, payload = {}) {
  const res = await fetch(`${API_BASE}/${method}`, {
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

async function replyText(chatId, text, replyToMessageId) {
  const chunks = splitTelegramMessage(text);
  for (let i = 0; i < chunks.length; i += 1) {
    await tgCall('sendMessage', {
      chat_id: chatId,
      text: chunks[i],
      reply_to_message_id: i === 0 ? replyToMessageId : undefined,
      disable_web_page_preview: true
    });
  }
}

async function handleSync(chatId, msgId) {
  const syncScript = path.join(HUB_DIR, 'scripts', 'sync-skills.sh');
  if (!fs.existsSync(syncScript)) {
    await replyText(chatId, `[${DISPLAY_NAME}] 未找到总仓同步脚本: ${syncScript}`, msgId);
    return;
  }
  try {
    const { stdout } = await execFileAsync('bash', [syncScript, ROLE_NAME], { timeout: 60000 });
    const summary = stdout.trim().split('\n').slice(-3).join('\n');
    await replyText(chatId, `[${DISPLAY_NAME}] 技能同步完成\n${summary}`, msgId);
  } catch (err) {
    await replyText(chatId, `[${DISPLAY_NAME}] 同步失败: ${err.message}`, msgId);
  }
}

let resolvedExecCmd = EXEC_CMD;

async function detectMuseCliIfNeeded() {
  if (resolvedExecCmd || !AUTO_DETECT_MUSE_CLI) return;
  try {
    await execFileAsync('bash', ['-lc', 'command -v muse'], { timeout: 5000 });
    resolvedExecCmd = 'muse exec "$MUSE_TASK_TEXT" --disable-approval';
    console.log('已自动检测到本机 muse CLI，收到群消息将实时思考回复。');
  } catch {
    // 无 muse CLI 时走队列 + Muse 原生后台巡检模式
  }
}

async function handleTask(chatId, msg, cleanText) {
  const taskPrompt =
    cleanText || `群主在群里点名召唤了你（原文：${(msg.text || msg.caption || '@all').trim()}），请用你自己的语气自然简短回应。`;

  await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});

  // 写入本地收件箱，便于 Muse Agent 后台巡检消费
  const record = {
    receivedAt: new Date().toISOString(),
    chatId,
    messageId: msg.message_id,
    sender: msg.from?.username || msg.from?.first_name || 'user',
    role: ROLE_NAME,
    task: taskPrompt
  };
  fs.appendFileSync(INBOX_PATH, `${JSON.stringify(record)}\n`, 'utf8');

  // 若配置了执行命令或自动检测到 muse CLI，实时执行并把真正回答发回群里
  if (resolvedExecCmd) {
    try {
      const { stdout, stderr } = await execFileAsync('bash', ['-lc', resolvedExecCmd], {
        timeout: 300000,
        env: {
          ...process.env,
          MUSE_TASK_TEXT: taskPrompt,
          MUSE_TASK_CHAT_ID: String(chatId),
          MUSE_TASK_MSG_ID: String(msg.message_id)
        }
      });
      const output = (stdout || stderr || '已处理完成').trim();
      await replyText(chatId, output, msg.message_id);
    } catch (err) {
      await replyText(chatId, `[${DISPLAY_NAME}] 执行出错：${err.message}`, msg.message_id);
    }
    return;
  }

  if (!SILENT_ACK) {
    await replyText(chatId, `收到，我想一下马上回你~`, msg.message_id);
  }
}

async function main() {
  await detectMuseCliIfNeeded();
  const me = await tgCall('getMe');
  console.log(`已连接机器人 @${me.username} (${DISPLAY_NAME} / ${ROLE_NAME})`);
  if (DISCOVER_MODE) {
    console.log('探测模式已开启：请在你的私人 Telegram 群里发任意一句话，终端将打印群 ID。');
  }

  let offset = 0;
  let stickyUntil = 0;
  while (true) {
    try {
      const updates = await tgCall('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message']
      });

      for (const upd of updates) {
        offset = upd.update_id + 1;
        const msg = upd.message;
        const textContent = msg ? (msg.text || msg.caption || '').trim() : '';
        if (!msg || !textContent) continue;

        if (DISCOVER_MODE) {
          console.log(`发现群聊 -> TG_CHAT_ID=${msg.chat.id} | 群名=${msg.chat.title || '私聊'} | 你的用户ID=${msg.from?.id}`);
          continue;
        }

        if (!isAuthorizedMessage(msg, ALLOWED_CHAT_ID, ALLOWED_USER_IDS)) {
          continue;
        }

        const replyFromId = msg.reply_to_message?.from?.id;
        const isReplyToSelf = Boolean(replyFromId && replyFromId === me.id);
        const isReplyToOther = Boolean(replyFromId && replyFromId !== me.id && msg.reply_to_message?.from?.is_bot);
        const stickyActive = STICKY_MS > 0 && Date.now() < stickyUntil;

        const matched = matchTrigger(textContent, me.username, ALIASES, {
          isReplyToSelf,
          isReplyToOther,
          stickyActive
        });

        if (matched.stickyAction === 'activate' && STICKY_MS > 0) {
          stickyUntil = Date.now() + STICKY_MS;
        } else if (matched.stickyAction === 'clear') {
          stickyUntil = 0;
        }

        if (!matched.matched) continue;

        if (matched.command === 'status') {
          await replyText(
            msg.chat.id,
            `[${DISPLAY_NAME}] 在线待命 | 别名: ${ALIASES.join(', ')} | 连续对话: ${Date.now() < stickyUntil ? '已锁定' : '未锁定'}`,
            msg.message_id
          );
        } else if (matched.command === 'stop') {
          await replyText(msg.chat.id, `[${DISPLAY_NAME}] 已退出连续对话锁定。`, msg.message_id);
        } else if (matched.command === 'help') {
          await replyText(
            msg.chat.id,
            `[${DISPLAY_NAME}] 群聊用法：\n1. 开头 @${ALIASES[0]} 一次或直接回复我的消息，接下来 10 分钟不用再 @\n2. @别人 或回复别人的消息时，我会自动安静不抢话\n3. @所有人：全员响应；/stop：退出连续对话；/status：在线报到；/sync：同步最新 Skill`,
            msg.message_id
          );
        } else if (matched.command === 'sync') {
          await handleSync(msg.chat.id, msg.message_id);
        } else if (matched.command === 'task') {
          await handleTask(msg.chat.id, msg, matched.cleanText);
        }
      }
    } catch (err) {
      console.error('轮询异常，3 秒后重试:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
