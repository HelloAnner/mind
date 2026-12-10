# Upstream Sources & Sync Guide

本仓库（`HelloAnner/mind`）将 Zotero 主程序及其核心子模块、本地定制插件统一内联管理，方便长期定制、构建与追踪改动。本文件记录各上游开源仓库的地址、导入基线以及后续合并上游优秀改动的参考流程。

---

## 1. Zotero 主源码与核心子模块

- **Zotero 主仓库**：`https://github.com/zotero/zotero`
  - **本地目录**：`zotero/`
  - **版本基线**：`11.0.SOURCE`（导入于本仓库基线提交 `65cd66c`）
  - **许可协议**：AGPL-3.0

### 核心内联子模块（来源见 `zotero/.gitmodules`）

| 本地路径 | 上游仓库地址 | 默认分支 | 导入基线 Commit | 说明 |
|---|---|---|---|---|
| `zotero/reader/` | `https://github.com/zotero/reader` | `master` | `09af7187f0b219cec3e32f5fec56f77269a44b67` | 内置 PDF / EPUB / Snapshot 阅读器（本地已有多项 UI 与性能定制） |
| `zotero/note-editor/` | `https://github.com/zotero/note-editor` | `master` | `a17b7c5fdb78309fc5ffa2408f148cbe7cfdff8e` | 笔记编辑器 |
| `zotero/document-worker/` | `https://github.com/zotero/document-worker` | `master` | `a8bab24c82a41435f125a17a4865951b74518117` | 文档解析 Worker |
| `zotero/translators/` | `https://github.com/zotero/translators` | `master` | — | 网页/文献抓取转换器 |
| `zotero/styles/` | `https://github.com/zotero/bundled-styles` | `master` | — | 内置 CSL 引用样式 |
| `zotero/resource/schema/global/` | `https://github.com/zotero/zotero-schema` | `master` | — | 文献数据 Schema |
| `zotero/resource/SingleFile/` | `https://github.com/gildas-lormeau/SingleFile` | — | — | 网页快照抓取 |
| `zotero/chrome/content/zotero/xpcom/utilities/` | `https://github.com/zotero/utilities` | — | — | 通用工具库 |
| `zotero/chrome/content/zotero/xpcom/translate/` | `https://github.com/zotero/translate` | — | — | 转换引擎 |
| `zotero/chrome/content/zotero/locale/csl/` | `https://github.com/citation-style-language/locales` | `master` | — | CSL 本地化文件 |
| `zotero/app/modules/zotero-word-for-mac-integration/` | `https://github.com/zotero/zotero-word-for-mac-integration` | — | — | macOS Word 集成插件 |
| `zotero/app/modules/zotero-libreoffice-integration/` | `https://github.com/zotero/zotero-libreoffice-integration` | — | — | LibreOffice 集成插件 |

---

## 2. 本地插件源码（`plugins/`）

所有放在 `plugins/<name>/` 下且包含 `package.json` 的插件都会由 `scripts/build-plugins.mjs` 自动按源码指纹增量构建，并在 `make install` / `make install-fast` 时自动写入 `Zotero.app/Contents/Resources/distribution/extensions/` 且热同步到本地 Zotero Profile。

### Translate for Zotero（`plugins/zotero-pdf-translate/`）

- **上游仓库**：`https://github.com/windingwind/zotero-pdf-translate`
- **Addon ID**：`zoteropdftranslate@euclpts.com`
- **导入版本**：Tag `v2.4.8`（Commit `2e3d77ddbf3157d8813c61c828957386ab802bdb`）
- **许可协议**：AGPL-3.0-or-later
- **构建方式**：`npm run build`（`tsc --noEmit && zotero-plugin build`，底层 esbuild）
- **本地定制记录**：
  - `addon/manifest.json`：将 `strict_max_version` 从 `10.9.9` 放宽至 `11.*`，原生适配本地 `11.0.SOURCE` 构建。
  - `src/modules/tts.ts` & `src/modules/popup.ts`：在划词弹窗中新增英文朗读控制栏（`Read / Stop` + `US/US♀/UK/UK♀` 神经语音切换 + `1.0x/0.85x/1.15x` 倍速切换），默认调用 Microsoft Edge Neural TTS（`~/Library/Caches/zotero-mind-tts/` 本地 1000 条 LRU MP3 缓存与 PDF 断词修复），断网自动兜底 macOS 原生 `say`。

### Zotero Mind Bridge（`plugins/zotero-mind-bridge/`）

- **来源**：本仓库原创自研插件（无外部上游）
- **Addon ID**：`zotero-mind-bridge@anner.local`
- **作用**：向本机 `127.0.0.1:23119/mind/*` 暴露带 `X-Zmind-Token` 鉴权的 HTTP 接口，供 `cli/zmind.mjs`（`zmind` 命令）与本地 AI 安全读写文献、高亮、笔记、全文及实时接管 Reader。

---

## 3. 合并上游改动的推荐操作流程

### 3.1 查看并合并插件上游更新（以 `zotero-pdf-translate` 为例）

```bash
# 1. 拉取上游最新代码到临时目录，对比当前基线（如 v2.4.8）之后的提交
TMP_UPSTREAM=$(mktemp -d)
git clone --filter=blob:none https://github.com/windingwind/zotero-pdf-translate.git "$TMP_UPSTREAM"
git -C "$TMP_UPSTREAM" log --oneline 2e3d77dd..HEAD

# 2. 按需挑选某个优秀提交生成补丁并应用到本地 plugins/zotero-pdf-translate/
git -C "$TMP_UPSTREAM" format-patch -1 <UPSTREAM_COMMIT> --stdout \
  | git apply --directory=plugins/zotero-pdf-translate -3

# 3. 验证编译并重启 Zotero，最后更新本文件中的基线记录
make install-fast   # 或 make install（完整生产包）
```

### 3.2 查看并合并 Zotero 主源码 / Reader 上游更新

```bash
# 以 zotero/reader 为例：拉取上游并查看基线 09af7187 之后的新提交
TMP_READER=$(mktemp -d)
git clone --filter=blob:none https://github.com/zotero/reader.git "$TMP_READER"
git -C "$TMP_READER" log --oneline 09af7187..HEAD

# 挑选特定提交三方合入本地 zotero/reader/
git -C "$TMP_READER" format-patch -1 <UPSTREAM_COMMIT> --stdout \
  | git apply --directory=zotero/reader -3

# 校验并安装
make check && make install
```

### 3.3 后续新增其他开源插件

1. 浅克隆目标仓库到 `plugins/<plugin-name>/` 并移除其内嵌 `.git/`：
   ```bash
   git clone --depth 1 --branch <tag> <repo-url> plugins/<plugin-name>
   rm -rf plugins/<plugin-name>/.git
   ```
2. 按需调整插件 `manifest.json` 中的 `strict_max_version`（如 `11.*`）。
3. 在本文件第 2 节补充插件的上游地址、Tag 与 Commit Hash。
4. 运行 `make install` 即可自动完成编译、打包进 `Zotero.app` 并自动安装启用。
