# 多号群聊桥（Muse Telegram Group Bridge）

零外部依赖的 Telegram 私人协作群桥接工具（纯 Node.js 18+ 原生运行），让多个 Muse 账号进同一个 Telegram 群，在群里 @谁 谁就干活并直接回消息。

## 三步用起来

### 1. 在 Telegram 建群并申请小机器人
1. 在 Telegram 搜索 `@BotFather`，发送 `/newbot`，给每个角色建一个专属机器人（例如调研号、写稿号、开发号），拿到各自的 `TG_BOT_TOKEN`。
2. 同样在 `@BotFather` 里发 `/setprivacy`，选择每个机器人并点 `Disable`（关闭隐私模式，这样它们在群里才能看到你发的 `@调研` 中文别名和 `/sync` 指令）。
3. 在 Telegram 新建一个私人小群，把这几个机器人全拉进群。

### 2. 一步拿到群 ID 和你的用户 ID
随便选一个机器人 Token，运行探测模式后在群里发一句话：

```bash
TG_BOT_TOKEN="你的Token" node src/tg-bridge.mjs --discover
```

终端会直接打印 `TG_CHAT_ID` 和 `你的用户ID`。

### 3. 给每个 Muse 账号启动监听
在对应 Muse 账号的云端虚拟机里设置该号自己的环境变量并启动：

```bash
export TG_BOT_TOKEN="这个号专属的Token"
export TG_CHAT_ID="-100xxxxxxxxxx"
export TG_ALLOWED_USERS="你的用户ID"
export MUSE_ROLE="researcher"
export MUSE_DISPLAY_NAME="调研号"
export MUSE_ALIASES="调研,调研号"
nohup node src/tg-bridge.mjs > ~/muse-tg-bridge.log 2>&1 &
```

## 群里常用指令

- `@调研 帮我总结这篇长文章`：只有调研号响应并回发结果
- `@所有人 汇报一下当前状态`：全部账号一起响应
- `/status`：全员在线报到
- `/sync`：全员自动从 `muse-team-hub` 拉取最新 Skill 并汇报

## 本地测试

```bash
node tests/verify.mjs
```
