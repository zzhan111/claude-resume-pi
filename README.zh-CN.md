<div align="center">

# claude-resume-pi

**在 [pi](https://pi.dev) 和 Claude Code 之间来回交接同一个会话，一轮都不丢。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) · 中文

</div>

<!-- TODO: GIF：/resume-pi 接管 pi 会话，再 /pi 回到 pi -->

在 pi 里做到一半，想让 Claude Code 接着做，或者反过来。手动复制上下文会丢掉工具调用，还会留下两份各走各的历史。

claude-resume-pi 让交接变成双向的：

- **pi → Claude：** 在 Claude Code 里输入 `/resume-pi` 列出 pi 会话，回车把选中会话的当前分支（含工具调用，去掉思考）装进一个新的 Claude 会话。
- **Claude → pi：** Claude 每轮结束，把新消息按 pi 的格式追加到原 pi 会话文件末尾，`pi --session` 从 Claude 停下的地方接着走。
- **两边各一个命令：** pi 里输入 `/claude`，在旁边分屏启动 Claude 并交给它；Claude 里输入 `/pi`，用 pi 打开同一个会话。

分两半：

| 部分 | 运行在 | 提供 |
|---|---|---|
| Claude Code 插件（`.claude-plugin`、`hooks/`、`scripts/`） | Claude Code | `/resume-pi` 选择器、接管、写回、`/pi` |
| pi 扩展（`pi/claude.ts`） | pi | `/claude`、`/claude-sync`、Claude 写回后的页脚提示 |

## 依赖

- 支持插件目录（`--plugin-dir` / `CLAUDE_CODE_PLUGIN_DIRS`）的 Claude Code
- pi、`python3` 3.8+、`git`
- 可选：[herdr](https://herdr.dev) 或 tmux。新窗格按 herdr → tmux → 新终端（`xdg-terminal-exec`）的顺序打开；都没有就把命令复制到剪贴板。

## 安装

先克隆一次：

```bash
git clone https://github.com/zzhan111/claude-resume-pi ~/claude-resume-pi
```

**Claude Code 这一半：** 把目录写进用户级 `~/.claude/settings.json` 的 `env` 里的 `CLAUDE_CODE_PLUGIN_DIRS`（写在项目设置里无效），然后新开一个 Claude Code 会话：

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "~/claude-resume-pi"
  }
}
```

多个插件目录用 `:` 分隔（Windows 用 `;`）。临时试用：`claude --plugin-dir ~/claude-resume-pi`。

**pi 这一半：**

```bash
pi install git:github.com/zzhan111/claude-resume-pi
```

不安装试用：`pi -e ~/claude-resume-pi/pi/claude.ts`。然后 `/reload`。

## 使用

在 Claude Code 里 `/resume-pi` 打开选择器：

| 按键 | 动作 |
|---|---|
| `:` | 开始搜索（删掉 `:` 退出搜索） |
| ↑ ↓ | 选会话 |
| ⏎ | 执行高亮的动作（默认 Claude 接管） |
| ⇧Tab | 轮换高亮的动作 |
| `p` | 改用 pi 打开 |
| `w` | fork 到隔离的 git 工作树 |

接管会先开一个新的 Claude 会话（原会话可以 `/resume` 回去），再用名为 `resume-pi takeover` 的压缩步骤装入 pi 分支。按模型窗口约 70% 估算预算，超出时从最旧的消息开始丢（保留 pi 自己的压缩摘要），并在开头注明丢了多少条。

在 pi 里 `/claude` 把当前会话交给旁边的 Claude。之后回到这个 pi 窗格打字，输入会被拦下、放回输入框，提示先 `/claude-sync`，避免 pi 从旧位置分叉、把 Claude 的工作甩到废弃分支上。

## 防护

- **写回只接在上次写到的位置。** 如果 pi（或另一个 Claude 会话）在此期间续写了文件，Claude 停止写回，状态栏显示 `π ⇸ pi moved on`；再开 `/resume-pi` 会自动选中这个会话，回车从最新状态重新接管。
- **过时的提示拦一次。** 已接管的 Claude 会话里，如果 pi 已经续写，下一条提示会被拦下（文字留在输入框），提示用 `/resume-pi` 重新接管。
- **已在 herdr 窗格里打开的 pi 会话** 标 `●`：回车先确认再接管，`p` 直接聚焦那个窗格，不再开第二个 pi。
- **工具名两边互译**（`bash/read/write/edit` ⇄ `Bash/Read/Write/Edit`），对不上的调用保留原名。
- **工作目录不同的会话** 会在那个目录新开 herdr 标签、tmux 窗口或终端启动 Claude 接管。

每批写回后，pi 会话名会加上徽标，例如 `my-task ⇄ claude*3t*2f`（Claude 答过 3 轮、改过 2 个文件），pi 自己的会话选择器里也看得到。

## 会留下的文件

- 会话索引缓存：`~/.cache/resume-pi/index-v2.json`（可随时删除）
- 跨目录接管的一次性标记：`~/.cache/resume-pi/pending/`，读后即删
- Claude 会话和 pi 文件的关联：存在插件自己的存储里

## 开发

```bash
npm test                                   # pi 这一半和 Python helper
claude plugin validate ~/claude-resume-pi  # 校验插件清单与钩子
claude plugin test ~/claude-resume-pi      # tests/pane.test.tsx，选择器界面
```

CI 跑 `npm test`；选择器界面测试需要 Claude Code CLI，在本机跑。

## 许可证

MIT
