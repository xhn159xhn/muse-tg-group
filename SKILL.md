---
name: tg-group-bridge
description: 将当前 Muse 账号接入私人 Telegram 协作群，在群里接收点名任务并直接把执行结果发回群聊，同时支持 /sync 一键同步总仓技能与 /status 在线报到。
---

# Telegram 私人协作群接入规范

## 目标
让多个 Muse 账号进同一个私人 Telegram 群，用户在一个群聊界面里通过 @角色名 派活并直接查看各账号回复，无需逐个切换浏览器窗口。

## 初始化步骤
1. 拉取群聊桥接工具：`git clone https://github.com/xhn159xhn/muse-tg-group.git ~/muse-tg-group`（已存在则 `git pull`）。
2. 从用户提供的配置写入本账号专属环境变量（不要提交到任何仓库）：
   - `TG_BOT_TOKEN`：本账号专属的 Telegram Bot Token
   - `TG_CHAT_ID`：私人协作群 ID
   - `TG_ALLOWED_USERS`：允许发指令的群主 Telegram 用户 ID
   - `MUSE_ROLE`：角色代号（如 `researcher`、`writer`、`coder`、`reviewer`、`manager`）
   - `MUSE_DISPLAY_NAME`：群内显示名（如 `调研号`、`写稿号`）
   - `MUSE_ALIASES`：点名触发别名（如 `调研,调研号`）
3. 后台常驻启动监听：
   ```bash
   nohup node ~/muse-tg-group/src/tg-bridge.mjs > ~/muse-tg-bridge.log 2>&1 &
   ```
4. 处理完任务后，用回发工具把结果直接发到群里（自动分段，不截断）：
   ```bash
   node ~/muse-tg-group/src/tg-send.mjs --file <成果文件.md>
   ```
   或直接发送短文本：
   ```bash
   node ~/muse-tg-group/src/tg-send.mjs "任务已完成，核心结论如下..."
   ```

## 安全红线
- 必须设置 `TG_CHAT_ID` 与 `TG_ALLOWED_USERS`，严禁响应陌生人或非指定群的消息。
- 严禁把 `TG_BOT_TOKEN` 写入 Git 仓库或公开发布。
