import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isAuthorizedMessage,
  matchTrigger,
  parseAliases,
  splitTelegramMessage
} from '../src/router.mjs';
import { popHubDispatches, popRelayTasks, popUnreadMessages } from '../src/tg-inbox.mjs';
import { parseBotEntriesFromEnv } from '../src/tg-relay-gateway.mjs';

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

// 4. 校验收件箱未读游标消费不重复
const tmpInbox = path.join(os.tmpdir(), `muse-inbox-test-${Date.now()}.jsonl`);
const tmpOffset = `${tmpInbox}.offset`;
fs.writeFileSync(
  tmpInbox,
  `${JSON.stringify({ messageId: 1, task: '第一条' })}\n${JSON.stringify({ messageId: 2, task: '第二条' })}\n`,
  'utf8'
);
const firstPop = popUnreadMessages(tmpInbox, tmpOffset);
assert.equal(firstPop.length, 2);
assert.equal(firstPop[0].task, '第一条');
const secondPop = popUnreadMessages(tmpInbox, tmpOffset);
assert.equal(secondPop.length, 0);
fs.appendFileSync(tmpInbox, `${JSON.stringify({ messageId: 3, task: '第三条' })}\n`, 'utf8');
const thirdPop = popUnreadMessages(tmpInbox, tmpOffset);
assert.equal(thirdPop.length, 1);
assert.equal(thirdPop[0].task, '第三条');
fs.rmSync(tmpInbox, { force: true });
fs.rmSync(tmpOffset, { force: true });

// 5. 校验共享仓库跨机器人传话筒队列消费
const tmpHub = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-hub-dispatch-'));
fs.mkdirSync(path.join(tmpHub, 'dispatch'), { recursive: true });
fs.writeFileSync(
  path.join(tmpHub, 'dispatch', 'all.jsonl'),
  `${JSON.stringify({ from: 'Antigravity', task: '全员换头像' })}\n`,
  'utf8'
);
fs.writeFileSync(
  path.join(tmpHub, 'dispatch', 'leisai.jsonl'),
  `${JSON.stringify({ from: 'Antigravity', task: '蕾赛专属指令' })}\n`,
  'utf8'
);
const tmpOffsetDir = path.join(tmpHub, 'offsets');
const d1 = popHubDispatches(tmpHub, 'leisai', tmpOffsetDir);
assert.equal(d1.length, 2);
assert.equal(d1[0].source, 'hub:all');
assert.equal(d1[1].source, 'hub:leisai');
const d2 = popHubDispatches(tmpHub, 'leisai', tmpOffsetDir);
assert.equal(d2.length, 0);
fs.rmSync(tmpHub, { recursive: true, force: true });

// 6. 校验实时中枢跨号任务拉取与去重
const tmpSeen = path.join(os.tmpdir(), `muse-relay-seen-${Date.now()}.json`);
const mockFetch = async () => ({
  ok: true,
  json: async () => ({
    ok: true,
    tasks: [
      { id: 't_101', fromAgent: 'leisai', toAgent: 'mkm', prompt: '请安装某个 skill', hop: 0, createdAt: 1700000000 }
    ]
  })
});
const relayCfg = { relayUrl: 'https://example.workers.dev', relaySecret: 'test-sec', agentId: 'mkm' };
const rPop1 = await popRelayTasks(relayCfg, tmpSeen, mockFetch);
assert.equal(rPop1.length, 1);
assert.equal(rPop1[0].source, 'relay');
assert.equal(rPop1[0].taskId, 't_101');
assert.equal(rPop1[0].from, 'leisai');
const rPop2 = await popRelayTasks(relayCfg, tmpSeen, mockFetch);
assert.equal(rPop2.length, 0);
fs.rmSync(tmpSeen, { force: true });

// 7. 校验本机免密钥网关从 .env.local 解析多机器人清单
const parsedBots = parseBotEntriesFromEnv({
  BOT_01_USERNAME: 'leisai_01_bot',
  BOT_01_NAME: '蕾赛',
  BOT_01_ALIASES: '蕾赛',
  BOT_01_TOKEN: '111:AAA',
  BOT_03_USERNAME: 'pawa_03_bot',
  BOT_03_NAME: '帕瓦',
  BOT_03_ALIASES: '帕瓦,pawa,power',
  BOT_03_TOKEN: '333:CCC'
});
assert.equal(parsedBots.length, 2);
assert.equal(parsedBots[1].agentId, 'pawa');
assert.equal(parsedBots[1].displayName, '帕瓦');
assert.deepEqual(parsedBots[1].aliases, ['帕瓦', 'pawa', 'power']);

console.log('TG_BRIDGE_ALL_CHECKS_PASSED');
