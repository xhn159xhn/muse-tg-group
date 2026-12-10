#!/usr/bin/env node
import fs from 'node:fs';
import { splitTelegramMessage } from './router.mjs';

const BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const CHAT_ID = process.env.TG_CHAT_ID || '';
const DISPLAY_NAME = process.env.MUSE_DISPLAY_NAME || process.env.MUSE_ROLE || '';

if (!BOT_TOKEN || !CHAT_ID) {
  console.error('请设置环境变量 TG_BOT_TOKEN 和 TG_CHAT_ID');
  process.exit(1);
}

const args = process.argv.slice(2);
let text = '';
const fileIdx = args.indexOf('--file');
if (fileIdx >= 0 && args[fileIdx + 1]) {
  text = fs.readFileSync(args[fileIdx + 1], 'utf8');
} else {
  text = args.join(' ').trim();
}

if (!text) {
  console.error('用法: node src/tg-send.mjs "汇报内容" 或 node src/tg-send.mjs --file output.md');
  process.exit(1);
}

const fullText = DISPLAY_NAME ? `[${DISPLAY_NAME}]\n${text}` : text;
const chunks = splitTelegramMessage(fullText);

for (const chunk of chunks) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: CHAT_ID,
      text: chunk,
      disable_web_page_preview: true
    })
  });
  const data = await res.json();
  if (!data.ok) {
    console.error('发送失败:', data.description || res.status);
    process.exit(1);
  }
}

console.log(`已成功发送到群聊，共 ${chunks.length} 条消息`);
