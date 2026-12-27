/* global Zotero, ZoteroPane, ZoteroMindPlan, ZoteroMindGraph, Services, IOUtils, PathUtils, ChromeUtils, Components */
'use strict';

/**
 * ZoteroMindOrca — Mind-to-Orca Collaborative Control Plane
 *
 * Stored under ~/Zotero/mind-orca/ (sibling to mind-plan/, mind-sources/, mind-graph/):
 *   - config.json       : defaults, presets, annotation classification rules, L1/L3/L4 bindings
 *   - runs.json         : rolling history & active run ledger (7-state FSM)
 *   - models-cache.json : per-env model & effort catalog cache (30-min TTL, non-blocking UI)
 *   - prompts/*.md      : 5 editable scenario prompt templates
 *
 * Zero-idle-CPU architecture:
 *   - Zero timers / zero subprocesses when no runs are active.
 *   - Coalesces polling per active environment (1 `orca --environment <env> agent list --json` per tick).
 *   - Adaptive cadence: 5s (0-30s) -> 10s (30s-3m) -> 20s (>3m) -> 45s (blurred/hidden).
 *   - Instant wake-up when remote `ssh 1001 zmind` writes back PDFs or Plan updates.
 */
var ZoteroMindOrca = window.ZoteroMindOrca = (function () {
	const SCHEMA_VERSION = 1;
	const MAX_RUNS = 500;
	const DISCOVERY_TTL_MS = 60 * 1000;
	const MODELS_TTL_MS = 30 * 60 * 1000;
	const ACTIVE_STATES = new Set(['dispatching', 'working', 'waiting_input']);
	const VALID_STATES = new Set(['idle', 'dispatching', 'working', 'waiting_input', 'done', 'error', 'stale']);
	const DEFAULT_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca';
	const EXTRA_PATH = '/Applications/Orca.app/Contents/Resources/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';

	const PRESET_META = {
		'pdf-revise': { id: 'pdf-revise', label: '修订 PDF', shortLabel: '修订', desc: '按批注增量修订原生源码并覆盖入库' },
		'pdf-to-code': { id: 'pdf-to-code', label: '转代码 / 推 Plan', shortLabel: '转代码', desc: '结合关联 Plan 节点在代码仓实现并同步状态' },
		'plan-execute': { id: 'plan-execute', label: '执行 Plan 卡片', shortLabel: '执行', desc: '按验收标准推进当前 Plan 卡片并回写产物' },
		'action-brief-pdf': { id: 'action-brief-pdf', label: '核验简报 PDF', shortLabel: '核验PDF', desc: '在 1002 编译 2–4 页执行核验简报 PDF 入库 1001 并挂接门禁' },
		'pdf-discuss': { id: 'pdf-discuss', label: '只读讨论', shortLabel: '讨论', desc: '基于文档、批注与图谱只读探讨查证' },
		'pdf-export-feishu': { id: 'pdf-export-feishu', label: '导飞书文档', shortLabel: '导飞书', desc: '带高清图表与批注导出为飞书云文档' },
	};

	const DEFAULT_PROMPTS = {
		'pdf-revise': `# 任务：用户已批注并打回更新文档，请按批注增量修订 PDF 并无缝覆盖入库 1001 Zotero
{{#if user.note}}## 用户最高优先级附言
{{user.note}}

{{/if}}{{#if doc.carryoverContext}}## 前序修订上下文（自动跨会话续接）
{{doc.carryoverContext}}

{{/if}}## 文档锚点与状态说明
- 触发动作：用户点击了「已批注（打回更新）」，关联 Plan 节点已自动保持 \`in_progress\`
- Zotero Key: \`{{doc.itemKey}}\`（附件 \`{{doc.attachmentKey}}\`）| 分类：\`{{doc.collectionPath}}\`
- 原干净标题（含不可变首次创建日期前缀）：\`{{doc.title}}\`
- 归档源码：\`{{doc.seriesId}}\` -> \`1001:{{doc.absSourceDir}}\`（主文件 \`{{doc.mainTex}}\`）
{{#if graph.count}}- 关联图谱（1-hop）：{{graph.summaryList}}
{{/if}}{{#if plan.id}}- 关联 Plan 节点：\`{{plan.id}}\`（{{plan.ancestorPath}} > {{plan.title}}，humanGate={{plan.humanGate}}）
{{/if}}
## 待处理批注预分类（仍须执行 \`zmind --json ann list {{doc.itemKey}}\` 获取完整精确坐标）
- 修改反馈类（{{annotations.revisionCount}} 条，须逐条修正且解决后不迁入新版）：
{{annotations.revisionMarkdownList}}
- 认可保留类（{{annotations.keepCount}} 条高亮/划框，须完整保留核心论点并原样式重建）

## 执行铁律
1. 在本算力机（{{target.env}}）完成全部源码拉取、增量编辑、SVG/LaTeX 编译与逐页视觉核验，严禁在 1001 执行编译渲染。
2. 先查 1-hop 图谱与 \`source get\`，增量改原 \`.tex\` 与 \`figures/*.svg\`，严禁丢弃原版重写。
3. 沿用原首次创建日期前缀与原干净标题/文件名（绝不加 v2/v3），经 \`--based-on {{doc.itemKey}} --source-dir\` 导入 1001。
4. 保留类标注必须按原 \`type\`（highlight/image/underline/note）、原 \`color\` 与新版精确 PDF 坐标重建，严禁降级为普通便签；重建时必须使用 \`zmind ann batch-add <newKey> --file <migrated.json>\`（严禁手写脚本直调底层 HTTP \`/mind/annotations/add\`）。注意：**带肯定/认可评论的黄色高亮**（如「对，这个思路可以」「赞同」「很好」）属于保留类标注，须连同原评论一并迁入新版，严禁按 \`comment != ""\` 一刀切当成修改意见丢弃。
5. 用 \`ann list <newKey>\` 核验无误后，迁移 \`mind-plan\` 与 \`mind-graph\` 引用到 \`<newKey>\`，再执行 \`zmind item delete {{doc.itemKey}}\`。
6. {{#if plan.autoCloseGate}}修订并核验完成后，将关联门禁节点 \`{{plan.id}}\` 标为 \`done\` 并更新产物 Key。{{else}}修订入库后将关联 Plan 节点 \`{{plan.id}}\` 挂上新文档 Key、追加修订备注，并确保其 \`humanGate\` 设为 \`review\`（待我确认）等待人工复读放行（\`--based-on\` 入库后控制面会自动把新版 PDF 放回左侧「等待处理」顶部；若未走 \`--based-on\`，完工前执行 \`ssh 1001 '~/bin/zmind orca waiting add <newKey>'\` 将其重新加回「等待处理」）。{{/if}}
7. 交付汇报三项：(1) 新旧 Key 与源码版本；(2) 每条修改意见的改法；(3) 保留类标注重建核验结果。
`,
		'plan-execute': `# 任务：执行 Mind Plan 卡片 [{{plan.id}}] {{plan.title}}
{{#if user.note}}## 触发上下文与用户补充指令（重要：含已确认/已阅读文档中的批注与高亮）
{{user.note}}

{{/if}}## 计划上下文
- 节点路径：{{plan.ancestorPath}} > **{{plan.title}}**（rev={{plan.rev}}，worktree=\`{{plan.worktree}}\`）
- 预期交付物：{{plan.deliverable}}
- 验收标准（DoD）：{{plan.criteria}}
{{#if plan.docCollection}}- 目标 Zotero 归档分类（强制）：\`{{plan.docCollection}}\`（若本卡产出新 PDF，入库命令必须显式传 \`--collection "{{plan.docCollection}}"\`，严禁自行猜测或放入其他目录）
{{/if}}{{#if plan.prereqDeliverables}}- 前置已完成产物：{{plan.prereqDeliverables}}
{{/if}}{{#if plan.docs}}- 挂载支撑文档：{{plan.docsList}}
{{/if}}{{#if plan.unblocks}}- 完工后将解锁下游：{{plan.unblocksList}}
{{/if}}
## 执行约束与回写规范
1. 当前工作目录：\`{{target.worktreePath}}\`（环境 \`{{target.env}}\`）。节点已自动置为 \`in_progress\`（\`--actor orca-{{plan.id}}\`）。
2. 先通读挂载支撑文档、用户在前置已确认/已阅读文档中留下的全部批注与重点高亮、以及 1-hop 图谱上下文，把批注意见作为硬约束一并落实。
3. 若本卡为全局架构/关键子专题设计，须输出 Warm-Stone 矢量 PDF 及源码入库 1001；若本卡为非文档执行任务且下游汇入 \`humanGate\` 门禁（如选岗/改代码/发帖/视频剪辑），须按 \`action-brief-pdf\` 规范在 \`1002\`（视频关键帧在 \`1003\`）编译 **2–4 页《执行核验 PDF》**入库 \`1001\` 并挂到下游门禁节点，严禁越过未关闭门禁推进下游。
4. 若本卡直接解锁下游 \`humanGate\` 门禁卡且产出了新 PDF，完工前须同步执行 \`ssh 1001 '~/bin/zmind plan doc add <gateId> <pdfKey>'\` 将该 PDF 挂载至下游门禁卡（控制面 Auto-Relay 亦会自动兜底继承），确保「待我阅读 / 待我批注」队列一键直达刚出炉的 PDF。
5. 完工第一时间通过 \`ssh 1001 '~/bin/zmind plan update {{plan.id}} --deliverable "<真实 commit SHA / PR / URL / Zotero Key>" --append-note "<验证结论>"'\` 回写并标 \`done\`（门禁卡除外）。
`,
		'action-brief-pdf': `# 任务：为非文档执行任务编译 2–4 页《执行核验简报 PDF》并入库 1001 Zotero 挂接人工门禁
{{#if user.note}}## 触发上下文与核验焦点
{{user.note}}

{{/if}}## 计划与产物上下文
- 关联节点：\`{{plan.id}}\`（{{plan.ancestorPath}} > **{{plan.title}}**，rev={{plan.rev}}，worktree=\`{{plan.worktree}}\`）
- 预期交付物：{{plan.deliverable}}
- 验收标准（DoD）：{{plan.criteria}}
{{#if plan.docCollection}}- 目标 Zotero 归档分类（强制）：\`{{plan.docCollection}}\`（入库命令必须显式传 \`--collection "{{plan.docCollection}}"\`，严禁自行猜测或放入其他目录）
{{/if}}{{#if plan.prereqDeliverables}}- 前置已完成产物：{{plan.prereqDeliverables}}
{{/if}}{{#if plan.docs}}- 关联参考文档：{{plan.docsList}}
{{/if}}{{#if plan.unblocks}}- 下游门禁 / 后续节点：{{plan.unblocksList}}
{{/if}}
## 2–4 页核验简报 PDF 硬性规格（Warm-Stone 专著美学 · 拒绝注水）
1. **算力机编译红线**：全部 LaTeX/SVG 编译与逐页视觉质检必须在 \`{{target.env}}\`（默认 \`1002\`，视频关键帧可在 \`1003\`）完成，严禁在 \`1001\` 执行编译渲染；严格控制成稿在 **2–4 页 A4**，信息密度高、结论先行、零空话。
2. **固定四段结构**：
   - **第 1 页 · 拍板结论与 DoD 逐条对齐表**：顶部 Leadbox 一句话给出通过/待拍板结论；表格逐条列出 DoD 验收项、实测指标/结果、真实可追溯证据（Git Commit SHA / PR / 线上 URL / MP4 路径 / 数据样本）与状态。
   - **第 2 页 · 关键证据可视化**：至少 1 张真实数据/拓扑暖石矢量 SVG 图，或直接嵌入高清真机截图 / 选岗对比矩阵 / 视频分镜关键帧接触表（带时间码与字幕摘录）。
   - **第 3 页 · 风险、脱敏红线与回滚边界**：公开发布、开源或求职类任务强制逐项审计脱敏检查（无现东家内部代号、内网截图、客户实名或密钥泄露），并列出已知局限与回滚命令。
   - **末页底部 · 决策批注引导区**：清晰列出需用户在 \`1001\` 拍板的 1–3 项决策点（认可处划黄线点「已确认」放行下游；需改动处写红字批注点「已批注」打回重做）。
3. **归档入库与挂卡闭环**：
   - 文件名与 Zotero 标题统一采用 \`YYYY-MM-DD <简洁核验主题>核验单\`（更新已有核验单时严守原首次创建日期前缀与 \`--based-on <oldKey>\`，绝不加 v2/v3）。
   - 经 \`ssh 1001 '~/bin/zmind item import <pdf> --collection "{{#if plan.docCollection}}{{plan.docCollection}}{{else}}<分类>{{/if}}" --source-dir <srcDir>'\` 将成品 PDF 与 \`.tex\` / \`figures/*\` 原生源码一并入库 \`1001\`。
   - 将新 \`<pdfKey>\` 挂到对应 \`humanGate\` 门禁节点（\`zmind plan update <gateId> --add-doc <pdfKey>\`）并同步更新本卡 \`--deliverable\`；严禁擅自关闭任何 \`humanGate\` 门禁。
`,
		'pdf-to-code': `# 任务：依据设计文档与批注在 {{target.repoName}} 中实现代码改动并同步更新 Plan
{{#if user.note}}## 用户补充指令
{{user.note}}

{{/if}}## 文档、批注与关联 Plan 节点
- 参考设计文档：\`{{doc.title}}\`（\`{{doc.itemKey}}\`，可用 \`zmind item text\` / \`source get\` 读原文）
- 代码工作区：\`{{target.env}}\` · \`{{target.worktreePath}}\`（worktree=\`{{plan.worktree}}\`）
{{#if plan.id}}- 关联执行 Plan 节点：\`{{plan.id}}\`（{{plan.ancestorPath}} > **{{plan.title}}**，已自动置为 \`in_progress\`）
- 节点验收标准（DoD）：{{plan.criteria}}
{{/if}}- 文档批注指令（{{annotations.revisionCount}} 条）：
{{annotations.revisionMarkdownList}}

## 执行与 Plan 同步要求
1. 逐条核对批注对应的代码模块，先定位现有实现再动手改动，不修改原 PDF。
2. 补齐对应单测/静态检查并实跑通过，给出真实测试输出与 \`git diff --stat\`。
3. 提交代码后，第一时间经 \`ssh 1001 '~/bin/zmind plan update {{plan.id}} --deliverable "<Git commit SHA / PR / 测试结果>" --append-note "<改动摘要>"'\` 同步回写并标 \`done\`（若当前卡带未关闭的 \`humanGate\` 则仅更新备注）。
`,
		'pdf-discuss': `# 任务：基于文档与批注进行深度探讨（只读模式，严禁写库或改文件）
{{#if user.note}}## 本次讨论焦点
{{user.note}}

{{/if}}## 阅读现场
- 文档：\`{{doc.title}}\`（\`{{doc.itemKey}}\`，分类 \`{{doc.collectionPath}}\`）
- 当前批注摘录（共 {{annotations.totalCount}} 条）：
{{annotations.revisionMarkdownList}}
{{#if graph.count}}- 关联图谱（1-hop）：{{graph.summaryList}}
{{/if}}
## 约束
1. 仅作分析、查证代码/资料与方案推演，严禁修改源代码、严禁改动 Zotero 条目或覆盖 PDF。
2. 若需要结合本仓库（\`{{target.repoName}}\`）源码印证文档论点，直接给出精确文件路径与行号。
`,
		'pdf-export-feishu': `# 任务：将 Zotero PDF（含矢量图与批注）导出为飞书云文档
{{#if user.note}}## 额外要求
{{user.note}}

{{/if}}## 目标文档
- Zotero Key：\`{{doc.itemKey}}\` | 标题：\`{{doc.title}}\`
- 归档源码：\`1001:{{doc.absSourceDir}}\`（优先使用原生 \`.tex\` 与 \`.svg\` 高清渲染）

## 执行步骤
1. 严格遵循 \`zotero\` skill 中的 \`references/pdf-to-feishu-doc.md\` 规范，在本算力机（{{target.env}}）完成图文渲染与临时 HTTPS 图床上传。
2. 通过 \`feishu-doc\` MCP 创建或更新飞书云文档，保留日期前缀与规范层级标题。
3. 完成后清理临时图床与中转文件，回复最终飞书文档 URL 并回写至关联 Plan 卡片（若有）。
`,
	};

	let _config = null;
	let _runs = null;
	let _modelsCache = null;
	let _sessions = null; // { version, ttlDays, updatedAt, entries: { [bindingKey]: {...} } }
	let _lifecycle = null; // { version, updatedAt, worktrees: {}, tabs: {} }
	let _docMemory = null; // { version, updatedAt, series: {} }
	let _discoveryCache = new Map(); // env -> { ts, data }
	let _loadPromise = null;
	let _persistChain = Promise.resolve();
	let _pollTimer = null;
	let _pollingInFlight = false;
	let _autoCloseTimer = null;
	let _autoCloseInFlight = false;
	let _autoCloseCallbacks = new Set();
	let _planDoneGcTimer = null;
	let _relayInFlightPlanIds = new Set();
	let _relayInFlightWorktrees = new Set();
	let _relayChain = Promise.resolve();
	let _deferredWorktreeRelay = new Map(); // worktreeKey -> Map<planId, { planId, title, worktree, triggerPlanIds, ts, reason }>
	let _relayHistory = [];
	const MAX_RELAY_HISTORY = 30;
	let _sessionPruneTimer = null;
	let _sessionExpiredCallbacks = new Set();
	let _initialized = false;
	let _lastFocusKey = '';
	let _docMetaCache = new Map(); // docKey -> { seriesId, planId, ts }
	let _replacedKeyMap = new Map(); // oldKey -> newKey (in-session replacement lineage)
	let _listeners = new Set();
	let _activeOverlay = null;
	let _styleInjected = false;
	let _subprocessMod = null;

	function getSubprocess() {
		if (_subprocessMod) return _subprocessMod;
		try {
			_subprocessMod = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs').Subprocess;
			return _subprocessMod;
		}
		catch (_) {}
		try {
			_subprocessMod = ChromeUtils.import('resource://gre/modules/Subprocess.jsm').Subprocess;
			return _subprocessMod;
		}
		catch (e) {
			Zotero.logError(e);
			throw new Error('Subprocess module is unavailable in this Zotero runtime.');
		}
	}

	function getOrcaDir() {
		return PathUtils.join(Zotero.DataDirectory.dir, 'mind-orca');
	}

	function getConfigPath() {
		return PathUtils.join(getOrcaDir(), 'config.json');
	}

	function getRunsPath() {
		return PathUtils.join(getOrcaDir(), 'runs.json');
	}

	function getModelsCachePath() {
		return PathUtils.join(getOrcaDir(), 'models-cache.json');
	}

	function getSessionsPath() {
		return PathUtils.join(getOrcaDir(), 'sessions.json');
	}

	function getLifecyclePath() {
		return PathUtils.join(getOrcaDir(), 'lifecycle.json');
	}

	function getDocMemoryPath() {
		return PathUtils.join(getOrcaDir(), 'doc-memory.json');
	}

	function getPromptsDir() {
		return PathUtils.join(getOrcaDir(), 'prompts');
	}

	function getSourcesIndexPath() {
		return PathUtils.join(Zotero.DataDirectory.dir, 'mind-sources', 'index.json');
	}

	function defaultConfig() {
		return {
			version: SCHEMA_VERSION,
			orcaBin: DEFAULT_ORCA_BIN,
			ui: {
				clickMode: 'popover',
				focusOrcaOnLaunch: false,
				autoCloseTabHours: 12,
				sessionStickinessDays: 7,
				pdfProtectHours: 24,
				orphanPdfReclaimHours: 72,
				planExecCooldownHours: 2,
				worktreeAutoPrune: true,
				includeExistingWorktreesInGc: true,
			},
			autoRelay: {
				enabled: true,
				maxConcurrentDispatch: 6,
				notifyOnHumanGate: true,
			},
			defaults: {
				agent: 'antigravity',
				surface: 'chat',
				model: 'gemini-4-neon',
				effort: 'high',
				fallbackTarget: {
					env: '1002',
					repoId: '202ebe8b-dee3-40d1-bb66-f2cbef643963',
					repoName: '1002 用户目录',
					worktreePath: '/Users/anner',
				},
			},
			presets: {
				'pdf-revise': { model: 'gemini-4-neon', effort: 'high' },
				'plan-execute': { model: 'gemini-4-neon', effort: 'high' },
				'action-brief-pdf': { model: 'gemini-4-neon', effort: 'high' },
				'pdf-discuss': { model: 'gemini-4-neon', effort: 'medium' },
				'pdf-to-code': { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
				'pdf-export-feishu': { model: 'gemini-4-carbon', effort: 'medium' },
			},
			annotationRules: {
				revisionColors: ['#ff6666', '#a28ae5'],
				commentImpliesRevision: true,
			},
			bindings: {
				collections: {
					mind: { env: 'local', repoId: '51d665e7-5f69-4bbd-95c7-ac687449c419', repoName: 'mind', worktreePath: '/Users/anner/mind' },
					'职场/帆软/wufan': { env: '1002', repoId: '29bebbde-a1c9-4dbf-9101-ccda024507ca', repoName: 'wufan', worktreePath: '/Users/anner/fanruan/wufan' },
					'职场/项目/cnpc': { env: '1002', repoId: '0e027914-905f-4ebd-bdfb-d6f8e1f62a54', repoName: 'cnpc', worktreePath: '/Users/anner/cnpc' },
					'职场/副业': { env: '1002', repoId: '1f4f92ae-2c84-413c-a7a4-e2e2da97cc14', repoName: 'AI-Foreign-Trade-Assistant', worktreePath: '/Users/anner/AI-Foreign-Trade-Assistant' },
				},
				series: {},
				items: {},
			},
		};
	}

	function cleanTarget(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let out = {};
		for (let k of ['env', 'repoId', 'repoName', 'worktreePath', 'agent', 'model', 'effort', 'surface']) {
			let v = raw[k];
			if (v !== undefined && v !== null && String(v).trim()) {
				out[k] = String(v).trim();
			}
		}
		if (out.surface) {
			// Mind enforces structured Chat mode everywhere (no terminal launches)
			out.surface = 'chat';
		}
		return Object.keys(out).length ? out : null;
	}

	function normalizeConfig(parsed) {
		let base = defaultConfig();
		if (!parsed || typeof parsed !== 'object') return base;
		return {
			version: SCHEMA_VERSION,
			orcaBin: String(parsed.orcaBin || base.orcaBin).trim(),
			ui: {
				clickMode: parsed.ui?.clickMode === 'instant' ? 'instant' : 'popover',
				focusOrcaOnLaunch: !!parsed.ui?.focusOrcaOnLaunch,
				autoCloseTabHours: Number.isFinite(Number(parsed.ui?.autoCloseTabHours))
					? Math.max(0, Number(parsed.ui.autoCloseTabHours))
					: base.ui.autoCloseTabHours,
				sessionStickinessDays: Number.isFinite(Number(parsed.ui?.sessionStickinessDays))
					? Math.max(0, Number(parsed.ui.sessionStickinessDays))
					: base.ui.sessionStickinessDays,
				pdfProtectHours: Number.isFinite(Number(parsed.ui?.pdfProtectHours))
					? Math.max(1, Number(parsed.ui.pdfProtectHours))
					: base.ui.pdfProtectHours,
				orphanPdfReclaimHours: Number.isFinite(Number(parsed.ui?.orphanPdfReclaimHours))
					? Math.max(24, Number(parsed.ui.orphanPdfReclaimHours))
					: base.ui.orphanPdfReclaimHours,
				planExecCooldownHours: Number.isFinite(Number(parsed.ui?.planExecCooldownHours))
					? Math.max(0, Number(parsed.ui.planExecCooldownHours))
					: base.ui.planExecCooldownHours,
				worktreeAutoPrune: parsed.ui?.worktreeAutoPrune !== false,
				includeExistingWorktreesInGc: parsed.ui?.includeExistingWorktreesInGc !== false,
			},
			autoRelay: {
				enabled: parsed.autoRelay?.enabled !== false,
				maxConcurrentDispatch: Number.isFinite(Number(parsed.autoRelay?.maxConcurrentDispatch))
					? Math.max(1, Math.min(20, Math.round(Number(parsed.autoRelay.maxConcurrentDispatch))))
					: base.autoRelay.maxConcurrentDispatch,
				notifyOnHumanGate: parsed.autoRelay?.notifyOnHumanGate !== false,
			},
			defaults: {
				agent: String(parsed.defaults?.agent || base.defaults.agent).trim(),
				surface: 'chat',
				model: String(parsed.defaults?.model ?? base.defaults.model).trim(),
				effort: String(parsed.defaults?.effort ?? base.defaults.effort).trim(),
				fallbackTarget: cleanTarget(parsed.defaults?.fallbackTarget) || base.defaults.fallbackTarget,
			},
			presets: {
				...base.presets,
				...(parsed.presets && typeof parsed.presets === 'object' ? parsed.presets : {}),
			},
			annotationRules: {
				revisionColors: Array.isArray(parsed.annotationRules?.revisionColors)
					? parsed.annotationRules.revisionColors.map(c => String(c || '').trim().toLowerCase()).filter(Boolean)
					: base.annotationRules.revisionColors,
				commentImpliesRevision: parsed.annotationRules?.commentImpliesRevision !== false,
			},
			bindings: {
				collections: (parsed.bindings?.collections && typeof parsed.bindings.collections === 'object')
					? parsed.bindings.collections
					: base.bindings.collections,
				series: (parsed.bindings?.series && typeof parsed.bindings.series === 'object')
					? parsed.bindings.series
					: {},
				items: (parsed.bindings?.items && typeof parsed.bindings.items === 'object')
					? parsed.bindings.items
					: {},
			},
		};
	}

	async function writeJsonAtomic(filePath, data) {
		let dir = PathUtils.parent(filePath);
		await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
		let tmp = `${filePath}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 7)}.tmp`;
		await IOUtils.writeUTF8(tmp, JSON.stringify(data, null, 2));
		await IOUtils.move(tmp, filePath);
	}

	function queuePersist(fn) {
		let next = _persistChain.then(() => fn()).catch((e) => Zotero.logError(e));
		_persistChain = next;
		return next;
	}

	async function materializeDefaultPrompts() {
		let dir = getPromptsDir();
		await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
		for (let [name, content] of Object.entries(DEFAULT_PROMPTS)) {
			let p = PathUtils.join(dir, `${name}.md`);
			if (!(await IOUtils.exists(p))) {
				await IOUtils.writeUTF8(p, content);
			}
		}
	}

	async function ensureLoaded() {
		if (_config && _runs && _modelsCache) return { config: _config, runs: _runs, modelsCache: _modelsCache };
		if (_loadPromise) return _loadPromise;
		_loadPromise = (async () => {
			await IOUtils.makeDirectory(getOrcaDir(), { ignoreExisting: true, createAncestors: true });
			await materializeDefaultPrompts();

			// config.json
			let cfgPath = getConfigPath();
			if (await IOUtils.exists(cfgPath)) {
				try {
					_config = normalizeConfig(JSON.parse(await IOUtils.readUTF8(cfgPath)));
				}
				catch (e) {
					Zotero.logError(e);
					_config = defaultConfig();
				}
			}
			else {
				_config = defaultConfig();
				await writeJsonAtomic(cfgPath, _config);
			}

			// runs.json
			let runsPath = getRunsPath();
			if (await IOUtils.exists(runsPath)) {
				try {
					let parsed = JSON.parse(await IOUtils.readUTF8(runsPath));
					_runs = Array.isArray(parsed?.runs) ? parsed.runs : [];
				}
				catch (e) {
					Zotero.logError(e);
					_runs = [];
				}
			}
			else {
				_runs = [];
			}

			// models-cache.json
			let mcPath = getModelsCachePath();
			if (await IOUtils.exists(mcPath)) {
				try {
					let parsed = JSON.parse(await IOUtils.readUTF8(mcPath));
					_modelsCache = (parsed && typeof parsed === 'object') ? parsed : {};
				}
				catch (_) {
					_modelsCache = {};
				}
			}
			else {
				_modelsCache = {};
			}

			let sessPath = getSessionsPath();
			if (await IOUtils.exists(sessPath)) {
				try {
					let parsed = JSON.parse(await IOUtils.readUTF8(sessPath));
					_sessions = {
						version: SCHEMA_VERSION,
						ttlDays: Number(_config?.ui?.sessionStickinessDays ?? 7),
						updatedAt: parsed?.updatedAt || new Date().toISOString(),
						entries: (parsed?.entries && typeof parsed.entries === 'object') ? parsed.entries : {},
					};
				}
				catch (_) {
					_sessions = { version: SCHEMA_VERSION, ttlDays: Number(_config?.ui?.sessionStickinessDays ?? 7), updatedAt: new Date().toISOString(), entries: {} };
				}
			}
			else {
				_sessions = { version: SCHEMA_VERSION, ttlDays: Number(_config?.ui?.sessionStickinessDays ?? 7), updatedAt: new Date().toISOString(), entries: {} };
			}

			// lifecycle.json (Worktree & Chat Tab lifecycle ledger)
			let lcPath = getLifecyclePath();
			if (await IOUtils.exists(lcPath)) {
				try {
					let parsed = JSON.parse(await IOUtils.readUTF8(lcPath));
					_lifecycle = {
						version: SCHEMA_VERSION,
						updatedAt: parsed?.updatedAt || new Date().toISOString(),
						worktrees: (parsed?.worktrees && typeof parsed.worktrees === 'object') ? parsed.worktrees : {},
						tabs: (parsed?.tabs && typeof parsed.tabs === 'object') ? parsed.tabs : {},
					};
				}
				catch (_) {
					_lifecycle = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), worktrees: {}, tabs: {} };
				}
			}
			else {
				_lifecycle = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), worktrees: {}, tabs: {} };
			}

			// doc-memory.json (Cross-tab PDF revision context carryover ledger)
			let dmPath = getDocMemoryPath();
			if (await IOUtils.exists(dmPath)) {
				try {
					let parsed = JSON.parse(await IOUtils.readUTF8(dmPath));
					_docMemory = {
						version: SCHEMA_VERSION,
						updatedAt: parsed?.updatedAt || new Date().toISOString(),
						series: (parsed?.series && typeof parsed.series === 'object') ? parsed.series : {},
					};
				}
				catch (_) {
					_docMemory = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), series: {} };
				}
			}
			else {
				_docMemory = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), series: {} };
			}

			_loadPromise = null;
			void sweepExpiredSessions();
			scheduleNextPollIfNeeded();
			scheduleNextAutoCloseCheck();
			return { config: _config, runs: _runs, modelsCache: _modelsCache, sessions: _sessions, lifecycle: _lifecycle, docMemory: _docMemory };
		})();
		return _loadPromise;
	}

	function persistConfig() {
		let snap = JSON.parse(JSON.stringify(_config));
		return queuePersist(() => writeJsonAtomic(getConfigPath(), snap));
	}

	function persistRuns() {
		if (_runs.length > MAX_RUNS) {
			_runs = _runs.slice(0, MAX_RUNS);
		}
		let snap = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), runs: JSON.parse(JSON.stringify(_runs)) };
		return queuePersist(() => writeJsonAtomic(getRunsPath(), snap));
	}

	function persistLifecycle() {
		if (!_lifecycle) _lifecycle = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), worktrees: {}, tabs: {} };
		_lifecycle.updatedAt = new Date().toISOString();
		// Cap old closed/removed entries to keep lifecycle.json compact (keep all active + last 200 historical)
		for (let bucket of ['tabs', 'worktrees']) {
			let entries = Object.entries(_lifecycle[bucket] || {});
			if (entries.length > 300) {
				entries.sort((a, b) => String(b[1]?.lastActivityAt || b[1]?.updatedAt || '').localeCompare(String(a[1]?.lastActivityAt || a[1]?.updatedAt || '')));
				let kept = {};
				for (let [k, v] of entries.slice(0, 260)) kept[k] = v;
				_lifecycle[bucket] = kept;
			}
		}
		let snap = JSON.parse(JSON.stringify(_lifecycle));
		return queuePersist(() => writeJsonAtomic(getLifecyclePath(), snap));
	}

	function persistDocMemory() {
		if (!_docMemory) _docMemory = { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), series: {} };
		_docMemory.updatedAt = new Date().toISOString();
		let snap = JSON.parse(JSON.stringify(_docMemory));
		return queuePersist(() => writeJsonAtomic(getDocMemoryPath(), snap));
	}

	function docMemoryKey({ seriesId = '', docKey = '' } = {}) {
		let s = String(seriesId || '').trim();
		if (s && s !== '（外部无源码文档）') return `series:${s}`;
		let d = String(docKey || '').trim();
		return d ? `doc:${d}` : '';
	}

	async function recordDocMemorySnapshot(run, { oldDocKey = '', newDocKey = '', reason = 'done', planNote = '' } = {}) {
		if (!run) return null;
		let isPdfRevise = run.preset === 'pdf-revise' || run.kind === 'doc';
		if (!isPdfRevise) return null;
		await ensureLoaded();
		let mKey = docMemoryKey({ seriesId: run.seriesId, docKey: newDocKey || run.attachmentKey || run.docKey || oldDocKey });
		if (!mKey) return null;
		if (!_docMemory.series[mKey]) {
			_docMemory.series[mKey] = {
				memoryKey: mKey,
				seriesId: run.seriesId || '',
				docKey: newDocKey || run.attachmentKey || run.docKey || '',
				title: run.docTitle || run.title || '',
				rounds: [],
			};
		}
		let rec = _docMemory.series[mKey];
		if (newDocKey || run.attachmentKey || run.docKey) {
			rec.docKey = newDocKey || run.attachmentKey || run.docKey;
		}
		if (run.seriesId) rec.seriesId = run.seriesId;
		if (run.docTitle) rec.title = run.docTitle;
		let rawSummary = String(run.lastMessage || '').replace(/\s+/g, ' ').trim();
		let summary = rawSummary.length > 520 ? `${rawSummary.slice(0, 520)}…` : rawSummary;
		let nowIso = new Date().toISOString();
		let existingIdx = run.orcaSessionId
			? rec.rounds.findIndex(x => x.orcaSessionId === run.orcaSessionId && x.runId === run.runId)
			: -1;
		let entry = {
			round: existingIdx >= 0 ? rec.rounds[existingIdx].round : (rec.rounds.length + 1),
			at: nowIso,
			env: run.env || '1002',
			runId: run.runId || '',
			orcaSessionId: run.orcaSessionId || '',
			oldDocKey: oldDocKey || run.replacedFromKey || '',
			newDocKey: newDocKey || run.attachmentKey || run.docKey || '',
			summary: summary || (reason === 'session-closed' ? '上一轮修订会话已关闭（详见归档源码与 Plan 备注）' : '完成一轮文档修订'),
			planNote: String(planNote || '').slice(0, 320),
			reason,
		};
		if (existingIdx >= 0) {
			rec.rounds[existingIdx] = { ...rec.rounds[existingIdx], ...entry };
		}
		else {
			rec.rounds.push(entry);
			if (rec.rounds.length > 8) rec.rounds = rec.rounds.slice(-8);
		}
		rec.updatedAt = nowIso;
		await persistDocMemory();
		return rec;
	}

	function buildCarryoverContextForDoc({ seriesId = '', docKey = '', previousSessionId = '' } = {}) {
		let mKey = docMemoryKey({ seriesId, docKey });
		let rec = mKey ? _docMemory?.series?.[mKey] : null;
		// Fallback search by docKey if seriesId was previously absent
		if (!rec && docKey && _docMemory?.series) {
			rec = Object.values(_docMemory.series).find(s =>
				s.docKey === docKey || (s.rounds || []).some(r => r.newDocKey === docKey || r.oldDocKey === docKey)
			) || null;
		}
		let rounds = (rec?.rounds || []).slice(-3);
		// Also backfill from recent completed pdf-revise runs if doc-memory has no entry yet
		if (!rounds.length && _runs?.length) {
			let histRuns = _runs.filter(r =>
				(r.preset === 'pdf-revise' || r.kind === 'doc')
				&& r.state === 'done'
				&& r.orcaSessionId
				&& ((seriesId && r.seriesId === seriesId) || (docKey && (r.docKey === docKey || r.attachmentKey === docKey)))
			).slice(0, 3).reverse();
			rounds = histRuns.map((r, i) => ({
				round: i + 1,
				at: r.updatedAt || r.startedAt || '',
				env: r.env || '1002',
				orcaSessionId: r.orcaSessionId || '',
				oldDocKey: r.replacedFromKey || '',
				newDocKey: r.attachmentKey || r.docKey || '',
				summary: String(r.lastMessage || '').replace(/\s+/g, ' ').trim().slice(0, 420),
				planNote: '',
			}));
		}
		if (!rounds.length && !previousSessionId) return '';
		let lines = [
			'（原 Orca 对话 Tab 已关闭或超过保护期回收，以下为 Mind 自动续接的本篇文档前序修订记忆；请继承已确认的口径与设计边界，勿推翻此前已定稿结论；如需深查某轮完整对话，可按下方会话 ID 执行 `orca agent read orca_session_id:<id>`）',
		];
		for (let r of rounds) {
			let dt = r.at ? r.at.slice(0, 16).replace('T', ' ') : '';
			let keyTrail = r.oldDocKey && r.newDocKey && r.oldDocKey !== r.newDocKey
				? `${r.oldDocKey}→${r.newDocKey}`
				: (r.newDocKey || '');
			let sidPart = r.orcaSessionId ? ` · 会话 \`${r.orcaSessionId}\`` : '';
			lines.push(`- **第 ${r.round} 轮**（${dt}${keyTrail ? ` · ${keyTrail}` : ''}${sidPart}）：${r.summary || '已完成修订'}`);
			if (r.planNote) lines.push(`  - Plan 备注：${r.planNote}`);
		}
		if (previousSessionId && !rounds.some(r => r.orcaSessionId === previousSessionId)) {
			lines.push(`- 上一轮已关闭会话 ID：\`${previousSessionId}\`（可用 \`orca agent read orca_session_id:${previousSessionId}\` 按需回溯）`);
		}
		return lines.join('\n');
	}

	function isIsolatedManagedWorktreePath(wtPath, slug = '') {
		let p = String(wtPath || '').trim();
		if (!p) return false;
		if (p.includes('/orca/workspaces/')) return true;
		if (slug && /^wt-/i.test(String(slug).trim()) && p.endsWith('/' + String(slug).trim())) return true;
		return false;
	}

	function lifecycleWorktreeKey(env, repoId, slugOrPath) {
		return `${String(env || '1002')}::${String(repoId || 'unknown')}::${String(slugOrPath || '').trim()}`;
	}

	async function recordLifecycleOnLaunch(run, { createdWorktree = false, matchedWorktree = null, target = null } = {}) {
		if (!run) return;
		await ensureLoaded();
		let nowMs = Date.now();
		let nowIso = new Date(nowMs).toISOString();
		let pdfProtectH = Number(_config?.ui?.pdfProtectHours ?? 24);
		let orphanReclaimH = Number(_config?.ui?.orphanPdfReclaimHours ?? 72);
		let planCooldownH = Number(_config?.ui?.planExecCooldownHours ?? 2);
		let isPdfFlow = run.preset === 'pdf-revise' || run.preset === 'pdf-discuss' || run.kind === 'doc';
		let isOrphanPdf = isPdfFlow && !run.planId;

		let parentPlanId = '';
		if (run.planId && window.ZoteroMindPlan) {
			let st = ZoteroMindPlan.getCachedState?.() || null;
			let pn = st?.nodes?.find(n => n.id === run.planId);
			if (pn?.parentId) parentPlanId = pn.parentId;
		}

		if (run.orcaSessionId) {
			let prev = _lifecycle.tabs[run.orcaSessionId] || {};
			let protectUntil = isPdfFlow
				? new Date(nowMs + pdfProtectH * 3600 * 1000).toISOString()
				: new Date(nowMs + planCooldownH * 3600 * 1000).toISOString();
			let reclaimAfter = isOrphanPdf
				? new Date(nowMs + orphanReclaimH * 3600 * 1000).toISOString()
				: (prev.reclaimAfter || '');
			_lifecycle.tabs[run.orcaSessionId] = {
				env: run.env || target?.env || '1002',
				orcaSessionId: run.orcaSessionId,
				runId: run.runId || prev.runId || '',
				kind: run.preset || prev.kind || 'pdf-revise',
				scope: isOrphanPdf ? 'orphan_pdf' : 'plan_bound',
				planId: run.planId || prev.planId || '',
				parentPlanId: parentPlanId || prev.parentPlanId || '',
				seriesId: run.seriesId || prev.seriesId || '',
				docKey: run.attachmentKey || run.docKey || prev.docKey || '',
				worktreeId: run.worktreeId || prev.worktreeId || '',
				worktreeSlug: run.worktreeSlug || prev.worktreeSlug || '',
				title: run.title || prev.title || '',
				createdAt: prev.createdAt || nowIso,
				lastActivityAt: nowIso,
				protectUntil,
				reclaimAfter,
				gcState: isPdfFlow ? 'protected_24h' : 'active',
				lastGcNote: '',
			};
		}

		let wtPath = matchedWorktree?.path || (run.worktreeId && run.worktreeId.includes('::') ? run.worktreeId.split('::').slice(1).join('::') : '') || target?.worktreePath || '';
		let wtSlug = run.worktreeSlug || matchedWorktree?.name || '';
		if (isIsolatedManagedWorktreePath(wtPath, wtSlug)) {
			let wtKey = lifecycleWorktreeKey(run.env || target?.env, run.repoId || target?.repoId, wtSlug || wtPath);
			let prevWt = _lifecycle.worktrees[wtKey] || {};
			let planIds = Array.from(new Set([...(prevWt.planIds || []), ...(run.planId ? [run.planId] : [])]));
			_lifecycle.worktrees[wtKey] = {
				env: run.env || target?.env || '1002',
				repoId: run.repoId || target?.repoId || prevWt.repoId || '',
				repoName: run.repoName || target?.repoName || prevWt.repoName || '',
				worktreeId: run.worktreeId || matchedWorktree?.id || prevWt.worktreeId || '',
				worktreeSlug: wtSlug || prevWt.worktreeSlug || '',
				worktreePath: wtPath || prevWt.worktreePath || '',
				createdByMind: Boolean(createdWorktree || prevWt.createdByMind),
				planIds,
				parentPlanId: parentPlanId || prevWt.parentPlanId || '',
				createdAt: prevWt.createdAt || nowIso,
				lastActivityAt: nowIso,
				gcState: 'active',
				lastGcNote: '',
			};
		}
		await persistLifecycle();
	}

	function persistModelsCache() {
		let snap = JSON.parse(JSON.stringify(_modelsCache));
		return queuePersist(() => writeJsonAtomic(getModelsCachePath(), snap));
	}

	function persistSessions() {
		if (!_sessions) return Promise.resolve();
		_sessions.updatedAt = new Date().toISOString();
		_sessions.ttlDays = Number(_config?.ui?.sessionStickinessDays ?? 7);
		let snap = JSON.parse(JSON.stringify(_sessions));
		return queuePersist(() => writeJsonAtomic(getSessionsPath(), snap));
	}

	// ---- 7-Day Sticky Session Map (Doc/Card <-> Orca Chat Session) + Auto-Expiration Callback ----

	function onSessionExpired(fn) {
		if (typeof fn === 'function') _sessionExpiredCallbacks.add(fn);
		return () => _sessionExpiredCallbacks.delete(fn);
	}

	function emitSessionExpiredEvent(payload) {
		for (let fn of Array.from(_sessionExpiredCallbacks)) {
			try { fn(payload); } catch (e) { Zotero.logError(e); }
		}
		try {
			window.dispatchEvent(new CustomEvent('zotero-mind-orca-session-expired', { detail: payload }));
		}
		catch (_) {}
		try {
			Services.obs.notifyObservers(null, 'zotero-mind-orca-session-expired', JSON.stringify(payload));
		}
		catch (_) {}
	}

	function getStickyBindingKeys({ kind = 'doc', seriesId = '', planId = '', docKey = '' } = {}) {
		let keys = [];
		if (kind === 'plan' && planId) {
			// Plan cards MUST isolate sticky sessions by planId so parallel cards sharing a reference PDF never collide into one tab
			keys.push(`plan:${planId}`);
			return keys;
		}
		if (seriesId) keys.push(`series:${seriesId}`);
		if (planId) keys.push(`plan:${planId}`);
		if (docKey) keys.push(`doc:${docKey}`);
		return keys;
	}

	function getSessionTtlMs() {
		let days = Number(_config?.ui?.sessionStickinessDays ?? 7);
		return days > 0 ? days * 24 * 3600 * 1000 : 0;
	}

	function findStickySession({ kind = 'doc', seriesId = '', planId = '', docKey = '', env = '' } = {}) {
		if (!_sessions?.entries) return null;
		let ttlMs = getSessionTtlMs();
		if (!ttlMs) return null;
		let now = Date.now();
		let keys = getStickyBindingKeys({ kind, seriesId, planId, docKey });
		for (let k of keys) {
			let entry = _sessions.entries[k];
			if (!entry || !entry.orcaSessionId) continue;
			if (env && entry.env && entry.env !== env) continue;
			let expMs = Date.parse(entry.expiresAt || '') || (Date.parse(entry.lastUsedAt || entry.createdAt || '') + ttlMs);
			if (Number.isFinite(expMs) && expMs <= now) continue;
			return { bindingKey: k, entry };
		}
		return null;
	}

	async function recordStickySession(run, { reused = false } = {}) {
		if (!_sessions?.entries || !run?.orcaSessionId) return;
		let ttlMs = getSessionTtlMs();
		if (!ttlMs) return;
		let keys = getStickyBindingKeys({
			kind: run.kind,
			seriesId: run.seriesId,
			planId: run.planId,
			docKey: run.attachmentKey || run.docKey,
		});
		if (!keys.length) return;
		let now = Date.now();
		let nowIso = new Date(now).toISOString();
		let expIso = new Date(now + ttlMs).toISOString();
		// Record under primary immutable key (series:* or plan:*), plus cross-link if both doc & plan exist
		let targetKeys = keys.slice(0, 2);
		for (let k of targetKeys) {
			let prev = _sessions.entries[k];
			_sessions.entries[k] = {
				bindingKey: k,
				orcaSessionId: run.orcaSessionId,
				env: run.env,
				repoName: run.repoName || '',
				worktreeId: run.worktreeId || '',
				title: run.title || prev?.title || '',
				docKey: run.attachmentKey || run.docKey || prev?.docKey || '',
				seriesId: run.seriesId || prev?.seriesId || '',
				planId: run.planId || prev?.planId || '',
				createdAt: (prev && prev.orcaSessionId === run.orcaSessionId) ? prev.createdAt : nowIso,
				lastUsedAt: nowIso,
				expiresAt: expIso,
				reuseCount: reused ? ((prev?.reuseCount || 0) + 1) : (prev && prev.orcaSessionId === run.orcaSessionId ? (prev.reuseCount || 0) : 0),
			};
		}
		await persistSessions();
		scheduleNextSessionPrune();
	}

	async function removeStickySessionById(orcaSessionId, reason = 'closed') {
		if (!_sessions?.entries || !orcaSessionId) return 0;
		let removed = [];
		for (let [k, v] of Object.entries(_sessions.entries)) {
			if (v?.orcaSessionId === orcaSessionId) {
				removed.push({ bindingKey: k, ...v });
				delete _sessions.entries[k];
			}
		}
		if (removed.length) {
			await persistSessions();
			scheduleNextSessionPrune();
			emitSessionExpiredEvent({ reason, count: removed.length, entries: removed });
		}
		return removed.length;
	}

	async function removeStickySessionForDoc({ docKey = '', seriesId = '', reason = 'doc-done' } = {}) {
		await ensureLoaded();
		if (!_sessions?.entries) return 0;
		let docKeys = new Set();
		let seriesIds = new Set();
		if (docKey) docKeys.add(String(docKey).trim());
		if (seriesId) seriesIds.add(String(seriesId).trim());
		if (docKey && !seriesId) {
			try {
				let info = await inspectDocument(docKey);
				if (info?.seriesId) seriesIds.add(String(info.seriesId).trim());
				if (info?.attachmentKey) docKeys.add(String(info.attachmentKey).trim());
				if (info?.itemKey) docKeys.add(String(info.itemKey).trim());
			}
			catch (_) {}
		}
		let nowMs = Date.now();
		let pdfProtectMs = Math.max(1, Number(_config?.ui?.pdfProtectHours ?? 24)) * 3600 * 1000;
		let removed = [];
		for (let [k, v] of Object.entries(_sessions.entries)) {
			if (!v) continue;
			let matchSeries = (v.seriesId && seriesIds.has(v.seriesId))
				|| (k.startsWith('series:') && seriesIds.has(k.slice(7)));
			let matchDoc = (v.docKey && docKeys.has(v.docKey))
				|| (k.startsWith('doc:') && docKeys.has(k.slice(4)));
			if (matchSeries || matchDoc) {
				// Honor the 24h PDF re-annotation protection window unless forced/expired
				let isNormalDone = reason === 'doc-done' || reason === 'doc-confirmed' || reason === 'doc-read';
				let tabRec = v.orcaSessionId ? _lifecycle?.tabs?.[v.orcaSessionId] : null;
				let protectUntilMs = tabRec?.protectUntil
					? Date.parse(tabRec.protectUntil)
					: (Date.parse(v.lastUsedAt || v.createdAt || '') + pdfProtectMs);
				if (isNormalDone && Number.isFinite(protectUntilMs) && nowMs < protectUntilMs) {
					continue;
				}
				removed.push({ bindingKey: k, ...v });
				delete _sessions.entries[k];
			}
		}
		if (removed.length) {
			await persistSessions();
			scheduleNextSessionPrune();
			emitSessionExpiredEvent({ reason, count: removed.length, entries: removed });
		}
		return removed.length;
	}

	async function removeStickySessionForPlan(planId, { docKeys = [], seriesId = '', reason = 'plan-done' } = {}) {
		await ensureLoaded();
		if (!_sessions?.entries || !planId) return 0;
		let pid = String(planId).trim();
		if (!pid) return 0;
		let docKeySet = new Set((Array.isArray(docKeys) ? docKeys : []).map(x => String(x || '').trim()).filter(Boolean));
		let seriesIdSet = new Set();
		if (seriesId) seriesIdSet.add(String(seriesId).trim());

		// Also gather all linked docs from the Plan node itself & track other still-active Plan nodes
		let activeOtherPlanIds = new Set();
		if (window.ZoteroMindPlan) {
			try {
				let store = await ZoteroMindPlan.ensureLoaded();
				for (let n of (store?.nodes || [])) {
					if (n.id !== pid && n.status !== 'done') {
						activeOtherPlanIds.add(n.id);
					}
				}
				let node = store?.nodes?.find(n => n.id === pid);
				if (node && Array.isArray(node.docs)) {
					for (let d of node.docs) {
						if (d?.key) docKeySet.add(String(d.key).trim());
					}
				}
			}
			catch (_) {}
		}
		// Resolve immutable seriesId for any linked docKeys so series:* mappings are cleaned up too
		for (let dk of Array.from(docKeySet)) {
			try {
				let info = await inspectDocument(dk);
				if (info?.seriesId) seriesIdSet.add(String(info.seriesId).trim());
				if (info?.attachmentKey) docKeySet.add(String(info.attachmentKey).trim());
				if (info?.itemKey) docKeySet.add(String(info.itemKey).trim());
			}
			catch (_) {}
		}

		let nowMs = Date.now();
		let pdfProtectMs = Math.max(1, Number(_config?.ui?.pdfProtectHours ?? 24)) * 3600 * 1000;
		let removed = [];
		for (let [k, v] of Object.entries(_sessions.entries)) {
			if (!v) continue;
			let matchPlan = k === `plan:${pid}` || v.planId === pid;
			let ownedByOtherActivePlan = Boolean(v.planId && v.planId !== pid && activeOtherPlanIds.has(v.planId));
			let matchSeries = !ownedByOtherActivePlan && (
				(v.seriesId && seriesIdSet.has(v.seriesId))
				|| (k.startsWith('series:') && seriesIdSet.has(k.slice(7)))
			);
			let matchDoc = !ownedByOtherActivePlan && (
				(v.docKey && docKeySet.has(v.docKey))
				|| (k.startsWith('doc:') && docKeySet.has(k.slice(4)))
			);
			if (matchPlan || matchSeries || matchDoc) {
				// Preserve PDF revision sticky sessions within the 24h protection window so iterative re-annotation reuses the tab
				let tabRec = v.orcaSessionId ? _lifecycle?.tabs?.[v.orcaSessionId] : null;
				let isPdfEntry = k.startsWith('series:') || k.startsWith('doc:') || tabRec?.kind === 'pdf-revise';
				let protectUntilMs = tabRec?.protectUntil
					? Date.parse(tabRec.protectUntil)
					: (Date.parse(v.lastUsedAt || v.createdAt || '') + pdfProtectMs);
				if (reason === 'plan-done' && isPdfEntry && Number.isFinite(protectUntilMs) && nowMs < protectUntilMs) {
					continue;
				}
				removed.push({ bindingKey: k, ...v });
				delete _sessions.entries[k];
			}
		}
		if (removed.length) {
			await persistSessions();
			scheduleNextSessionPrune();
			emitSessionExpiredEvent({ reason, planId: pid, count: removed.length, entries: removed });
		}
		return removed.length;
	}

	async function removeStickySessionsForPlans(planIds = [], reason = 'plan-done') {
		let total = 0;
		for (let id of (Array.isArray(planIds) ? planIds : [])) {
			if (id) total += await removeStickySessionForPlan(id, { reason });
		}
		return total;
	}

	function clearSessionPruneTimer() {
		if (_sessionPruneTimer) {
			clearTimeout(_sessionPruneTimer);
			_sessionPruneTimer = null;
		}
	}

	function scheduleNextSessionPrune() {
		clearSessionPruneTimer();
		if (!_sessions?.entries) return;
		let ttlMs = getSessionTtlMs();
		let now = Date.now();
		let earliestMs = Infinity;
		for (let entry of Object.values(_sessions.entries)) {
			if (!entry) continue;
			let expMs = Date.parse(entry.expiresAt || '') || (Date.parse(entry.lastUsedAt || entry.createdAt || '') + (ttlMs || 7 * 24 * 3600 * 1000));
			if (Number.isFinite(expMs) && expMs < earliestMs) {
				earliestMs = expMs;
			}
		}
		if (!Number.isFinite(earliestMs)) return; // Zero timer when no sticky sessions stored!
		let delay = Math.max(1000, Math.min(earliestMs - now, 60 * 60 * 1000));
		_sessionPruneTimer = setTimeout(() => {
			_sessionPruneTimer = null;
			void sweepExpiredSessions();
		}, delay);
	}

	async function sweepExpiredSessions() {
		if (!_sessions?.entries) return { ok: true, prunedCount: 0, entries: [] };
		let ttlMs = getSessionTtlMs();
		let now = Date.now();
		let donePlanIds = new Set();
		if (window.ZoteroMindPlan) {
			try {
				let store = await ZoteroMindPlan.ensureLoaded();
				for (let n of (store?.nodes || [])) {
					if (n.status === 'done') donePlanIds.add(n.id);
				}
			}
			catch (_) {}
		}
		let pruned = [];
		for (let [k, entry] of Object.entries(_sessions.entries)) {
			if (!entry) {
				delete _sessions.entries[k];
				continue;
			}
			let keyPlanId = k.startsWith('plan:') ? k.slice(5) : '';
			let planAlreadyDone = Boolean((keyPlanId && donePlanIds.has(keyPlanId)) || (entry.planId && donePlanIds.has(entry.planId)));
			let expMs = Date.parse(entry.expiresAt || '') || (Date.parse(entry.lastUsedAt || entry.createdAt || '') + (ttlMs || 7 * 24 * 3600 * 1000));
			let ageMs = now - (Date.parse(entry.lastUsedAt || entry.createdAt || '') || 0);
			let expired = planAlreadyDone || !ttlMs || (Number.isFinite(expMs) && expMs <= now) || (ttlMs > 0 && ageMs >= ttlMs);
			if (expired) {
				pruned.push({ bindingKey: k, ...entry });
				delete _sessions.entries[k];
			}
		}
		if (pruned.length) {
			await persistSessions();
			emitSessionExpiredEvent({ reason: 'ttl-7d-expired', count: pruned.length, entries: pruned });
		}
		scheduleNextSessionPrune();
		return { ok: true, prunedCount: pruned.length, entries: pruned };
	}

	function emitStateChange(detail = {}) {
		for (let fn of Array.from(_listeners)) {
			try { fn(detail); } catch (e) { Zotero.logError(e); }
		}
		try {
			Services.obs.notifyObservers(null, 'zotero-mind-orca-state', JSON.stringify(detail));
		}
		catch (_) {}
	}

	function subscribe(fn) {
		if (typeof fn === 'function') _listeners.add(fn);
		return () => _listeners.delete(fn);
	}

	// ---- Orca CLI Subprocess Bridge ----

	async function runOrca(args = [], { env = null, timeoutMs = 25000 } = {}) {
		await ensureLoaded();
		let bin = _config.orcaBin || DEFAULT_ORCA_BIN;
		if (!(await IOUtils.exists(bin))) {
			throw new Error(`Orca CLI binary not found at ${bin}`);
		}
		let fullArgs = [];
		if (env && env !== 'default') {
			fullArgs.push('--environment', String(env));
		}
		fullArgs.push(...args.map(a => String(a)));

		let Subprocess = getSubprocess();
		let curPath = '';
		try {
			let envSvc = Components.classes['@mozilla.org/process/environment;1']
				.getService(Components.interfaces.nsIEnvironment);
			curPath = envSvc.get('PATH') || '';
		}
		catch (_) {}
		let mergedPath = curPath ? `${EXTRA_PATH}:${curPath}` : EXTRA_PATH;

		let proc = await Subprocess.call({
			command: bin,
			arguments: fullArgs,
			environment: { PATH: mergedPath },
			environmentAppend: true,
			stderr: 'pipe',
		});

		async function readAll(pipe) {
			let chunks = [];
			let chunk;
			while ((chunk = await pipe.readString())) {
				chunks.push(chunk);
			}
			return chunks.join('');
		}

		let timer = null;
		let timedOut = false;
		if (timeoutMs > 0) {
			timer = setTimeout(() => {
				timedOut = true;
				try { proc.kill(); } catch (_) {}
			}, timeoutMs);
		}

		try {
			let [stdout, stderr, exitInfo] = await Promise.all([
				readAll(proc.stdout),
				readAll(proc.stderr),
				proc.wait(),
			]);
			if (timer) clearTimeout(timer);
			if (timedOut) {
				let err = new Error(`orca ${args.slice(0, 2).join(' ')} timed out after ${timeoutMs}ms`);
				err.code = 'TIMEOUT';
				throw err;
			}
			let trimmed = stdout.trim();
			let parsed = null;
			if (trimmed) {
				try {
					parsed = JSON.parse(trimmed);
				}
				catch (_) {
					// Attempt to parse trailing JSON object if warnings preceded stdout
					let idx = trimmed.indexOf('{');
					if (idx >= 0) {
						try { parsed = JSON.parse(trimmed.slice(idx)); } catch (__) {}
					}
				}
			}
			if (exitInfo.exitCode !== 0 || (parsed && parsed.ok === false)) {
				let msg = parsed?.error?.message || parsed?.error || stderr.trim() || trimmed || `orca exited with code ${exitInfo.exitCode}`;
				let err = new Error(String(msg));
				err.exitCode = exitInfo.exitCode;
				err.operationId = parsed?.error?.operationId || parsed?.operationId || null;
				err.raw = parsed || { stdout: trimmed, stderr: stderr.trim() };
				throw err;
			}
			return parsed !== null ? parsed : { ok: true, result: trimmed };
		}
		finally {
			if (timer) clearTimeout(timer);
		}
	}

	/**
	 * Invoke the remote host's own deployed Orca CLI locally over SSH (`ORCA_USER_DATA_PATH=$HOME/.orca`).
	 * Passing argv via stdin JSON avoids any shell quoting issues and lets remote `orcad` hosts (1002/1003)
	 * open true native structured Antigravity Chat Tabs (`--surface chat`) that immediately appear in local
	 * 1001 Orca Desktop (whereas remote WebSocket `--environment` CLI calls reject `--surface chat`).
	 */
	async function runRemoteHostOrca(env, args = [], { timeoutMs = 35000 } = {}) {
		let host = String(env || '').trim();
		if (!host || host === 'local' || host === 'default') {
			return runOrca(args, { env: 'local', timeoutMs });
		}
		let Subprocess = getSubprocess();
		let remoteScript = [
			'NODE=$(ls -td "$HOME"/.orca-remote/runtimes/*/bin/node 2>/dev/null | head -n 1);',
			'[ -x "$NODE" ] || NODE=$(command -v node);',
			'CLI="";',
			'if [ -f "$HOME/.orca-remote/orcad-active.json" ] && [ -x "$NODE" ]; then',
			'ACTIVE_VER=$("$NODE" -e \'try{const d=JSON.parse(require("fs").readFileSync(process.env.HOME+"/.orca-remote/orcad-active.json","utf8"));if(d&&d.active)process.stdout.write(String(d.active));}catch(_){}\' 2>/dev/null);',
			'[ -n "$ACTIVE_VER" ] && [ -f "$HOME/.orca-remote/orcad-$ACTIVE_VER/out/cli/index.js" ] && CLI="$HOME/.orca-remote/orcad-$ACTIVE_VER/out/cli/index.js";',
			'fi;',
			'[ -f "$CLI" ] || CLI=$(ls -td "$HOME"/.orca-remote/orcad-*/out/cli/index.js 2>/dev/null | head -n 1);',
			'if [ -z "$NODE" ] || [ -z "$CLI" ]; then echo \'{"ok":false,"error":{"message":"Remote Orca CLI not found"}}\'; exit 1; fi;',
			'ORCA_USER_DATA_PATH="$HOME/.orca" ORCA_REMOTE_CLI="$CLI" "$NODE" -e \'const fs=require("fs"),cp=require("child_process");const a=JSON.parse(fs.readFileSync(0,"utf8"));const r=cp.spawnSync(process.execPath,[process.env.ORCA_REMOTE_CLI,...a],{env:process.env,stdio:["ignore","inherit","inherit"]});process.exit(r.status===null?1:r.status);\'',
		].join(' ');

		// Wrap `/usr/bin/ssh` in `/bin/sh` with a trailing `; rc=$?; exit $rc` (disabling bash's implicit `exec`
		// optimization): OpenSSH calls `closefrom(3)` on startup, which otherwise closes Gecko `Subprocess.call`'s
		// sentinel pipe on fd 3 and causes `subprocess_unix.worker.js` to immediately SIGKILL (-9) ssh in ~18ms!
		let proc = await Subprocess.call({
			command: '/bin/sh',
			arguments: [
				'-c',
				'/usr/bin/ssh "$@"; rc=$?; exit $rc',
				'_',
				'-T',
				'-o', 'BatchMode=yes',
				'-o', 'ForwardX11=no',
				'-o', 'ForwardX11Trusted=no',
				'-o', 'ConnectTimeout=8',
				host,
				remoteScript,
			],
			environment: { DISPLAY: null },
			environmentAppend: true,
			stderr: 'pipe',
		});

		async function readAll(pipe) {
			let chunks = [];
			let chunk;
			while ((chunk = await pipe.readString())) {
				chunks.push(chunk);
			}
			return chunks.join('');
		}

		let timer = null;
		let timedOut = false;
		if (timeoutMs > 0) {
			timer = setTimeout(() => {
				timedOut = true;
				try { proc.kill(); } catch (_) {}
			}, timeoutMs);
		}

		try {
			// Start reading stdout/stderr concurrently with stdin write so large prompts never deadlock pipes
			let stdoutPromise = readAll(proc.stdout);
			let stderrPromise = readAll(proc.stderr);
			let waitPromise = proc.wait();
			let payload = JSON.stringify(args.map(a => String(a)));
			await proc.stdin.write(payload);
			await proc.stdin.close();
			let [stdout, stderr, exitInfo] = await Promise.all([
				stdoutPromise,
				stderrPromise,
				waitPromise,
			]);
			if (timer) clearTimeout(timer);
			if (timedOut) {
				let err = new Error(`Remote Orca Chat launch timed out after ${timeoutMs}ms (${host})`);
				err.code = 'TIMEOUT';
				throw err;
			}
			let trimmed = String(stdout || '').trim();
			let parsed = null;
			if (trimmed) {
				try {
					parsed = JSON.parse(trimmed);
				}
				catch (_) {
					let first = trimmed.indexOf('{');
					let last = trimmed.lastIndexOf('}');
					if (first >= 0 && last > first) {
						try { parsed = JSON.parse(trimmed.slice(first, last + 1)); } catch (__) {}
					}
				}
			}
			if (exitInfo.exitCode !== 0 || (parsed && parsed.ok === false)) {
				let msg = parsed?.error?.message || parsed?.error || stderr.trim() || trimmed || `Remote Orca (${host}) exited with code ${exitInfo.exitCode}`;
				let err = new Error(String(msg));
				err.exitCode = exitInfo.exitCode;
				err.code = parsed?.error?.code || null;
				err.operationId = parsed?.error?.operationId || parsed?.operationId || null;
				throw err;
			}
			return parsed !== null ? parsed : { ok: true, result: trimmed };
		}
		finally {
			if (timer) clearTimeout(timer);
		}
	}

	async function getHealth() {
		await ensureLoaded();
		let bin = _config.orcaBin || DEFAULT_ORCA_BIN;
		let binExists = await IOUtils.exists(bin);
		if (!binExists) {
			return { ok: false, orcaBin: bin, error: 'Orca CLI binary not found', environments: [] };
		}
		let t0 = Date.now();
		try {
			let envRes = await runOrca(['environment', 'list', '--json'], { timeoutMs: 8000 });
			let envs = [
				{ id: 'local', name: 'local', kind: 'local', connected: true, endpoint: 'local' },
			];
			for (let e of (envRes?.result?.environments || [])) {
				envs.push({
					id: e.id,
					name: e.name,
					kind: 'environment',
					connected: true,
					endpoint: e.endpoints?.[0]?.endpoint || '',
					localPort: e.orcadDeployment?.localPort || null,
				});
			}
			return {
				ok: true,
				orcaBin: bin,
				latencyMs: Date.now() - t0,
				environments: envs,
				activeRuns: getActiveRuns().length,
			};
		}
		catch (e) {
			return {
				ok: false,
				orcaBin: bin,
				latencyMs: Date.now() - t0,
				error: e?.message || String(e),
				environments: [],
			};
		}
	}

	async function discover(env = '1002', { refresh = false } = {}) {
		await ensureLoaded();
		let envKey = String(env || 'local').trim();
		let cached = _discoveryCache.get(envKey);
		if (!refresh && cached && (Date.now() - cached.ts) < DISCOVERY_TTL_MS) {
			return cached.data;
		}
		let [repoRes, wtRes, agentRes] = await Promise.all([
			runOrca(['repo', 'list', '--json'], { env: envKey, timeoutMs: 12000 }),
			runOrca(['worktree', 'list', '--json'], { env: envKey, timeoutMs: 12000 }),
			runOrca(['agent', 'installed', '--json'], { env: envKey, timeoutMs: 12000 }).catch(() => ({ result: { agents: [] } })),
		]);
		let repos = (repoRes?.result?.repos || []).map(r => ({
			id: r.id,
			name: r.displayName || r.name || PathUtils.filename(r.path || '') || r.id,
			path: r.path || '',
			kind: r.kind || 'folder',
		}));
		let worktrees = (wtRes?.result?.worktrees || wtRes?.result?.workspaces || []).map(w => ({
			id: w.id,
			name: w.displayName || w.name || '',
			path: w.path || '',
			repoId: w.repoId || '',
			branch: w.branch || '',
		}));
		let agents = (agentRes?.result?.agents || []).map(a => ({
			id: a.id,
			name: a.name || a.id,
			default: !!a.default,
		}));
		let data = { env: envKey, fetchedAt: new Date().toISOString(), repos, worktrees, agents };
		_discoveryCache.set(envKey, { ts: Date.now(), data });
		return data;
	}

	async function getModels(env = '1002', { agent = '', refresh = false, backgroundRefresh = true } = {}) {
		await ensureLoaded();
		let envKey = String(env || 'local').trim();
		let entry = _modelsCache[envKey] || null;
		let isFresh = entry && entry.fetchedAt && (Date.now() - Date.parse(entry.fetchedAt)) < MODELS_TTL_MS;

		const filterByAgent = (list) => {
			if (!agent) return list;
			let al = String(agent).trim().toLowerCase();
			return list.filter(x => String(x.agent || '').toLowerCase() === al);
		};

		if (entry && !refresh) {
			if (!isFresh && backgroundRefresh) {
				void refreshModelsInBackground(envKey);
			}
			return {
				env: envKey,
				cached: true,
				stale: !isFresh,
				fetchedAt: entry.fetchedAt,
				agents: filterByAgent(entry.agents || []),
			};
		}

		// Cold or forced refresh
		let res = await runOrca(['agent', 'models', '--json'], { env: envKey, timeoutMs: 45000 });
		let list = Array.isArray(res?.result) ? res.result : (res?.result?.agents || []);
		let normalized = list.map(item => ({
			agent: item.agent,
			error: item.error || null,
			models: Array.isArray(item.models)
				? item.models.map(m => ({
					id: m.id,
					label: m.label || m.id,
					isDefault: !!m.isDefault,
					defaultEffort: m.defaultEffort || m.declaredDefaultEffort || '',
					efforts: Array.isArray(m.efforts)
						? m.efforts.map(ef => typeof ef === 'string' ? { value: ef, label: ef } : { value: ef.value, label: ef.label || ef.value })
						: [],
				}))
				: [],
		}));
		_modelsCache[envKey] = { fetchedAt: new Date().toISOString(), agents: normalized };
		void persistModelsCache();
		return {
			env: envKey,
			cached: false,
			stale: false,
			fetchedAt: _modelsCache[envKey].fetchedAt,
			agents: filterByAgent(normalized),
		};
	}

	let _bgModelRefreshing = new Set();
	async function refreshModelsInBackground(envKey) {
		if (_bgModelRefreshing.has(envKey)) return;
		_bgModelRefreshing.add(envKey);
		try {
			await getModels(envKey, { refresh: true, backgroundRefresh: false });
		}
		catch (_) {}
		finally {
			_bgModelRefreshing.delete(envKey);
		}
	}

	// ---- Provenance, Collection, Doc, Plan & Graph Context Helpers ----

	async function lookupSourceForItem(itemKey, parentKey = null) {
		let idxPath = getSourcesIndexPath();
		if (!(await IOUtils.exists(idxPath))) return null;
		try {
			let idx = JSON.parse(await IOUtils.readUTF8(idxPath));
			let recordsMap = idx?.records && typeof idx.records === 'object' ? idx.records : {};
			let byKey = idx?.byKey && typeof idx.byKey === 'object' ? idx.byKey : {};
			let keys = [itemKey, parentKey].filter(Boolean);
			for (let k of keys) {
				let recId = byKey[k];
				let rec = recId ? recordsMap[recId] : null;
				if (!rec) {
					rec = Object.values(recordsMap).find(r => r.itemKey === k || r.attachmentKey === k || r.parentItemKey === k);
				}
				if (rec) {
					let segs = rec.sourceDir ? String(rec.sourceDir).split('/').filter(Boolean) : [];
					return {
						...rec,
						absSourceDir: segs.length ? PathUtils.join(Zotero.DataDirectory.dir, 'mind-sources', ...segs) : '',
					};
				}
			}
		}
		catch (_) {}
		return null;
	}

	function getCollectionFullPath(colID) {
		let parts = [];
		let seen = new Set();
		let cur = Zotero.Collections.get(colID);
		while (cur && !seen.has(cur.id)) {
			seen.add(cur.id);
			parts.unshift(cur.name);
			cur = cur.parentID ? Zotero.Collections.get(cur.parentID) : null;
		}
		return parts.join('/');
	}

	async function inspectDocument(docKey) {
		if (!docKey) return null;
		let libID = Zotero.Libraries.userLibraryID;
		let item = await Zotero.Items.getByLibraryAndKeyAsync(libID, String(docKey).trim());
		if (!item || item.deleted) return null;

		let att = item;
		let parent = null;
		if (item.isAttachment()) {
			parent = item.parentItem && !item.parentItem.deleted ? item.parentItem : null;
		}
		else {
			parent = item;
			let best = await item.getBestAttachment?.();
			if (best && !best.deleted) att = best;
		}

		let colIds = (parent ? parent.getCollections() : item.getCollections()) || [];
		let collectionPaths = colIds.map(id => getCollectionFullPath(id)).filter(Boolean);
		let title = String(
			parent?.getField?.('title')
			|| att?.getField?.('title')
			|| item?.getField?.('title')
			|| ''
		).trim();
		let source = await lookupSourceForItem(att.key, parent?.key || null);

		// Collect annotations & pre-classify
		let rawAnns = att.isAttachment?.() ? (att.getAnnotations?.() || []).filter(a => !a.deleted) : [];
		let revColors = new Set((_config?.annotationRules?.revisionColors || ['#ff6666', '#a28ae5']).map(c => c.toLowerCase()));
		let commentImplies = _config?.annotationRules?.commentImpliesRevision !== false;

		let allAnnotations = rawAnns.map(a => {
			let pos = null;
			try { pos = a.annotationPosition ? JSON.parse(a.annotationPosition) : null; } catch (_) {}
			let pageIndex = typeof pos?.pageIndex === 'number' ? pos.pageIndex : 0;
			let color = String(a.annotationColor || '').toLowerCase();
			let comment = String(a.annotationComment || '').trim();
			let text = String(a.annotationText || '').trim();
			let isRevision = (commentImplies && !!comment) || revColors.has(color);
			return {
				key: a.key,
				type: a.annotationType || 'highlight',
				color: a.annotationColor || '',
				pageLabel: a.annotationPageLabel || String(pageIndex + 1),
				pageIndex,
				text,
				comment,
				isRevision,
			};
		}).sort((a, b) => (a.pageIndex - b.pageIndex));

		return {
			itemKey: item.key,
			attachmentKey: att.key,
			parentKey: parent?.key || null,
			title,
			collectionPaths,
			collectionPath: collectionPaths[0] || '',
			seriesId: source?.seriesId || '',
			absSourceDir: source?.absSourceDir || '',
			mainTex: source?.mainTex || 'monograph.tex',
			hasSource: !!source,
			annotations: allAnnotations,
			revisionCount: allAnnotations.filter(a => a.isRevision).length,
			keepCount: allAnnotations.filter(a => !a.isRevision).length,
		};
	}

	async function findLinkedPlanNodesForDoc(docKey, docInfo = null) {
		if (!window.ZoteroMindPlan) return [];
		let store = await ZoteroMindPlan.ensureLoaded();
		let keys = new Set([docKey, docInfo?.itemKey, docInfo?.attachmentKey, docInfo?.parentKey].filter(Boolean));
		let doneIds = new Set((store.nodes || []).filter(n => n.status === 'done').map(n => n.id));
		let isBlocked = (n) => Array.isArray(n.dependsOn) && n.dependsOn.some(d => !doneIds.has(d));
		let matches = (store.nodes || []).filter(n =>
			Array.isArray(n.docs) && n.docs.some(d => keys.has(d.key))
		);
		// Prefer:
		// 1. active non-done nodes
		// 2. humanGate nodes
		// 3. actionable (non-blocked) nodes ahead of future blocked nodes
		// 4. dedicated single-doc nodes ahead of multi-doc summary nodes
		// 5. earlier scheduled date
		// 6. most recently updated
		matches.sort((a, b) => {
			let aDone = a.status === 'done' ? 1 : 0;
			let bDone = b.status === 'done' ? 1 : 0;
			if (aDone !== bDone) return aDone - bDone;
			let aGate = a.humanGate ? 0 : 1;
			let bGate = b.humanGate ? 0 : 1;
			if (aGate !== bGate) return aGate - bGate;
			let aBlk = isBlocked(a) ? 1 : 0;
			let bBlk = isBlocked(b) ? 1 : 0;
			if (aBlk !== bBlk) return aBlk - bBlk;
			let aDocs = Array.isArray(a.docs) ? a.docs.length : 99;
			let bDocs = Array.isArray(b.docs) ? b.docs.length : 99;
			if ((aDocs <= 2 ? 0 : 1) !== (bDocs <= 2 ? 0 : 1)) {
				return (aDocs <= 2 ? 0 : 1) - (bDocs <= 2 ? 0 : 1);
			}
			let aDate = a.schedule?.date || '9999-99-99';
			let bDate = b.schedule?.date || '9999-99-99';
			if (aDate !== bDate) return aDate.localeCompare(bDate);
			return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
		});
		return matches;
	}

	async function resolvePlanForPdfToCode(docKey, docInfo, explicitPlanId = '') {
		if (!window.ZoteroMindPlan) return null;
		let store = await ZoteroMindPlan.ensureLoaded();
		if (explicitPlanId) {
			return store.nodes.find(n => n.id === explicitPlanId) || null;
		}
		let linked = await findLinkedPlanNodesForDoc(docKey, docInfo);
		if (!linked.length) return null;
		let primary = linked[0];
		// If primary node is a humanGate reading/annotate card, check if it has an immediate downstream code-execution node
		if (primary.humanGate) {
			let downstream = store.nodes.filter(n =>
				n.status !== 'done'
				&& Array.isArray(n.dependsOn) && n.dependsOn.includes(primary.id)
				&& !n.humanGate
			);
			if (downstream.length === 1) {
				return downstream[0];
			}
		}
		return primary;
	}

	// ---- 4-Tier Cascading Target Resolution & 5-Level Profile Merge ----

	async function resolveTarget({ docKey = '', planId = '', preset = '', overrides = null } = {}) {
		await ensureLoaded();
		let docInfo = docKey ? await inspectDocument(docKey) : null;
		let planStore = window.ZoteroMindPlan ? await ZoteroMindPlan.ensureLoaded() : null;

		let resolvedPlanNode = null;
		if (planId && planStore) {
			resolvedPlanNode = planStore.nodes.find(n => n.id === planId) || null;
		}
		else if (docKey && planStore) {
			let linked = await findLinkedPlanNodesForDoc(docKey, docInfo);
			if (linked.length) resolvedPlanNode = linked[0];
		}

		let hitTier = 'L4';
		let hitReason = '算力机默认兜底';
		let boundTarget = null;
		let trace = [];

		// L1: Document explicit binding (prefer seriesId over itemKey)
		if (docInfo) {
			if (docInfo.seriesId && _config.bindings.series?.[docInfo.seriesId]) {
				boundTarget = cleanTarget(_config.bindings.series[docInfo.seriesId]);
				hitTier = 'L1';
				hitReason = `文档 seriesId 绑定 (${docInfo.seriesId})`;
				trace.push({ tier: 'L1', matched: true, ref: docInfo.seriesId });
			}
			else {
				let itemCandidates = [docInfo.itemKey, docInfo.attachmentKey, docInfo.parentKey].filter(Boolean);
				for (let k of itemCandidates) {
					if (_config.bindings.items?.[k]) {
						boundTarget = cleanTarget(_config.bindings.items[k]);
						hitTier = 'L1';
						hitReason = `文档 itemKey 绑定 (${k})`;
						trace.push({ tier: 'L1', matched: true, ref: k });
						break;
					}
				}
			}
		}

		// L2: Plan node ancestor chain
		if (!boundTarget && resolvedPlanNode && planStore) {
			let cur = resolvedPlanNode;
			let seen = new Set();
			while (cur && !seen.has(cur.id)) {
				seen.add(cur.id);
				let t = cleanTarget(cur.orcaTarget);
				if (t && (t.env || t.repoId || t.repoName || t.worktreePath)) {
					boundTarget = t;
					hitTier = 'L2';
					hitReason = cur.id === resolvedPlanNode.id
						? `Plan 节点直绑 (${cur.title})`
						: `继承自祖先计划 (${cur.title})`;
					trace.push({ tier: 'L2', matched: true, ref: cur.id, title: cur.title });
					break;
				}
				cur = cur.parentId ? planStore.nodes.find(n => n.id === cur.parentId) : null;
			}
		}

		// L3: Zotero Collection longest-prefix match
		if (!boundTarget && docInfo?.collectionPaths?.length) {
			let colMap = _config.bindings.collections || {};
			let bestLen = -1;
			let bestPath = '';
			let bestTarget = null;
			for (let fullPath of docInfo.collectionPaths) {
				let segs = fullPath.split('/');
				for (let len = segs.length; len >= 1; len--) {
					let prefix = segs.slice(0, len).join('/');
					if (colMap[prefix]) {
						let candidate = cleanTarget(colMap[prefix]);
						if (candidate && prefix.length > bestLen) {
							bestLen = prefix.length;
							bestPath = prefix;
							bestTarget = candidate;
						}
					}
				}
			}
			if (bestTarget) {
				boundTarget = bestTarget;
				hitTier = 'L3';
				hitReason = `书库目录继承 (${bestPath})`;
				trace.push({ tier: 'L3', matched: true, ref: bestPath });
			}
		}

		// L4: Default fallback
		if (!boundTarget) {
			boundTarget = cleanTarget(_config.defaults.fallbackTarget) || defaultConfig().defaults.fallbackTarget;
			hitTier = 'L4';
			hitReason = `默认算力机兜底 (${boundTarget.env}/${boundTarget.repoName || boundTarget.worktreePath})`;
			trace.push({ tier: 'L4', matched: true, ref: 'defaults.fallbackTarget' });
		}

		// Also check if boundTarget only had repo/env while a closer Plan node overrode model/effort/agent
		let planProfileOverride = null;
		if (resolvedPlanNode && planStore) {
			let cur = resolvedPlanNode;
			let seen = new Set();
			while (cur && !seen.has(cur.id)) {
				seen.add(cur.id);
				let t = cleanTarget(cur.orcaTarget);
				if (t && (t.agent || t.model || t.effort || t.surface)) {
					planProfileOverride = t;
					break;
				}
				cur = cur.parentId ? planStore.nodes.find(n => n.id === cur.parentId) : null;
			}
		}

		let presetProfile = (preset && _config.presets?.[preset]) ? cleanTarget(_config.presets[preset]) : null;
		let singleOverride = cleanTarget(overrides);

		// 5-level field merge: singleOverride -> boundTarget/planProfileOverride -> presetProfile -> config.defaults
		let env = singleOverride?.env || boundTarget.env || _config.defaults.fallbackTarget?.env || '1002';
		let repoId = singleOverride?.repoId || boundTarget.repoId || '';
		let repoName = singleOverride?.repoName || boundTarget.repoName || '';
		let worktreePath = singleOverride?.worktreePath || boundTarget.worktreePath || '';

		// Guardrail 0: action-brief-pdf compiles 2-4 page verification PDFs on compute host (1002), never on 1001 local
		if (preset === 'action-brief-pdf' && env === 'local' && singleOverride?.env !== 'local') {
			let fb = cleanTarget(_config.defaults.fallbackTarget) || defaultConfig().defaults.fallbackTarget;
			if (fb && fb.env && fb.env !== 'local') {
				env = fb.env;
				repoId = fb.repoId || '';
				repoName = fb.repoName || '';
				worktreePath = fb.worktreePath || '';
				hitReason = `${hitReason}（action-brief-pdf 自动路由至 ${env} 算力机编译 PDF）`;
				trace.push({ tier: 'guardrail', matched: true, ref: 'action-brief-pdf->compute-host', env });
			}
		}

		let agent = singleOverride?.agent || planProfileOverride?.agent || boundTarget.agent || presetProfile?.agent || _config.defaults.agent || 'antigravity';
		// Mind strictly launches native Chat sessions everywhere (never Terminal)
		let surface = 'chat';
		let model = singleOverride?.model ?? planProfileOverride?.model ?? boundTarget.model ?? presetProfile?.model ?? _config.defaults.model ?? '';
		let effort = singleOverride?.effort ?? planProfileOverride?.effort ?? boundTarget.effort ?? presetProfile?.effort ?? _config.defaults.effort ?? '';

		// Guardrail 2: Orca CLI requires --model whenever --effort is passed
		if (effort && !model) {
			let cachedEnvModels = _modelsCache?.[env]?.agents || [];
			let agentModels = cachedEnvModels.find(a => a.agent === agent)?.models || [];
			let defModel = agentModels.find(m => m.isDefault) || agentModels[0];
			if (defModel?.id) {
				model = defModel.id;
			}
			else if (_config.defaults.model) {
				model = _config.defaults.model;
			}
			else {
				// Avoid CLI crash if no model can be determined
				effort = '';
			}
		}

		return {
			tier: hitTier,
			reason: hitReason,
			trace,
			target: {
				env,
				repoId,
				repoName,
				worktreePath,
				agent,
				surface,
				model,
				effort,
			},
			docInfo,
			linkedPlanNode: resolvedPlanNode,
		};
	}

	async function hydrateTargetFromDiscovery(target) {
		if (!target?.env) return target;
		if (target.repoId && target.worktreePath) return target;
		try {
			let disc = await discover(target.env);
			let matchedRepo = null;
			if (target.repoId) {
				matchedRepo = disc.repos.find(r => r.id === target.repoId);
			}
			if (!matchedRepo && target.repoName) {
				let ql = target.repoName.toLowerCase();
				matchedRepo = disc.repos.find(r => r.name.toLowerCase() === ql)
					|| disc.repos.find(r => r.path.toLowerCase().endsWith('/' + ql));
			}
			if (!matchedRepo && target.worktreePath) {
				matchedRepo = disc.repos.find(r => r.path === target.worktreePath);
			}
			if (matchedRepo) {
				return {
					...target,
					repoId: matchedRepo.id,
					repoName: matchedRepo.name,
					worktreePath: target.worktreePath || matchedRepo.path,
				};
			}
		}
		catch (_) {}
		return target;
	}

	// ---- Bind / Unbind API ----

	function findPlanNodeInStore(store, ref) {
		let q = String(ref || '').trim();
		if (!q || !store?.nodes) return null;
		let exact = store.nodes.find(n => n.id === q);
		if (exact) return exact;
		let ql = q.toLowerCase();
		let byPrefix = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql));
		if (byPrefix.length === 1) return byPrefix[0];
		let byTitleExact = store.nodes.filter(n => (n.title || '').toLowerCase() === ql);
		if (byTitleExact.length === 1) return byTitleExact[0];
		let byTitleSub = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql));
		if (byTitleSub.length === 1) return byTitleSub[0];
		if (byTitleSub.length > 1) throw new Error(`Ambiguous plan reference "${q}" (${byTitleSub.length} matches).`);
		return null;
	}

	async function bindTarget({ scope = 'collection', ref = '', target = {} } = {}) {
		await ensureLoaded();
		let clean = cleanTarget(target);
		if (!clean) throw new Error('At least one target field (env, repoId, repoName, agent, model, effort) is required.');
		if (clean.env && (clean.repoName || clean.repoId) && (!clean.repoId || !clean.worktreePath)) {
			clean = await hydrateTargetFromDiscovery(clean);
		}
		let cleanScope = String(scope || '').trim().toLowerCase();
		let cleanRef = String(ref || '').trim();
		if (!cleanRef && cleanScope !== 'default' && cleanScope !== 'preset') {
			throw new Error('ref is required for binding.');
		}

		if (cleanScope === 'collection' || cleanScope === 'col' || cleanScope === 'folder') {
			_config.bindings.collections[cleanRef] = {
				...(_config.bindings.collections[cleanRef] || {}),
				...clean,
			};
			await persistConfig();
			emitStateChange({ reason: 'bind', scope: 'collection', ref: cleanRef });
			return { ok: true, scope: 'collection', ref: cleanRef, target: _config.bindings.collections[cleanRef] };
		}
		if (cleanScope === 'doc' || cleanScope === 'item' || cleanScope === 'series') {
			let docInfo = cleanScope === 'series' ? null : await inspectDocument(cleanRef);
			if (cleanScope === 'series' || docInfo?.seriesId) {
				let sid = cleanScope === 'series' ? cleanRef : docInfo.seriesId;
				_config.bindings.series[sid] = { ...(_config.bindings.series[sid] || {}), ...clean };
				await persistConfig();
				emitStateChange({ reason: 'bind', scope: 'series', ref: sid });
				return { ok: true, scope: 'series', ref: sid, itemKey: docInfo?.itemKey || null, target: _config.bindings.series[sid] };
			}
			let key = docInfo?.attachmentKey || docInfo?.itemKey || cleanRef;
			_config.bindings.items[key] = { ...(_config.bindings.items[key] || {}), ...clean };
			await persistConfig();
			emitStateChange({ reason: 'bind', scope: 'item', ref: key });
			return { ok: true, scope: 'item', ref: key, target: _config.bindings.items[key] };
		}
		if (cleanScope === 'plan') {
			if (!window.ZoteroMindPlan) throw new Error('ZoteroMindPlan is unavailable.');
			let store = await ZoteroMindPlan.ensureLoaded();
			let node = findPlanNodeInStore(store, cleanRef);
			if (!node) throw new Error(`Plan node not found: ${cleanRef}`);
			let merged = { ...(node.orcaTarget || {}), ...clean };
			let updated = await ZoteroMindPlan.updateNode(node.id, { orcaTarget: merged }, { origin: 'cli', actor: 'mind-orca', immediatePersist: true });
			emitStateChange({ reason: 'bind', scope: 'plan', ref: node.id });
			return { ok: true, scope: 'plan', ref: node.id, title: updated.title, target: updated.orcaTarget };
		}
		if (cleanScope === 'preset') {
			let pName = cleanRef || 'pdf-revise';
			_config.presets[pName] = { ...(_config.presets[pName] || {}), ...clean };
			await persistConfig();
			emitStateChange({ reason: 'bind', scope: 'preset', ref: pName });
			return { ok: true, scope: 'preset', ref: pName, target: _config.presets[pName] };
		}
		if (cleanScope === 'default' || cleanScope === 'defaults') {
			if (clean.agent) _config.defaults.agent = clean.agent;
			if (clean.surface) _config.defaults.surface = clean.surface;
			if (clean.model !== undefined) _config.defaults.model = clean.model;
			if (clean.effort !== undefined) _config.defaults.effort = clean.effort;
			if (clean.env || clean.repoId || clean.repoName || clean.worktreePath) {
				_config.defaults.fallbackTarget = { ...(_config.defaults.fallbackTarget || {}), ...clean };
			}
			await persistConfig();
			emitStateChange({ reason: 'bind', scope: 'defaults' });
			return { ok: true, scope: 'defaults', defaults: _config.defaults };
		}
		throw new Error(`Unsupported bind scope "${scope}". Use collection | plan | doc | preset | defaults.`);
	}

	async function unbindTarget({ scope = 'collection', ref = '' } = {}) {
		await ensureLoaded();
		let cleanScope = String(scope || '').trim().toLowerCase();
		let cleanRef = String(ref || '').trim();
		if (cleanScope === 'collection' || cleanScope === 'col') {
			delete _config.bindings.collections[cleanRef];
			await persistConfig();
			emitStateChange({ reason: 'unbind', scope: 'collection', ref: cleanRef });
			return { ok: true, scope: 'collection', ref: cleanRef };
		}
		if (cleanScope === 'doc' || cleanScope === 'item' || cleanScope === 'series') {
			let docInfo = cleanScope === 'series' ? null : await inspectDocument(cleanRef);
			if (docInfo?.seriesId) delete _config.bindings.series[docInfo.seriesId];
			delete _config.bindings.series[cleanRef];
			delete _config.bindings.items[cleanRef];
			if (docInfo?.attachmentKey) delete _config.bindings.items[docInfo.attachmentKey];
			await persistConfig();
			emitStateChange({ reason: 'unbind', scope: 'doc', ref: cleanRef });
			return { ok: true, scope: 'doc', ref: cleanRef };
		}
		if (cleanScope === 'plan') {
			if (!window.ZoteroMindPlan) throw new Error('ZoteroMindPlan is unavailable.');
			let store = await ZoteroMindPlan.ensureLoaded();
			let node = findPlanNodeInStore(store, cleanRef);
			if (!node) throw new Error(`Plan node not found: ${cleanRef}`);
			await ZoteroMindPlan.updateNode(node.id, { orcaTarget: null }, { origin: 'cli', actor: 'mind-orca', immediatePersist: true });
			emitStateChange({ reason: 'unbind', scope: 'plan', ref: node.id });
			return { ok: true, scope: 'plan', ref: node.id };
		}
		throw new Error(`Unsupported unbind scope "${scope}".`);
	}

	async function updateConfig(patch = {}) {
		await ensureLoaded();
		if (!patch || typeof patch !== 'object') {
			return { ok: true, config: _config };
		}
		if (patch.orcaBin && String(patch.orcaBin).trim()) {
			_config.orcaBin = String(patch.orcaBin).trim();
		}
		if (patch.ui && typeof patch.ui === 'object') {
			if (patch.ui.clickMode === 'instant' || patch.ui.clickMode === 'popover') {
				_config.ui.clickMode = patch.ui.clickMode;
			}
			if (patch.ui.focusOrcaOnLaunch !== undefined) {
				_config.ui.focusOrcaOnLaunch = Boolean(patch.ui.focusOrcaOnLaunch);
			}
			if (patch.ui.autoCloseTabHours !== undefined && Number.isFinite(Number(patch.ui.autoCloseTabHours))) {
				_config.ui.autoCloseTabHours = Math.max(0, Number(patch.ui.autoCloseTabHours));
			}
			if (patch.ui.sessionStickinessDays !== undefined && Number.isFinite(Number(patch.ui.sessionStickinessDays))) {
				_config.ui.sessionStickinessDays = Math.max(0, Number(patch.ui.sessionStickinessDays));
			}
			if (patch.ui.pdfProtectHours !== undefined && Number.isFinite(Number(patch.ui.pdfProtectHours))) {
				_config.ui.pdfProtectHours = Math.max(1, Number(patch.ui.pdfProtectHours));
			}
			if (patch.ui.orphanPdfReclaimHours !== undefined && Number.isFinite(Number(patch.ui.orphanPdfReclaimHours))) {
				_config.ui.orphanPdfReclaimHours = Math.max(24, Number(patch.ui.orphanPdfReclaimHours));
			}
			if (patch.ui.planExecCooldownHours !== undefined && Number.isFinite(Number(patch.ui.planExecCooldownHours))) {
				_config.ui.planExecCooldownHours = Math.max(0, Number(patch.ui.planExecCooldownHours));
			}
			if (patch.ui.worktreeAutoPrune !== undefined) {
				_config.ui.worktreeAutoPrune = Boolean(patch.ui.worktreeAutoPrune);
			}
			if (patch.ui.includeExistingWorktreesInGc !== undefined) {
				_config.ui.includeExistingWorktreesInGc = Boolean(patch.ui.includeExistingWorktreesInGc);
			}
		}
		if (patch.autoRelay && typeof patch.autoRelay === 'object') {
			if (!_config.autoRelay) _config.autoRelay = defaultConfig().autoRelay;
			if (patch.autoRelay.enabled !== undefined) {
				_config.autoRelay.enabled = Boolean(patch.autoRelay.enabled);
			}
			if (patch.autoRelay.maxConcurrentDispatch !== undefined && Number.isFinite(Number(patch.autoRelay.maxConcurrentDispatch))) {
				_config.autoRelay.maxConcurrentDispatch = Math.max(1, Math.min(20, Math.round(Number(patch.autoRelay.maxConcurrentDispatch))));
			}
			if (patch.autoRelay.notifyOnHumanGate !== undefined) {
				_config.autoRelay.notifyOnHumanGate = Boolean(patch.autoRelay.notifyOnHumanGate);
			}
		}
		if (patch.annotationRules && typeof patch.annotationRules === 'object') {
			if (Array.isArray(patch.annotationRules.revisionColors)) {
				_config.annotationRules.revisionColors = patch.annotationRules.revisionColors
					.map(c => String(c || '').trim().toLowerCase())
					.filter(Boolean);
			}
			if (patch.annotationRules.commentImpliesRevision !== undefined) {
				_config.annotationRules.commentImpliesRevision = Boolean(patch.annotationRules.commentImpliesRevision);
			}
		}
		if (patch.defaults && typeof patch.defaults === 'object') {
			let d = patch.defaults;
			if (d.agent) _config.defaults.agent = String(d.agent).trim();
			if (d.surface) _config.defaults.surface = 'chat';
			if (d.model !== undefined) _config.defaults.model = String(d.model).trim();
			if (d.effort !== undefined) _config.defaults.effort = String(d.effort).trim();
			if (d.fallbackTarget && typeof d.fallbackTarget === 'object') {
				let ft = cleanTarget(d.fallbackTarget);
				if (ft) _config.defaults.fallbackTarget = { ...(_config.defaults.fallbackTarget || {}), ...ft };
			}
		}
		await persistConfig();
		emitStateChange({ reason: 'config-updated' });
		return { ok: true, config: JSON.parse(JSON.stringify(_config)) };
	}

	async function listBindings({ scope = '' } = {}) {
		await ensureLoaded();
		let cleanScope = String(scope || '').trim().toLowerCase();
		let planBindings = [];
		if (window.ZoteroMindPlan) {
			try {
				let store = await ZoteroMindPlan.ensureLoaded();
				for (let n of (store?.nodes || [])) {
					if (n.orcaTarget && Object.keys(n.orcaTarget).length) {
						planBindings.push({
							id: n.id,
							title: n.title,
							status: n.status,
							worktree: n.worktree || '',
							humanGate: n.humanGate || '',
							target: n.orcaTarget,
						});
					}
				}
			}
			catch (_) {}
		}
		let all = {
			ok: true,
			defaults: _config.defaults,
			presets: _config.presets,
			collections: _config.bindings?.collections || {},
			series: _config.bindings?.series || {},
			items: _config.bindings?.items || {},
			plans: planBindings,
		};
		if (!cleanScope) return all;
		if (cleanScope === 'collection' || cleanScope === 'collections' || cleanScope === 'col') {
			return { ok: true, scope: 'collection', collections: all.collections };
		}
		if (cleanScope === 'plan' || cleanScope === 'plans') {
			return { ok: true, scope: 'plan', plans: all.plans };
		}
		if (cleanScope === 'doc' || cleanScope === 'docs' || cleanScope === 'item' || cleanScope === 'series') {
			return { ok: true, scope: 'doc', series: all.series, items: all.items };
		}
		if (cleanScope === 'preset' || cleanScope === 'presets') {
			return { ok: true, scope: 'preset', presets: all.presets };
		}
		if (cleanScope === 'default' || cleanScope === 'defaults') {
			return { ok: true, scope: 'defaults', defaults: all.defaults };
		}
		return all;
	}

	// ---- Human-Readable Orca Tab Title Builder ----

	function stripDatePrefix(title) {
		return String(title || '').replace(/^\d{4}-\d{2}-\d{2}\s+/, '').trim();
	}

	function buildSessionTitle({ preset = 'pdf-revise', planNode = null, docInfo = null, customTitle = '' } = {}) {
		let custom = String(customTitle || '').trim();
		if (custom) return custom.slice(0, 60);
		// User preference: clear, human-readable title matching the Plan card title whenever linked!
		if (planNode && planNode.title) {
			let pTitle = String(planNode.title).trim();
			if (preset === 'pdf-revise') {
				let clean = pTitle.startsWith('修订') || pTitle.includes('批注') ? pTitle : `修订：${pTitle}`;
				return clean.slice(0, 56);
			}
			return pTitle.slice(0, 56);
		}
		let cleanDoc = stripDatePrefix(docInfo?.title || '未命名文档');
		let prefixMap = {
			'pdf-revise': '修订：',
			'pdf-to-code': '实现：',
			'pdf-discuss': '讨论：',
			'pdf-export-feishu': '导飞书：',
			'plan-execute': '执行：',
			'action-brief-pdf': '核验PDF：',
		};
		return `${prefixMap[preset] || ''}${cleanDoc}`.slice(0, 56);
	}

	// ---- Prompt Template Storage & Renderer ----

	async function listPrompts() {
		await ensureLoaded();
		let dir = getPromptsDir();
		let out = [];
		for (let id of Object.keys(DEFAULT_PROMPTS)) {
			let p = PathUtils.join(dir, `${id}.md`);
			let content = (await IOUtils.exists(p)) ? await IOUtils.readUTF8(p) : DEFAULT_PROMPTS[id];
			out.push({
				id,
				label: PRESET_META[id]?.label || id,
				desc: PRESET_META[id]?.desc || '',
				path: p,
				length: content.length,
				modified: content !== DEFAULT_PROMPTS[id],
			});
		}
		return out;
	}

	async function getPromptTemplate(presetId) {
		await ensureLoaded();
		let id = String(presetId || 'pdf-revise').trim();
		let p = PathUtils.join(getPromptsDir(), `${id}.md`);
		if (await IOUtils.exists(p)) {
			return await IOUtils.readUTF8(p);
		}
		if (DEFAULT_PROMPTS[id]) return DEFAULT_PROMPTS[id];
		throw new Error(`Prompt template not found: ${id}`);
	}

	async function setPromptTemplate(presetId, content) {
		await ensureLoaded();
		let id = String(presetId || '').trim();
		if (!id || /[^a-zA-Z0-9_-]/.test(id)) throw new Error('Invalid preset id.');
		let p = PathUtils.join(getPromptsDir(), `${id}.md`);
		await IOUtils.makeDirectory(getPromptsDir(), { ignoreExisting: true, createAncestors: true });
		await IOUtils.writeUTF8(p, String(content || ''));
		return { ok: true, id, path: p, length: String(content || '').length };
	}

	function lookupPath(obj, pathStr) {
		let parts = String(pathStr || '').trim().split('.');
		let cur = obj;
		for (let p of parts) {
			if (cur === null || cur === undefined) return '';
			cur = cur[p];
		}
		return cur === null || cur === undefined ? '' : cur;
	}

	function renderTemplateString(tpl, vars) {
		let out = String(tpl || '');
		// Resolve {{#if path}}...{{else}}...{{/if}} (single-level or nested iteratively)
		let guard = 0;
		const ifRe = /\{\{#if\s+([a-zA-Z0-9_.]+)\}\}([\s\S]*?)\{\{\/if\}\}/;
		while (ifRe.test(out) && guard++ < 40) {
			out = out.replace(ifRe, (_, condPath, body) => {
				let val = lookupPath(vars, condPath);
				let truthy = Array.isArray(val) ? val.length > 0 : Boolean(val);
				let parts = body.split('{{else}}');
				return truthy ? parts[0] : (parts[1] || '');
			});
		}
		out = out.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, pathStr) => {
			let val = lookupPath(vars, pathStr);
			return String(val ?? '');
		});
		return out.trim();
	}

	async function buildPromptVars({ target, docInfo = null, planNode = null, userNote = '', autoCloseGate = false, selectedRevisionKeys = null, carryoverContext = '' }) {
		// Annotations formatting (capped at 30 revision items, 240 chars each)
		let allAnns = docInfo?.annotations || [];
		let revAnns;
		let keepAnns;
		if (Array.isArray(selectedRevisionKeys)) {
			let sel = new Set(selectedRevisionKeys);
			revAnns = allAnns.filter(a => sel.has(a.key));
			keepAnns = allAnns.filter(a => !sel.has(a.key));
		}
		else {
			revAnns = allAnns.filter(a => a.isRevision);
			keepAnns = allAnns.filter(a => !a.isRevision);
		}

		let revLines = revAnns.slice(0, 30).map((a, idx) => {
			let quote = a.text ? `「${a.text.slice(0, 110)}」` : `（${a.type} 区域标注）`;
			let cmt = a.comment ? ` -> 意见：${a.comment.slice(0, 200)}` : ' -> 颜色标记待修订';
			return `  ${idx + 1}. [p.${a.pageLabel} · ${a.key}] ${quote}${cmt}`;
		});
		if (revAnns.length > 30) {
			revLines.push(`  ...（其余 ${revAnns.length - 30} 条请通过 zmind --json ann list 读取）`);
		}
		let revMarkdown = revLines.length ? revLines.join('\n') : '  （无显式文字评论；请结合用户附言与全文检查）';

		// Graph 1-hop context (capped at 8 links)
		let graphLinks = [];
		if (docInfo && window.ZoteroMindGraph) {
			try {
				let g = await ZoteroMindGraph.getNodeContext?.(docInfo.attachmentKey || docInfo.itemKey);
				let combined = [...(g?.outgoing || []), ...(g?.incoming || [])].slice(0, 8);
				for (let rel of combined) {
					let other = rel.target || rel.source;
					if (other?.key) {
						graphLinks.push(`${other.key}《${String(other.title || '').slice(0, 36)}》(${rel.type})`);
					}
				}
			}
			catch (_) {}
		}

		// Plan context (ancestor path + up to 6 prereq deliverables + downstream titles)
		let planCtx = {
			id: '',
			title: '',
			ancestorPath: '',
			rev: 1,
			worktree: '',
			deliverable: '',
			criteria: '',
			humanGate: '',
			docCollection: '',
			prereqDeliverables: '',
			docs: false,
			docsList: '',
			unblocks: false,
			unblocksList: '',
			autoCloseGate: !!autoCloseGate,
		};
		if (planNode && window.ZoteroMindPlan) {
			let store = await ZoteroMindPlan.ensureLoaded();
			let ancestors = [];
			let cur = planNode.parentId ? store.nodes.find(n => n.id === planNode.parentId) : null;
			let seen = new Set();
			while (cur && !seen.has(cur.id)) {
				seen.add(cur.id);
				ancestors.unshift(cur.title);
				cur = cur.parentId ? store.nodes.find(n => n.id === cur.parentId) : null;
			}
			let prereqs = (planNode.dependsOn || [])
				.map(id => store.nodes.find(n => n.id === id))
				.filter(Boolean)
				.slice(0, 6)
				.map(n => `[${n.id}] ${n.title}${n.deliverable ? `（产物：${n.deliverable.slice(0, 120)}）` : ''}`);
			let unblocks = store.nodes
				.filter(n => Array.isArray(n.dependsOn) && n.dependsOn.includes(planNode.id))
				.slice(0, 6)
				.map(n => `[${n.id}] ${n.title}`);
			let docsList = (planNode.docs || []).map(d => `\`${d.key}\`《${d.title}》`).join('、');
			// Resolve deterministic Zotero target collection:
			// 1) Plan node / ancestor inheritance (`docCollection`)
			// 2) Direct downstream humanGate node's explicit `docCollection`
			// 3) Reverse lookup of `_config.bindings.collections` matching `target.repoId` (preferring deepest path)
			let resolvedDocCollection = ZoteroMindPlan.resolveNodeDocCollection
				? (ZoteroMindPlan.resolveNodeDocCollection(planNode.id, store)?.docCollection || '')
				: (planNode.docCollection || '');
			if (!resolvedDocCollection) {
				let directDownstreamGates = store.nodes.filter(n =>
					Array.isArray(n.dependsOn) && n.dependsOn.includes(planNode.id) && n.humanGate
				);
				for (let gn of directDownstreamGates) {
					let gc = ZoteroMindPlan.resolveNodeDocCollection
						? (ZoteroMindPlan.resolveNodeDocCollection(gn.id, store)?.docCollection || '')
						: (gn.docCollection || '');
					if (gc) {
						resolvedDocCollection = gc;
						break;
					}
				}
			}
			if (!resolvedDocCollection && target?.repoId && _config?.bindings?.collections) {
				let matchedCols = Object.entries(_config.bindings.collections)
					.filter(([, cfg]) => cfg && cfg.repoId === target.repoId && (!cfg.env || cfg.env === target.env))
					.map(([colPath]) => colPath)
					.sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length);
				if (matchedCols.length) {
					resolvedDocCollection = matchedCols[0];
				}
			}
			planCtx = {
				id: planNode.id,
				title: planNode.title,
				ancestorPath: ancestors.length ? ancestors.join(' > ') : '根计划',
				rev: planNode.rev || 1,
				worktree: planNode.worktree || '',
				deliverable: planNode.deliverable || '（待回写）',
				criteria: planNode.criteria || '（按计划目标与高质量工程标准验收）',
				humanGate: planNode.humanGate || 'none',
				docCollection: resolvedDocCollection,
				prereqDeliverables: prereqs.join('；'),
				docs: (planNode.docs || []).length > 0,
				docsList,
				unblocks: unblocks.length > 0,
				unblocksList: unblocks.join('；'),
				autoCloseGate: !!autoCloseGate,
			};
		}

		return {
			target: {
				env: target.env || '1002',
				repoName: target.repoName || '',
				worktreePath: target.worktreePath || '',
				worktreeSlug: planCtx.worktree || '',
			},
			doc: docInfo ? {
				itemKey: docInfo.itemKey,
				attachmentKey: docInfo.attachmentKey,
				title: docInfo.title,
				collectionPath: docInfo.collectionPath || '未分类',
				seriesId: docInfo.seriesId || '（外部无源码文档）',
				absSourceDir: docInfo.absSourceDir || '',
				mainTex: docInfo.mainTex || 'monograph.tex',
				hasSource: docInfo.hasSource,
				carryoverContext: String(carryoverContext || '').trim(),
			} : { itemKey: '', attachmentKey: '', title: '', collectionPath: '', seriesId: '', absSourceDir: '', mainTex: '', hasSource: false, carryoverContext: String(carryoverContext || '').trim() },
			annotations: {
				totalCount: allAnns.length,
				revisionCount: revAnns.length,
				keepCount: keepAnns.length,
				revisionMarkdownList: revMarkdown,
			},
			graph: {
				count: graphLinks.length,
				summaryList: graphLinks.join('；'),
			},
			plan: planCtx,
			user: {
				note: String(userNote || '').trim(),
			},
		};
	}

	// ---- Active Runs, Deduplication & Execution ----

	function getActiveRuns() {
		if (!_runs) return [];
		return _runs.filter(r => ACTIVE_STATES.has(r.state));
	}

	function findActiveRunFor({ docKey = '', seriesId = '', planId = '', kind = '', preset = '' } = {}) {
		if (!_runs) return null;
		let isPlanMode = Boolean(planId) && (kind === 'plan' || preset === 'plan-execute' || preset === 'action-brief-pdf');
		let isDocMode = kind === 'doc' || preset === 'pdf-revise';
		return _runs.find(r => {
			if (!ACTIVE_STATES.has(r.state)) return false;
			if (isPlanMode) {
				// Plan cards deduplicate strictly by planId so multiple cards sharing a prerequisite/reference PDF run in parallel
				return Boolean(r.planId && r.planId === planId);
			}
			if (isDocMode && r.kind === 'plan' && r.preset !== 'pdf-revise') {
				// A read-only plan-execute run referencing this PDF must not block doc-level actions (e.g. pdf-revise)
				return false;
			}
			if (planId && r.planId && r.planId === planId) return true;
			if (seriesId && r.seriesId && r.seriesId === seriesId) return true;
			if (docKey && (r.docKey === docKey || r.attachmentKey === docKey)) return true;
			return false;
		}) || null;
	}

	function getLatestRunFor({ docKey = '', seriesId = '', planId = '' } = {}) {
		if (!_runs) return null;
		return _runs.find(r => {
			if (planId && r.planId === planId) return true;
			if (seriesId && r.seriesId && r.seriesId === seriesId) return true;
			if (docKey && (r.docKey === docKey || r.attachmentKey === docKey)) return true;
			return false;
		}) || null;
	}

	async function syncRunToPlanNode(run, { markInProgress = false, revertToStatus = '' } = {}) {
		if (!run?.planId || !window.ZoteroMindPlan) return;
		try {
			let store = await ZoteroMindPlan.ensureLoaded();
			let node = store.nodes.find(n => n.id === run.planId);
			if (!node) return;
			let patch = {
				orcaRun: {
					runId: run.runId,
					env: run.env,
					orcaSessionId: run.orcaSessionId || '',
					worktreeId: run.worktreeId || '',
					repoName: run.repoName || '',
					preset: run.preset || '',
					agent: run.agent || '',
					model: run.model || '',
					effort: run.effort || '',
					state: run.state,
					title: run.title || '',
					lastMessage: run.lastMessage || '',
					error: run.error || '',
					startedAt: run.startedAt,
					updatedAt: run.updatedAt,
				},
			};
			if (markInProgress && node.status === 'todo') {
				patch.status = 'in_progress';
			}
			else if (revertToStatus && node.status === 'in_progress' && revertToStatus !== 'in_progress') {
				patch.status = revertToStatus;
			}
			await ZoteroMindPlan.updateNode(node.id, patch, { origin: 'cli', actor: 'mind-orca', immediatePersist: true });
		}
		catch (e) {
			Zotero.logError(e);
		}
	}

	function makeRunId() {
		return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
	}

	function extractSessionIdFromLaunch(res) {
		let r = res?.result || res || {};
		return r.orcaSessionId
			|| r.sessionId
			|| r.launch?.outcome?.sessionId
			|| r.launch?.outcome?.orcaSessionId
			|| r.launch?.outcome?.handle
			|| r.outcome?.sessionId
			|| r.outcome?.orcaSessionId
			|| r.outcome?.handle
			|| r.chatSessionId
			|| '';
	}

	async function trigger(opts = {}) {
		await ensureLoaded();
		let kind = opts.kind || (opts.planId ? 'plan' : 'doc');
		let preset = opts.preset || (kind === 'plan' ? 'plan-execute' : 'pdf-revise');
		let docKey = opts.docKey || (kind === 'doc' ? opts.ref : '') || '';
		let planId = opts.planId || (kind === 'plan' ? opts.ref : '') || '';

		let resolved = await resolveTarget({
			docKey,
			planId,
			preset,
			overrides: {
				...(opts.target || {}),
				...(opts.env ? { env: opts.env } : {}),
				...(opts.repoId ? { repoId: opts.repoId } : {}),
				...(opts.repoName ? { repoName: opts.repoName } : {}),
				...(opts.worktreePath ? { worktreePath: opts.worktreePath } : {}),
				...(opts.agent ? { agent: opts.agent } : {}),
				...(opts.model !== undefined ? { model: opts.model } : {}),
				...(opts.effort !== undefined ? { effort: opts.effort } : {}),
				...(opts.surface ? { surface: opts.surface } : {}),
			},
		});

		let docInfo = resolved.docInfo;
		let planNode = resolved.linkedPlanNode;
		// For pdf-to-code, automatically resolve the best execution Plan node (or immediate downstream of humanGate)
		if (preset === 'pdf-to-code' && docKey && !planId) {
			planNode = await resolvePlanForPdfToCode(docKey, docInfo, '');
		}
		if (planNode && !planId) {
			planId = planNode.id;
		}
		// If triggered from a plan card that has attached PDFs and no docKey passed, attach primary PDF for context
		if (!docInfo && planNode?.docs?.length) {
			docInfo = await inspectDocument(planNode.docs[0].key);
			if (docInfo) docKey = docInfo.attachmentKey || docInfo.itemKey;
		}

		// Active run duplicate protection
		let existing = findActiveRunFor({
			kind,
			preset,
			docKey: docInfo?.attachmentKey || docKey,
			seriesId: docInfo?.seriesId || '',
			planId: planNode?.id || planId,
		});
		if (existing && !opts.forceNew) {
			let err = new Error(`Active Orca session already running (${existing.title || existing.runId}).`);
			err.code = 'ACTIVE_RUN_EXISTS';
			err.status = 409;
			err.activeRun = existing;
			throw err;
		}

		let target = await hydrateTargetFromDiscovery(resolved.target);
		let sessionTitle = buildSessionTitle({
			preset,
			planNode,
			docInfo,
			customTitle: opts.title || '',
		});

		let tpl = await getPromptTemplate(preset);
		let vars = await buildPromptVars({
			target,
			docInfo,
			planNode,
			userNote: opts.note || '',
			autoCloseGate: !!opts.autoCloseGate,
			selectedRevisionKeys: opts.selectedRevisionKeys || null,
		});
		let prompt = renderTemplateString(tpl, vars);

		let nowIso = new Date().toISOString();
		let run = {
			runId: makeRunId(),
			kind,
			preset,
			docKey: docInfo?.itemKey || docKey || '',
			attachmentKey: docInfo?.attachmentKey || docKey || '',
			seriesId: docInfo?.seriesId || '',
			docTitle: docInfo?.title || '',
			planId: planNode?.id || planId || '',
			planTitle: planNode?.title || '',
			env: target.env,
			repoId: target.repoId || '',
			repoName: target.repoName || '',
			worktreePath: target.worktreePath || '',
			worktreeSlug: planNode?.worktree || '',
			worktreeId: '',
			agent: target.agent,
			surface: target.surface,
			model: target.model || '',
			effort: target.effort || '',
			title: sessionTitle,
			promptPreview: prompt.slice(0, 320),
			orcaSessionId: '',
			terminalHandle: '',
			paneKey: '',
			outcomeKind: '',
			operationId: '',
			state: 'dispatching',
			lastMessage: '',
			error: '',
			resolvedTier: resolved.tier,
			resolvedReason: resolved.reason,
			startedAt: nowIso,
			updatedAt: nowIso,
		};

		_runs.unshift(run);
		void persistRuns();
		// Record dispatching state on the card WITHOUT flipping Plan status to `in_progress` yet:
		// only mark `in_progress` once Orca actually confirms a live Chat session (`working`), so failed launches never leave zombie `in_progress` cards!
		let shouldMarkInProgress = Boolean(
			(opts.markInProgress !== undefined
				? opts.markInProgress
				: (preset === 'plan-execute' || preset === 'pdf-to-code' || preset === 'action-brief-pdf' || preset === 'pdf-revise'))
			&& run.planId
		);
		let prevPlanStatus = opts.prevPlanStatus || planNode?.status || '';
		void syncRunToPlanNode(run, { markInProgress: false });
		emitStateChange({ reason: 'dispatching', run });
		scheduleNextPollIfNeeded();

		// Fire asynchronous Orca launch (or sticky session reuse!) without blocking caller
		let focusOrca = opts.focus !== undefined ? !!opts.focus : !!_config.ui.focusOrcaOnLaunch;
		void executeLaunchAsync(run, target, prompt, {
			focus: focusOrca,
			retryOperationId: opts.retryOperationId || '',
			forceNew: !!opts.forceNew,
			markInProgress: shouldMarkInProgress,
			prevPlanStatus,
		});

		return {
			ok: true,
			run,
		};
	}

	async function executeLaunchAsync(run, target, prompt, { focus = false, retryOperationId = '', forceNew = false, markInProgress = false, prevPlanStatus = '' } = {}) {
		try {
			let closedPreviousSessionId = '';
			// 0. Check persisted sticky Chat session map: reuse the SAME Orca Chat Tab for iterative doc/card revisions!
			//    Fallback: if mapping exists in sessions.json but session is gone in Orca, snapshot memory, drop it, and open a fresh Chat Tab with carryover context.
			if (!forceNew && !retryOperationId) {
				let sticky = findStickySession({
					kind: run.kind,
					seriesId: run.seriesId,
					planId: run.planId,
					docKey: run.attachmentKey || run.docKey,
					env: target.env,
				});
				if (sticky?.entry?.orcaSessionId) {
					let sid = sticky.entry.orcaSessionId;
					try {
						let showRes = await runOrca(['agent', 'show', `orca_session_id:${sid}`, '--json'], { env: target.env, timeoutMs: 8000 });
						let remoteKind = String(showRes?.result?.kind || '').toLowerCase();
						let places = showRes?.result?.places || [];
						if (remoteKind !== 'terminal' && places.length > 0) {
							await runOrca(['agent', 'send', `orca_session_id:${sid}`, prompt, '--json'], { env: target.env, timeoutMs: 20000 });
							run.outcomeKind = 'chat';
							run.orcaSessionId = sid;
							run.terminalHandle = '';
							run.reusedSession = true;
							run.worktreeId = places[0]?.worktreeId || sticky.entry.worktreeId || '';
							run.paneKey = String(places[0]?.paneKey || '');
							let reuseStore = window.ZoteroMindPlan?.getCachedState?.() || null;
							let reuseSuperseded = isRunSupersededByPlanDone(run, buildPlanNodeMap(reuseStore));
							run.state = reuseSuperseded ? 'done' : 'working';
							if (reuseSuperseded) run.closedByPlanDone = true;
							run.error = '';
							run.updatedAt = new Date().toISOString();
							let closeHours = Number(_config?.ui?.autoCloseTabHours ?? 12);
							if (closeHours > 0) {
								run.autoCloseAt = new Date(Date.now() + closeHours * 3600 * 1000).toISOString();
								run.autoCloseState = 'scheduled';
							}
							await recordStickySession(run, { reused: true });
							await recordLifecycleOnLaunch(run, { createdWorktree: false, target });
							await persistRuns();
							await syncRunToPlanNode(run, { markInProgress: !reuseSuperseded && markInProgress });
							emitStateChange({ reason: reuseSuperseded ? 'plan-done' : 'working', run, reusedSession: true });
							scheduleNextPollIfNeeded();
							scheduleNextAutoCloseCheck();
							showToast(`已复用原 Orca 对话 → ${run.env}（${run.title}）`, 'ok', 3600);
							return;
						}
						else {
							// Session manually closed or gone in Orca -> preserve memory snapshot for logical carryover into the fresh Chat Tab!
							closedPreviousSessionId = sid;
							let prevRun = (_runs || []).find(x => x.orcaSessionId === sid) || null;
							if (prevRun) await recordDocMemorySnapshot(prevRun, { reason: 'session-closed' });
							if (_lifecycle?.tabs?.[sid]) {
								_lifecycle.tabs[sid].gcState = 'closed';
								_lifecycle.tabs[sid].lastGcNote = 'manually closed before next trigger';
								await persistLifecycle();
							}
							await removeStickySessionById(sid, 'orca-missing');
						}
					}
					catch (reuseErr) {
						Zotero.debug(`[MindOrca] sticky session reuse skipped (${sid}): ${reuseErr?.message || reuseErr}`);
						closedPreviousSessionId = sid;
						await removeStickySessionById(sid, 'reuse-failed');
					}
				}
			}

			// Cross-tab PDF logical carryover: when opening a fresh Chat Tab for an existing PDF series, inject prior revision memory automatically
			let effectivePrompt = prompt;
			if ((run.preset === 'pdf-revise' || run.kind === 'doc') && !effectivePrompt.includes('## 前序修订上下文')) {
				let carryover = buildCarryoverContextForDoc({
					seriesId: run.seriesId,
					docKey: run.attachmentKey || run.docKey,
					previousSessionId: closedPreviousSessionId,
				});
				if (carryover) {
					let block = `## 前序修订上下文（自动跨会话续接）\n${carryover}\n\n`;
					if (effectivePrompt.includes('## 文档锚点与状态说明')) {
						effectivePrompt = effectivePrompt.replace('## 文档锚点与状态说明', `${block}## 文档锚点与状态说明`);
					}
					else {
						effectivePrompt = `${block}${effectivePrompt}`;
					}
					run.usedCarryover = true;
				}
			}

			let disc = await discover(target.env).catch(() => null);
			let matchedWt = null;
			let useWorktreeCreate = false;

			if (disc && run.worktreeSlug && target.repoId) {
				matchedWt = disc.worktrees.find(w =>
					w.repoId === target.repoId
					&& (w.name === run.worktreeSlug || w.path.endsWith('/' + run.worktreeSlug))
				);
				if (!matchedWt) {
					let repoObj = disc.repos.find(r => r.id === target.repoId);
					if (repoObj && repoObj.kind === 'git') {
						useWorktreeCreate = true;
					}
				}
			}

			const buildChatLaunchArgs = (effortOverride = target.effort) => {
				if (useWorktreeCreate) {
					let args = ['worktree', 'create', '--repo', `id:${target.repoId}`, '--name', run.worktreeSlug, '--agent', target.agent, '--no-parent', '--surface', 'chat', '--prompt', effectivePrompt, '--json'];
					if (target.model) {
						args.push('--model', target.model);
						if (effortOverride) args.push('--effort', effortOverride);
					}
					if (focus) args.push('--activate');
					if (retryOperationId) args.push('--retry-launch', retryOperationId);
					return { args, timeoutMs: 45000 };
				}
				let wtSelector = '';
				if (matchedWt?.id) {
					wtSelector = `id:${matchedWt.id}`;
				}
				else if (target.repoId && target.worktreePath) {
					wtSelector = `id:${target.repoId}::${target.worktreePath}`;
				}
				else if (target.worktreePath) {
					wtSelector = `path:${target.worktreePath}`;
				}
				let args = ['agent', 'launch', '--agent', target.agent, '--surface', 'chat', '--prompt', effectivePrompt, '--json'];
				if (wtSelector) args.push('--worktree', wtSelector);
				if (target.model) {
					args.push('--model', target.model);
					if (effortOverride) args.push('--effort', effortOverride);
				}
				if (focus) args.push('--focus');
				if (retryOperationId) args.push('--retry-launch', retryOperationId);
				return { args, timeoutMs: 35000 };
			};

			// Strictly Chat-only launch: remote hosts (1002/1003) invoke their own local Orca CLI over SSH so Orca opens
			// a native structured Chat Tab synced into 1001 Orca Desktop; never silently fall back to Terminal.
			const invokeChatLaunch = async (effortVal) => {
				let chatReq = buildChatLaunchArgs(effortVal);
				if (target.env && target.env !== 'local') {
					return runRemoteHostOrca(target.env, chatReq.args, { timeoutMs: chatReq.timeoutMs });
				}
				return runOrca(chatReq.args, { env: 'local', timeoutMs: chatReq.timeoutMs });
			};

			let res;
			try {
				res = await invokeChatLaunch(target.effort);
			}
			catch (launchErr) {
				let msg = String(launchErr?.message || '');
				// Auto-downgrade unsupported effort (e.g. xhigh -> high, or omit effort if model takes none)
				if (/does not support effort|unsupported.*effort/i.test(msg) && target.effort) {
					let fallbackEffort = target.effort === 'xhigh' ? 'high' : '';
					Zotero.debug(`[MindOrca] model ${target.model} rejected effort "${target.effort}", retrying with "${fallbackEffort || 'default'}"`);
					target.effort = fallbackEffort;
					run.effort = fallbackEffort;
					res = await invokeChatLaunch(fallbackEffort);
				}
				else {
					throw launchErr;
				}
			}

			let outcome = res?.result?.outcome || res?.result?.launch?.outcome || {};
			let outcomeKind = String(outcome.kind || '').toLowerCase();
			let rawHandle = String(outcome.handle || '').trim();
			let sessionId = extractSessionIdFromLaunch(res);
			let cleanSessionId = String(sessionId || '')
				.replace(/^orca_session_id:/, '')
				.replace(/^structured-agent-session-/, '');
			let isTerminal = outcomeKind === 'terminal' || rawHandle.startsWith('term_') || cleanSessionId.startsWith('term_');

			if (isTerminal || !cleanSessionId) {
				let receiptDetail = res?.result?.receipt?.detail || '';
				throw new Error(receiptDetail || `Orca Chat launch on ${target.env} did not return a structured chat session (kind=${outcomeKind || 'unknown'}).`);
			}

			run.outcomeKind = 'chat';
			run.orcaSessionId = cleanSessionId;
			run.terminalHandle = '';
			run.paneKey = String(outcome.paneKey || '');

			run.worktreeId = res?.result?.worktreeId || matchedWt?.id || (target.repoId && target.worktreePath ? `${target.repoId}::${target.worktreePath}` : '');
			let launchStore = window.ZoteroMindPlan?.getCachedState?.() || null;
			let launchSuperseded = isRunSupersededByPlanDone(run, buildPlanNodeMap(launchStore));
			run.state = launchSuperseded ? 'done' : 'working';
			if (launchSuperseded) run.closedByPlanDone = true;
			run.error = '';
			run.updatedAt = new Date().toISOString();
			let closeHours = Number(_config?.ui?.autoCloseTabHours ?? 12);
			if (closeHours > 0) {
				run.autoCloseAt = new Date(Date.now() + closeHours * 3600 * 1000).toISOString();
				run.autoCloseState = 'scheduled';
			}

			// Immediately rename Orca Chat Tab to the clean human-readable title (matching Plan card title!)
			if (run.title && run.orcaSessionId) {
				void runOrca(['chat', 'rename', '--session', run.orcaSessionId, '--name', run.title, '--json'], {
					env: target.env,
					timeoutMs: 10000,
				}).catch((e) => Zotero.debug(`[MindOrca] chat rename skipped: ${e?.message || e}`));
			}

			await recordStickySession(run, { reused: false });
			await recordLifecycleOnLaunch(run, { createdWorktree: useWorktreeCreate, matchedWorktree: matchedWt, target });
			await persistRuns();
			await syncRunToPlanNode(run, { markInProgress: !launchSuperseded && markInProgress });
			emitStateChange({ reason: launchSuperseded ? 'plan-done' : 'working', run });
			scheduleNextPollIfNeeded();
			scheduleNextAutoCloseCheck();
			let carryHint = run.usedCarryover ? '（已自动续接前序修订上下文）' : '';
			showToast(`已启动 Orca 对话 → ${run.env}（${run.title}）${carryHint}`, 'ok', 3800);
		}
		catch (e) {
			run.state = 'error';
			run.error = e?.message || String(e);
			if (e?.operationId) run.operationId = e.operationId;
			run.updatedAt = new Date().toISOString();
			await persistRuns();
			// Never leave a Plan card stuck in `in_progress` when Orca launch failed with no live session
			let revertStatus = (!run.orcaSessionId && prevPlanStatus && prevPlanStatus !== 'in_progress') ? prevPlanStatus : '';
			await syncRunToPlanNode(run, { revertToStatus: revertStatus });
			emitStateChange({ reason: 'error', run });
			scheduleNextPollIfNeeded();
			showToast(`Orca Chat 启动失败（${run.env}）：${run.error.slice(0, 140)}`, 'err', 5500);
		}
	}

	async function sendToRun(runId, text, { now = false } = {}) {
		await ensureLoaded();
		let run = _runs.find(r => r.runId === runId || r.orcaSessionId === runId);
		if (!run) throw new Error(`Run not found: ${runId}`);
		let msg = String(text || '').trim();
		if (!msg) throw new Error('Message text is required.');
		if (!run.orcaSessionId) {
			throw new Error('This run has no active Orca Chat session yet.');
		}
		let args = ['agent', 'send', `orca_session_id:${run.orcaSessionId}`, msg, '--json'];
		if (now) args.push('--now');
		let res = await runOrca(args, { env: run.env, timeoutMs: 20000 });
		run.state = 'working';
		run.closedByPlanDone = false;
		run.userReopenedAfterDone = true;
		run.error = '';
		run.updatedAt = new Date().toISOString();
		await persistRuns();
		await syncRunToPlanNode(run);
		emitStateChange({ reason: 'send', run });
		scheduleNextPollIfNeeded();
		return { ok: true, run, result: res?.result || res };
	}

	async function readRun(runId, { limit = 10 } = {}) {
		await ensureLoaded();
		let run = _runs.find(r => r.runId === runId || r.orcaSessionId === runId);
		if (!run) throw new Error(`Run not found: ${runId}`);
		if (run.orcaSessionId) {
			let res = await runOrca(['agent', 'read', `orca_session_id:${run.orcaSessionId}`, '--limit', String(limit || 10), '--json'], {
				env: run.env,
				timeoutMs: 15000,
			});
			return { ok: true, run, data: res?.result || res };
		}
		return { ok: true, run, messages: [] };
	}

	async function openInOrca(runId = null) {
		await ensureLoaded();
		try {
			await Zotero.Utilities.Internal.exec('/usr/bin/open', ['-a', 'Orca']);
		}
		catch (_) {}
		if (runId) {
			let run = _runs.find(r => r.runId === runId || r.orcaSessionId === runId);
			if (run?.worktreeId) {
				void runOrca(['worktree', 'activate', '--worktree', `id:${run.worktreeId}`, '--json'], { env: run.env, timeoutMs: 8000 }).catch(() => {});
			}
		}
		return { ok: true };
	}

	// ---- 12h Auto-Close Tab Callback & Restart-Persistent Scheduler ----

	function onAutoCloseTab(fn) {
		if (typeof fn === 'function') _autoCloseCallbacks.add(fn);
		return () => _autoCloseCallbacks.delete(fn);
	}

	function emitAutoCloseEvent(payload) {
		for (let fn of Array.from(_autoCloseCallbacks)) {
			try { fn(payload); } catch (e) { Zotero.logError(e); }
		}
		try {
			window.dispatchEvent(new CustomEvent('zotero-mind-orca-tab-autoclosed', { detail: payload }));
		}
		catch (_) {}
		try {
			Services.obs.notifyObservers(null, 'zotero-mind-orca-tab-autoclosed', JSON.stringify(payload));
		}
		catch (_) {}
	}

	function clearAutoCloseTimer() {
		if (_autoCloseTimer) {
			clearTimeout(_autoCloseTimer);
			_autoCloseTimer = null;
		}
	}

	function scheduleNextAutoCloseCheck() {
		clearAutoCloseTimer();
		let now = Date.now();
		let nextDueMs = Infinity;
		for (let r of (_runs || [])) {
			if (r.autoCloseState !== 'scheduled' || !r.autoCloseAt) continue;
			if (!r.orcaSessionId) continue;
			let ts = Date.parse(r.autoCloseAt);
			if (Number.isFinite(ts) && ts < nextDueMs) {
				nextDueMs = ts;
			}
		}
		for (let tab of Object.values(_lifecycle?.tabs || {})) {
			if (!tab || ['closed', 'soft_reclaimed', 'removed'].includes(tab.gcState)) continue;
			let candStr = tab.scope === 'orphan_pdf' ? (tab.reclaimAfter || tab.protectUntil) : tab.protectUntil;
			let ts = Date.parse(candStr || '');
			if (Number.isFinite(ts) && ts < nextDueMs) {
				nextDueMs = ts;
			}
		}
		if (!Number.isFinite(nextDueMs)) return; // Zero timers when nothing scheduled!
		// Cap single setTimeout chunk to 1h so macOS sleep/wake never loses track
		let delay = Math.max(1000, Math.min(nextDueMs - now, 60 * 60 * 1000));
		_autoCloseTimer = setTimeout(() => {
			_autoCloseTimer = null;
			void sweepLifecycleGc({ dryRun: false, includeWorktrees: _config?.ui?.worktreeAutoPrune !== false, includeTabs: true })
				.finally(() => scheduleNextAutoCloseCheck());
		}, delay);
	}

	function schedulePlanDoneGc(delayMs = 4500) {
		if (_planDoneGcTimer) {
			clearTimeout(_planDoneGcTimer);
			_planDoneGcTimer = null;
		}
		if (_config?.ui?.worktreeAutoPrune === false) return;
		_planDoneGcTimer = setTimeout(() => {
			_planDoneGcTimer = null;
			void sweepLifecycleGc({ dryRun: false, includeWorktrees: true, includeTabs: true })
				.catch((e) => Zotero.debug(`[MindOrca] post-plan-done GC skipped: ${e?.message || e}`));
		}, delayMs);
	}

	async function closeRunTab(runId, { reason = 'auto-close-12h' } = {}) {
		await ensureLoaded();
		let run = _runs.find(r => r.runId === runId || r.orcaSessionId === runId);
		if (!run) return { ok: false, outcome: 'not_found' };
		let nowIso = new Date().toISOString();

		// Structured Chat Tab: check if manually closed via `agent show`; if still open, try `chat close` when supported
		if (run.orcaSessionId) {
			try {
				let showRes = await runOrca(['agent', 'show', `orca_session_id:${run.orcaSessionId}`, '--json'], { env: run.env, timeoutMs: 10000 });
				let places = showRes?.result?.places || [];
				if (!places.length) {
					let wasActive = ACTIVE_STATES.has(run.state);
					run.autoCloseState = 'already_closed';
					run.autoClosedAt = nowIso;
					if (wasActive) run.state = 'stale';
					await removeStickySessionById(run.orcaSessionId, 'already-closed');
					await persistRuns();
					if (wasActive && run.planId) await syncRunToPlanNode(run);
					emitAutoCloseEvent({ runId: run.runId, outcome: 'already_closed', reason, title: run.title });
					if (wasActive && run.worktreeSlug && _deferredWorktreeRelay.size > 0) {
						void sweepDeferredWorktreeRelays({ worktrees: [run.worktreeSlug], reason: 'tab-closed' });
					}
					return { ok: true, outcome: 'already_closed' };
				}
				let remoteState = String(places[0]?.state || '').toLowerCase();
				if (reason === 'auto-close-12h' && (remoteState === 'working' || remoteState === 'running')) {
					run.autoCloseAt = new Date(Date.now() + 3600 * 1000).toISOString();
					await persistRuns();
					return { ok: true, outcome: 'deferred_working' };
				}
				// Attempt official `orca chat close` if a newer Orca CLI version exposes it
				try {
					await runOrca(['chat', 'close', '--session', run.orcaSessionId, '--json'], { env: run.env, timeoutMs: 10000 });
					run.autoCloseState = 'closed';
					run.autoClosedAt = nowIso;
					await removeStickySessionById(run.orcaSessionId, reason);
					await persistRuns();
					emitStateChange({ reason: 'auto-close', run });
					emitAutoCloseEvent({ runId: run.runId, outcome: 'closed', reason, title: run.title });
					return { ok: true, outcome: 'closed' };
				}
				catch (closeErr) {
					let cmsg = String(closeErr?.message || '');
					if (/unknown command|invalid_argument/i.test(cmsg)) {
						// Orca CLI v1.4.316 does not yet expose `orca chat close`; mark cleanly without retry storm
						run.autoCloseState = 'cli_unsupported';
						run.autoClosedAt = nowIso;
						await persistRuns();
						emitAutoCloseEvent({ runId: run.runId, outcome: 'cli_unsupported', reason, title: run.title });
						return { ok: false, outcome: 'cli_unsupported', error: cmsg };
					}
					throw closeErr;
				}
			}
			catch (e) {
				run.autoCloseAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
				await persistRuns();
				return { ok: false, outcome: 'retry_later', error: e?.message || String(e) };
			}
		}

		run.autoCloseState = 'skipped';
		await persistRuns();
		return { ok: true, outcome: 'skipped' };
	}

	function isParentBlockComplete(store, parentId) {
		if (!store || !parentId) return false;
		let parent = store.nodes.find(n => n.id === parentId);
		if (!parent) return false;
		if (parent.status === 'done') return true;
		let desc = window.ZoteroMindPlan?.getDescendantIDs ? ZoteroMindPlan.getDescendantIDs(parentId) : [];
		if (!desc.length) return false;
		return desc.every(id => {
			let n = store.nodes.find(x => x.id === id);
			return !n || n.status === 'done';
		});
	}

	async function sweepLifecycleGc({
		dryRun = false,
		includeWorktrees = true,
		includeTabs = true,
		includeUntrackedWorktrees = false,
	} = {}) {
		await ensureLoaded();
		if (!dryRun && _autoCloseInFlight) {
			return { ok: true, skipped: true, reason: 'in_flight' };
		}
		if (!dryRun) _autoCloseInFlight = true;

		let report = {
			ok: true,
			dryRun: Boolean(dryRun),
			checkedAt: new Date().toISOString(),
			policy: {
				pdfProtectHours: Number(_config?.ui?.pdfProtectHours ?? 24),
				orphanPdfReclaimHours: Number(_config?.ui?.orphanPdfReclaimHours ?? 72),
				planExecCooldownHours: Number(_config?.ui?.planExecCooldownHours ?? 2),
				worktreeAutoPrune: _config?.ui?.worktreeAutoPrune !== false,
			},
			worktrees: {
				eligible: [],
				removed: [],
				dirtyBlocked: [],
				activeSkipped: [],
				untrackedCandidates: [],
			},
			tabs: {
				protected24h: [],
				eligible: [],
				closed: [],
				softReclaimed: [],
				deferredWorking: [],
				stillActive: [],
			},
		};

		try {
			let now = Date.now();
			let nowIso = new Date(now).toISOString();
			let pdfProtectMs = report.policy.pdfProtectHours * 3600 * 1000;
			let orphanReclaimMs = report.policy.orphanPdfReclaimHours * 3600 * 1000;
			let planCooldownMs = report.policy.planExecCooldownHours * 3600 * 1000;
			let store = window.ZoteroMindPlan ? await ZoteroMindPlan.ensureLoaded() : null;
			let planNodes = store?.nodes || [];
			let planById = new Map(planNodes.map(n => [n.id, n]));

			// ---- Part A: Worktree Safe Auto-GC (3-Gate Guard, NEVER --force) ----
			if (includeWorktrees) {
				let envsToScan = new Set(['local', '1002']);
				for (let wt of Object.values(_lifecycle?.worktrees || {})) {
					if (wt?.env) envsToScan.add(wt.env);
				}
				let discoveredByEnv = new Map();
				for (let env of envsToScan) {
					try {
						let wtRes = await runOrca(['worktree', 'list', '--json'], { env, timeoutMs: 10000 });
						let list = wtRes?.result?.worktrees || wtRes?.result?.workspaces || [];
						discoveredByEnv.set(env, list);
					}
					catch (_) {
						discoveredByEnv.set(env, []);
					}
				}

				// Build candidate list from discovered isolated `/orca/workspaces/*` worktrees
				let candidates = [];
				let seenWtIds = new Set();
				for (let [env, list] of discoveredByEnv.entries()) {
					for (let w of list) {
						let wtPath = String(w.path || '').trim();
						let wtName = String(w.name || wtPath.split('/').pop() || '').trim();
						let wtId = String(w.id || (w.repoId && wtPath ? `${w.repoId}::${wtPath}` : '')).trim();
						if (!isIsolatedManagedWorktreePath(wtPath, wtName)) continue; // Hard guard: NEVER touch main repo roots!
						if (!wtId || seenWtIds.has(`${env}::${wtId}`)) continue;
						seenWtIds.add(`${env}::${wtId}`);

						let lcEntry = Object.values(_lifecycle?.worktrees || {}).find(x =>
							x && x.env === env && (x.worktreeId === wtId || x.worktreePath === wtPath || (x.worktreeSlug && x.worktreeSlug === wtName))
						) || null;
						candidates.push({
							env,
							worktreeId: wtId,
							worktreeSlug: wtName,
							worktreePath: wtPath,
							branch: String(w.branch || '').replace(/^refs\/heads\//, ''),
							repoId: String(w.repoId || lcEntry?.repoId || ''),
							lcEntry,
						});
					}
				}

				for (let cand of candidates) {
					let slugLower = cand.worktreeSlug.toLowerCase();
					let matchedPlans = planNodes.filter(n => n.worktree && String(n.worktree).trim().toLowerCase() === slugLower);
					if (cand.lcEntry?.planIds?.length) {
						for (let pid of cand.lcEntry.planIds) {
							let pn = planById.get(pid);
							if (pn && !matchedPlans.some(x => x.id === pn.id)) matchedPlans.push(pn);
						}
					}
					let nonDonePlans = matchedPlans.filter(n => n.status !== 'done');
					let parentComplete = cand.lcEntry?.parentPlanId ? isParentBlockComplete(store, cand.lcEntry.parentPlanId) : false;

					if (nonDonePlans.length > 0) {
						report.worktrees.activeSkipped.push({
							env: cand.env,
							worktreeSlug: cand.worktreeSlug,
							reason: `${nonDonePlans.length} 个关联 Plan 卡片未完成`,
							planIds: nonDonePlans.map(n => n.id),
						});
						continue;
					}
					let hasKnownDonePlan = matchedPlans.length > 0 || (cand.lcEntry?.createdByMind && (parentComplete || (cand.lcEntry.planIds || []).length > 0));
					if (!hasKnownDonePlan) {
						report.worktrees.untrackedCandidates.push({
							env: cand.env,
							worktreeId: cand.worktreeId,
							worktreeSlug: cand.worktreeSlug,
							worktreePath: cand.worktreePath,
							branch: cand.branch,
							reason: '当前活跃 Plan 中无关联卡片（历史遗留或手工创建；传 --include-untracked 可安全尝试清理）',
						});
						if (!includeUntrackedWorktrees) continue;
					}

					// Cooldown after previous dirty_blocked (6h) during background auto-GC
					if (!dryRun && cand.lcEntry?.gcState === 'dirty_blocked' && cand.lcEntry.lastGcAt) {
						if ((now - Date.parse(cand.lcEntry.lastGcAt)) < 6 * 3600 * 1000) {
							report.worktrees.dirtyBlocked.push({
								env: cand.env,
								worktreeSlug: cand.worktreeSlug,
								reason: cand.lcEntry.lastGcNote || 'dirty_blocked (cooldown)',
							});
							continue;
						}
					}

					// Gate 2: Check for active Orca sessions inside this worktree
					let activeSessions = [];
					try {
						let alRes = await runOrca(['agent', 'list', '--worktree', `id:${cand.worktreeId}`, '--json'], { env: cand.env, timeoutMs: 10000 });
						let agents = alRes?.result?.agents || alRes?.result?.items || [];
						activeSessions = agents.filter(a => ['working', 'running', 'waiting', 'blocked'].includes(String(a.state || '').toLowerCase()));
					}
					catch (_) {}
					if (activeSessions.length > 0) {
						report.worktrees.activeSkipped.push({
							env: cand.env,
							worktreeSlug: cand.worktreeSlug,
							reason: `内部仍有 ${activeSessions.length} 个活跃会话`,
						});
						continue;
					}

					report.worktrees.eligible.push({
						env: cand.env,
						worktreeId: cand.worktreeId,
						worktreeSlug: cand.worktreeSlug,
						worktreePath: cand.worktreePath,
						branch: cand.branch,
						completedPlans: matchedPlans.map(n => n.id),
					});

					if (dryRun) continue;

					// Gate 3: Safe Orca native removal (NEVER --force; --delete-branch only deletes proven-merged branches)
					try {
						let rmRes = await runOrca(
							['worktree', 'rm', '--worktree', `id:${cand.worktreeId}`, '--delete-branch', '--json'],
							{ env: cand.env, timeoutMs: 25000 }
						);
						let wtKey = lifecycleWorktreeKey(cand.env, cand.repoId, cand.worktreeSlug);
						_lifecycle.worktrees[wtKey] = {
							...(cand.lcEntry || {}),
							env: cand.env,
							repoId: cand.repoId,
							worktreeId: cand.worktreeId,
							worktreeSlug: cand.worktreeSlug,
							worktreePath: cand.worktreePath,
							gcState: 'removed',
							removedAt: nowIso,
							lastGcAt: nowIso,
							lastGcNote: `branchDeleteOutcome=${rmRes?.result?.branchDeleteOutcome || 'unknown'}`,
						};
						// Also close any lifecycle tabs & sticky sessions owned by this removed worktree
						for (let [sid, tab] of Object.entries(_lifecycle.tabs || {})) {
							if (tab && tab.worktreeId === cand.worktreeId && tab.gcState !== 'closed') {
								tab.gcState = 'closed';
								tab.lastGcAt = nowIso;
								tab.lastGcNote = 'closed with removed worktree';
								await removeStickySessionById(sid, 'worktree-removed');
							}
						}
						report.worktrees.removed.push({
							env: cand.env,
							worktreeSlug: cand.worktreeSlug,
							branchDeleted: !!rmRes?.result?.branchDeleted,
							branchDeleteOutcome: rmRes?.result?.branchDeleteOutcome || '',
						});
					}
					catch (rmErr) {
						let msg = String(rmErr?.message || rmErr).slice(0, 260);
						let wtKey = lifecycleWorktreeKey(cand.env, cand.repoId, cand.worktreeSlug);
						_lifecycle.worktrees[wtKey] = {
							...(cand.lcEntry || {}),
							env: cand.env,
							repoId: cand.repoId,
							worktreeId: cand.worktreeId,
							worktreeSlug: cand.worktreeSlug,
							worktreePath: cand.worktreePath,
							gcState: 'dirty_blocked',
							lastGcAt: nowIso,
							lastGcNote: msg,
						};
						report.worktrees.dirtyBlocked.push({
							env: cand.env,
							worktreeSlug: cand.worktreeSlug,
							reason: msg,
						});
					}
				}
			}

			// ---- Part B: Scene-Stratified Chat Tab GC (24h PDF Protect + 72h Orphan PDF Fallback) ----
			if (includeTabs) {
				// Seed lifecycle.tabs from any existing recent runs with orcaSessionId not yet tracked
				for (let r of (_runs || []).slice(0, 60)) {
					if (!r.orcaSessionId || _lifecycle.tabs[r.orcaSessionId]) continue;
					let isPdf = r.preset === 'pdf-revise' || r.preset === 'pdf-discuss' || r.kind === 'doc';
					let isOrphan = isPdf && !r.planId;
					let baseMs = Date.parse(r.updatedAt || r.startedAt || '') || now;
					_lifecycle.tabs[r.orcaSessionId] = {
						env: r.env || '1002',
						orcaSessionId: r.orcaSessionId,
						runId: r.runId || '',
						kind: r.preset || 'pdf-revise',
						scope: isOrphan ? 'orphan_pdf' : 'plan_bound',
						planId: r.planId || '',
						parentPlanId: '',
						seriesId: r.seriesId || '',
						docKey: r.attachmentKey || r.docKey || '',
						worktreeId: r.worktreeId || '',
						worktreeSlug: r.worktreeSlug || '',
						title: r.title || r.docTitle || '',
						createdAt: r.startedAt || nowIso,
						lastActivityAt: r.updatedAt || r.startedAt || nowIso,
						protectUntil: new Date(baseMs + (isPdf ? pdfProtectMs : planCooldownMs)).toISOString(),
						reclaimAfter: isOrphan ? new Date(baseMs + orphanReclaimMs).toISOString() : '',
						gcState: r.autoCloseState === 'already_closed' || r.autoCloseState === 'closed' ? 'closed' : (isPdf ? 'protected_24h' : 'active'),
						lastGcNote: '',
					};
				}

				for (let [sid, tab] of Object.entries(_lifecycle.tabs || {})) {
					if (!tab || ['closed', 'soft_reclaimed', 'removed'].includes(tab.gcState)) continue;
					let isPdf = tab.kind === 'pdf-revise' || tab.kind === 'pdf-discuss' || tab.scope === 'orphan_pdf';
					let lastMs = Date.parse(tab.lastActivityAt || tab.createdAt || '') || now;
					let ageMs = Math.max(0, now - lastMs);
					let protectMs = Date.parse(tab.protectUntil || '') || (lastMs + (isPdf ? pdfProtectMs : planCooldownMs));

					// Hard 24h ironclad protection for ALL PDF annotation tabs
					if (isPdf && (now < protectMs || ageMs < pdfProtectMs)) {
						let remH = Math.ceil(Math.max(protectMs - now, pdfProtectMs - ageMs) / 3600000);
						tab.gcState = 'protected_24h';
						report.tabs.protected24h.push({
							orcaSessionId: sid,
							env: tab.env,
							title: tab.title,
							scope: tab.scope,
							remainingProtectHours: remH,
						});
						continue;
					}

					// Determine eligibility by scenario
					let eligibleReason = '';
					if (tab.scope === 'orphan_pdf' || !tab.planId) {
						let reclaimAtMs = Date.parse(tab.reclaimAfter || '') || (lastMs + orphanReclaimMs);
						if (now >= reclaimAtMs && ageMs >= orphanReclaimMs) {
							eligibleReason = `孤立 PDF 已连续静默超过 ${report.policy.orphanPdfReclaimHours}h`;
						}
						else {
							report.tabs.stillActive.push({
								orcaSessionId: sid,
								env: tab.env,
								title: tab.title,
								reason: `孤立 PDF 距 3 天兜底回收还剩 ${Math.ceil((reclaimAtMs - now) / 3600000)}h`,
							});
							continue;
						}
					}
					else {
						let pn = planById.get(tab.planId);
						let planDone = !pn || pn.status === 'done';
						let parentDone = tab.parentPlanId ? isParentBlockComplete(store, tab.parentPlanId) : false;
						if (!planDone && !parentDone) {
							report.tabs.stillActive.push({
								orcaSessionId: sid,
								env: tab.env,
								title: tab.title,
								reason: `关联 Plan [${tab.planId}] 尚未完成`,
							});
							continue;
						}
						let neededCooldown = isPdf ? pdfProtectMs : planCooldownMs;
						if (ageMs < neededCooldown) {
							report.tabs.stillActive.push({
								orcaSessionId: sid,
								env: tab.env,
								title: tab.title,
								reason: `完工冷却中（剩余 ${Math.ceil((neededCooldown - ageMs) / 60000)} 分钟）`,
							});
							continue;
						}
						eligibleReason = isPdf
							? `Plan 已完成且已过 ${report.policy.pdfProtectHours}h 批注保护期`
							: `Plan 已完成且已过 ${report.policy.planExecCooldownHours}h 冷却期`;
					}

					report.tabs.eligible.push({
						orcaSessionId: sid,
						env: tab.env,
						title: tab.title,
						kind: tab.kind,
						scope: tab.scope,
						reason: eligibleReason,
					});

					if (dryRun) continue;

					// Execute reclaim on eligible tab
					try {
						let showRes = await runOrca(['agent', 'show', `orca_session_id:${sid}`, '--json'], { env: tab.env, timeoutMs: 8000 });
						let places = showRes?.result?.places || [];
						let linkedRun = (_runs || []).find(r => r.orcaSessionId === sid) || null;
						if (!places.length) {
							if (isPdf && linkedRun) await recordDocMemorySnapshot(linkedRun, { reason: 'gc-already-closed' });
							await removeStickySessionById(sid, 'gc-already-closed');
							tab.gcState = 'closed';
							tab.lastGcAt = nowIso;
							tab.lastGcNote = `${eligibleReason}（桌面端已关闭）`;
							if (linkedRun) {
								linkedRun.autoCloseState = 'already_closed';
								linkedRun.autoClosedAt = nowIso;
							}
							report.tabs.closed.push({ orcaSessionId: sid, title: tab.title, outcome: 'already_closed' });
							continue;
						}
						let remoteState = String(places[0]?.state || '').toLowerCase();
						if (['working', 'running', 'waiting', 'blocked'].includes(remoteState)) {
							tab.protectUntil = new Date(now + 2 * 3600 * 1000).toISOString();
							tab.lastGcAt = nowIso;
							tab.lastGcNote = `deferred (${remoteState})`;
							report.tabs.deferredWorking.push({ orcaSessionId: sid, title: tab.title, remoteState });
							continue;
						}
						// Capture carryover memory before releasing sticky session
						if (isPdf && linkedRun) {
							if (places[0]?.lastAssistantMessage && !linkedRun.lastMessage) {
								linkedRun.lastMessage = String(places[0].lastAssistantMessage).slice(0, 600);
							}
							await recordDocMemorySnapshot(linkedRun, { reason: 'gc-reclaim' });
						}
						await removeStickySessionById(sid, 'gc-reclaim');
						// Attempt native `orca chat close` (works seamlessly once Orca CLI adds it)
						try {
							await runOrca(['chat', 'close', '--session', sid, '--json'], { env: tab.env, timeoutMs: 10000 });
							tab.gcState = 'closed';
							tab.lastGcAt = nowIso;
							tab.lastGcNote = `${eligibleReason}（已自动关闭 Tab）`;
							if (linkedRun) {
								linkedRun.autoCloseState = 'closed';
								linkedRun.autoClosedAt = nowIso;
							}
							report.tabs.closed.push({ orcaSessionId: sid, title: tab.title, outcome: 'closed' });
						}
						catch (closeErr) {
							let cmsg = String(closeErr?.message || '');
							if (/unknown command|invalid_argument/i.test(cmsg)) {
								tab.gcState = 'soft_reclaimed';
								tab.lastGcAt = nowIso;
								tab.lastGcNote = `${eligibleReason}（已软回收映射与记忆；Orca CLI 暂不支持 chat close，可在桌面端随手关闭）`;
								if (linkedRun) {
									linkedRun.autoCloseState = 'cli_unsupported';
									linkedRun.autoClosedAt = nowIso;
								}
								report.tabs.softReclaimed.push({ orcaSessionId: sid, title: tab.title, reason: eligibleReason });
							}
							else {
								throw closeErr;
							}
						}
					}
					catch (err) {
						tab.lastGcAt = nowIso;
						tab.lastGcNote = `retry_later: ${err?.message || err}`;
					}
				}
			}

			if (!dryRun) {
				await persistLifecycle();
				await persistRuns();
				if (report.worktrees.removed.length > 0) {
					showToast(`🧹 已自动回收 ${report.worktrees.removed.length} 个已完工 Worktree 及其对话标签`, 'ok', 4000);
				}
			}
			return report;
		}
		finally {
			if (!dryRun) {
				_autoCloseInFlight = false;
				scheduleNextAutoCloseCheck();
			}
		}
	}

	async function sweepAutoCloseTabs() {
		return sweepLifecycleGc({ dryRun: false, includeWorktrees: _config?.ui?.worktreeAutoPrune !== false, includeTabs: true });
	}

	async function getLifecycleSummary() {
		await ensureLoaded();
		return {
			ok: true,
			policy: {
				pdfProtectHours: Number(_config?.ui?.pdfProtectHours ?? 24),
				orphanPdfReclaimHours: Number(_config?.ui?.orphanPdfReclaimHours ?? 72),
				planExecCooldownHours: Number(_config?.ui?.planExecCooldownHours ?? 2),
				worktreeAutoPrune: _config?.ui?.worktreeAutoPrune !== false,
			},
			worktrees: Object.values(_lifecycle?.worktrees || {}),
			tabs: Object.values(_lifecycle?.tabs || {}),
		};
	}

	async function getDocMemory({ docKey = '', seriesId = '' } = {}) {
		await ensureLoaded();
		let cleanDoc = String(docKey || '').trim();
		let cleanSeries = String(seriesId || '').trim();
		if (cleanDoc && !cleanSeries) {
			try {
				let info = await inspectDocument(cleanDoc);
				if (info?.seriesId) cleanSeries = info.seriesId;
			}
			catch (_) {}
		}
		if (cleanDoc || cleanSeries) {
			let mKey = docMemoryKey({ seriesId: cleanSeries, docKey: cleanDoc });
			let entry = (mKey && _docMemory?.series?.[mKey])
				|| Object.values(_docMemory?.series || {}).find(s =>
					(cleanSeries && s.seriesId === cleanSeries)
					|| (cleanDoc && (s.docKey === cleanDoc || (s.rounds || []).some(r => r.newDocKey === cleanDoc || r.oldDocKey === cleanDoc)))
				)
				|| null;
			return {
				ok: true,
				found: Boolean(entry),
				memory: entry,
				carryoverPreview: buildCarryoverContextForDoc({ seriesId: cleanSeries, docKey: cleanDoc }),
			};
		}
		let all = Object.values(_docMemory?.series || {}).sort((a, b) =>
			String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
		);
		return {
			ok: true,
			count: all.length,
			series: all,
		};
	}

	// ---- View-Scoped Focus Async Status Poller (Zero Full-Scan, Zero Idle CPU) ----

	function getCurrentFocusScope() {
		try {
			if (window.ZoteroMindPlanView?.isOpen) {
				return { view: 'plan', key: 'plan' };
			}
			if (window.ZoteroMindGraphView?.isOpen) {
				return { view: 'other', key: 'other' };
			}
			let selID = window.Zotero_Tabs?.selectedID;
			if (selID && selID !== 'zotero-pane' && Zotero.Reader?.getByTabID) {
				let reader = Zotero.Reader.getByTabID(selID);
				let docKey = reader?._item?.key || '';
				if (docKey) {
					return { view: 'reader', docKey, key: `reader:${docKey}` };
				}
			}
		}
		catch (_) {}
		return { view: 'other', key: 'other' };
	}

	function getFocusScopedActiveRuns(scope = null) {
		if (!_runs || !_runs.length) return [];
		let s = scope || getCurrentFocusScope();
		if (s.view === 'reader' && s.docKey) {
			let cached = _docMetaCache.get(s.docKey) || null;
			let linkedPlanIds = new Set();
			if (cached?.planId) linkedPlanIds.add(cached.planId);
			// Also check loaded ZoteroMindPlan store synchronously if available
			try {
				let store = window.ZoteroMindPlan?.getCachedState?.();
				if (store?.nodes) {
					for (let n of store.nodes) {
						if (Array.isArray(n.docs) && n.docs.some(d => d.key === s.docKey)) {
							linkedPlanIds.add(n.id);
						}
					}
				}
			}
			catch (_) {}
			let seriesId = cached?.seriesId || '';
			return _runs.filter(r => {
				if (!ACTIVE_STATES.has(r.state)) return false;
				if (r.preset === 'pdf-revise') return true;
				if (r.docKey === s.docKey || r.attachmentKey === s.docKey) return true;
				if (seriesId && r.seriesId && r.seriesId === seriesId) return true;
				if (r.planId && linkedPlanIds.has(r.planId)) return true;
				return false;
			});
		}
		if (s.view === 'plan') {
			return _runs.filter(r => ACTIVE_STATES.has(r.state) && (r.kind === 'plan' || r.preset === 'pdf-revise' || Boolean(r.planId)));
		}
		// Library root / Graph / other views: only track active background pdf-revise runs (so they auto-return when done); zero timers otherwise!
		return _runs.filter(r => ACTIVE_STATES.has(r.state) && r.preset === 'pdf-revise');
	}

	function computeNextPollDelayMs(activeRuns) {
		if (!activeRuns.length) return 0;
		if (typeof document !== 'undefined' && document.hidden) return 0;
		if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) {
			return 45000;
		}
		let now = Date.now();
		let minAgeMs = Infinity;
		for (let r of activeRuns) {
			let age = Math.max(0, now - Date.parse(r.startedAt || r.updatedAt || now));
			if (age < minAgeMs) minAgeMs = age;
		}
		if (minAgeMs < 30 * 1000) return 5000;
		if (minAgeMs < 3 * 60 * 1000) return 10000;
		return 20000;
	}

	function clearPollTimer() {
		if (_pollTimer) {
			clearTimeout(_pollTimer);
			_pollTimer = null;
		}
	}

	function scheduleNextPollIfNeeded() {
		clearPollTimer();
		if (typeof document !== 'undefined' && document.hidden) return;
		let scope = getCurrentFocusScope();
		let active = getFocusScopedActiveRuns(scope);
		if (!active.length) return; // Zero timers, zero CPU when current view has no active runs!
		let delay = computeNextPollDelayMs(active);
		if (!delay) return;
		_pollTimer = setTimeout(() => {
			_pollTimer = null;
			void syncActiveRuns({ focusOnly: true }).finally(() => scheduleNextPollIfNeeded());
		}, delay);
	}

	function onFocusChanged(explicitScope = null) {
		let scope = explicitScope?.view
			? { ...explicitScope, key: explicitScope.view === 'reader' ? `reader:${explicitScope.docKey || ''}` : explicitScope.view }
			: getCurrentFocusScope();
		let changed = scope.key !== _lastFocusKey;
		_lastFocusKey = scope.key;
		clearPollTimer();
		if (typeof document !== 'undefined' && document.hidden) return;
		let active = getFocusScopedActiveRuns(scope);
		if (!active.length) return;
		if (changed) {
			void syncActiveRuns({ focusOnly: true }).finally(() => scheduleNextPollIfNeeded());
		}
		else {
			scheduleNextPollIfNeeded();
		}
	}

	function inferWaitingInput(lastMsg) {
		let s = String(lastMsg || '').trim();
		if (!s) return false;
		let tail = s.slice(-160);
		return /[？?]\s*$/.test(tail) && /(请确认|是否|需要你|你更倾向|请选择|哪一种|要不要|等待你)/.test(tail);
	}

	function buildPlanNodeMap(store) {
		let map = new Map();
		for (let n of (store?.nodes || [])) {
			if (n?.id) map.set(n.id, n);
		}
		return map;
	}

	function normalizeWorktreeKey(wt) {
		return String(wt || '').trim().toLowerCase();
	}

	function isRunSupersededByPlanDone(r, planNodeMap = null) {
		if (!r) return false;
		if (r.userReopenedAfterDone) return false;
		if (r.closedByPlanDone) return true;
		if (!r.planId || !planNodeMap) return false;
		let node = planNodeMap.get(r.planId);
		if (!node || node.status !== 'done') return false;
		// For plan execution runs, a `done` Plan node always supersedes active Orca run states
		if (r.kind === 'plan' || r.preset === 'plan-execute' || r.preset === 'pdf-to-code' || r.preset === 'action-brief-pdf') {
			return true;
		}
		// For doc-level runs (pdf-revise / pdf-discuss), only if the linked Plan became done after this run started
		let nodeTs = Date.parse(node.completedAt || node.updatedAt || '');
		let runTs = Date.parse(r.startedAt || '');
		if (Number.isFinite(nodeTs) && Number.isFinite(runTs) && nodeTs >= runTs) {
			return true;
		}
		return false;
	}

	async function reconcileRunsWithPlanStore(store = null, { persist = true, syncNodes = true } = {}) {
		await ensureLoaded();
		if (!store && window.ZoteroMindPlan) {
			try {
				store = await ZoteroMindPlan.ensureLoaded();
			}
			catch (_) {
				store = window.ZoteroMindPlan.getCachedState?.() || null;
			}
		}
		if (!store?.nodes?.length || !_runs?.length) {
			return { reconciledRuns: [], freedWorktrees: [] };
		}
		let planNodeMap = buildPlanNodeMap(store);
		let nowIso = new Date().toISOString();
		let reconciledRuns = [];
		let freedWorktreeSet = new Set();
		for (let r of _runs) {
			if (!ACTIVE_STATES.has(r.state)) continue;
			if (!isRunSupersededByPlanDone(r, planNodeMap)) continue;
			let dn = r.planId ? planNodeMap.get(r.planId) : null;
			r.state = 'done';
			r.closedByPlanDone = true;
			if (!r.closedAt) r.closedAt = nowIso;
			if (!r.lastMessage) {
				r.lastMessage = `已完成并回写 Plan（${dn?.deliverable || dn?.title || r.planId}）`;
			}
			r.updatedAt = nowIso;
			reconciledRuns.push(r);
			let wtKey = normalizeWorktreeKey(r.worktreeSlug || dn?.worktree || '');
			if (wtKey) freedWorktreeSet.add(wtKey);
		}
		if (reconciledRuns.length) {
			if (persist) await persistRuns();
			if (syncNodes) {
				for (let r of reconciledRuns) {
					await syncRunToPlanNode(r);
				}
			}
			emitStateChange({ reason: 'reconcile-plan-done', changed: reconciledRuns });
			scheduleNextPollIfNeeded();
		}
		return { reconciledRuns, freedWorktrees: Array.from(freedWorktreeSet) };
	}

	function collectBusyWorktrees(store, { excludePlanIds = null } = {}) {
		let excluded = excludePlanIds instanceof Set
			? excludePlanIds
			: new Set(Array.isArray(excludePlanIds) ? excludePlanIds : []);
		let planNodeMap = buildPlanNodeMap(store);
		let busy = new Set();

		for (let wk of _relayInFlightWorktrees) {
			if (wk) busy.add(wk);
		}
		for (let n of (store?.nodes || [])) {
			if (n.status === 'in_progress' && !excluded.has(n.id) && n.worktree) {
				let wk = normalizeWorktreeKey(n.worktree);
				if (wk) busy.add(wk);
			}
		}
		for (let r of getActiveRuns()) {
			let wk = normalizeWorktreeKey(r.worktreeSlug);
			if (!wk) continue;
			if (r.planId) {
				if (excluded.has(r.planId)) continue;
				if (isRunSupersededByPlanDone(r, planNodeMap)) continue;
				let owner = planNodeMap.get(r.planId);
				// A done, paused, or deleted Plan node must never keep its worktree locked via a lingering run
				if (!owner || owner.status === 'done' || owner.status === 'paused') continue;
			}
			busy.add(wk);
		}
		return busy;
	}

	function queueDeferredWorktreeNode(wtKey, nextNode, triggerPlanIds = [], reason = 'worktree_busy') {
		let wk = normalizeWorktreeKey(wtKey || nextNode?.worktree);
		if (!wk || !nextNode?.id) return;
		if (!_deferredWorktreeRelay.has(wk)) {
			_deferredWorktreeRelay.set(wk, new Map());
		}
		let bucket = _deferredWorktreeRelay.get(wk);
		let prev = bucket.get(nextNode.id);
		let mergedTriggers = Array.from(new Set([
			...(prev?.triggerPlanIds || []),
			...(Array.isArray(triggerPlanIds) ? triggerPlanIds : []),
		].filter(Boolean)));
		bucket.set(nextNode.id, {
			planId: nextNode.id,
			title: nextNode.title || prev?.title || '',
			worktree: nextNode.worktree || prev?.worktree || wk,
			triggerPlanIds: mergedTriggers,
			ts: prev?.ts || new Date().toISOString(),
			reason,
		});
	}

	function removeDeferredWorktreeNode(planId) {
		if (!planId || !_deferredWorktreeRelay.size) return;
		for (let [wk, bucket] of Array.from(_deferredWorktreeRelay.entries())) {
			if (bucket.delete(planId) && bucket.size === 0) {
				_deferredWorktreeRelay.delete(wk);
			}
		}
	}

	function snapshotDeferredWorktrees() {
		let out = {};
		for (let [wk, bucket] of _deferredWorktreeRelay.entries()) {
			if (!bucket.size) continue;
			out[wk] = Array.from(bucket.values()).map(item => ({ ...item }));
		}
		return out;
	}

	function applyRemoteAgentSnapshot(r, match, { planNodeMap = null } = {}) {
		// Plan-done supremacy: once a Plan node is marked `done`, a lingering Orca turn (still emitting
		// its closing summary in `working` state) must NEVER regress `r.state` from `done` back to `working`.
		if (isRunSupersededByPlanDone(r, planNodeMap)) {
			let nowIso = new Date().toISOString();
			let changed = false;
			if (!r.closedByPlanDone) {
				r.closedByPlanDone = true;
				if (!r.closedAt) r.closedAt = nowIso;
			}
			if (ACTIVE_STATES.has(r.state)) {
				r.state = 'done';
				r.updatedAt = nowIso;
				changed = true;
			}
			let remoteState = String(match?.state || '').toLowerCase();
			let nextMsg = String(match?.lastAssistantMessage || '').slice(0, 600);
			if (nextMsg && (remoteState === 'done' || remoteState === 'idle') && nextMsg !== r.lastMessage) {
				r.lastMessage = nextMsg;
				r.updatedAt = nowIso;
				changed = true;
			}
			return changed;
		}
		if (!match) {
			let age = Date.now() - Date.parse(r.updatedAt || r.startedAt || Date.now());
			if (age > 60000 && r.state !== 'stale') {
				r.state = 'stale';
				r.updatedAt = new Date().toISOString();
				return true;
			}
			return false;
		}
		let remoteState = String(match.state || '').toLowerCase();
		let nextState = r.state;
		if (remoteState === 'working' || remoteState === 'running') {
			nextState = 'working';
		}
		else if (remoteState === 'done' || remoteState === 'idle') {
			nextState = inferWaitingInput(match.lastAssistantMessage) ? 'waiting_input' : 'done';
		}
		else if (remoteState === 'error' || remoteState === 'failed') {
			nextState = 'error';
		}
		let nextMsg = String(match.lastAssistantMessage || '').slice(0, 600);
		if (nextState !== r.state || nextMsg !== r.lastMessage) {
			let prevState = r.state;
			r.state = nextState;
			r.lastMessage = nextMsg;
			if (r.preset === 'pdf-revise' && nextState === 'done' && prevState !== 'done') {
				r.justRevised = true;
				r.reopenedToWaiting = true;
				void recordDocMemorySnapshot(r, { reason: 'poll-done' });
			}
			if (match.title && !r.title) r.title = match.title;
			r.updatedAt = new Date().toISOString();
			return true;
		}
		return false;
	}

	async function syncActiveRuns({ env = null, runId = null, focusOnly = false } = {}) {
		await ensureLoaded();
		let ownsPollLock = !runId;
		if (_pollingInFlight && ownsPollLock) return { ok: true, skipped: true };
		if (ownsPollLock) _pollingInFlight = true;
		let changed = [];
		let freedWorktrees = new Set();
		try {
			// 0. Reconcile any runs whose owning Plan node is already `done` BEFORE querying Orca
			let reconciled = await reconcileRunsWithPlanStore();
			for (let wk of reconciled.freedWorktrees) freedWorktrees.add(wk);

			let scope = focusOnly ? getCurrentFocusScope() : null;
			let targets = runId
				? _runs.filter(r => r.runId === runId || r.orcaSessionId === runId)
				: (focusOnly ? getFocusScopedActiveRuns(scope) : getActiveRuns());
			if (env) targets = targets.filter(r => r.env === env);

			// Filter out runs already superseded by `plan-done` so we don't issue redundant `agent show` calls
			let preStore = window.ZoteroMindPlan?.getCachedState?.() || null;
			let prePlanMap = buildPlanNodeMap(preStore);
			let withSession = targets.filter(r => Boolean(r.orcaSessionId) && !(isRunSupersededByPlanDone(r, prePlanMap) && !ACTIVE_STATES.has(r.state)));

			let getFreshPlanNodeMap = () => {
				let st = window.ZoteroMindPlan?.getCachedState?.() || preStore;
				return buildPlanNodeMap(st);
			};

			// Single-target fast path for chat runs: query ONLY that single session via `agent show`!
			if (withSession.length === 1) {
				let r = withSession[0];
				let prevState = r.state;
				try {
					let res = await runOrca(['agent', 'show', `orca_session_id:${r.orcaSessionId}`, '--json'], { env: r.env, timeoutMs: 10000 });
					let places = res?.result?.places || [];
					let match = places[0] || null;
					// Re-read fresh planNodeMap AFTER awaiting subprocess in case `plan done` fired mid-flight!
					if (applyRemoteAgentSnapshot(r, match, { planNodeMap: getFreshPlanNodeMap() })) {
						changed.push(r);
						if (ACTIVE_STATES.has(prevState) && !ACTIVE_STATES.has(r.state) && r.worktreeSlug) {
							freedWorktrees.add(normalizeWorktreeKey(r.worktreeSlug));
						}
					}
				}
				catch (e) {
					Zotero.debug(`[MindOrca] agent show ${r.orcaSessionId} failed: ${e?.message || e}`);
				}
			}
			else if (withSession.length > 1) {
				// Multiple running chat nodes in Plan view: 1 coalesced `agent list` per active env
				let byEnv = new Map();
				for (let r of withSession) {
					if (!byEnv.has(r.env)) byEnv.set(r.env, []);
					byEnv.get(r.env).push(r);
				}
				for (let [envKey, envRuns] of byEnv.entries()) {
					try {
						let res = await runOrca(['agent', 'list', '--json'], { env: envKey, timeoutMs: 12000 });
						let agents = res?.result?.agents || [];
						let bySession = new Map(agents.map(a => [a.orcaSessionId, a]));
						let freshPlanMap = getFreshPlanNodeMap();
						for (let r of envRuns) {
							let prevState = r.state;
							if (applyRemoteAgentSnapshot(r, bySession.get(r.orcaSessionId) || null, { planNodeMap: freshPlanMap })) {
								changed.push(r);
								if (ACTIVE_STATES.has(prevState) && !ACTIVE_STATES.has(r.state) && r.worktreeSlug) {
									freedWorktrees.add(normalizeWorktreeKey(r.worktreeSlug));
								}
							}
						}
					}
					catch (e) {
						Zotero.debug(`[MindOrca] poll env ${envKey} failed: ${e?.message || e}`);
					}
				}
			}

			let totalChecked = withSession.length;
			if (changed.length) {
				await persistRuns();
				for (let r of changed) {
					if (r.preset === 'pdf-revise' && r.state === 'done' && r.justRevised) {
						if (r.replacedFromKey && r.attachmentKey && r.replacedFromKey !== r.attachmentKey) {
							await migratePlanDocsForReplacement(r.replacedFromKey, r.attachmentKey);
						}
						let t = r.docTitle || r.title || r.attachmentKey || '';
						if (t) showToast(`《${t.slice(0, 28)}》已修订完成，已放回「等待处理」`, 'ok', 4200);
					}
					await syncRunToPlanNode(r);
				}
				emitStateChange({ reason: 'poll', changed, scope: scope?.key || 'explicit' });
			}
			else if (focusOnly && totalChecked > 0) {
				// Keep elapsedMin fresh in the currently focused Reader / Plan view
				emitStateChange({ reason: 'tick', scope: scope?.key || 'focus' });
			}
			if (freedWorktrees.size > 0 && _deferredWorktreeRelay.size > 0) {
				void sweepDeferredWorktreeRelays({
					worktrees: Array.from(freedWorktrees),
					reason: 'run-completed',
				});
			}
			return {
				ok: true,
				checked: totalChecked,
				changedCount: changed.length + reconciled.reconciledRuns.length,
				reconciledCount: reconciled.reconciledRuns.length,
				runs: [...reconciled.reconciledRuns, ...changed],
			};
		}
		finally {
			if (ownsPollLock) _pollingInFlight = false;
			scheduleNextPollIfNeeded();
		}
	}

	function formatAutoRelayBrief(doneNodes, nextNode) {
		let lines = ['【Auto-Relay 自动接力触发】'];
		let doneIds = new Set(doneNodes.map(n => n.id));
		let directDone = Array.isArray(nextNode?.dependsOn)
			? doneNodes.filter(d => nextNode.dependsOn.includes(d.id))
			: doneNodes;
		let sources = directDone.length ? directDone : doneNodes;
		lines.push(`前置任务已完工并回写 Mind Plan（共 ${sources.length} 项），本卡片已自动解锁进入执行：`);
		for (let d of sources.slice(0, 5)) {
			let deliv = d.deliverable ? ` | 产物：${d.deliverable}` : '';
			let docStr = Array.isArray(d.docs) && d.docs.length
				? ` | 文档：${d.docs.map(x => `${x.key}《${x.title}》`).join(', ')}`
				: '';
			lines.push(`- [${d.id}] ${d.title}${deliv}${docStr}`);
		}
		let extraDocs = [];
		for (let d of sources) {
			for (let doc of (d.docs || [])) {
				if (doc?.key && !extraDocs.includes(doc.key)) extraDocs.push(doc.key);
			}
		}
		if (extraDocs.length) {
			lines.push(`请先通过 \`zmind --json ann list <key>\` 核对前置支撑文档批注（${extraDocs.slice(0, 4).join(', ')}）并严格落实 DoD；完工后仅回写本卡 \`zmind plan done ${nextNode?.id || ''}\`，严禁越过任何下游 humanGate 门禁。`);
		}
		else {
			lines.push(`请严格按本卡片 DoD 执行；完工后第一时间回写交付物并执行 \`zmind plan done ${nextNode?.id || ''}\`，严禁越过任何下游 humanGate 门禁。`);
		}
		void doneIds;
		return lines.join('\n');
	}

	function recordRelayHistory(entry) {
		_relayHistory.unshift(entry);
		if (_relayHistory.length > MAX_RELAY_HISTORY) {
			_relayHistory.length = MAX_RELAY_HISTORY;
		}
	}

	function extractCandidateZoteroKeys(text) {
		let src = String(text || '');
		if (!src) return [];
		let found = [];
		let seen = new Set();
		const pushKey = (k) => {
			let key = String(k || '').trim().toUpperCase();
			if (!key || seen.has(key)) return;
			// Zotero item keys are 8 chars from [2-9A-HJ-NP-Z]
			if (!/^[2-9A-HJ-NP-Z]{8}$/.test(key)) return;
			seen.add(key);
			found.push(key);
		};
		// 1. Explicitly tagged Zotero/PDF/Document keys (highest signal)
		let taggedRe = /(?:Zotero(?:\s*Key)?|PDF(?:\s*Key)?|Key|文档)\s*[:：#]?\s*([2-9A-HJ-NP-Z]{8})\b/gi;
		let m;
		while ((m = taggedRe.exec(src)) !== null) {
			pushKey(m[1]);
		}
		// 2. Bare 8-char alphanumeric Zotero keys containing both at least one digit [2-9] and one letter [A-HJ-NP-Z]
		let bareRe = /\b([2-9A-HJ-NP-Z]{8})\b/g;
		while ((m = bareRe.exec(src)) !== null) {
			let tok = m[1];
			if (/[2-9]/.test(tok) && /[A-HJ-NP-Z]/.test(tok)) {
				pushKey(tok);
			}
		}
		return found;
	}

	async function resolveDeliverableDocEntry(key) {
		let cleanKey = String(key || '').trim().toUpperCase();
		if (!cleanKey || typeof Zotero === 'undefined' || !Zotero?.Items?.getByLibraryAndKeyAsync) return null;
		try {
			let libID = Zotero.Libraries.userLibraryID;
			let item = await Zotero.Items.getByLibraryAndKeyAsync(libID, cleanKey);
			if (!item || item.deleted) return null;
			let format = 'ITEM';
			let title = item.getField?.('title') || cleanKey;
			if (item.isAttachment?.()) {
				let ct = item.attachmentContentType || '';
				format = ct === 'application/pdf' || /\.pdf$/i.test(title) ? 'PDF' : (ct === 'application/epub+zip' ? 'EPUB' : 'FILE');
			}
			else if (item.isRegularItem?.()) {
				format = 'PDF';
			}
			else if (item.isNote?.()) {
				format = 'NOTE';
			}
			return { key: item.key, title, format, path: '' };
		}
		catch (_) {
			return null;
		}
	}

	async function collectInheritedGateDocs(store, gateNode, doneNodes) {
		let directDone = Array.isArray(gateNode?.dependsOn)
			? doneNodes.filter(d => gateNode.dependsOn.includes(d.id))
			: doneNodes;
		let sources = directDone.length ? directDone : doneNodes;
		let existingKeys = new Set((gateNode?.docs || []).map(d => d?.key).filter(Boolean));
		let toAdd = [];
		let queuedKeys = new Set();

		const enqueueDoc = (doc) => {
			if (!doc?.key || existingKeys.has(doc.key) || queuedKeys.has(doc.key)) return;
			queuedKeys.add(doc.key);
			toAdd.push({
				key: doc.key,
				title: String(doc.title || doc.key),
				format: String(doc.format || 'PDF'),
				path: String(doc.path || ''),
			});
		};

		// Priority 1: Zotero keys explicitly produced in upstream deliverable (verified in Zotero library!)
		for (let dn of sources) {
			let candidateKeys = extractCandidateZoteroKeys(dn?.deliverable || '');
			for (let k of candidateKeys) {
				if (existingKeys.has(k) || queuedKeys.has(k)) continue;
				let existingDocOnDone = (dn.docs || []).find(d => d?.key === k);
				if (existingDocOnDone) {
					enqueueDoc(existingDocOnDone);
					continue;
				}
				let resolved = await resolveDeliverableDocEntry(k);
				if (resolved) enqueueDoc(resolved);
			}
		}

		// Priority 2: Newly attached PDFs on upstream doneNodes.docs (favor docs not on parent/prereqs first)
		for (let dn of sources) {
			let parentDocKeys = new Set();
			if (dn.parentId && store?.nodes) {
				let pNode = store.nodes.find(n => n.id === dn.parentId);
				for (let pd of (pNode?.docs || [])) {
					if (pd?.key) parentDocKeys.add(pd.key);
				}
			}
			let freshDocs = (dn.docs || []).filter(d => d?.key && !parentDocKeys.has(d.key));
			let fallbackDocs = (dn.docs || []).filter(d => d?.key && parentDocKeys.has(d.key));
			for (let d of [...freshDocs, ...fallbackDocs]) {
				enqueueDoc(d);
			}
		}
		return toAdd;
	}

	function enqueueRelayTask(fn) {
		let next = _relayChain.then(() => fn());
		_relayChain = next.catch(() => {});
		return next;
	}

	async function handlePlanDoneAutoRelay(opts = {}) {
		if (opts?.dryRun) {
			return handlePlanDoneAutoRelayImpl(opts);
		}
		return enqueueRelayTask(() => handlePlanDoneAutoRelayImpl(opts));
	}

	async function handlePlanDoneAutoRelayImpl({
		newlyDoneIds = [],
		beforeReadyIds = null,
		beforeWaitingHumanIds = null,
		actor = 'cli',
		noAutoRelay = false,
		dryRun = false,
	} = {}) {
		await ensureLoaded();
		let doneIds = Array.from(new Set((Array.isArray(newlyDoneIds) ? newlyDoneIds : []).map(x => String(x || '').trim()).filter(Boolean)));
		if (!doneIds.length) {
			return { ok: true, skipped: true, reason: 'no_done_nodes', dispatched: [], stoppedAtGates: [], skippedConflicts: [] };
		}
		let doneIdSet = new Set(doneIds);
		let nowIso = new Date().toISOString();

		// 1. Mark active Orca runs for newly completed plans as `done` (with closedByPlanDone=true so in-flight
		//    `agent show` polls can never regress them back to `working`) AND self-heal any earlier done plans' zombie runs.
		let store = window.ZoteroMindPlan ? await ZoteroMindPlan.ensureLoaded() : null;
		let doneNodes = store
			? doneIds.map(id => store.nodes.find(n => n.id === id)).filter(Boolean)
			: [];
		let closedRuns = [];
		let freedWorktrees = new Set();
		for (let dn of doneNodes) {
			if (dn?.worktree) freedWorktrees.add(normalizeWorktreeKey(dn.worktree));
		}
		if (!dryRun) {
			for (let id of doneIds) removeDeferredWorktreeNode(id);
			// Immediately release persisted sticky session mappings for completed Plan nodes & their bound docs
			await removeStickySessionsForPlans(doneIds, 'plan-done');
			for (let r of _runs) {
				if (r.planId && doneIdSet.has(r.planId) && ACTIVE_STATES.has(r.state)) {
					let dn = doneNodes.find(n => n.id === r.planId);
					r.state = 'done';
					r.closedByPlanDone = true;
					r.closedAt = nowIso;
					if (!r.lastMessage) {
						r.lastMessage = `已完成并回写 Plan（${dn?.deliverable || dn?.title || r.planId}）`;
					}
					r.updatedAt = nowIso;
					closedRuns.push(r);
					if (r.worktreeSlug) freedWorktrees.add(normalizeWorktreeKey(r.worktreeSlug));
				}
			}
			if (closedRuns.length) {
				await persistRuns();
				for (let r of closedRuns) {
					await syncRunToPlanNode(r);
				}
				emitStateChange({ reason: 'plan-done', planIds: doneIds, changed: closedRuns });
				scheduleNextPollIfNeeded();
			}
			// Reconcile any previously completed Plan nodes whose runs stayed in active state
			if (store) {
				let rec = await reconcileRunsWithPlanStore(store);
				for (let rr of rec.reconciledRuns) closedRuns.push(rr);
				for (let wk of rec.freedWorktrees) freedWorktrees.add(wk);
			}
			// Trigger safe Worktree & Tab lifecycle GC in background (3-gate check, respects 24h PDF protection)
			schedulePlanDoneGc(4500);
		}

		if (!store || !window.ZoteroMindPlan) {
			return { ok: true, skipped: true, reason: 'plan_unavailable', closedRuns: closedRuns.map(r => r.runId), dispatched: [], stoppedAtGates: [], skippedConflicts: [] };
		}

		// 2. Recompute DAG execution readiness immediately (zero polling!)
		let afterExec = ZoteroMindPlan.getExecutionPlan();
		let beforeReadySet = Array.isArray(beforeReadyIds) ? new Set(beforeReadyIds) : null;
		let beforeWaitingSet = Array.isArray(beforeWaitingHumanIds) ? new Set(beforeWaitingHumanIds) : null;

		let dependsOnNewlyDone = (n) => Array.isArray(n?.dependsOn) && n.dependsOn.some(d => doneIdSet.has(d));

		// 2a. Hard-stop any newly unlocked humanGate nodes, auto-inherit upstream deliverable PDFs, and surface to 「等待处理」
		let stoppedAtGateNodes = (afterExec?.waitingHuman || []).filter((n) => {
			if (!n.humanGate && !n.execution?.isWaitingHuman) return false;
			if (beforeWaitingSet && beforeWaitingSet.has(n.id)) return false;
			return dependsOnNewlyDone(n);
		});
		let stoppedAtGates = [];
		for (let gateNode of stoppedAtGateNodes) {
			let inheritedDocs = await collectInheritedGateDocs(store, gateNode, doneNodes);
			if (inheritedDocs.length > 0 && !dryRun) {
				try {
					await ZoteroMindPlan.updateNode(gateNode.id, {
						addDocs: inheritedDocs,
					}, { origin: 'cli', actor: 'mind-orca-relay', immediatePersist: true });
				}
				catch (inheritErr) {
					Zotero.debug(`[MindOrca] Auto-inherit gate docs failed for ${gateNode.id}: ${inheritErr?.message || inheritErr}`);
				}
			}
			stoppedAtGates.push({
				id: gateNode.id,
				title: gateNode.title,
				humanGate: gateNode.humanGate || gateNode.execution?.humanGate || '',
				humanGateLabel: gateNode.execution?.humanGateLabel || '',
				schedule: gateNode.schedule || null,
				inheritedDocs: inheritedDocs.map(d => ({ key: d.key, title: d.title })),
			});
		}

		// 2b. Identify newly unlocked non-humanGate todo tasks
		let candidateReady = (afterExec?.ready || []).filter((n) => {
			if (n.status !== 'todo') return false;
			if (n.humanGate || n.execution?.isWaitingHuman || n.execution?.needsHuman) return false;
			if (beforeReadySet && beforeReadySet.has(n.id)) return false;
			return dependsOnNewlyDone(n);
		});

		// 2c. Also re-include any previously worktree-deferred ready tasks whose worktree was just freed!
		let candidateIdSet = new Set(candidateReady.map(n => n.id));
		let deferredSourcesByPlanId = new Map();
		if (freedWorktrees.size > 0 && _deferredWorktreeRelay.size > 0) {
			let readyById = new Map((afterExec?.ready || []).map(n => [n.id, n]));
			for (let wk of freedWorktrees) {
				let bucket = _deferredWorktreeRelay.get(wk);
				if (!bucket || !bucket.size) continue;
				for (let [pid, info] of Array.from(bucket.entries())) {
					let readyNode = readyById.get(pid);
					let currentNode = store.nodes.find(x => x.id === pid);
					if (!currentNode || currentNode.status !== 'todo' || currentNode.humanGate) {
						if (!dryRun) removeDeferredWorktreeNode(pid);
						continue;
					}
					if (!readyNode || readyNode.execution?.isWaitingHuman || readyNode.execution?.needsHuman) {
						continue;
					}
					if (!candidateIdSet.has(pid)) {
						candidateIdSet.add(pid);
						candidateReady.push(readyNode);
						deferredSourcesByPlanId.set(pid, info.triggerPlanIds || []);
					}
				}
			}
		}

		let relayEnabled = _config?.autoRelay?.enabled !== false;
		if (!relayEnabled || noAutoRelay) {
			let entry = {
				ts: nowIso,
				actor,
				triggerPlanIds: doneIds,
				dryRun: !!dryRun,
				reason: noAutoRelay ? 'opt_out' : 'disabled',
				closedRunIds: closedRuns.map(r => r.runId),
				candidateCount: candidateReady.length,
				dispatched: [],
				stoppedAtGates,
				skippedConflicts: [],
				skippedActive: [],
				errors: [],
			};
			if (!dryRun) {
				recordRelayHistory(entry);
				if (stoppedAtGates.length) {
					emitStateChange({ reason: 'auto-relay-gate', stoppedAtGates, triggerPlanIds: doneIds });
					if (_config?.autoRelay?.notifyOnHumanGate !== false) {
						showToast(`已到达人工门禁：${stoppedAtGates[0].title}（已进入「等待处理」）`, 'info', 4200);
					}
				}
			}
			return { ok: true, ...entry };
		}

		// 3. Guard same-worktree conflicts (only genuinely in_progress nodes / non-done active runs block a worktree!)
		let busyWorktrees = collectBusyWorktrees(store, { excludePlanIds: doneIdSet });

		let maxDispatch = Math.max(1, Number(_config?.autoRelay?.maxConcurrentDispatch || 6));
		let dispatched = [];
		let skippedConflicts = [];
		let skippedActive = [];
		let errors = [];

		for (let nextNode of candidateReady) {
			if (_relayInFlightPlanIds.has(nextNode.id) || findActiveRunFor({ kind: 'plan', preset: 'plan-execute', planId: nextNode.id })) {
				skippedActive.push({ id: nextNode.id, title: nextNode.title, reason: 'active_run_exists' });
				continue;
			}
			let wtKey = normalizeWorktreeKey(nextNode.worktree);
			if (wtKey && busyWorktrees.has(wtKey)) {
				skippedConflicts.push({ id: nextNode.id, title: nextNode.title, worktree: nextNode.worktree, reason: 'worktree_busy' });
				if (!dryRun) {
					let trigIds = deferredSourcesByPlanId.get(nextNode.id) || doneIds;
					queueDeferredWorktreeNode(wtKey, nextNode, trigIds, 'worktree_busy');
				}
				continue;
			}
			if (dispatched.length >= maxDispatch) {
				skippedConflicts.push({ id: nextNode.id, title: nextNode.title, worktree: nextNode.worktree || '', reason: 'max_concurrent_cap' });
				continue;
			}
			if (wtKey) busyWorktrees.add(wtKey);
			if (dryRun) {
				dispatched.push({
					planId: nextNode.id,
					title: nextNode.title,
					worktree: nextNode.worktree || '',
					dryRun: true,
				});
				continue;
			}
			_relayInFlightPlanIds.add(nextNode.id);
			if (wtKey) _relayInFlightWorktrees.add(wtKey);
			try {
				let extraDoneIds = deferredSourcesByPlanId.get(nextNode.id) || [];
				let briefDoneNodes = extraDoneIds.length
					? Array.from(new Map([
						...extraDoneIds.map(id => store.nodes.find(n => n.id === id)).filter(Boolean).map(n => [n.id, n]),
						...doneNodes.map(n => [n.id, n]),
					]).values())
					: doneNodes;
				let relayNote = formatAutoRelayBrief(briefDoneNodes, nextNode);
				let res = await trigger({
					kind: 'plan',
					planId: nextNode.id,
					preset: 'plan-execute',
					note: relayNote,
				});
				removeDeferredWorktreeNode(nextNode.id);
				dispatched.push({
					runId: res.run.runId,
					planId: nextNode.id,
					title: nextNode.title,
					env: res.run.env,
					repoName: res.run.repoName || '',
					worktree: nextNode.worktree || '',
					fromDeferredQueue: deferredSourcesByPlanId.has(nextNode.id) || undefined,
				});
			}
			catch (err) {
				if (err?.code === 'ACTIVE_RUN_EXISTS') {
					skippedActive.push({ id: nextNode.id, title: nextNode.title, reason: 'active_run_exists' });
					removeDeferredWorktreeNode(nextNode.id);
				}
				else {
					errors.push({ id: nextNode.id, title: nextNode.title, error: err?.message || String(err) });
					Zotero.debug(`[MindOrca] Auto-Relay trigger failed for ${nextNode.id}: ${err?.message || err}`);
				}
			}
			finally {
				_relayInFlightPlanIds.delete(nextNode.id);
				if (wtKey) _relayInFlightWorktrees.delete(wtKey);
			}
		}

		let entry = {
			ts: nowIso,
			actor,
			triggerPlanIds: doneIds,
			dryRun: !!dryRun,
			reason: dispatched.length ? 'dispatched' : (stoppedAtGates.length ? 'stopped_at_human_gate' : 'no_newly_unlocked'),
			closedRunIds: closedRuns.map(r => r.runId),
			candidateCount: candidateReady.length,
			dispatched,
			stoppedAtGates,
			skippedConflicts,
			skippedActive,
			errors,
		};

		if (!dryRun) {
			recordRelayHistory(entry);
			emitStateChange({ reason: 'auto-relay', ...entry });
			scheduleNextPollIfNeeded();
			if (dispatched.length > 0 && stoppedAtGates.length > 0) {
				showToast(`Auto-Relay 已接力 ${dispatched.length} 项下游任务；${stoppedAtGates.length} 项人工门禁已入「等待处理」`, 'ok', 4200);
			}
			else if (dispatched.length > 0) {
				showToast(`Auto-Relay 已自动接力拉起 ${dispatched.length} 项下游 Orca 任务`, 'ok', 3800);
			}
			else if (stoppedAtGates.length > 0 && _config?.autoRelay?.notifyOnHumanGate !== false) {
				showToast(`已到达人工门禁：${stoppedAtGates[0].title}（已进入「等待处理」）`, 'info', 4200);
			}
		}
		return { ok: true, ...entry };
	}

	async function sweepDeferredWorktreeRelays({ worktrees = [], reason = 'run-completed', actor = 'mind-orca-sweep' } = {}) {
		return enqueueRelayTask(async () => {
			await ensureLoaded();
			if (_config?.autoRelay?.enabled === false) {
				return { ok: true, skipped: true, reason: 'disabled', dispatched: [] };
			}
			if (!_deferredWorktreeRelay.size || !window.ZoteroMindPlan) {
				return { ok: true, skipped: true, reason: 'no_deferred_nodes', dispatched: [] };
			}
			let targetWts = (Array.isArray(worktrees) && worktrees.length)
				? Array.from(new Set(worktrees.map(normalizeWorktreeKey).filter(Boolean)))
				: Array.from(_deferredWorktreeRelay.keys());
			let store = await ZoteroMindPlan.ensureLoaded();
			await reconcileRunsWithPlanStore(store);
			let afterExec = ZoteroMindPlan.getExecutionPlan();
			let readyById = new Map((afterExec?.ready || []).map(n => [n.id, n]));
			let busyWorktrees = collectBusyWorktrees(store);
			let maxDispatch = Math.max(1, Number(_config?.autoRelay?.maxConcurrentDispatch || 6));

			let dispatched = [];
			let skippedConflicts = [];
			let errors = [];
			let nowIso = new Date().toISOString();

			for (let wk of targetWts) {
				let bucket = _deferredWorktreeRelay.get(wk);
				if (!bucket || !bucket.size) continue;
				if (busyWorktrees.has(wk)) continue;
				for (let [pid, info] of Array.from(bucket.entries())) {
					let currentNode = store.nodes.find(x => x.id === pid);
					if (!currentNode || currentNode.status !== 'todo' || currentNode.humanGate) {
						removeDeferredWorktreeNode(pid);
						continue;
					}
					let readyNode = readyById.get(pid);
					if (!readyNode || readyNode.execution?.isWaitingHuman || readyNode.execution?.needsHuman) {
						continue;
					}
					if (_relayInFlightPlanIds.has(pid) || findActiveRunFor({ kind: 'plan', preset: 'plan-execute', planId: pid })) {
						removeDeferredWorktreeNode(pid);
						continue;
					}
					if (dispatched.length >= maxDispatch) {
						skippedConflicts.push({ id: readyNode.id, title: readyNode.title, worktree: readyNode.worktree || wk, reason: 'max_concurrent_cap' });
						break;
					}
					busyWorktrees.add(wk);
					_relayInFlightPlanIds.add(pid);
					_relayInFlightWorktrees.add(wk);
					try {
						let doneNodes = (info.triggerPlanIds || [])
							.map(id => store.nodes.find(n => n.id === id))
							.filter(Boolean);
						let relayNote = formatAutoRelayBrief(doneNodes, readyNode);
						let res = await trigger({
							kind: 'plan',
							planId: readyNode.id,
							preset: 'plan-execute',
							note: relayNote,
						});
						removeDeferredWorktreeNode(pid);
						dispatched.push({
							runId: res.run.runId,
							planId: readyNode.id,
							title: readyNode.title,
							env: res.run.env,
							repoName: res.run.repoName || '',
							worktree: readyNode.worktree || wk,
							fromDeferredQueue: true,
						});
						// Only dispatch ONE task per freed worktree at a time!
						break;
					}
					catch (err) {
						if (err?.code === 'ACTIVE_RUN_EXISTS') {
							removeDeferredWorktreeNode(pid);
						}
						else {
							errors.push({ id: readyNode.id, title: readyNode.title, error: err?.message || String(err) });
							Zotero.debug(`[MindOrca] Deferred worktree sweep trigger failed for ${pid}: ${err?.message || err}`);
						}
					}
					finally {
						_relayInFlightPlanIds.delete(pid);
						_relayInFlightWorktrees.delete(wk);
					}
				}
			}

			if (dispatched.length || errors.length) {
				let entry = {
					ts: nowIso,
					actor,
					triggerPlanIds: [],
					dryRun: false,
					reason: dispatched.length ? 'deferred_worktree_resweep' : reason,
					closedRunIds: [],
					candidateCount: dispatched.length + skippedConflicts.length + errors.length,
					dispatched,
					stoppedAtGates: [],
					skippedConflicts,
					skippedActive: [],
					errors,
				};
				recordRelayHistory(entry);
				emitStateChange({ reason: 'auto-relay-deferred-sweep', ...entry });
				scheduleNextPollIfNeeded();
				if (dispatched.length > 0) {
					showToast(`Worktree 释放，Auto-Relay 已补扫接力 ${dispatched.length} 项延后任务`, 'ok', 3800);
				}
			}
			return { ok: true, reason, dispatched, skippedConflicts, errors };
		});
	}

	async function getAutoRelayStatus({ limit = 20 } = {}) {
		await ensureLoaded();
		return {
			ok: true,
			config: { ...(_config.autoRelay || defaultConfig().autoRelay) },
			inFlightPlanIds: Array.from(_relayInFlightPlanIds),
			deferredWorktrees: snapshotDeferredWorktrees(),
			history: _relayHistory.slice(0, Math.max(1, Math.min(MAX_RELAY_HISTORY, Number(limit) || 20))),
		};
	}

	async function dispatchWaveHeadless({ parentId = null, dryRun = false, note = '' } = {}) {
		await ensureLoaded();
		if (!window.ZoteroMindPlan) throw new Error('ZoteroMindPlan is unavailable.');
		let store = await ZoteroMindPlan.ensureLoaded();
		let resolvedParentId = parentId || null;
		if (resolvedParentId) {
			let pNode = findPlanNodeInStore(store, resolvedParentId);
			if (!pNode) throw new Error(`Plan node not found: ${resolvedParentId}`);
			resolvedParentId = pNode.id;
		}
		let exec = ZoteroMindPlan.getExecutionPlan({ parentId: resolvedParentId });
		if (!dryRun) {
			await reconcileRunsWithPlanStore(store);
		}
		let busyWorktrees = collectBusyWorktrees(store);

		let candidates = [];
		let skippedConflicts = [];
		let skippedActive = [];
		for (let n of (exec?.ready || [])) {
			if (n.status !== 'todo') continue;
			if (n.humanGate || n.execution?.isWaitingHuman || n.execution?.needsHuman) continue;
			if (findActiveRunFor({ kind: 'plan', preset: 'plan-execute', planId: n.id })) {
				skippedActive.push({ id: n.id, title: n.title, reason: 'active_run_exists' });
				continue;
			}
			let wk = n.worktree ? String(n.worktree).trim().toLowerCase() : '';
			if (wk && busyWorktrees.has(wk)) {
				skippedConflicts.push({ id: n.id, title: n.title, worktree: n.worktree, reason: 'worktree_busy' });
				continue;
			}
			if (wk) busyWorktrees.add(wk);
			candidates.push(n);
		}
		let waitingHuman = (exec?.waitingHuman || []).map(n => ({
			id: n.id,
			title: n.title,
			humanGate: n.humanGate || '',
			humanGateLabel: n.execution?.humanGateLabel || '',
		}));
		if (dryRun) {
			return {
				ok: true,
				dryRun: true,
				parentId: resolvedParentId,
				candidates: candidates.map(n => ({ id: n.id, title: n.title, worktree: n.worktree || '', parallelGroup: n.parallelGroup || '' })),
				skippedConflicts,
				skippedActive,
				waitingHuman,
			};
		}
		let dispatched = [];
		let errors = [];
		for (let n of candidates) {
			try {
				let res = await trigger({ kind: 'plan', planId: n.id, preset: 'plan-execute', note });
				dispatched.push({
					runId: res.run.runId,
					planId: n.id,
					title: n.title,
					env: res.run.env,
					repoName: res.run.repoName || '',
					worktree: n.worktree || '',
				});
			}
			catch (err) {
				errors.push({ id: n.id, title: n.title, error: err?.message || String(err) });
			}
		}
		return {
			ok: true,
			dryRun: false,
			parentId: resolvedParentId,
			dispatched,
			skippedConflicts,
			skippedActive,
			waitingHuman,
			errors,
		};
	}

	async function migratePlanDocsForReplacement(oldKey, newKey) {
		if (!oldKey || !newKey || oldKey === newKey || !window.ZoteroMindPlan) return 0;
		let count = 0;
		try {
			let store = await ZoteroMindPlan.ensureLoaded();
			let libID = Zotero.Libraries.userLibraryID;
			let newItem = await Zotero.Items.getByLibraryAndKeyAsync(libID, newKey).catch(() => null);
			let newTitle = newItem?.getDisplayTitle?.() || newItem?.getField?.('title') || '';
			for (let n of (store?.nodes || [])) {
				let hasDocRef = Array.isArray(n.docs) && n.docs.some(d => d?.key === oldKey);
				let hasSrsRef = n.srs?.docKey === oldKey;
				if (!hasDocRef && !hasSrsRef) continue;
				let patch = {};
				if (hasDocRef) {
					let nextDocs = [];
					let seen = new Set();
					for (let d of n.docs) {
						if (!d?.key) continue;
						if (d.key === oldKey) {
							if (!seen.has(newKey)) {
								seen.add(newKey);
								nextDocs.push({
									key: newKey,
									title: newTitle || d.title || newKey,
									format: d.format || 'PDF',
									path: d.path || '',
								});
							}
						}
						else if (!seen.has(d.key)) {
							seen.add(d.key);
							nextDocs.push(d);
						}
					}
					patch.docs = nextDocs;
				}
				if (hasSrsRef) {
					patch.srs = { ...n.srs, docKey: newKey };
				}
				await ZoteroMindPlan.updateNode(n.id, patch, { origin: 'cli', actor: 'mind-orca', immediatePersist: true });
				count++;
			}
		}
		catch (e) {
			Zotero.debug(`[MindOrca] migratePlanDocsForReplacement(${oldKey} -> ${newKey}) skipped: ${e?.message || e}`);
		}
		return count;
	}

	async function resolveLatestDocKey(docKey, { healPlanId = '' } = {}) {
		let key = String(docKey || '').trim();
		if (!key) return '';
		let origKey = key;
		let libID = Zotero.Libraries.userLibraryID;

		// 1. Follow in-memory replacement chain (oldKey -> newKey)
		let hops = 0;
		while (_replacedKeyMap.has(key) && hops++ < 8) {
			key = _replacedKeyMap.get(key);
		}

		// 2. Follow recent pdf-revise run replacement record if any
		for (let r of (_runs || [])) {
			if (r.replacedFromKey === key && r.attachmentKey && r.attachmentKey !== key) {
				key = r.attachmentKey;
				break;
			}
		}

		// 3. Check mind-sources/index.json series lineage for a newer live (non-deleted) PDF version!
		try {
			let idxPath = PathUtils.join(Zotero.DataDirectory.dir, 'mind-sources', 'index.json');
			if (await IOUtils.exists(idxPath)) {
				let idx = JSON.parse(await IOUtils.readUTF8(idxPath));
				let hit = idx?.byItem?.[key] || idx?.byItem?.[origKey];
				let series = hit?.seriesId ? idx?.series?.[hit.seriesId] : null;
				let versions = Array.isArray(series?.versions) ? series.versions : [];
				for (let i = versions.length - 1; i >= 0; i--) {
					let candKey = String(versions[i]?.attachmentKey || versions[i]?.itemKey || '').trim();
					if (!candKey) continue;
					let zIt = Zotero.Items.getByLibraryAndKey(libID, candKey);
					if (zIt && !zIt.deleted) {
						key = candKey;
						break;
					}
				}
			}
		}
		catch (_) {}

		// 4. If original key is already deleted (or superseded) and resolved to a newer live key, self-heal Plan.docs!
		if (key !== origKey && healPlanId) {
			void migratePlanDocsForReplacement(origKey, key);
		}
		return key;
	}

	async function notifyExternalWrite({
		type = '',
		oldKey = '',
		newKey = '',
		deletedKey = '',
		planId = '',
		nodeStatus = '',
		newlyDoneIds = [],
		beforeReadyIds = null,
		beforeWaitingHumanIds = null,
		actor = 'cli',
		noAutoRelay = false,
	} = {}) {
		await ensureLoaded();
		if (type === 'item-replaced' && oldKey && newKey) {
			_replacedKeyMap.set(oldKey, newKey);
			try {
				Services.obs.notifyObservers(null, 'zotero-mind-item-replaced', JSON.stringify({ oldKey, newKey }));
			}
			catch (_) {}
			// Immediately close any stale Reader tab showing the superseded oldKey!
			try { window.ZoteroWorkspaceSidebar?.closeAndRemoveFromReading?.(oldKey); } catch (_) {}
			// Migrate Plan.docs (`oldKey -> newKey`) immediately so clicking NEVER opens the old boxed PDF!
			await migratePlanDocsForReplacement(oldKey, newKey);
			// Migrate runs & sticky sessions to `newKey`, while KEEPING `pdf-revise` in `working` until
			// highlight migration + oldKey deletion (or agent turn completion) finishes!
			let touched = [];
			for (let r of _runs) {
				if (r.docKey === oldKey || r.attachmentKey === oldKey) {
					r.replacedFromKey = oldKey;
					r.docKey = newKey;
					r.attachmentKey = newKey;
					r.updatedAt = new Date().toISOString();
					touched.push(r);
				}
			}
			// Also migrate sticky doc:<oldKey> mapping -> doc:<newKey> so future revisions reuse the same Orca Chat!
			if (_sessions?.entries) {
				let sessDirty = false;
				if (_sessions.entries[`doc:${oldKey}`]) {
					let entry = _sessions.entries[`doc:${oldKey}`];
					delete _sessions.entries[`doc:${oldKey}`];
					_sessions.entries[`doc:${newKey}`] = { ...entry, bindingKey: `doc:${newKey}`, docKey: newKey };
					sessDirty = true;
				}
				for (let entry of Object.values(_sessions.entries)) {
					if (entry && entry.docKey === oldKey) {
						entry.docKey = newKey;
						sessDirty = true;
					}
				}
				if (sessDirty) await persistSessions();
			}
			if (touched.length) {
				await persistRuns();
				for (let r of touched) {
					await syncRunToPlanNode(r);
				}
				emitStateChange({ reason: 'item-replaced', oldKey, newKey, changed: touched });
				scheduleNextPollIfNeeded();
			}
		}
		if (type === 'item-deleted' && deletedKey) {
			// When the superseded oldKey is deleted by the revising Agent, highlight migration & verification are DONE!
			let replacementNewKey = _replacedKeyMap.get(deletedKey) || '';
			try { window.ZoteroWorkspaceSidebar?.closeAndRemoveFromReading?.(deletedKey); } catch (_) {}
			if (replacementNewKey) {
				await migratePlanDocsForReplacement(deletedKey, replacementNewKey);
			}
			let completed = [];
			let revisedTitle = '';
			for (let r of _runs) {
				if (r.preset === 'pdf-revise' && (r.replacedFromKey === deletedKey || (replacementNewKey && (r.docKey === replacementNewKey || r.attachmentKey === replacementNewKey)))) {
					if (ACTIVE_STATES.has(r.state)) {
						r.state = 'done';
						if (!r.lastMessage) {
							r.lastMessage = `新版 PDF 已完成修订与标注迁移（${r.attachmentKey || replacementNewKey}）`;
						}
					}
					r.justRevised = true;
					r.reopenedToWaiting = true;
					r.updatedAt = new Date().toISOString();
					if (!revisedTitle) revisedTitle = r.docTitle || r.title || r.attachmentKey || replacementNewKey;
					completed.push(r);
				}
			}
			if (completed.length) {
				await persistRuns();
				for (let r of completed) {
					await syncRunToPlanNode(r);
					await recordDocMemorySnapshot(r, { oldDocKey: deletedKey, newDocKey: replacementNewKey, reason: 'item-deleted-complete' });
				}
				emitStateChange({ reason: 'item-deleted-complete', deletedKey, newKey: replacementNewKey, changed: completed });
				scheduleNextPollIfNeeded();
				if (revisedTitle) {
					showToast(`《${revisedTitle.slice(0, 28)}》修订与标注迁移完成，已放回「等待处理」`, 'ok', 4200);
				}
			}
		}
		if (type === 'plan-done' && Array.isArray(newlyDoneIds) && newlyDoneIds.length) {
			return await handlePlanDoneAutoRelay({
				newlyDoneIds,
				beforeReadyIds,
				beforeWaitingHumanIds,
				actor,
				noAutoRelay,
			});
		}
		if (type === 'plan-updated' && planId) {
			let cachedStore = window.ZoteroMindPlan?.getCachedState?.() || null;
			let updatedNode = cachedStore?.nodes?.find(n => n.id === planId) || null;
			let effectiveStatus = nodeStatus || updatedNode?.status || '';
			if (effectiveStatus === 'done') {
				await reconcileRunsWithPlanStore(cachedStore);
				return;
			}
		}
		if (getActiveRuns().length) {
			let cachedStore = window.ZoteroMindPlan?.getCachedState?.() || null;
			let planMap = buildPlanNodeMap(cachedStore);
			let targetRun = planId
				? _runs.find(r => r.planId === planId && ACTIVE_STATES.has(r.state) && !isRunSupersededByPlanDone(r, planMap))
				: null;
			if (!targetRun && (oldKey || newKey)) {
				targetRun = _runs.find(r => ACTIVE_STATES.has(r.state) && !isRunSupersededByPlanDone(r, planMap) && (r.docKey === oldKey || r.attachmentKey === oldKey || r.docKey === newKey || r.attachmentKey === newKey)) || null;
			}
			if (targetRun) {
				void syncActiveRuns({ runId: targetRun.runId });
			}
			else if (getFocusScopedActiveRuns().length) {
				void syncActiveRuns({ focusOnly: true });
			}
		}
	}

	async function pushToWaitingQueue({ ref = '', docKey = '', planId = '', bucket = 'review', note = '', silent = false } = {}) {
		await ensureLoaded();
		let cleanBucket = ['annotate', 'reading', 'review'].includes(String(bucket || '').toLowerCase())
			? String(bucket).toLowerCase()
			: 'review';
		let rawRef = String(ref || '').trim();
		let effDocKey = String(docKey || '').trim();
		let effPlanId = String(planId || '').trim();
		let store = window.ZoteroMindPlan ? await ZoteroMindPlan.ensureLoaded() : null;

		if (rawRef && !effDocKey && !effPlanId) {
			if (store && (rawRef.startsWith('plan_') || findPlanNodeInStore(store, rawRef))) {
				effPlanId = findPlanNodeInStore(store, rawRef)?.id || '';
			}
			if (!effPlanId) {
				effDocKey = rawRef;
			}
		}

		let docInfo = effDocKey ? await inspectDocument(effDocKey).catch(() => null) : null;
		let planNode = (effPlanId && store) ? (findPlanNodeInStore(store, effPlanId) || null) : null;
		if (!planNode && effDocKey) {
			let linked = await findLinkedPlanNodesForDoc(effDocKey, docInfo);
			planNode = linked[0] || null;
		}
		if (!docInfo && planNode?.docs?.length) {
			docInfo = await inspectDocument(planNode.docs[0].key).catch(() => null);
		}
		if (!docInfo && !planNode) {
			throw new Error(`Document or Plan node not found: ${rawRef || effDocKey || effPlanId}`);
		}

		let finalDocKey = docInfo?.attachmentKey || docInfo?.itemKey || effDocKey || planNode?.docs?.[0]?.key || '';
		let finalTitle = docInfo?.title || planNode?.title || finalDocKey;
		let nowIso = new Date().toISOString();

		// 1. Update linked Plan node if present: ensure non-done humanGate + put newest docKey first (drop deleted/superseded keys)
		if (planNode && window.ZoteroMindPlan) {
			let patch = {};
			if (planNode.status === 'done') patch.status = 'in_progress';
			if (!planNode.humanGate) patch.humanGate = cleanBucket;
			if (finalDocKey) {
				let libID = Zotero.Libraries.userLibraryID;
				let existingDocs = Array.isArray(planNode.docs) ? planNode.docs : [];
				let kept = existingDocs.filter(d => {
					if (!d?.key || d.key === finalDocKey) return false;
					if (_replacedKeyMap.has(d.key)) return false;
					let zIt = Zotero.Items.getByLibraryAndKey(libID, d.key);
					return Boolean(zIt && !zIt.deleted);
				});
				patch.docs = [
					{ key: finalDocKey, title: finalTitle, format: 'PDF', path: '' },
					...kept,
				];
			}
			if (note) patch.appendNote = `[${nowIso.slice(0, 16).replace('T', ' ')}] ${note}`;
			if (Object.keys(patch).length) {
				await ZoteroMindPlan.updateNode(planNode.id, patch, { origin: 'cli', actor: 'mind-orca', immediatePersist: true });
			}
		}

		// 2. Mark matching pdf-revise run as done + justRevised/reopenedToWaiting (or create a lightweight revised record for standalone docs)
		let matchedRun = _runs.find(r =>
			(planNode && r.planId === planNode.id)
			|| (docInfo?.seriesId && r.seriesId === docInfo.seriesId)
			|| (finalDocKey && (r.docKey === finalDocKey || r.attachmentKey === finalDocKey))
		) || null;
		if (matchedRun) {
			if (ACTIVE_STATES.has(matchedRun.state)) {
				matchedRun.state = 'done';
			}
			if (finalDocKey) {
				matchedRun.docKey = finalDocKey;
				matchedRun.attachmentKey = finalDocKey;
			}
			matchedRun.justRevised = true;
			matchedRun.reopenedToWaiting = true;
			if (note) matchedRun.lastMessage = String(note).slice(0, 600);
			matchedRun.updatedAt = nowIso;
		}
		else {
			matchedRun = {
				runId: makeRunId(),
				kind: planNode ? 'plan' : 'doc',
				preset: 'pdf-revise',
				docKey: finalDocKey,
				attachmentKey: finalDocKey,
				seriesId: docInfo?.seriesId || '',
				docTitle: finalTitle,
				planId: planNode?.id || '',
				planTitle: planNode?.title || '',
				env: '1002',
				repoName: '',
				title: finalTitle,
				orcaSessionId: '',
				outcomeKind: 'chat',
				state: 'done',
				justRevised: true,
				reopenedToWaiting: true,
				waitingBucket: cleanBucket,
				lastMessage: note || '修订完成，待复核',
				error: '',
				startedAt: nowIso,
				updatedAt: nowIso,
			};
			_runs.unshift(matchedRun);
		}
		await persistRuns();
		if (planNode) await syncRunToPlanNode(matchedRun);
		emitStateChange({ reason: 'waiting-pushed', planId: planNode?.id || '', docKey: finalDocKey, run: matchedRun });
		if (!silent) {
			showToast(`《${finalTitle.slice(0, 28)}》已放回「等待处理」`, 'ok', 3600);
		}
		return {
			ok: true,
			planId: planNode?.id || '',
			docKey: finalDocKey,
			title: finalTitle,
			bucket: planNode?.humanGate || cleanBucket,
		};
	}

	function clearRevisedFlagsFor({ planId = '', docKey = '', seriesId = '' } = {}) {
		let dirty = false;
		for (let r of (_runs || [])) {
			let match = (planId && r.planId === planId)
				|| (seriesId && r.seriesId === seriesId)
				|| (docKey && (r.docKey === docKey || r.attachmentKey === docKey));
			if (match && (r.justRevised || r.reopenedToWaiting)) {
				r.justRevised = false;
				r.reopenedToWaiting = false;
				dirty = true;
			}
		}
		if (dirty) void persistRuns();
	}

	// ---- Unified 「等待处理」 Queue (Shared by Sidebar & Plan Top Bar) ----

	async function getWaitingQueue() {
		await ensureLoaded();
		let items = [];
		let seenDocKeys = new Set();
		let seenPlanIds = new Set();
		let gateLabelMap = { annotate: '待我批注', reading: '待我阅读', review: '待我确认', spaced: '待复习' };

		// 1. Human-gate queue from ZoteroMindPlan — ONLY Today & Overdue (never clutter with future days!),
		//    PLUS any freshly revised (`justRevised`) gate returned by AI; EXCLUDE gates actively running in background (`dispatching`/`working`).
		if (window.ZoteroMindPlan) {
			try {
				let store = await ZoteroMindPlan.ensureLoaded();
				let rq = ZoteroMindPlan.getReadingQueue({ includeUpcoming: false });
				let todayAndOverdue = (rq?.readyNow || []).map(q => ({ ...q, _isNow: true }));
				let includedPlanIds = new Set(todayAndOverdue.map(q => q.id));

				// Also include any non-done humanGate that just finished an AI revision even if its schedule was later
				let revisedPlanIds = new Set(
					(_runs || [])
						.filter(r => r.planId && r.justRevised && r.state === 'done')
						.map(r => r.planId)
				);
				for (let pid of revisedPlanIds) {
					if (includedPlanIds.has(pid)) continue;
					let n = (store?.nodes || []).find(x => x.id === pid);
					if (!n || n.status === 'done' || n.status === 'paused' || !n.humanGate) continue;
					let exec = ZoteroMindPlan.evaluateNodeExecution(n, store);
					let ev = ZoteroMindPlan.evaluateNodeTime(n, Date.now());
					let parent = n.parentId ? store.nodes.find(x => x.id === n.parentId) : null;
					todayAndOverdue.push({
						...n,
						humanGateLabel: ZoteroMindPlan.humanGateLabel ? ZoteroMindPlan.humanGateLabel(n.humanGate) : (gateLabelMap[n.humanGate] || '待我确认'),
						parentTitle: parent ? parent.title : '',
						time: ev,
						execution: exec,
						_isNow: true,
					});
					includedPlanIds.add(pid);
				}

				for (let q of todayAndOverdue) {
					let rawDocs = Array.isArray(q.docs) ? q.docs : [];
					let docs = [];
					for (let d of rawDocs) {
						if (!d?.key) continue;
						let latestK = await resolveLatestDocKey(d.key, { healPlanId: q.id });
						docs.push(latestK && latestK !== d.key ? { ...d, key: latestK } : d);
					}
					let primaryDoc = docs[0] || null;
					let latestRun = getLatestRunFor({ planId: q.id, docKey: primaryDoc?.key || '' }) || q.orcaRun || null;
					// Ball is in AI's court ONLY when THIS exact gate or a `pdf-revise` on this doc is actively running;
					// a separate downstream `plan-execute` coding card referencing this PDF must NOT hide spaced reviews or other gates!
					let isActivelyRevising = Boolean(
						latestRun
						&& (latestRun.state === 'dispatching' || latestRun.state === 'working')
						&& (latestRun.planId === q.id || latestRun.preset === 'pdf-revise')
					);
					if (isActivelyRevising) {
						if (primaryDoc?.key) seenDocKeys.add(primaryDoc.key);
						seenPlanIds.add(q.id);
						continue;
					}
					if (primaryDoc?.key) seenDocKeys.add(primaryDoc.key);
					seenPlanIds.add(q.id);
					let isJustRevised = Boolean(latestRun && latestRun.justRevised && latestRun.state === 'done');
					items.push({
						id: `plan:${q.id}`,
						source: 'plan',
						bucket: q.humanGate || 'reading', // annotate | reading | review
						bucketLabel: q.humanGateLabel || '待我阅读',
						isNow: true,
						isOverdue: !!q.time?.isOverdue,
						justRevised: isJustRevised,
						revisedAt: isJustRevised ? (latestRun.updatedAt || '') : '',
						planId: q.id,
						title: q.title,
						docKey: primaryDoc?.key || '',
						docTitle: primaryDoc?.title || '',
						ancestorTitle: q.parentTitle || '',
						scheduleLabel: q.time?.rangeLabel || '',
						badgeText: q.time?.badgeText || '今日可处理',
						srsMeta: q.srs || null,
						docs,
						orcaRun: latestRun,
					});
				}
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		// 2. Standalone revised/pushed docs (not bound to an active Plan gate) returned by AI
		for (let r of (_runs || [])) {
			if (!r.reopenedToWaiting || r.state !== 'done') continue;
			if (r.planId && seenPlanIds.has(r.planId)) continue;
			let dKey = r.attachmentKey || r.docKey || '';
			if (dKey && seenDocKeys.has(dKey)) continue;
			if (dKey) seenDocKeys.add(dKey);
			let b = ['annotate', 'reading', 'review'].includes(r.waitingBucket) ? r.waitingBucket : 'review';
			items.push({
				id: `revised:${r.runId}`,
				source: 'orca-revised',
				bucket: b,
				bucketLabel: gateLabelMap[b] || '待我确认',
				isNow: true,
				isOverdue: false,
				justRevised: true,
				revisedAt: r.updatedAt || '',
				planId: r.planId || '',
				runId: r.runId,
				title: r.docTitle || r.title || dKey,
				docKey: dKey,
				docTitle: r.docTitle || r.title || dKey,
				ancestorTitle: r.env ? `${r.env} 修订完成` : '修订完成',
				scheduleLabel: '',
				badgeText: '待复核',
				docs: dKey ? [{ key: dKey, title: r.docTitle || r.title || dKey }] : [],
				orcaRun: r,
			});
		}

		// 3. Orca runs waiting for input or errored — ONLY the latest run per plan/series/doc, and skip plans already `done`
		let donePlanIds = new Set();
		if (window.ZoteroMindPlan) {
			try {
				let st = await ZoteroMindPlan.ensureLoaded();
				for (let n of (st?.nodes || [])) {
					if (n.status === 'done') donePlanIds.add(n.id);
				}
			}
			catch (_) {}
		}
		let seenLatestRunEntity = new Set();
		for (let r of (_runs || [])) {
			let entityKey = r.planId
				? `plan:${r.planId}`
				: (r.seriesId ? `series:${r.seriesId}` : (r.attachmentKey || r.docKey ? `doc:${r.attachmentKey || r.docKey}` : `run:${r.runId}`));
			if (seenLatestRunEntity.has(entityKey)) continue;
			seenLatestRunEntity.add(entityKey);
			if (r.state !== 'waiting_input' && r.state !== 'error') continue;
			if (r.planId && (seenPlanIds.has(r.planId) || donePlanIds.has(r.planId))) continue;
			let dKey = r.attachmentKey || r.docKey || '';
			if (dKey && seenDocKeys.has(dKey)) continue;
			items.push({
				id: `run:${r.runId}`,
				source: 'orca',
				bucket: r.state === 'error' ? 'error' : 'waiting_input',
				bucketLabel: r.state === 'error' ? '异常重试' : 'Agent 待回复',
				isNow: true,
				isOverdue: false,
				justRevised: false,
				planId: r.planId || '',
				runId: r.runId,
				title: r.title || r.docTitle || r.planTitle || r.runId,
				docKey: dKey,
				docTitle: r.docTitle || r.title || '',
				ancestorTitle: `${r.env} · ${r.repoName || ''}`,
				scheduleLabel: r.error || r.lastMessage?.slice(0, 80) || '',
				badgeText: r.state === 'error' ? '异常' : '待回复',
				docs: dKey ? [{ key: dKey, title: r.docTitle || r.title }] : [],
				orcaRun: r,
			});
		}

		// Float freshly AI-revised docs right to the top!
		items.sort((a, b) => {
			let ar = a.justRevised ? 0 : 1;
			let br = b.justRevised ? 0 : 1;
			if (ar !== br) return ar - br;
			if (a.justRevised && b.justRevised) {
				return String(b.revisedAt || '').localeCompare(String(a.revisedAt || ''));
			}
			return 0;
		});

		let counts = {
			total: items.length,
			annotate: items.filter(x => x.bucket === 'annotate').length,
			reading: items.filter(x => x.bucket === 'reading').length,
			review: items.filter(x => x.bucket === 'review').length,
			spaced: items.filter(x => x.bucket === 'spaced').length,
			agent: items.filter(x => x.bucket === 'waiting_input' || x.bucket === 'error').length,
		};
		return { ok: true, counts, items };
	}

	function formatAnnotationsBriefForDownstream(docInfo, decisionLabel) {
		if (!docInfo) return '';
		let anns = docInfo.annotations || [];
		if (!anns.length) {
			return `前置文档《${docInfo.title}》（${docInfo.itemKey}）已由用户标记为「${decisionLabel}」，无额外批注。`;
		}
		let rev = anns.filter(a => a.isRevision);
		let keep = anns.filter(a => !a.isRevision);
		let lines = [
			`前置文档《${docInfo.title}》（${docInfo.itemKey}）已由用户标记为「${decisionLabel}」。`,
			`注意：用户虽已点击「${decisionLabel}」，但仍在文档中留下了 ${anns.length} 条批注/高亮（含 ${rev.length} 条批注意见、${keep.length} 条重点高亮），请务必在本次执行中一并消化并落实（可用 \`zmind --json ann list ${docInfo.itemKey}\` 查看完整上下文）：`,
		];
		for (let a of [...rev, ...keep].slice(0, 20)) {
			let tag = a.isRevision ? '批注意见' : '认可高亮';
			let quote = a.text ? `「${a.text.slice(0, 90)}」` : `(${a.type})`;
			let cmt = a.comment ? ` -> ${a.comment.slice(0, 180)}` : '';
			lines.push(`  - [p.${a.pageLabel} · ${tag}] ${quote}${cmt}`);
		}
		return lines.join('\n');
	}

	async function openNextWaitingDoc(excludeDocKeys = [], excludePlanId = '') {
		try {
			let excludeSet = new Set(
				(Array.isArray(excludeDocKeys) ? excludeDocKeys : [excludeDocKeys]).filter(Boolean)
			);
			let wq = await getWaitingQueue();
			let libID = Zotero.Libraries.userLibraryID;
			let nextItem = (wq?.items || []).find(item => {
				if (excludePlanId && item.planId && item.planId === excludePlanId) return false;
				let keys = [
					item.docKey,
					...(Array.isArray(item.docs) ? item.docs.map(d => d?.key) : []),
				].filter(Boolean);
				if (!keys.length) return false;
				if (keys.some(k => excludeSet.has(k))) return false;
				return true;
			});
			if (!nextItem) return false;
			let nextKey = nextItem.docs?.[0]?.key || nextItem.docKey;
			let zItem = await Zotero.Items.getByLibraryAndKeyAsync(libID, nextKey);
			if (!zItem || zItem.deleted) return false;
			let openID = zItem.isAttachment() ? zItem.id : (await zItem.getBestAttachment?.())?.id || zItem.id;
			if (openID) {
				await Zotero.Reader.open(openID);
				return true;
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
		return false;
	}

	// ---- Video Version Gate (1003 Motion vN -> v(N+1) Auto-Derivation) ----

	const DEFAULT_MOTION_TARGET = {
		env: '1003',
		repoId: 'e450bad6-d980-4e8d-972c-5aa5ceed8391',
		repoName: 'motion',
		worktreePath: '/Users/anner/motion',
	};

	function parseMotionGateMeta(node) {
		if (!node || typeof node !== 'object') return null;
		let note = String(node.note || '');
		let title = String(node.title || '');
		let kv = {};
		let blockMatch = note.match(/\[motion-version-gate\]([\s\S]*?)(?:\n\s*\n|\[\/motion-version-gate\]|$)/i);
		if (blockMatch) {
			for (let line of blockMatch[1].split(/\r?\n/)) {
				let m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*=\s*(.+?)\s*$/);
				if (m) kv[m[1].trim()] = m[2].trim();
			}
		}
		if (kv.role && kv.role !== 'gate') return null;

		let version = Number.parseInt(kv.version || '', 10);
		if (!Number.isFinite(version) || version < 1) {
			let titleBracket = title.match(/\[\s*v(\d+)\s*成片确认[^\]]*\]/i);
			let titleInline = title.match(/\bv(\d+)\s*成片确认(?:节点)?/i);
			let matched = titleBracket || titleInline;
			if (matched) version = Number.parseInt(matched[1], 10);
		}
		if (!Number.isFinite(version) || version < 1) return null;

		let isExplicitGate = Boolean(node.humanGate) || kv.role === 'gate' || /成片确认/.test(title);
		if (!isExplicitGate) return null;

		let baseName = kv.baseName || kv.project || '';
		if (!baseName) {
			baseName = title
				.replace(/^\s*Gate-[A-Za-z0-9._-]+\s*/i, '')
				.replace(/\[\s*v\d+\s*成片确认[^\]]*\]/i, '')
				.replace(/（\d{1,2}:\d{2}[^）]*）/g, '')
				.replace(/\(\d{1,2}:\d{2}[^)]*\)/g, '')
				.replace(/审阅《([^》]+)》[\s\S]*$/, '$1')
				.replace(/v\d+\s*(成片确认(?:节点)?|核验单)/gi, '')
				.trim();
		}
		if (!baseName) baseName = `Motion 视频`;

		return {
			isVideoGate: true,
			version,
			nextVersion: version + 1,
			baseName,
			project: kv.project || baseName,
			episodeDir: kv.episodeDir || '',
			mp4Path: kv.mp4Path || '',
			parentPlanId: kv.parentPlanId || node.parentId || '',
			collection: kv.collection || 'plan',
			env: kv.env || DEFAULT_MOTION_TARGET.env,
			repoId: kv.repoId || DEFAULT_MOTION_TARGET.repoId,
			repoName: kv.repoName || DEFAULT_MOTION_TARGET.repoName,
			worktreePath: kv.worktreePath || DEFAULT_MOTION_TARGET.worktreePath,
		};
	}

	function buildMotionNextGateSchedule(sourceSchedule) {
		let now = new Date();
		let y = now.getFullYear();
		let m = String(now.getMonth() + 1).padStart(2, '0');
		let d = String(now.getDate()).padStart(2, '0');
		let todayStr = `${y}-${m}-${d}`;
		if (sourceSchedule && sourceSchedule.date && sourceSchedule.date >= todayStr) {
			return {
				date: sourceSchedule.date,
				endDate: '',
				startTime: sourceSchedule.startTime || '21:00',
				endTime: sourceSchedule.endTime || '21:45',
			};
		}
		return {
			date: todayStr,
			endDate: '',
			startTime: '21:00',
			endTime: '21:45',
		};
	}

	async function deriveNextVideoVersionOnRejection({
		planId = '',
		docKey = '',
		userNote = '',
		dryRun = false,
		dispatch = true,
	} = {}) {
		await ensureLoaded();
		if (!window.ZoteroMindPlan) throw new Error('ZoteroMindPlan is unavailable.');
		let store = await ZoteroMindPlan.ensureLoaded();
		let docInfo = docKey ? await inspectDocument(docKey) : null;
		let targetPlan = planId ? store.nodes.find(n => n.id === planId) : null;
		if (!targetPlan && docKey) {
			let linked = await findLinkedPlanNodesForDoc(docKey, docInfo);
			targetPlan = linked[0] || null;
		}
		if (!targetPlan) throw new Error(`Video version gate plan node not found: ${planId || docKey}`);

		let meta = parseMotionGateMeta(targetPlan);
		if (!meta) {
			return { ok: false, isVideoGate: false, error: `Plan node [${targetPlan.id}] is not a video version gate node.` };
		}

		// Ensure docInfo is loaded from targetPlan.docs if not supplied explicitly
		let effectiveDocKey = docInfo?.attachmentKey || docKey || targetPlan.docs?.[0]?.key || '';
		if (!docInfo && effectiveDocKey) {
			docInfo = await inspectDocument(effectiveDocKey).catch(() => null);
		}

		let N = meta.version;
		let nextV = meta.nextVersion;
		let parentId = targetPlan.parentId || (meta.parentPlanId && store.nodes.some(n => n.id === meta.parentPlanId) ? meta.parentPlanId : null);
		let siblings = (store.nodes || []).filter(n => (n.parentId || null) === (parentId || null));

		let editTitle = `[v${nextV} 重剪] ${meta.baseName}（按 v${N} 批注修订）`;
		let nextGateTitle = `[v${nextV} 成片确认] ${meta.baseName}`;

		let existingEdit = siblings.find(n =>
			n.id !== targetPlan.id
			&& (
				new RegExp(`\\[\\s*v${nextV}\\s*重剪\\s*\\]`, 'i').test(n.title || '')
				|| (String(n.note || '').includes('[motion-version-gate]') && String(n.note || '').includes(`role=edit`) && String(n.note || '').includes(`version=${nextV}`))
			)
		) || null;

		let existingNextGate = siblings.find(n =>
			n.id !== targetPlan.id
			&& (
				new RegExp(`\\[\\s*v${nextV}\\s*成片确认`, 'i').test(n.title || '')
				|| (String(n.note || '').includes('[motion-version-gate]') && String(n.note || '').includes(`role=gate`) && String(n.note || '').includes(`version=${nextV}`))
			)
		) || null;

		let downstreamToRewire = (store.nodes || []).filter(n =>
			n.id !== targetPlan.id
			&& n.id !== existingEdit?.id
			&& n.id !== existingNextGate?.id
			&& n.status !== 'done'
			&& Array.isArray(n.dependsOn)
			&& n.dependsOn.includes(targetPlan.id)
		);

		if (dryRun) {
			return {
				ok: true,
				dryRun: true,
				isVideoGate: true,
				rejectedGateId: targetPlan.id,
				fromVersion: N,
				toVersion: nextV,
				parentId,
				wouldCreateEdit: !existingEdit,
				wouldCreateNextGate: !existingNextGate,
				editTitle,
				nextGateTitle,
				rewireDownstreamIds: downstreamToRewire.map(n => n.id),
				meta,
			};
		}

		// Inherit 1003:motion orcaTarget if parent doesn't specify one
		let motionTarget = {
			env: meta.env || DEFAULT_MOTION_TARGET.env,
			repoId: meta.repoId || DEFAULT_MOTION_TARGET.repoId,
			repoName: meta.repoName || DEFAULT_MOTION_TARGET.repoName,
			worktreePath: meta.worktreePath || DEFAULT_MOTION_TARGET.worktreePath,
		};

		let editDocs = effectiveDocKey
			? [{ key: effectiveDocKey, title: docInfo?.title || targetPlan.docs?.[0]?.title || `v${N} 核验 PDF`, format: 'PDF' }]
			: [];

		let editMetaBlock = [
			'[motion-version-gate]',
			'role=edit',
			`version=${nextV}`,
			`prevVersion=${N}`,
			`prevGatePlanId=${targetPlan.id}`,
			`project=${meta.project}`,
			`baseName=${meta.baseName}`,
			meta.episodeDir ? `episodeDir=${meta.episodeDir}` : '',
			meta.mp4Path ? `prevMp4Path=${meta.mp4Path}` : '',
			parentId ? `parentPlanId=${parentId}` : '',
			`collection=${meta.collection || 'plan'}`,
			`env=${motionTarget.env}`,
			`repoName=${motionTarget.repoName}`,
		].filter(Boolean).join('\n');

		let editNode = existingEdit;
		if (!editNode) {
			editNode = await ZoteroMindPlan.createNode({
				parentId,
				kind: 'plan',
				title: editTitle,
				note: editMetaBlock,
				deliverable: `04-交付/*_v${nextV}.mp4 + 自动回填 [${nextGateTitle}] 门禁节点与关键帧核验 PDF`,
				criteria: `逐条落实 v${N} 核验 PDF（${effectiveDocKey || '关联核验单'}）中的全部批注修改意见，重新渲染 v${nextV} 成片并运行 motion-version-gate 挂出关键帧核验 PDF。`,
				status: 'todo',
				docs: editDocs,
				dependsOn: [targetPlan.id],
				worktree: '',
				humanGate: '',
				orcaTarget: motionTarget,
				origin: 'cli',
				actor: 'mind-orca-motion-gate',
			});
		}

		let nextGateMetaBlock = [
			'[motion-version-gate]',
			'role=gate',
			`version=${nextV}`,
			`prevVersion=${N}`,
			`editPlanId=${editNode.id}`,
			`project=${meta.project}`,
			`baseName=${meta.baseName}`,
			meta.episodeDir ? `episodeDir=${meta.episodeDir}` : '',
			parentId ? `parentPlanId=${parentId}` : '',
			`collection=${meta.collection || 'plan'}`,
			`env=${motionTarget.env}`,
			`repoName=${motionTarget.repoName}`,
		].filter(Boolean).join('\n');

		let nextGateNode = existingNextGate;
		if (!nextGateNode) {
			nextGateNode = await ZoteroMindPlan.createNode({
				parentId,
				kind: 'plan',
				title: nextGateTitle,
				note: nextGateMetaBlock,
				deliverable: `待 ${motionTarget.env} 渲染 v${nextV} 后由 motion-version-gate 自动回填 MP4 与关键帧核验 PDF`,
				criteria: `核验 v${nextV} 关键帧构图、中文字幕时间码、脱敏红线与 v${N} 批注落实情况；点「已确认」封板放行发布，点「已批注」自动派生 v${nextV + 1} 节点。`,
				status: 'todo',
				schedule: buildMotionNextGateSchedule(targetPlan.schedule),
				dependsOn: [editNode.id],
				humanGate: 'review',
				orcaTarget: motionTarget,
				origin: 'cli',
				actor: 'mind-orca-motion-gate',
				autoShift: true,
				allowOverlap: false,
			});
		}

		// Rewire any downstream todo nodes from rejected vN gate -> new v(N+1) gate so they never unblock prematurely!
		let rewiredIds = [];
		for (let dNode of downstreamToRewire) {
			let updatedDeps = Array.from(new Set(
				(dNode.dependsOn || []).map(id => (id === targetPlan.id ? nextGateNode.id : id))
			));
			await ZoteroMindPlan.updateNode(dNode.id, {
				dependsOn: updatedDeps,
				appendNote: `[${new Date().toISOString().slice(0, 16).replace('T', ' ')}] 前置视频版本 v${N} 已批注打回，依赖自动切换至 [${nextGateNode.id}] v${nextV} 成片确认节点`,
			}, { origin: 'cli', actor: 'mind-orca-motion-gate', immediatePersist: true });
			rewiredIds.push(dNode.id);
		}

		// Mark rejected vN gate done (superseded by v(N+1)) so it leaves「等待处理」and unblocks v(N+1) editNode
		let tsLabel = new Date().toISOString().slice(0, 16).replace('T', ' ');
		if (targetPlan.status !== 'done') {
			await ZoteroMindPlan.updateNode(targetPlan.id, {
				status: 'done',
				appendNote: `[${tsLabel}] 用户点击「已批注」打回 v${N}，已自动派生 [${editNode.id}] v${nextV} 重剪节点与 [${nextGateNode.id}] v${nextV} 成片确认门禁节点`,
			}, { origin: 'cli', actor: 'mind-orca-motion-gate', immediatePersist: true });
		}

		let run = null;
		let dispatchError = '';
		if (dispatch) {
			let annBrief = formatAnnotationsBriefForDownstream(docInfo, `v${N} 已批注打回`);
			let hookCmd = `node pipeline/motion_version_gate.mjs "<新渲染的 *_v${nextV}.mp4 路径>"`
				+ (parentId ? ` --parent "${parentId}"` : '')
				+ ` --edit-node "${editNode.id}" --gate-node "${nextGateNode.id}"`;
			let promptNote = [
				`【视频逐版打回自动派生：v${N} -> v${nextV}】`,
				annBrief,
				userNote ? `用户补充指令：${userNote}` : '',
				meta.episodeDir ? `1003 作品目录：\`${meta.episodeDir}\`` : '',
				meta.mp4Path ? `上一版成片：\`${meta.mp4Path}\`` : '',
				`渲染出 \`*_v${nextV}.mp4\` 后，务必立即执行以下命令自动生成 v${nextV} 关键帧核验 PDF 并回填 \`[${nextGateNode.id}]\` 确认门禁与关闭本重剪卡：`,
				`\`${hookCmd}\``,
			].filter(Boolean).join('\n\n');

			try {
				let res = await trigger({
					kind: 'plan',
					planId: editNode.id,
					docKey: effectiveDocKey,
					preset: 'plan-execute',
					note: promptNote,
				});
				run = res.run;
			}
			catch (err) {
				dispatchError = err?.message || String(err);
				Zotero.debug(`[MindOrca] motion v${nextV} dispatch failed: ${dispatchError}`);
			}
		}

		emitStateChange({
			reason: 'motion-version-derived',
			rejectedGateId: targetPlan.id,
			fromVersion: N,
			toVersion: nextV,
			editNodeId: editNode.id,
			nextGateNodeId: nextGateNode.id,
			rewiredIds,
			run,
		});

		return {
			ok: true,
			isVideoGate: true,
			rejectedGateId: targetPlan.id,
			fromVersion: N,
			toVersion: nextV,
			editNode: { id: editNode.id, title: editNode.title, status: editNode.status },
			nextGateNode: { id: nextGateNode.id, title: nextGateNode.title, schedule: nextGateNode.schedule, humanGate: nextGateNode.humanGate },
			rewiredIds,
			run,
			dispatchError: dispatchError || undefined,
		};
	}

	async function advanceAfterReaderAction(closedDocKey, { preferredBucket = '' } = {}) {
		let nextDocKey = '';
		let nextTitle = '';
		try {
			let wq = await getWaitingQueue();
			let items = (wq?.items || []).filter(item =>
				item.source !== 'orca'
				&& item.docs?.length > 0
				&& item.docs[0]?.key
				&& item.docs[0].key !== closedDocKey
			);
			let activeFilter = '';
			try { activeFilter = window.ZoteroWorkspaceSidebar?.getWaitingFilter?.() || ''; } catch (_) {}
			let pick = null;
			if (preferredBucket) {
				pick = items.find(x => x.bucket === preferredBucket) || null;
			}
			if (!pick && activeFilter && activeFilter !== 'all' && activeFilter !== 'agent') {
				pick = items.find(x => x.bucket === activeFilter) || null;
			}
			if (!pick) {
				pick = items[0] || null;
			}
			if (pick?.docs?.[0]?.key) {
				let libID = Zotero.Libraries.userLibraryID;
				let candKey = pick.docs[0].key;
				try {
					let latestK = await resolveLatestDocKey(candKey, { healPlanId: pick.planId || '' });
					if (latestK && latestK !== closedDocKey) candKey = latestK;
				}
				catch (_) {}
				let target = await Zotero.Items.getByLibraryAndKeyAsync(libID, candKey);
				if (target && !target.deleted) {
					let openID = target.isAttachment() ? target.id : (await target.getBestAttachment?.())?.id || target.id;
					if (openID) {
						// Open next document FIRST to avoid flashing back to empty library view
						await Zotero.Reader.open(openID);
						nextDocKey = candKey;
						nextTitle = pick.docs[0].title || pick.docTitle || pick.title || '';
					}
				}
			}
		}
		catch (e) {
			Zotero.debug(`[MindOrca] advanceAfterReaderAction next-open skipped: ${e?.message || e}`);
		}
		// Always close the finished document tab & remove it from 「正在阅读」
		try { window.ZoteroWorkspaceSidebar?.closeAndRemoveFromReading?.(closedDocKey); } catch (_) {}
		try { window.ZoteroWorkspaceSidebar?.refresh?.(); } catch (_) {}
		return { openedNext: Boolean(nextDocKey), nextDocKey, nextTitle };
	}

	async function handleReaderDecision({ docKey = '', planId = '', decision = 'confirmed', anchorX = null, anchorY = null, openPopover = false } = {}) {
		await ensureLoaded();
		let docInfo = docKey ? await inspectDocument(docKey) : null;
		let linkedPlans = docKey ? await findLinkedPlanNodesForDoc(docKey, docInfo) : [];
		let planStore = window.ZoteroMindPlan ? await ZoteroMindPlan.ensureLoaded() : null;
		let targetPlan = (planId && planStore)
			? (planStore.nodes.find(n => n.id === planId) || linkedPlans[0] || null)
			: (linkedPlans[0] || null);
		let effDocKey = docInfo?.attachmentKey || docInfo?.itemKey || docKey;

		// Clear any previous "justRevised" / "reopenedToWaiting" flag once user acts on this doc
		if (!openPopover) {
			clearRevisedFlagsFor({ planId: targetPlan?.id || '', docKey: effDocKey, seriesId: docInfo?.seriesId || '' });
		}

		// Decision 0: Ebbinghaus Spaced Repetition (SRS · 「待复习」)
		if (decision === 'srs-enroll') {
			if (!window.ZoteroMindPlan?.enrollSrsDocument) {
				showToast('Plan 模块未就绪，无法加入复习队列', 'err', 3500);
				return { ok: false, error: 'ZoteroMindPlan SRS unavailable' };
			}
			try {
				let res = await ZoteroMindPlan.enrollSrsDocument({
					docKey: effDocKey,
					title: docInfo?.title || '',
					seriesId: docInfo?.seriesId || '',
					actor: 'ui',
				});
				emitStateChange({ reason: 'srs-enroll', docKey: effDocKey });
				if (res.alreadyEnrolled) {
					showToast(`已在复习队列中 · R${res.round}/${res.totalRounds}（下次 ${res.nextDate || '今日'}）`, 'info', 3000);
				}
				else {
					let shiftNote = res.shiftedDays ? `（当日达上限顺延 ${res.shiftedDays} 天）` : '';
					showToast(`🔁 已加入艾宾浩斯复习 · R1 (+${res.intervalDays}天) 排在 ${res.nextDate}${shiftNote}`, 'ok', 3600);
				}
				return { ok: true, decision, srs: res };
			}
			catch (e) {
				showToast(`加入复习失败：${e?.message || e}`, 'err', 4000);
				return { ok: false, error: e?.message || String(e) };
			}
		}

		if (decision === 'srs-remember' || decision === 'srs-fuzzy' || decision === 'srs-graduate') {
			if (!window.ZoteroMindPlan?.completeSrsRound) {
				showToast('Plan 模块未就绪，无法记录复习结果', 'err', 3500);
				return { ok: false, error: 'ZoteroMindPlan SRS unavailable' };
			}
			let outcome = decision.replace('srs-', '');
			try {
				let srsSt = ZoteroMindPlan.getSrsStatus({ docKey: effDocKey, seriesId: docInfo?.seriesId || '' });
				let res = await ZoteroMindPlan.completeSrsRound({
					nodeId: srsSt?.activeRoundNode?.id || (targetPlan?.humanGate === 'spaced' ? targetPlan.id : ''),
					docKey: effDocKey,
					seriesId: docInfo?.seriesId || '',
					outcome,
					actor: 'ui',
				});
				emitStateChange({ reason: 'srs-review', decision, docKey: effDocKey, srs: res });
				// Close finished review tab, remove from 「正在阅读」, and smoothly open next waiting doc
				await advanceAfterReaderAction(effDocKey, { preferredBucket: 'spaced' });
				if (res.graduated) {
					let msg = outcome === 'graduate'
						? '🎓 已结束复习 · 不再提醒'
						: `🎓 全部 ${res.totalRounds} 轮复习完成 · 正式毕业！`;
					showToast(msg, 'ok', 3600);
				}
				else if (outcome === 'fuzzy') {
					let shiftNote = res.shiftedDays ? `（顺延 ${res.shiftedDays} 天）` : '';
					showToast(`↻ 已安排巩固 (+${res.nextInterval}天) · 排在 ${res.nextDate}${shiftNote}`, 'info', 3400);
				}
				else {
					let shiftNote = res.shiftedDays ? `（当日达上限顺延 ${res.shiftedDays} 天）` : '';
					showToast(`✓ 记住了 · 下一轮 R${res.nextRound}/${res.totalRounds} (+${res.nextInterval}天) 排在 ${res.nextDate}${shiftNote}`, 'ok', 3600);
				}
				return { ok: true, decision, srs: res };
			}
			catch (e) {
				showToast(`记录复习失败：${e?.message || e}`, 'err', 4200);
				return { ok: false, error: e?.message || String(e) };
			}
		}

		// Decision 1: 「已批注」 -> 视频 [vN 成片确认] 自动派生 v(N+1) 节点并派发 1003；其余文档打回触发 pdf-revise
		if (decision === 'annotated') {
			if (!openPopover && targetPlan && parseMotionGateMeta(targetPlan)) {
				try {
					let derived = await deriveNextVideoVersionOnRejection({
						planId: targetPlan.id,
						docKey: effDocKey,
						dispatch: true,
					});
					if (derived.ok) {
						await advanceAfterReaderAction(effDocKey);
						showToast(
							`已打回 v${derived.fromVersion}，自动派生 v${derived.toVersion} 重剪与确认节点${derived.run ? `并派发至 ${derived.run.env}` : ''}`,
							'ok',
							4200
						);
						return { ok: true, decision, motionDerived: derived, run: derived.run || null };
					}
				}
				catch (e) {
					showToast(`派生视频下一版失败：${e?.message || e}`, 'err', 4500);
					return { ok: false, error: e?.message || String(e) };
				}
			}
			if (openPopover) {
				return openTriggerPopover({
					docKey: effDocKey,
					planId: targetPlan?.id || '',
					preset: 'pdf-revise',
					anchorX,
					anchorY,
				});
			}
			try {
				let prevStatus = targetPlan?.status || '';
				if (targetPlan && targetPlan.status !== 'done') {
					await ZoteroMindPlan.updateNode(targetPlan.id, {
						appendNote: `[${new Date().toISOString().slice(0, 16).replace('T', ' ')}] 用户点击「已批注」，正在派发 Orca 修订文档`,
					}, { origin: 'ui', actor: 'mind-orca', immediatePersist: true });
				}
				let res = await trigger({
					kind: 'doc',
					docKey: effDocKey,
					planId: targetPlan?.id || '',
					preset: 'pdf-revise',
					markInProgress: Boolean(targetPlan && targetPlan.status !== 'done'),
					prevPlanStatus: prevStatus,
					note: '用户已完成批注并点击「已批注」将文档打回更新；请逐条修订批注意见、原样式保留认可高亮、覆盖入库并同步更新关联 Plan 状态。',
				});
				// Close Reader tab, remove from 「正在阅读」, and smoothly open next waiting doc
				await advanceAfterReaderAction(effDocKey);
				showToast(
					`已交由 ${res.run.env} 后台修订，改完自动放回「等待处理」`,
					'info',
					2800
				);
				return { ok: true, decision, run: res.run };
			}
			catch (e) {
				if (e?.code === 'ACTIVE_RUN_EXISTS' && e.activeRun) {
					return openRunInspector(e.activeRun.runId, { anchorX, anchorY });
				}
				showToast(`派发修订失败：${e?.message || e}`, 'err', 4500);
				return { ok: false, error: e?.message || String(e) };
			}
		}

		// Decision 2 & 3: 「已确认」 / 「已阅读」 -> 标记 Plan 完成 + 自动触发下一轮（携带本文档批注/高亮），留在当前文档
		let decisionLabel = decision === 'read' ? '已阅读' : '已确认';
		let annotationBrief = formatAnnotationsBriefForDownstream(docInfo, decisionLabel);
		let unlockedRuns = [];
		let unlockedCount = 0;

		if (targetPlan && window.ZoteroMindPlan) {
			let wasAlreadyDone = targetPlan.status === 'done';
			let beforeReady = new Set((ZoteroMindPlan.getExecutionPlan()?.ready || []).map(x => x.id));
			if (!wasAlreadyDone) {
				let noteLine = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')}] 用户点击「${decisionLabel}」放行`
					+ (docInfo?.annotations?.length ? `（附 ${docInfo.annotations.length} 条批注/高亮）` : '');
				await ZoteroMindPlan.updateNode(targetPlan.id, {
					status: 'done',
					appendNote: noteLine,
				}, { origin: 'ui', actor: 'mind-orca', immediatePersist: true });
			}
			// Immediately release persisted sticky session mapping once this Plan node passes!
			await removeStickySessionForPlan(targetPlan.id, {
				docKeys: [docInfo?.attachmentKey, docInfo?.itemKey, docKey].filter(Boolean),
				seriesId: docInfo?.seriesId || '',
				reason: 'plan-done',
			});
			// Close any active Orca runs for targetPlan & reconcile previously done Plan nodes before checking worktrees
			await reconcileRunsWithPlanStore(planStore);

			// Find newly unlocked non-humanGate downstream tasks -> auto-launch next round in parallel!
			// Also if retrying「已确认」on an already-done gate whose downstream tasks rolled back to `todo`, pick them up cleanly.
			let afterExec = ZoteroMindPlan.getExecutionPlan();
			let directlyDependsOnTarget = (n) => Array.isArray(n.dependsOn) && n.dependsOn.includes(targetPlan.id);
			let newlyUnlocked = (afterExec?.ready || []).filter(n =>
				n.status === 'todo'
				&& (!beforeReady.has(n.id) || (wasAlreadyDone && directlyDependsOnTarget(n)))
				&& !n.humanGate
				&& !n.execution?.isWaitingHuman
			);
			unlockedCount = newlyUnlocked.length;
			let seenWt = collectBusyWorktrees(planStore, { excludePlanIds: [targetPlan.id] });
			for (let nextNode of newlyUnlocked) {
				if (nextNode.worktree) {
					let wk = normalizeWorktreeKey(nextNode.worktree);
					if (seenWt.has(wk)) {
						queueDeferredWorktreeNode(wk, nextNode, [targetPlan.id], 'worktree_busy');
						continue;
					}
					seenWt.add(wk);
				}
				try {
					let res = await trigger({
						kind: 'plan',
						planId: nextNode.id,
						docKey: docInfo?.attachmentKey || docKey,
						preset: 'plan-execute',
						note: annotationBrief,
					});
					unlockedRuns.push(res.run);
				}
				catch (err) {
					Zotero.debug(`[MindOrca] auto-launch next round ${nextNode.id} skipped: ${err?.message || err}`);
				}
			}
			emitStateChange({ reason: 'decision', decision, planId: targetPlan.id, unlockedCount, unlockedRuns });
		}
		else if (docInfo) {
			// Standalone doc (no linked Plan node) marked confirmed/read -> release sticky session mapping too
			await removeStickySessionForDoc({
				docKey: effDocKey,
				seriesId: docInfo.seriesId || '',
				reason: `doc-${decision}`,
			});
			emitStateChange({ reason: 'decision', decision, docKey: effDocKey });
		}

		// Close finished document tab, remove from 「正在阅读」, and automatically open the next waiting document
		let adv = await advanceAfterReaderAction(effDocKey);

		let toastParts = [`已标记「${decisionLabel}」`];
		if (unlockedRuns.length > 0) {
			toastParts.push(`已自动触发下一轮 ${unlockedRuns.length} 项 Orca 任务`);
		}
		else if (unlockedCount > 0) {
			toastParts.push(`已解锁 ${unlockedCount} 项下游`);
		}
		if (adv?.openedNext && adv.nextTitle) {
			toastParts.push(`已打开下一篇`);
		}
		showToast(toastParts.join(' · '), 'ok', 3600);
		return { ok: true, decision, unlockedCount, unlockedRuns, nextDocKey: adv?.nextDocKey || '' };
	}

	async function completeLinkedPlan(planId) {
		return handleReaderDecision({ planId, decision: 'confirmed' });
	}

	// ---- Reader Toolbar State Helper ----

	function compactStatusSnippet(raw, maxLen = 28) {
		let s = String(raw || '')
			.replace(/```[\s\S]*?```/g, ' ')
			.replace(/[#>*_`[\]()]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (!s) return '';
		return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
	}

	async function getReaderToolbarState(itemKey) {
		await ensureLoaded();
		let resolved = await resolveTarget({ docKey: itemKey, preset: 'pdf-revise' });
		let docInfo = resolved.docInfo;
		let lp = resolved.linkedPlanNode;
		let attKey = docInfo?.attachmentKey || itemKey;
		// Cache seriesId & linkedPlanId so focus-scoped poller can match this doc synchronously
		_docMetaCache.set(attKey, {
			seriesId: docInfo?.seriesId || '',
			planId: lp?.id || '',
			ts: Date.now(),
		});
		let activeRun = findActiveRunFor({
			docKey: attKey,
			seriesId: docInfo?.seriesId || '',
			planId: lp?.id || '',
		});
		// Do not let a separate downstream `plan-execute` coding task lock the PDF Reader toolbar
		if (activeRun && activeRun.preset === 'plan-execute' && (!lp?.id || activeRun.planId !== lp.id)) {
			activeRun = null;
		}
		let latestRun = activeRun || getLatestRunFor({
			docKey: attKey,
			seriesId: docInfo?.seriesId || '',
			planId: lp?.id || '',
		});
		if (latestRun && latestRun.preset === 'plan-execute' && (!lp?.id || latestRun.planId !== lp.id)) {
			latestRun = null;
		}
		// Ensure focus poller picks up this doc immediately if it is currently focused and active
		if (activeRun) {
			let scope = getCurrentFocusScope();
			if (scope.view === 'reader' && scope.docKey === attKey && !_pollTimer) {
				scheduleNextPollIfNeeded();
			}
		}
		// Fade out done badge after 24h
		let displayState = latestRun?.state || 'idle';
		if (displayState === 'done' && latestRun?.updatedAt) {
			if ((Date.now() - Date.parse(latestRun.updatedAt)) > 24 * 60 * 60 * 1000) {
				displayState = 'idle';
			}
		}
		let srsStatus = null;
		if (window.ZoteroMindPlan?.getSrsStatus) {
			try {
				await ZoteroMindPlan.ensureLoaded();
				let st = ZoteroMindPlan.getSrsStatus({ docKey: attKey, seriesId: docInfo?.seriesId || '' });
				srsStatus = {
					enrolled: !!st.enrolled,
					active: !!st.active,
					graduated: !!st.graduated,
					dueNow: !!st.dueNow,
					overdue: !!st.overdue,
					round: st.round || 0,
					totalRounds: st.totalRounds || 5,
					intervalDays: st.intervalDays || 1,
					isConsolidation: !!st.isConsolidation,
					nextDate: st.nextDate || '',
					roundNodeId: st.activeRoundNode?.id || '',
				};
			}
			catch (_) {}
		}
		return {
			itemKey: attKey,
			targetLabel: `${resolved.target.env} · ${resolved.target.repoName || '默认'}`,
			tier: resolved.tier,
			revisionCount: docInfo?.revisionCount || 0,
			totalAnnotations: docInfo?.annotations?.length || 0,
			linkedPlanId: lp?.id || '',
			linkedPlanTitle: lp?.title || '',
			linkedPlanStatus: lp?.status || '',
			linkedPlanHumanGate: lp?.humanGate || '',
			canCompletePlan: Boolean(lp && lp.status !== 'done'),
			srs: srsStatus,
			state: displayState,
			activePreset: latestRun?.preset || '',
			runId: latestRun?.runId || '',
			runEnv: latestRun?.env || '',
			runTitle: latestRun?.title || '',
			lastMessage: latestRun?.lastMessage || '',
			lastMessageSnippet: compactStatusSnippet(latestRun?.lastMessage || '', 26),
			runError: latestRun?.error || '',
			elapsedMin: latestRun?.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(latestRun.startedAt)) / 60000)) : 0,
		};
	}

	// ---- Native Warm-Stone Chrome Popovers (Shared by Reader, Sidebar & Plan View) ----

	function ensureStyles() {
		if (_styleInjected || typeof document === 'undefined') return;
		_styleInjected = true;
		let style = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
		style.id = 'zotero-mind-orca-styles';
		style.textContent = `
:root {
	--zmo-bg: #FAF9F5;
	--zmo-surface: #FFFFFF;
	--zmo-surface-subtle: #F5F4ED;
	--zmo-surface-hover: #F0EEE6;
	--zmo-border: #DEDCD1;
	--zmo-border-soft: #E5E2D9;
	--zmo-border-input: #D8D5CB;
	--zmo-text: #141413;
	--zmo-text-body: #3A3935;
	--zmo-text-sec: #5E5D59;
	--zmo-text-muted: #73726C;
	--zmo-accent: #D97757;
	--zmo-accent-hover: #C6613F;
	--zmo-accent-fg: #FAF9F5;
	--zmo-accent-soft: #F7EDE8;
	--zmo-accent-text: #B85233;
	--zmo-blue: #3987E5;
	--zmo-blue-hover: #2463AE;
	--zmo-blue-fg: #FAF9F5;
	--zmo-shadow: 0 12px 34px rgba(20,20,19,0.16), 0 2px 6px rgba(20,20,19,0.06);
	--zmo-toast-bg: #141413;
	--zmo-toast-fg: #FAF9F5;
	--zmo-toast-ok-bg: #3B6147;
	--zmo-toast-err-bg: #9F3F5E;
}
@media (prefers-color-scheme: dark) {
	:root {
		--zmo-bg: #0e0e0e;
		--zmo-surface: #161616;
		--zmo-surface-subtle: #141414;
		--zmo-surface-hover: #222222;
		--zmo-border: rgba(255,255,255,0.16);
		--zmo-border-soft: rgba(255,255,255,0.11);
		--zmo-border-input: rgba(255,255,255,0.18);
		--zmo-text: #ffffff;
		--zmo-text-body: #e6e6e6;
		--zmo-text-sec: #a6a6a6;
		--zmo-text-muted: #8a8a8a;
		--zmo-accent: #ff9e64;
		--zmo-accent-hover: #ffb482;
		--zmo-accent-fg: #000000;
		--zmo-accent-soft: rgba(255,158,100,0.16);
		--zmo-accent-text: #ff9e64;
		--zmo-blue: #79a8ff;
		--zmo-blue-hover: #9bc0ff;
		--zmo-blue-fg: #000000;
		--zmo-shadow: 0 18px 48px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.14);
		--zmo-toast-bg: #171717;
		--zmo-toast-fg: #ffffff;
		--zmo-toast-ok-bg: #0d3b26;
		--zmo-toast-err-bg: #451216;
	}
}
.zmo-backdrop {
	position: fixed; inset: 0; z-index: 200000;
	background: transparent;
}
.zmo-pop {
	position: fixed; z-index: 200005;
	width: 380px; max-width: calc(100vw - 24px); max-height: calc(100vh - 36px);
	overflow-y: auto;
	background: var(--zmo-bg); color: var(--zmo-text);
	border: 1px solid var(--zmo-border); border-radius: 12px;
	box-shadow: var(--zmo-shadow);
	font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
	font-size: 12.5px; line-height: 1.45;
	padding: 12px 14px;
}
.zmo-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.zmo-title { font-weight: 700; font-size: 13.5px; color: var(--zmo-text); display: flex; align-items: center; gap: 6px; }
.zmo-tier { font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 99px; background: var(--zmo-surface-hover); color: var(--zmo-text-sec); }
.zmo-close { border: none; background: transparent; color: var(--zmo-text-muted); cursor: pointer; font-size: 16px; padding: 0 4px; border-radius: 5px; }
.zmo-close:hover { background: var(--zmo-surface-hover); color: var(--zmo-text); }
.zmo-tabs { display: flex; gap: 5px; flex-wrap: wrap; margin-bottom: 10px; }
.zmo-tab {
	border: 1px solid var(--zmo-border); background: var(--zmo-surface-subtle); color: var(--zmo-text-body);
	border-radius: 7px; padding: 4px 8px; font-size: 11.5px; cursor: pointer; font-weight: 500;
}
.zmo-tab.is-active { background: var(--zmo-accent-soft); border-color: var(--zmo-accent); color: var(--zmo-accent-text); font-weight: 700; }
.zmo-row { margin-bottom: 9px; }
.zmo-label { display: block; font-size: 11px; color: var(--zmo-text-muted); font-weight: 600; margin-bottom: 3px; }
.zmo-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.zmo-grid-3 { display: grid; grid-template-columns: 1fr 1.2fr 0.85fr; gap: 6px; }
.zmo-input, .zmo-select, .zmo-textarea {
	width: 100%; box-sizing: border-box;
	background: var(--zmo-surface); color: var(--zmo-text);
	border: 1px solid var(--zmo-border-input); border-radius: 7px;
	padding: 5px 8px; font-size: 12px; font-family: inherit;
	color-scheme: light dark;
}
.zmo-input:focus, .zmo-select:focus, .zmo-textarea:focus { outline: none; border-color: var(--zmo-accent); }
.zmo-textarea { min-height: 54px; resize: vertical; }
.zmo-ann-box {
	max-height: 120px; overflow-y: auto;
	background: var(--zmo-surface-subtle); border: 1px solid var(--zmo-border-soft); border-radius: 8px;
	padding: 6px 8px;
}
.zmo-ann-item { display: flex; align-items: flex-start; gap: 6px; margin-bottom: 5px; font-size: 11.5px; color: var(--zmo-text-body); }
.zmo-ann-item:last-child { margin-bottom: 0; }
.zmo-ann-pg { font-family: ui-monospace, Menlo, monospace; font-size: 10.5px; color: var(--zmo-text-muted); flex-shrink: 0; }
.zmo-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--zmo-border-soft); }
.zmo-btn {
	border: 1px solid var(--zmo-border-input); background: var(--zmo-surface); color: var(--zmo-text);
	border-radius: 7px; padding: 5px 11px; font-size: 12px; font-weight: 600; cursor: pointer;
}
.zmo-btn:hover { background: var(--zmo-surface-hover); }
.zmo-btn-primary { background: var(--zmo-accent); border-color: var(--zmo-accent); color: var(--zmo-accent-fg); }
.zmo-btn-primary:hover { background: var(--zmo-accent-hover); }
.zmo-btn-blue { background: var(--zmo-blue); border-color: var(--zmo-blue); color: var(--zmo-blue-fg); }
.zmo-btn-blue:hover { background: var(--zmo-blue-hover); }
.zmo-msg-preview {
	background: var(--zmo-surface-subtle); border: 1px solid var(--zmo-border-soft); border-radius: 8px;
	padding: 8px 10px; font-size: 11.8px; color: var(--zmo-text-body);
	max-height: 160px; overflow-y: auto; white-space: pre-wrap; word-break: break-word;
}
.zmo-msg-preview.is-warn {
	background: var(--zmo-accent-soft); border-color: var(--zmo-accent); color: var(--zmo-accent-text);
}
.zmo-check-row { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--zmo-text-sec); cursor: pointer; }
.zmo-subtext { font-size: 11.5px; color: var(--zmo-text-sec); }
.zmo-muted { font-size: 11px; color: var(--zmo-text-muted); }
.zmo-item-title { font-weight: 600; color: var(--zmo-text); }
.zmo-toast {
	position: fixed; right: 20px; bottom: 20px; z-index: 200010;
	background: var(--zmo-toast-bg); color: var(--zmo-toast-fg); padding: 9px 14px; border-radius: 9px;
	font-size: 12.5px; border: 1px solid var(--zmo-border-soft); box-shadow: 0 8px 24px rgba(0,0,0,0.4);
	display: flex; align-items: center; gap: 10px;
}
.zmo-toast.is-ok { background: var(--zmo-toast-ok-bg); }
.zmo-toast.is-err { background: var(--zmo-toast-err-bg); }
/* GPU-only Orca state animations */
@keyframes zmo-breathe {
	0%, 100% { transform: scale(1); opacity: 0.92; }
	50% { transform: scale(1.45); opacity: 0.32; }
}
@keyframes zmo-spin {
	from { transform: rotate(0deg); }
	to { transform: rotate(360deg); }
}
@keyframes zmo-double-pulse {
	0%, 55%, 100% { opacity: 1; }
	12%, 30% { opacity: 0.25; }
	21%, 39% { opacity: 1; }
}
.zmo-dot-working { animation: zmo-breathe 2.2s ease-in-out infinite; will-change: transform, opacity; }
.zmo-dot-dispatching { animation: zmo-spin 1.2s linear infinite; will-change: transform; }
.zmo-dot-waiting { animation: zmo-double-pulse 3.6s ease-in-out infinite; will-change: opacity; }
body.zmo-paused-anim .zmo-dot-working,
body.zmo-paused-anim .zmo-dot-dispatching,
body.zmo-paused-anim .zmo-dot-waiting { animation-play-state: paused !important; }
@media (prefers-reduced-motion: reduce) {
	.zmo-dot-working, .zmo-dot-dispatching, .zmo-dot-waiting { animation: none !important; }
}
`;
		document.documentElement.appendChild(style);
	}

	function showToast(msg, variant = 'info', durationMs = 3200) {
		ensureStyles();
		let el = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
		el.className = `zmo-toast${variant === 'ok' ? ' is-ok' : (variant === 'err' ? ' is-err' : '')}`;
		el.textContent = msg;
		(document.body || document.documentElement).appendChild(el);
		setTimeout(() => { try { el.remove(); } catch (_) {} }, durationMs);
	}

	function closeOverlay() {
		if (_activeOverlay) {
			try { _activeOverlay.remove(); } catch (_) {}
			_activeOverlay = null;
		}
	}

	function positionPopover(pop, anchorX, anchorY) {
		let vw = window.innerWidth || 1200;
		let vh = window.innerHeight || 800;
		let w = pop.offsetWidth || 380;
		let h = pop.offsetHeight || 360;
		let left = Math.max(12, Math.min(vw - w - 12, (anchorX || vw / 2) - w / 2));
		let top = Math.max(12, Math.min(vh - h - 12, anchorY || 72));
		pop.style.left = `${Math.round(left)}px`;
		pop.style.top = `${Math.round(top)}px`;
	}

	function el(tag, attrs = {}, ...children) {
		let node = document.createElementNS('http://www.w3.org/1999/xhtml', tag);
		for (let [k, v] of Object.entries(attrs || {})) {
			if (v === null || v === undefined || v === false) continue;
			if (k === 'className') node.className = v;
			else if (k === 'textContent') node.textContent = v;
			else if (k === 'value') node.value = String(v);
			else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
			else node.setAttribute(k, String(v));
		}
		for (let c of children.flat()) {
			if (c === null || c === undefined || c === false) continue;
			node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
		}
		return node;
	}

	async function openTriggerPopover({ docKey = '', planId = '', preset = '', anchorX = null, anchorY = null, instant = false } = {}) {
		await ensureLoaded();
		ensureStyles();

		let kind = (preset === 'plan-execute' || (planId && !docKey) || (planId && preset !== 'pdf-revise')) ? 'plan' : 'doc';
		let activePreset = preset || (kind === 'plan' ? 'plan-execute' : 'pdf-revise');

		// Instant zero-popup mode (Shift+click or clickMode === 'instant')
		if (instant || _config.ui.clickMode === 'instant') {
			try {
				let res = await trigger({ kind, docKey, planId, preset: activePreset });
				showToast(`已派发到 ${res.run.env} · ${res.run.title}`, 'ok');
				return res;
			}
			catch (e) {
				if (e?.code === 'ACTIVE_RUN_EXISTS' && e.activeRun) {
					return openRunInspector(e.activeRun.runId, { anchorX, anchorY });
				}
				showToast(`派发失败：${e?.message || e}`, 'err', 4800);
				return null;
			}
		}

		// If there is already an active run for this exact doc/plan and user clicked general status, show inspector
		let resolved = await resolveTarget({ docKey, planId, preset: activePreset });
		let effectivePlanNode = resolved.linkedPlanNode;
		if (activePreset === 'pdf-to-code' && docKey && !planId) {
			effectivePlanNode = await resolvePlanForPdfToCode(docKey, resolved.docInfo, '');
		}

		let activeExisting = findActiveRunFor({
			kind: planId && !docKey ? 'plan' : 'doc',
			preset: activePreset,
			docKey: resolved.docInfo?.attachmentKey || docKey,
			seriesId: resolved.docInfo?.seriesId || '',
			planId: effectivePlanNode?.id || planId,
		});

		closeOverlay();
		let wrap = el('div', { className: 'zmo-backdrop' });
		let pop = el('div', { className: 'zmo-pop' });
		wrap.appendChild(pop);
		wrap.addEventListener('mousedown', (e) => {
			if (e.target === wrap) closeOverlay();
		});

		let selectedEnv = resolved.target.env;
		let selectedRepoName = resolved.target.repoName;
		let selectedRepoId = resolved.target.repoId;
		let selectedWorktreePath = resolved.target.worktreePath;
		let selectedAgent = resolved.target.agent;
		let selectedModel = resolved.target.model;
		let selectedEffort = resolved.target.effort;
		let selectedPlanId = effectivePlanNode?.id || planId || '';
		let autoCloseGate = false;
		let rememberBinding = false;
		let selectedRevKeys = new Set((resolved.docInfo?.annotations || []).filter(a => a.isRevision).map(a => a.key));

		let titleInput = el('input', {
			className: 'zmo-input',
			type: 'text',
			value: buildSessionTitle({ preset: activePreset, planNode: effectivePlanNode, docInfo: resolved.docInfo }),
			placeholder: 'Orca 会话标题（默认与 Plan 卡片一致）',
		});
		let noteInput = el('textarea', {
			className: 'zmo-textarea',
			placeholder: '可选补充指令（如：重点重画第 3 张图 / 顺便补单测）· Cmd+Enter 发射',
		});

		let envSelect = el('select', { className: 'zmo-select' });
		for (let ev of ['1002', '1003', 'local']) {
			let opt = el('option', { value: ev }, ev === 'local' ? 'local (本机 1001)' : `${ev} (远端算力机)`);
			if (ev === selectedEnv) opt.selected = true;
			envSelect.appendChild(opt);
		}
		let repoSelect = el('select', { className: 'zmo-select' });
		repoSelect.appendChild(el('option', { value: `${selectedRepoId}||${selectedRepoName}||${selectedWorktreePath}` }, selectedRepoName || selectedWorktreePath || '默认目录'));

		let agentSelect = el('select', { className: 'zmo-select' });
		for (let ag of ['antigravity', 'dsh', 'claude', 'codex', 'pi']) {
			let opt = el('option', { value: ag }, ag);
			if (ag === selectedAgent) opt.selected = true;
			agentSelect.appendChild(opt);
		}

		let modelSelect = el('select', { className: 'zmo-select' });
		let effortSelect = el('select', { className: 'zmo-select' });

		function populateModelsFromCache() {
			modelSelect.replaceChildren();
			effortSelect.replaceChildren();
			let cachedAgents = _modelsCache?.[selectedEnv]?.agents || [];
			let agentEntry = cachedAgents.find(a => a.agent === selectedAgent);
			let models = agentEntry?.models || [];
			if (!models.length) {
				models = [
					{ id: 'gemini-4-neon', label: 'Gemini Neon', efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra' }] },
					{ id: 'gemini-4-carbon', label: 'Gemini Carbon', efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] },
				];
			}
			modelSelect.appendChild(el('option', { value: '' }, '宿主默认模型'));
			for (let m of models) {
				let opt = el('option', { value: m.id }, m.label || m.id);
				if (m.id === selectedModel) opt.selected = true;
				modelSelect.appendChild(opt);
			}
			let curModelObj = models.find(m => m.id === modelSelect.value) || models[0];
			let efforts = curModelObj?.efforts?.length
				? curModelObj.efforts
				: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra' }];
			effortSelect.appendChild(el('option', { value: '' }, '默认强度'));
			for (let ef of efforts) {
				let opt = el('option', { value: ef.value }, ef.label || ef.value);
				if (ef.value === selectedEffort) opt.selected = true;
				effortSelect.appendChild(opt);
			}
		}

		async function refreshReposDropdown(ev) {
			try {
				let disc = await discover(ev);
				repoSelect.replaceChildren();
				for (let r of disc.repos) {
					let val = `${r.id}||${r.name}||${r.path}`;
					let opt = el('option', { value: val }, `${r.name} (${r.kind})`);
					if (r.id === selectedRepoId || r.name === selectedRepoName) opt.selected = true;
					repoSelect.appendChild(opt);
				}
				if (repoSelect.value) {
					let [rid, rname, rpath] = repoSelect.value.split('||');
					selectedRepoId = rid;
					selectedRepoName = rname;
					selectedWorktreePath = rpath;
				}
			}
			catch (_) {}
		}

		envSelect.addEventListener('change', () => {
			selectedEnv = envSelect.value;
			selectedRepoId = '';
			selectedRepoName = '';
			selectedWorktreePath = '';
			void refreshReposDropdown(selectedEnv);
			populateModelsFromCache();
			void getModels(selectedEnv, { backgroundRefresh: true });
		});
		repoSelect.addEventListener('change', () => {
			let [rid, rname, rpath] = String(repoSelect.value || '').split('||');
			selectedRepoId = rid || '';
			selectedRepoName = rname || '';
			selectedWorktreePath = rpath || '';
		});
		agentSelect.addEventListener('change', () => {
			selectedAgent = agentSelect.value;
			populateModelsFromCache();
		});
		modelSelect.addEventListener('change', () => {
			selectedModel = modelSelect.value;
			populateModelsFromCache();
		});
		effortSelect.addEventListener('change', () => {
			selectedEffort = effortSelect.value;
		});

		populateModelsFromCache();
		void refreshReposDropdown(selectedEnv);
		void getModels(selectedEnv, { backgroundRefresh: true });

		// Preset tabs
		let presetKeys = kind === 'plan'
			? (docKey ? ['plan-execute', 'action-brief-pdf', 'pdf-revise', 'pdf-to-code', 'pdf-discuss'] : ['plan-execute', 'action-brief-pdf', 'pdf-to-code'])
			: ['pdf-revise', 'action-brief-pdf', 'pdf-to-code', 'pdf-discuss', 'pdf-export-feishu'];
		let tabsWrap = el('div', { className: 'zmo-tabs' });
		function renderTabs() {
			tabsWrap.replaceChildren();
			for (let pk of presetKeys) {
				let btn = el('button', {
					type: 'button',
					className: `zmo-tab${activePreset === pk ? ' is-active' : ''}`,
					onClick: () => {
						activePreset = pk;
						let pp = _config.presets?.[pk];
						if (pp?.model) selectedModel = pp.model;
						if (pp?.effort) selectedEffort = pp.effort;
						populateModelsFromCache();
						titleInput.value = buildSessionTitle({ preset: activePreset, planNode: effectivePlanNode, docInfo: resolved.docInfo });
						renderTabs();
					},
				}, PRESET_META[pk]?.label || pk);
				tabsWrap.appendChild(btn);
			}
		}
		renderTabs();

		// Active run warning banner if one is already running
		let activeBanner = null;
		if (activeExisting) {
			activeBanner = el('div', { className: 'zmo-row' },
				el('div', {
					className: 'zmo-msg-preview is-warn',
				},
				`当前已有运行中的会话「${activeExisting.title}」（${activeExisting.env} · ${activeExisting.state}）。`,
				el('div', { style: 'margin-top:6px; display:flex; gap:6px;' },
					el('button', {
						type: 'button',
						className: 'zmo-btn',
						onClick: () => openRunInspector(activeExisting.runId, { anchorX, anchorY }),
					}, '查看进度 / 追问'),
					el('button', {
						type: 'button',
						className: 'zmo-btn',
						onClick: () => void openInOrca(activeExisting.runId),
					}, '切去 Orca')
				))
			);
		}

		// Annotation pre-classification list (for PDF presets)
		let annSection = null;
		if (resolved.docInfo && resolved.docInfo.annotations.length > 0) {
			let listEl = el('div', { className: 'zmo-ann-box' });
			for (let a of resolved.docInfo.annotations.slice(0, 25)) {
				let cb = el('input', { type: 'checkbox' });
				cb.checked = selectedRevKeys.has(a.key);
				cb.addEventListener('change', () => {
					if (cb.checked) selectedRevKeys.add(a.key);
					else selectedRevKeys.delete(a.key);
				});
				let snippet = a.comment || a.text || `${a.type} 标注`;
				listEl.appendChild(
					el('label', { className: 'zmo-ann-item' },
						cb,
						el('span', { className: 'zmo-ann-pg' }, `p.${a.pageLabel}`),
						el('span', {}, snippet.slice(0, 72))
					)
				);
			}
			annSection = el('div', { className: 'zmo-row' },
				el('span', { className: 'zmo-label' }, `批注预分类（勾选=待修订/执行，未勾=认可保留 · 共 ${resolved.docInfo.annotations.length} 条）`),
				listEl
			);
		}

		let rememberCb = el('input', { type: 'checkbox' });
		rememberCb.addEventListener('change', () => { rememberBinding = rememberCb.checked; });

		let gateCbWrap = null;
		if (effectivePlanNode?.humanGate) {
			let gcb = el('input', { type: 'checkbox' });
			gcb.addEventListener('change', () => { autoCloseGate = gcb.checked; });
			gateCbWrap = el('label', { className: 'zmo-check-row', style: 'margin-bottom:6px;' },
				gcb,
				`修订完成后自动放行门禁「${effectivePlanNode.title.slice(0, 24)}」`
			);
		}

		async function doSubmit() {
			try {
				let overrideTarget = {
					env: selectedEnv,
					repoId: selectedRepoId,
					repoName: selectedRepoName,
					worktreePath: selectedWorktreePath,
					agent: selectedAgent,
					model: modelSelect.value || '',
					effort: effortSelect.value || '',
				};
				if (rememberBinding) {
					if (selectedPlanId) {
						await bindTarget({ scope: 'plan', ref: selectedPlanId, target: overrideTarget });
					}
					else if (docKey) {
						await bindTarget({ scope: 'doc', ref: docKey, target: overrideTarget });
					}
				}
				closeOverlay();
				let res = await trigger({
					kind,
					docKey,
					planId: selectedPlanId,
					preset: activePreset,
					target: overrideTarget,
					title: titleInput.value.trim(),
					note: noteInput.value.trim(),
					autoCloseGate,
					forceNew: !!activeExisting,
					selectedRevisionKeys: resolved.docInfo ? Array.from(selectedRevKeys) : null,
				});
				showToast(`已派发至 ${res.run.env} · ${res.run.title}`, 'ok');
			}
			catch (e) {
				showToast(`派发失败：${e?.message || e}`, 'err', 4800);
			}
		}

		noteInput.addEventListener('keydown', (e) => {
			if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
				e.preventDefault();
				void doSubmit();
			}
		});

		pop.append(...[
			el('div', { className: 'zmo-head' },
				el('div', { className: 'zmo-title' },
					'派发到 Orca',
					el('span', { className: 'zmo-tier', title: resolved.reason }, `${resolved.tier} · ${resolved.reason.slice(0, 18)}`)
				),
				el('button', { type: 'button', className: 'zmo-close', onClick: closeOverlay }, '×')
			),
			activeBanner,
			tabsWrap,
			el('div', { className: 'zmo-row zmo-grid-2' },
				el('div', {}, el('span', { className: 'zmo-label' }, '目标机器'), envSelect),
				el('div', {}, el('span', { className: 'zmo-label' }, '目标项目仓库'), repoSelect)
			),
			el('div', { className: 'zmo-row zmo-grid-3' },
				el('div', {}, el('span', { className: 'zmo-label' }, '执行引擎'), agentSelect),
				el('div', {}, el('span', { className: 'zmo-label' }, '模型'), modelSelect),
				el('div', {}, el('span', { className: 'zmo-label' }, '思考强度'), effortSelect)
			),
			el('div', { className: 'zmo-row' },
				el('span', { className: 'zmo-label' }, 'Orca 标签页标题（默认与 Plan 卡片一致）'),
				titleInput
			),
			annSection,
			el('div', { className: 'zmo-row' },
				el('span', { className: 'zmo-label' }, '临时补充指令'),
				noteInput
			),
			gateCbWrap,
			el('div', { className: 'zmo-foot' },
				el('label', { className: 'zmo-check-row' }, rememberCb, '记住绑定到此项目/文档'),
				el('div', { style: 'display:flex; gap:6px;' },
					el('button', { type: 'button', className: 'zmo-btn', onClick: closeOverlay }, '取消'),
					el('button', {
						type: 'button',
						className: activePreset === 'pdf-to-code' ? 'zmo-btn zmo-btn-blue' : 'zmo-btn zmo-btn-primary',
						onClick: () => void doSubmit(),
					}, activeExisting ? '强制新开 Tab' : '异步发射')
				)
			),
		].filter(Boolean));

		(document.body || document.documentElement).appendChild(wrap);
		_activeOverlay = wrap;
		positionPopover(pop, anchorX, anchorY);
		try { noteInput.focus(); } catch (_) {}
		return true;
	}

	async function openRunInspector(runId, { anchorX = null, anchorY = null } = {}) {
		await ensureLoaded();
		ensureStyles();
		let run = _runs.find(r => r.runId === runId || r.orcaSessionId === runId);
		if (!run) {
			showToast('未找到对应的 Orca 运行记录', 'err');
			return null;
		}
		closeOverlay();

		let wrap = el('div', { className: 'zmo-backdrop' });
		let pop = el('div', { className: 'zmo-pop' });
		wrap.appendChild(pop);
		wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeOverlay(); });

		let replyInput = el('input', {
			className: 'zmo-input',
			type: 'text',
			placeholder: '向此 Orca 会话追加一句指令（Enter 发送）…',
		});
		let msgBox = el('div', { className: 'zmo-msg-preview' },
			run.error
				? `错误：${run.error}`
				: (run.lastMessage || '远端 Agent 正在执行，尚未返回最新回复…')
		);

		async function doSend() {
			let txt = replyInput.value.trim();
			if (!txt) return;
			try {
				await sendToRun(run.runId, txt);
				replyInput.value = '';
				showToast('指令已发送至 Orca 会话', 'ok');
				closeOverlay();
			}
			catch (e) {
				showToast(`发送失败：${e?.message || e}`, 'err', 4200);
			}
		}

		replyInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				void doSend();
			}
		});

		let elapsed = run.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(run.startedAt)) / 60000)) : 0;

		pop.append(
			el('div', { className: 'zmo-head' },
				el('div', { className: 'zmo-title' },
					run.title || run.runId,
					el('span', { className: 'zmo-tier' }, `${run.env} · ${run.state}`)
				),
				el('button', { type: 'button', className: 'zmo-close', onClick: closeOverlay }, '×')
			),
			el('div', { className: 'zmo-row zmo-subtext' },
				`${run.repoName || run.worktreePath} · ${run.agent}${run.model ? ` / ${run.model}` : ''}${run.effort ? ` (${run.effort})` : ''} · 已耗时 ${elapsed} 分钟`
			),
			el('div', { className: 'zmo-row' },
				el('span', { className: 'zmo-label' }, '最新输出摘要'),
				msgBox
			),
			run.orcaSessionId ? el('div', { className: 'zmo-row', style: 'display:flex; gap:6px;' },
				replyInput,
				el('button', { type: 'button', className: 'zmo-btn zmo-btn-primary', onClick: () => void doSend() }, '发送')
			) : null,
			el('div', { className: 'zmo-foot' },
				el('div', { style: 'display:flex; gap:6px;' },
					el('button', {
						type: 'button',
						className: 'zmo-btn',
						onClick: async () => {
							await syncActiveRuns({ runId: run.runId });
							msgBox.textContent = run.error ? `错误：${run.error}` : (run.lastMessage || '已刷新，暂无新消息');
						},
					}, '刷新状态'),
					run.state === 'error' ? el('button', {
						type: 'button',
						className: 'zmo-btn zmo-btn-primary',
						onClick: async () => {
							closeOverlay();
							await trigger({
								kind: run.kind,
								docKey: run.attachmentKey || run.docKey,
								planId: run.planId,
								preset: run.preset,
								forceNew: true,
								retryOperationId: run.operationId || '',
							});
							showToast('已重新派发到 Orca', 'ok');
						},
					}, '重试') : null
				),
				el('div', { style: 'display:flex; gap:6px;' },
					el('button', {
						type: 'button',
						className: 'zmo-btn',
						onClick: () => void openInOrca(run.runId),
					}, '在 Orca 中打开'),
					el('button', {
						type: 'button',
						className: 'zmo-btn',
						onClick: () => openTriggerPopover({
							docKey: run.attachmentKey || run.docKey,
							planId: run.planId,
							preset: run.preset,
							anchorX,
							anchorY,
						}),
					}, '新开 Tab')
				)
			)
		);

		document.documentElement.appendChild(wrap);
		_activeOverlay = wrap;
		positionPopover(pop, anchorX, anchorY);
		return true;
	}

	async function launchCurrentWave({ parentId = '', anchorX = null, anchorY = null } = {}) {
		await ensureLoaded();
		ensureStyles();
		if (!window.ZoteroMindPlan) return null;
		let store = await ZoteroMindPlan.ensureLoaded();
		let exec = ZoteroMindPlan.getExecutionPlan({ parentId: parentId || null });
		let ready = (exec?.ready || []).filter(n =>
			n.status === 'todo'
			&& !n.humanGate
			&& !n.execution?.humanGate
			&& !findActiveRunFor({ kind: 'plan', preset: 'plan-execute', planId: n.id })
		);
		if (!ready.length) {
			let waitingH = exec?.waitingHuman?.length || 0;
			showToast(
				waitingH > 0
					? `当前无自动就绪任务，有 ${waitingH} 项停在人工门禁等待处理`
					: '当前没有可并行拉起的就绪卡片',
				'info',
				4200
			);
			return null;
		}

		// Filter out same-worktree conflicts (only genuinely in_progress nodes / non-done active runs block a worktree)
		await reconcileRunsWithPlanStore(store);
		let seenWt = collectBusyWorktrees(store);
		let waveBatch = [];
		let skippedConflict = [];
		for (let n of ready) {
			if (n.worktree) {
				let key = n.worktree.trim().toLowerCase();
				if (seenWt.has(key)) {
					skippedConflict.push(n);
					continue;
				}
				seenWt.add(key);
			}
			waveBatch.push(n);
		}

		closeOverlay();
		let wrap = el('div', { className: 'zmo-backdrop' });
		let pop = el('div', { className: 'zmo-pop', style: 'width:420px;' });
		wrap.appendChild(pop);
		wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeOverlay(); });

		let selectedIds = new Set(waveBatch.map(n => n.id));
		let listBox = el('div', { className: 'zmo-ann-box', style: 'max-height:220px;' });
		for (let n of waveBatch) {
			let cb = el('input', { type: 'checkbox' });
			cb.checked = true;
			cb.addEventListener('change', () => {
				if (cb.checked) selectedIds.add(n.id);
				else selectedIds.delete(n.id);
			});
			listBox.appendChild(
				el('label', { className: 'zmo-ann-item' },
					cb,
					el('div', {},
						el('div', { className: 'zmo-item-title' }, n.title),
						el('div', { className: 'zmo-muted' },
							`${n.worktree ? `worktree: ${n.worktree} · ` : ''}${n.parallelGroup ? `并行组: ${n.parallelGroup}` : '独立 Tab'}`
						)
					)
				)
			);
		}

		pop.append(
			el('div', { className: 'zmo-head' },
				el('div', { className: 'zmo-title' }, `⚡ 一键拉起当前 Wave（${waveBatch.length} 张卡）`),
				el('button', { type: 'button', className: 'zmo-close', onClick: closeOverlay }, '×')
			),
			el('div', { className: 'zmo-row zmo-subtext' },
				`前置依赖均已满足、已自动跳过人工门禁${skippedConflict.length ? `及 ${skippedConflict.length} 项同 worktree 冲突` : ''}，每张卡将按继承的项目与模型配置各开一个独立 Orca Tab。`
			),
			el('div', { className: 'zmo-row' }, listBox),
			el('div', { className: 'zmo-foot' },
				el('span', { className: 'zmo-muted' }, `人工门禁中：${exec?.waitingHuman?.length || 0} 项`),
				el('div', { style: 'display:flex; gap:6px;' },
					el('button', { type: 'button', className: 'zmo-btn', onClick: closeOverlay }, '取消'),
					el('button', {
						type: 'button',
						className: 'zmo-btn zmo-btn-primary',
						onClick: async () => {
							closeOverlay();
							let launched = 0;
							let failed = 0;
							for (let id of selectedIds) {
								try {
									await trigger({ kind: 'plan', planId: id, preset: 'plan-execute' });
									launched++;
								}
								catch (_) {
									failed++;
								}
							}
							showToast(`Wave 已并发派发 ${launched} 个 Orca Tab${failed ? `（${failed} 项跳过/失败）` : ''}`, failed ? 'info' : 'ok', 4200);
						},
					}, `并发拉起 (${selectedIds.size})`)
				)
			)
		);

		document.documentElement.appendChild(wrap);
		_activeOverlay = wrap;
		positionPopover(pop, anchorX, anchorY);
		return true;
	}

	// ---- Init & Lifecycle ----

	function init() {
		if (_initialized) return;
		_initialized = true;
		ensureStyles();
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', () => {
				if (document.body) {
					document.body.classList.toggle('zmo-paused-anim', !!document.hidden);
				}
				if (!document.hidden) {
					onFocusChanged();
				}
				else {
					clearPollTimer();
				}
			});
		}
		if (typeof window !== 'undefined') {
			window.addEventListener('zotero-tabs-updated', () => {
				onFocusChanged();
			});
			window.addEventListener('focus', () => {
				if (document.body) document.body.classList.remove('zmo-paused-anim');
				if (getFocusScopedActiveRuns().length) {
					void syncActiveRuns({ focusOnly: true }).finally(() => scheduleNextPollIfNeeded());
				}
				// Sweep any 12h auto-close tabs & 7-day expired sticky sessions that became due while Mac was asleep
				void sweepAutoCloseTabs();
				void sweepExpiredSessions();
			});
			window.addEventListener('blur', () => {
				scheduleNextPollIfNeeded();
			});
		}
		void ensureLoaded().then(async () => {
			if (window.ZoteroMindPlan) {
				await reconcileRunsWithPlanStore().catch(() => {});
			}
			onFocusChanged();
		});
	}

	if (typeof window !== 'undefined') {
		window.addEventListener('load', () => {
			try { init(); } catch (e) { Zotero.logError(e); }
		}, { once: true });
	}

	return {
		init,
		ensureLoaded,
		subscribe,
		getConfig: async () => (await ensureLoaded()).config,
		updateConfig,
		listBindings,
		getAutoRelayStatus,
		handlePlanDoneAutoRelay,
		reconcileRunsWithPlanStore,
		sweepDeferredWorktreeRelays,
		dispatchWaveHeadless,
		parseMotionGateMeta,
		deriveNextVideoVersionOnRejection,
		getRuns: async ({ activeOnly = false, ref = '', limit = 50 } = {}) => {
			await ensureLoaded();
			let list = activeOnly ? getActiveRuns() : [..._runs];
			if (ref) {
				let r = String(ref).trim();
				list = list.filter(x => x.runId === r || x.orcaSessionId === r || x.docKey === r || x.attachmentKey === r || x.planId === r || x.seriesId === r);
			}
			return list.slice(0, Math.max(1, Math.min(200, Number(limit) || 50)));
		},
		getHealth,
		discover,
		getModels,
		resolveTarget,
		bindTarget,
		unbindTarget,
		listPrompts,
		getPromptTemplate,
		setPromptTemplate,
		trigger,
		sendToRun,
		readRun,
		syncActiveRuns,
		onFocusChanged,
		getCurrentFocusScope,
		onAutoCloseTab,
		sweepAutoCloseTabs,
		sweepLifecycleGc,
		getLifecycleSummary,
		getDocMemory,
		recordDocMemorySnapshot,
		closeRunTab,
		onSessionExpired,
		sweepExpiredSessions,
		removeStickySessionForPlan,
		removeStickySessionForDoc,
		getStickySessions: async () => {
			await ensureLoaded();
			await sweepExpiredSessions();
			return JSON.parse(JSON.stringify(_sessions || { version: SCHEMA_VERSION, ttlDays: 7, entries: {} }));
		},
		openInOrca,
		notifyExternalWrite,
		getWaitingQueue,
		pushToWaitingQueue,
		resolveLatestDocKey,
		completeLinkedPlan,
		handleReaderDecision,
		openNextWaitingDoc,
		getReaderToolbarState,
		getLatestRunFor,
		findActiveRunFor,
		openTriggerPopover,
		openRunInspector,
		launchCurrentWave,
		showToast,
		PRESET_META,
		VALID_STATES,
	};
})();
