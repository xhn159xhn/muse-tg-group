export function parseAliases(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAuthorizedMessage(msg, allowedChatId, allowedUserIds) {
  if (!msg || !msg.chat) return false;
  if (allowedChatId && String(msg.chat.id) !== String(allowedChatId)) {
    return false;
  }
  if (allowedUserIds && allowedUserIds.length > 0) {
    const senderId = msg.from?.id ? String(msg.from.id) : '';
    if (!allowedUserIds.includes(senderId)) {
      return false;
    }
  }
  return true;
}

export function matchTrigger(text, botUsername, aliases = []) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { matched: false, command: null, cleanText: '' };
  }

  const lower = raw.toLowerCase();

  // 内置全员快捷指令
  if (/^\/(status|sync|help)(@\S+)?(\s|$)/i.test(raw)) {
    const cmdMatch = raw.match(/^\/(status|sync|help)(?:@(\S+))?/i);
    const cmd = cmdMatch[1].toLowerCase();
    const targetBot = (cmdMatch[2] || '').toLowerCase();
    if (!targetBot || (botUsername && targetBot === botUsername.toLowerCase())) {
      return { matched: true, command: cmd, cleanText: raw };
    }
    return { matched: false, command: null, cleanText: '' };
  }

  // @所有人 / @all 触发全员
  if (/(^|\s)(@所有人|@all|@全员)(\s|$)/i.test(raw)) {
    const clean = raw.replace(/(^|\s)(@所有人|@all|@全员)(\s|$)/gi, ' ').trim();
    return { matched: true, command: 'task', cleanText: clean };
  }

  // @机器人用户名触发
  if (botUsername) {
    const mention = `@${botUsername.toLowerCase()}`;
    if (lower.includes(mention)) {
      const re = new RegExp(`@${botUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'ig');
      return { matched: true, command: 'task', cleanText: raw.replace(re, '').trim() };
    }
  }

  // 中文或自定义别名触发，例如 @调研 / @写稿 / @开发
  for (const alias of aliases) {
    const tag = alias.startsWith('@') ? alias : `@${alias}`;
    if (lower.includes(tag)) {
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'ig');
      return { matched: true, command: 'task', cleanText: raw.replace(re, '').trim() };
    }
  }

  return { matched: false, command: null, cleanText: '' };
}

export function splitTelegramMessage(text, maxLen = 3800) {
  const input = String(text || '').trim();
  if (!input) return [];
  if (input.length <= maxLen) return [input];

  const chunks = [];
  let rest = input;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.5)) {
      cut = maxLen;
    }
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    chunks.push(rest);
  }
  return chunks;
}
