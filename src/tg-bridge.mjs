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
const INBOX_PATH = process.env.MUSE_INBOX_PATH || path.join(process.cwd(), 'inbox.jsonl');
const HUB_DIR = process.env.MUSE_HUB_DIR || path.join(process.env.HOME || process.env.USERPROFILE || '.', 'muse-team-hub');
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

async function handleTask(chatId, msg, cleanText) {
  if (!cleanText) {
    await replyText(chatId, `[${DISPLAY_NAME}] 收到点名，请写明具体任务内容。`, msg.message_id);
    return;
  }

  await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});

  // 写入本地收件箱，便于 Muse Agent 轮询或审计
  const record = {
    receivedAt: new Date().toISOString(),
    chatId,
    messageId: msg.message_id,
    sender: msg.from?.username || msg.from?.first_name || 'user',
    role: ROLE_NAME,
    task: cleanText
  };
  fs.appendFileSync(INBOX_PATH, `${JSON.stringify(record)}\n`, 'utf8');

  // 若配置了执行命令，则自动执行并直接把结果回发到群里
  if (EXEC_CMD) {
    await replyText(chatId, `[${DISPLAY_NAME}] 已领单，正在处理...`, msg.message_id);
    try {
      const { stdout, stderr } = await execFileAsync('bash', ['-lc', EXEC_CMD], {
        timeout: 300000,
        env: {
          ...process.env,
          MUSE_TASK_TEXT: cleanText,
          MUSE_TASK_CHAT_ID: String(chatId),
          MUSE_TASK_MSG_ID: String(msg.message_id)
        }
      });
      const output = (stdout || stderr || '任务已执行，无文本输出').trim();
      await replyText(chatId, `[${DISPLAY_NAME}] 完成汇报：\n\n${output}`, msg.message_id);
    } catch (err) {
      await replyText(chatId, `[${DISPLAY_NAME}] 执行出错：${err.message}`, msg.message_id);
    }
    return;
  }

  await replyText(
    chatId,
    `[${DISPLAY_NAME}] 任务已写入本地队列 (${path.basename(INBOX_PATH)})，等待本账号处理后回传。`,
    msg.message_id
  );
}

async function main() {
  const me = await tgCall('getMe');
  console.log(`已连接机器人 @${me.username} (${DISPLAY_NAME} / ${ROLE_NAME})`);
  if (DISCOVER_MODE) {
    console.log('探测模式已开启：请在你的私人 Telegram 群里发任意一句话，终端将打印群 ID。');
  }

  let offset = 0;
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
        if (!msg || !msg.text) continue;

        if (DISCOVER_MODE) {
          console.log(`发现群聊 -> TG_CHAT_ID=${msg.chat.id} | 群名=${msg.chat.title || '私聊'} | 你的用户ID=${msg.from?.id}`);
          continue;
        }

        if (!isAuthorizedMessage(msg, ALLOWED_CHAT_ID, ALLOWED_USER_IDS)) {
          continue;
        }

        const matched = matchTrigger(msg.text, me.username, ALIASES);
        if (!matched.matched) continue;

        if (matched.command === 'status') {
          await replyText(
            msg.chat.id,
            `[${DISPLAY_NAME}] 在线待命 | 角色: ${ROLE_NAME} | 触发别名: ${ALIASES.join(', ')}`,
            msg.message_id
          );
        } else if (matched.command === 'help') {
          await replyText(
            msg.chat.id,
            `[${DISPLAY_NAME}] 群聊指令：\n1. @${me.username} 或 @${ALIASES[0]} 加任务内容：派活给我\n2. @所有人 加内容：全员响应\n3. /status：查看在线账号\n4. /sync：全员同步最新 Skill`,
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
