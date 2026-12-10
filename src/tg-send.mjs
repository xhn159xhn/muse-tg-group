#!/usr/bin/env node
import fs from 'node:fs';
import { splitTelegramMessage } from './router.mjs';

const BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const CHAT_ID = process.env.TG_CHAT_ID || '';

if (!BOT_TOKEN || !CHAT_ID) {
  console.error('请设置环境变量 TG_BOT_TOKEN 和 TG_CHAT_ID');
  process.exit(1);
}

const args = process.argv.slice(2);
let replyToId;
let filePath = '';
const textParts = [];

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--file' && args[i + 1]) {
    filePath = args[i + 1];
    i += 1;
  } else if (args[i] === '--reply-to' && args[i + 1]) {
    replyToId = Number(args[i + 1]) || undefined;
    i += 1;
  } else {
    textParts.push(args[i]);
  }
}

const text = filePath ? fs.readFileSync(filePath, 'utf8').trim() : textParts.join(' ').trim();

if (!text) {
  console.error('用法: node src/tg-send.mjs [--reply-to 消息ID] "回复内容" 或 --file output.md');
  process.exit(1);
}

const chunks = splitTelegramMessage(text);

for (let i = 0; i < chunks.length; i += 1) {
  const payload = {
    chat_id: CHAT_ID,
    text: chunks[i],
    disable_web_page_preview: true
  };
  if (i === 0 && replyToId) {
    payload.reply_to_message_id = replyToId;
  }

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!data.ok) {
    console.error('发送失败:', data.description || res.status);
    process.exit(1);
  }
}

console.log(`已成功发送到群聊，共 ${chunks.length} 条消息`);
