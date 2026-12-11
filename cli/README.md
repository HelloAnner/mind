# zmind — Zotero Local CLI

`zmind` 是面向本地 AI Agent 与键盘工作流的零依赖 Zotero CLI，通过本地认证 HTTP 接口（`127.0.0.1:23119/mind/*` + `X-Zmind-Token`）调用 [plugins/zotero-mind-bridge](../plugins/zotero-mind-bridge/) 插件，走 Zotero 内存 XPCOM 事务完成全部读写与阅读器控制，不直接接触 `zotero.sqlite`，100% 兼容 Zotero Cloud 与 WebDAV 同步。

## 安装与联动

`make install` / `make install-fast` 会自动：
1. 编译并安装 `plugins/zotero-mind-bridge/`；
2. 将 `cli/zmind.mjs` 软链到 `~/bin/zmind`；
3. Zotero 启动时自动在 `~/.config/zmind/token` 生成 `0600` 权限的本机鉴权 Token。

## 常用命令示例

```bash
# 健康检查与当前阅读上下文（接管入口）
zmind ping
zmind context --json
zmind reader current

# 分类 / 文件夹管理（支持 collection / col / folder 别名）
zmind collections --tree
zmind collection get "02-技术架构与工程"
zmind collection create "新分类"
zmind collection create "02-技术架构与工程/分布式系统" --parents
zmind collection create "子目录" --parent "02-技术架构与工程"
zmind collection rename "新分类" "已重命名分类"
zmind collection move "已重命名分类" --parent "02-技术架构与工程"
zmind collection move "已重命名分类" --root
zmind collection delete "已重命名分类"

# 标签管理（支持标签创建、颜色/快捷键 1-9、重命名、批量挂载、删除）
zmind tags
zmind tag create "精读" --color red --position 1
zmind tag color "精读" blue
zmind tag rename "精读" "深度精读"
zmind tag attach "深度精读" <itemKey1>,<itemKey2>
zmind tag detach "深度精读" <itemKey1>
zmind tag delete "深度精读"

# 智能分类（已保存搜索）
zmind smart list
zmind smart create "AI 重点" --tag "AI" --title "Agent"
zmind smart delete "AI 重点"

# 检索与文献管理
zmind search "agent" --fulltext --json
zmind item types
zmind item create --type webpage --title "文章标题" --url "https://example.com" --collection "02-技术架构与工程" --tags ai,tech
zmind item update <itemKey> --date "2026-12-11" --add-tag important
zmind item get <itemKey>
zmind item text <itemKey> --max-chars 30000
zmind item delete <itemKey>

# 阅读器控制
zmind reader open <itemKey> --page 5
zmind reader jump <annKey>
zmind reader page 12

# 高亮 / 批注管理（不传 key 默认操作当前激活的 Reader 文献）
zmind ann list
zmind ann list <itemKey> --color yellow --json
zmind ann add --page 3 --type note --color blue --comment "核心架构总结"
zmind ann update <annKey> --append-comment "AI 补充解析..." --add-tag important
zmind ann delete <annKey>

# 笔记管理（自动 Markdown -> Zotero HTML）
zmind note list
zmind note get <noteKey>
zmind note create <itemKey> --title "精读笔记" --file summary.md --tags ai,summary
zmind note append <noteKey> --text "## 补充要点\n- 要点 1"
zmind note delete <noteKey>
```
