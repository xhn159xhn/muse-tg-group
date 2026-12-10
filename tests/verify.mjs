import assert from 'node:assert/strict';
import {
  isAuthorizedMessage,
  matchTrigger,
  parseAliases,
  splitTelegramMessage
} from '../src/router.mjs';

// 1. 白名单安全校验
const msg = { chat: { id: -100123456 }, from: { id: 999888 }, text: '@调研 查一下' };
assert.equal(isAuthorizedMessage(msg, '-100123456', ['999888']), true);
assert.equal(isAuthorizedMessage(msg, '-100999999', ['999888']), false);
assert.equal(isAuthorizedMessage(msg, '-100123456', ['111222']), false);

// 2. 路由触发校验
const aliases = parseAliases('调研, 调研号');
assert.deepEqual(aliases, ['调研', '调研号']);

const m1 = matchTrigger('@调研 帮我浓缩这篇资料', 'muse_res_bot', aliases);
assert.equal(m1.matched, true);
assert.equal(m1.command, 'task');
assert.equal(m1.cleanText, '帮我浓缩这篇资料');

const m2 = matchTrigger('@muse_res_bot 查最新报价', 'muse_res_bot', aliases);
assert.equal(m2.matched, true);
assert.equal(m2.cleanText, '查最新报价');

const m3 = matchTrigger('@写稿 写一篇文章', 'muse_res_bot', aliases);
assert.equal(m3.matched, false);

const m4 = matchTrigger('@所有人 同步一下', 'muse_res_bot', aliases);
assert.equal(m4.matched, true);
assert.equal(m4.command, 'task');

const m5 = matchTrigger('/sync', 'muse_res_bot', aliases);
assert.equal(m5.matched, true);
assert.equal(m5.command, 'sync');

const m6 = matchTrigger('/status@other_bot', 'muse_res_bot', aliases);
assert.equal(m6.matched, false);

// 2.5 免 @ 连续对话与直接回复校验
const r1 = matchTrigger('继续刚才的话题', 'muse_res_bot', aliases, { isReplyToSelf: true });
assert.equal(r1.matched, true);
assert.equal(r1.stickyAction, 'activate');

const r2 = matchTrigger('再补充两条', 'muse_res_bot', aliases, { stickyActive: true });
assert.equal(r2.matched, true);
assert.equal(r2.stickyAction, 'activate');

const r3 = matchTrigger('@玛奇玛 换你来写', 'muse_res_bot', aliases, { stickyActive: true });
assert.equal(r3.matched, false);
assert.equal(r3.stickyAction, 'clear');

const r4 = matchTrigger('同意这个改法', 'muse_res_bot', aliases, { isReplyToOther: true, stickyActive: true });
assert.equal(r4.matched, false);
assert.equal(r4.stickyAction, 'clear');

const r5 = matchTrigger('/stop', 'muse_res_bot', aliases, { stickyActive: true });
assert.equal(r5.matched, true);
assert.equal(r5.command, 'stop');
assert.equal(r5.stickyAction, 'clear');

// 3. 长消息分段切分校验
const longText = `${'甲'.repeat(2500)}\n${'乙'.repeat(2500)}`;
const chunks = splitTelegramMessage(longText, 3000);
assert.equal(chunks.length, 2);
assert.equal(chunks[0].length, 2500);
assert.equal(chunks[1].length, 2500);

console.log('TG_BRIDGE_ALL_CHECKS_PASSED');
