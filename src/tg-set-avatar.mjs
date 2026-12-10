#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const imgPath = process.argv[2] || '';

if (!BOT_TOKEN || !imgPath) {
  console.error('用法: TG_BOT_TOKEN="..." node src/tg-set-avatar.mjs <头像JPG路径>');
  process.exit(1);
}

if (!fs.existsSync(imgPath)) {
  console.error(`找不到图片文件: ${imgPath}`);
  process.exit(1);
}

const bytes = fs.readFileSync(imgPath);
const ext = path.extname(imgPath).toLowerCase();
const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
const filename = ext === '.png' ? 'avatar.png' : 'avatar.jpg';

const form = new FormData();
form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://avatar' }));
form.append('avatar', new Blob([bytes], { type: mime }), filename);

const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyProfilePhoto`, {
  method: 'POST',
  body: form
});

const data = await res.json();
if (!data.ok) {
  console.error('更换头像失败:', data.description || res.status);
  process.exit(1);
}

console.log('AVATAR_UPDATED_OK');
