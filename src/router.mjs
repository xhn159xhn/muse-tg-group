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

export function hasAnyMention(text) {
  return /(^|\s)@[^\s@]+/.test(String(text || ''));
}

export function matchTrigger(text, botUsername, aliases = [], ctx = {}) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { matched: false, command: null, cleanText: '', stickyAction: 'keep' };
  }

  const lower = raw.toLowerCase();
  const {
    isReplyToSelf = false,
    isReplyToOther = false,
    stickyActive = false
  } = ctx;

  // 内置指令：/status /sync /help /stop
  if (/^\/(status|sync|help|stop)(@\S+)?(\s|$)/i.test(raw)) {
    const cmdMatch = raw.match(/^\/(status|sync|help|stop)(?:@(\S+))?/i);
    const cmd = cmdMatch[1].toLowerCase();
    const targetBot = (cmdMatch[2] || '').toLowerCase();
    if (!targetBot || (botUsername && targetBot === botUsername.toLowerCase())) {
      return {
        matched: true,
        command: cmd,
        cleanText: raw,
        stickyAction: cmd === 'stop' ? 'clear' : 'keep'
      };
    }
    return { matched: false, command: null, cleanText: '', stickyAction: 'keep' };
  }

  // @所有人 / @全体成员 / @all / @全员
  if (/(^|\s)(@所有人|@全体成员|@all|@全员)(\s|$)/i.test(raw)) {
    const clean = raw.replace(/(^|\s)(@所有人|@全体成员|@all|@全员)(\s|$)/gi, ' ').trim();
    return { matched: true, command: 'task', cleanText: clean, stickyAction: 'keep' };
  }

  // 明确 @机器人用户名
  if (botUsername) {
    const mention = `@${botUsername.toLowerCase()}`;
    if (lower.includes(mention)) {
      const re = new RegExp(`@${botUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'ig');
      return {
        matched: true,
        command: 'task',
        cleanText: raw.replace(re, '').trim(),
        stickyAction: 'activate'
      };
    }
  }

  // 明确 @中文别名
  for (const alias of aliases) {
    const tag = alias.startsWith('@') ? alias : `@${alias}`;
    if (lower.includes(tag)) {
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'ig');
      return {
        matched: true,
        command: 'task',
        cleanText: raw.replace(re, '').trim(),
        stickyAction: 'activate'
      };
    }
  }

  // 直接回复了本机器人发过的消息：自动接话并锁定连续对话
  if (isReplyToSelf) {
    return { matched: true, command: 'task', cleanText: raw, stickyAction: 'activate' };
  }

  // 如果用户明确 @了别人 或 回复了别人的消息：自动释放本机器人的连续对话锁定，避免抢话
  if (hasAnyMention(raw) || isReplyToOther) {
    return { matched: false, command: null, cleanText: '', stickyAction: 'clear' };
  }

  // 无 @ 普通消息，且当前正处于与本机器人的连续对话窗口内：直接免 @ 接话
  if (stickyActive) {
    return { matched: true, command: 'task', cleanText: raw, stickyAction: 'activate' };
  }

  return { matched: false, command: null, cleanText: '', stickyAction: 'keep' };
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
