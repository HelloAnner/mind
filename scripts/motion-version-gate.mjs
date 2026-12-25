#!/usr/bin/env node
/**
 * motion-version-gate.mjs — 1003 Motion Studio per-version (vN) Mind Plan Gate Hook
 *
 * Triggered automatically whenever 1003:~/motion renders a versioned master video
 * (`04-交付/*_vN.mp4` or `*-vN.mp4`), or invoked manually on existing inventory MP4s.
 *
 * Pipeline:
 *   1. Parse version number vN, locate sibling `.srt`, `storyboard/beat-sheet/timeline` & previous v(N-1) MP4.
 *   2. Probe video/audio specs & chapter bookmarks via `ffprobe`; scan subtitles for red-line leaks.
 *   3. Extract 6-9 high-clarity keyframes (`ffmpeg`) into a 2-4 page Warm-Stone A4 Verification PDF
 *      compiled locally on the compute host (`tectonic` + `print-study-pdf/scripts/build_pdf.py`).
 *   4. Transfer PDF + native `.tex`/`figures/*.png` source archive to 1001 Mind over resilient SSH
 *      (auto-fallback: local -> direct 1001 -> nested hop via 1002 -> 1001).
 *   5. Import into 1001 Zotero (`zmind item import --source-dir`) and idempotently create/update the
 *      `[vN 成片确认]` humanGate child node (`--need-review --auto-shift`) under the video parent Plan card.
 *      When a prior `[vN 重剪]` node exists (derived from v(N-1) annotation rejection), wires dependency
 *      and marks the edit node `done`.
 *
 * Zero background daemons, zero idle CPU — purely post-render event-driven.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_PATH_PREFIX = '/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin';

const DEFAULT_REDLINE_PATTERNS = [
	{ label: '内网 IP', re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g },
	{ label: '密钥/Token', re: /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g },
	{ label: '内部域后缀', re: /\b[a-z0-9-]+\.(?:fineres|internal|corp)\.(?:com|net|local)\b/gi },
];

export function parseVersionFromFilename(filePath) {
	const base = path.basename(String(filePath || ''));
	const m = base.match(/(?:^|[_\-\s])v(\d+)(?:[_\-]\d{8,14})?\.mp4$/i);
	if (!m) return null;
	const version = Number.parseInt(m[1], 10);
	if (!Number.isFinite(version) || version < 1) return null;
	const stem = base
		.replace(/(?:[_\-\s])v\d+(?:[_\-]\d{8,14})?\.mp4$/i, '')
		.replace(/\.mp4$/i, '')
		.replace(/[_-]+$/g, '')
		.trim();
	return { version, stem: stem || base.replace(/\.mp4$/i, ''), filename: base };
}

export function formatDuration(sec) {
	const total = Math.max(0, Number(sec) || 0);
	const m = Math.floor(total / 60);
	const s = Math.floor(total % 60);
	return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function parseSrt(content) {
	const blocks = String(content || '').replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
	const cues = [];
	for (const block of blocks) {
		const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
		if (lines.length < 2) continue;
		const timeIdx = lines.findIndex(l => l.includes('-->'));
		if (timeIdx < 0) continue;
		const m = lines[timeIdx].match(/(\d{2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,.]\d{3})/);
		if (!m) continue;
		const toSec = (ts) => {
			const [hh, mm, ssMs] = ts.replace(',', '.').split(':');
			return Number(hh) * 3600 + Number(mm) * 60 + Number(ssMs);
		};
		const text = lines.slice(timeIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
		if (!text) continue;
		cues.push({
			startSec: toSec(m[1]),
			endSec: toSec(m[2]),
			startLabel: formatDuration(toSec(m[1])),
			endLabel: formatDuration(toSec(m[2])),
			text,
		});
	}
	return cues;
}

export function scanRedLines(cues = [], extraText = '', extraKeywords = []) {
	const findings = [];
	const patterns = [...DEFAULT_REDLINE_PATTERNS];
	for (const kw of extraKeywords) {
		const clean = String(kw || '').trim();
		if (!clean) continue;
		const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		patterns.push({ label: `自定义敏感词(${clean})`, re: new RegExp(escaped, 'gi') });
	}
	const checkLine = (where, text) => {
		for (const p of patterns) {
			p.re.lastIndex = 0;
			const matches = String(text || '').match(p.re);
			if (matches && matches.length) {
				findings.push({
					where,
					label: p.label,
					match: matches[0],
					snippet: String(text || '').slice(0, 80),
				});
			}
		}
	};
	if (extraText) checkLine('标题/元数据', extraText);
	for (const c of cues) {
		checkLine(c.startLabel, c.text);
	}
	return findings;
}

export function latexEscape(str) {
	return String(str ?? '')
		.replace(/\\/g, '\\textbackslash{}')
		.replace(/([#$%&_{}])/g, '\\$1')
		.replace(/~/g, '\\textasciitilde{}')
		.replace(/\^/g, '\\textasciicircum{}')
		.replace(/\n/g, ' ');
}

export function buildGateMetaBlock({
	role = 'gate',
	version,
	prevVersion = null,
	editPlanId = '',
	project = '',
	baseName = '',
	episodeDir = '',
	mp4Path = '',
	parentPlanId = '',
	collection = 'plan',
	env = '1003',
	repoName = 'motion',
}) {
	return [
		'[motion-version-gate]',
		`role=${role}`,
		`version=${version}`,
		prevVersion ? `prevVersion=${prevVersion}` : '',
		editPlanId ? `editPlanId=${editPlanId}` : '',
		project ? `project=${project}` : '',
		baseName ? `baseName=${baseName}` : '',
		episodeDir ? `episodeDir=${episodeDir}` : '',
		mp4Path ? `mp4Path=${mp4Path}` : '',
		parentPlanId ? `parentPlanId=${parentPlanId}` : '',
		`collection=${collection || 'plan'}`,
		`env=${env || '1003'}`,
		`repoName=${repoName || 'motion'}`,
	].filter(Boolean).join('\n');
}

export function buildLatexSource({
	dateStr,
	baseName,
	version,
	mp4RelPath,
	probe,
	prevProbe = null,
	keyframes = [],
	chapters = [],
	cues = [],
	redlineFindings = [],
	parentPlanId = '',
	episodeRelDir = '',
}) {
	const durLabel = formatDuration(probe.durationSec);
	const resLabel = `${probe.width || 1920}x${probe.height || 1080}`;
	const fpsLabel = probe.fps ? `${probe.fps} fps` : '30 fps';
	const sizeLabel = `${(probe.fileSizeMB || 0).toFixed(1)} MB`;
	const deltaStr = prevProbe
		? `对比 v${prevProbe.version}：时长 ${(probe.durationSec - prevProbe.durationSec) >= 0 ? '+' : ''}${(probe.durationSec - prevProbe.durationSec).toFixed(1)}s，体积 ${(probe.fileSizeMB - prevProbe.fileSizeMB) >= 0 ? '+' : ''}${(probe.fileSizeMB - prevProbe.fileSizeMB).toFixed(1)} MB`
		: '本作品当前序列首个纳入逐版门禁核验的版本';

	const redlineStatus = redlineFindings.length === 0
		? '通过（0 处疑似敏感泄露）'
		: `发现 ${redlineFindings.length} 处待复核项`;

	const chapterRows = (chapters.length ? chapters : keyframes.map((k, idx) => ({
		startSec: k.sec,
		endSec: keyframes[idx + 1]?.sec ?? probe.durationSec,
		title: k.label || `关键分段 ${idx + 1}`,
	}))).slice(0, 12).map((ch, idx) => {
		const range = `${formatDuration(ch.startSec)}--${formatDuration(ch.endSec)}`;
		return `${idx + 1} & \\codeinline{${latexEscape(range)}} & ${latexEscape(ch.title || `章节 ${idx + 1}`)} \\\\`;
	}).join('\n    ');

	// Build 2-column keyframe grid (3 rows = 6 frames, or up to 4 rows = 8 frames)
	const kfCells = keyframes.slice(0, 8);
	const kfRows = [];
	for (let i = 0; i < kfCells.length; i += 2) {
		const left = kfCells[i];
		const right = kfCells[i + 1];
		const makeCell = (kf) => {
			if (!kf) return '';
			const cap = `${kf.timeLabel}${kf.caption ? ` · ${kf.caption.slice(0, 26)}` : ''}`;
			return `\\begin{minipage}[t]{0.485\\linewidth}\\centering\n`
				+ `  \\includegraphics[width=\\linewidth]{${kf.relPath}}\\\\[2pt]\n`
				+ `  {\\footnotesize\\color{psMuted}\\codeinline{${latexEscape(kf.timeLabel)}} \\enspace ${latexEscape((kf.caption || `关键帧 #${kf.index}`).slice(0, 32))}}\n`
				+ `\\end{minipage}`;
		};
		kfRows.push(`${makeCell(left)} \\hfill ${makeCell(right)}\\\\[8pt]`);
	}

	// Sample up to 16 evenly spaced subtitle cues across the whole duration
	const sampledCues = [];
	if (cues.length <= 16) {
		sampledCues.push(...cues);
	}
	else {
		for (let i = 0; i < 16; i++) {
			const idx = Math.min(cues.length - 1, Math.round((i * (cues.length - 1)) / 15));
			sampledCues.push(cues[idx]);
		}
	}
	const cueRows = sampledCues.length
		? sampledCues.map(c => `\\codeinline{${latexEscape(c.startLabel)}--${latexEscape(c.endLabel)}} & ${latexEscape(c.text.slice(0, 96))} \\\\`).join('\n    ')
		: `\\codeinline{00:00--${latexEscape(durLabel)}} & （本片为纯视觉/音乐卡点片或未生成外挂 SRT 字幕，请结合第 2 页关键帧核验画面文案） \\\\`;

	const redlineRows = redlineFindings.length
		? redlineFindings.slice(0, 10).map(f => `\\codeinline{${latexEscape(f.where)}} & ${latexEscape(f.label)} & \\codeinline{${latexEscape(f.match)}} & ${latexEscape(f.snippet)} \\\\`).join('\n    ')
		: `全片 & 内网 IP / 密钥 / 内部域名扫描 & 0 命中 & 自动脱敏初检通过（仍请人工复核关键帧画面角落） \\\\`;

	return `% ============================================================================
% ${dateStr} ${baseName} v${version} 成片核验单 (Auto-generated by motion-version-gate)
% ============================================================================
\\documentclass[fontsize=10pt,paper=a4]{scrartcl}
\\usepackage[study]{print-study}

\\studycategory{1003 Motion 视频逐版核验单 · v${version}}
\\studytitle{${latexEscape(baseName)}（v${version} 成片核验）}
\\studysubtitle{分镜关键帧接触表、字幕时间码与脱敏红线审计}
\\studymeta{渲染日期：${latexEscape(dateStr)} \\enspace · \\enspace 版本：v${version} \\enspace · \\enspace 时长：${latexEscape(durLabel)} \\enspace · \\enspace 规格：${latexEscape(resLabel)} / ${latexEscape(fpsLabel)}}
\\studyshorttitle{${latexEscape(dateStr)} · ${latexEscape(baseName)} v${version} 成片核验}

\\begin{document}
\\makestudyheader

\\begin{leadbox}
\\textbf{核验摘要：}\\codeinline{1003} 已完成 \\textbf{${latexEscape(baseName)}} \\codeinline{v${version}}（${latexEscape(durLabel)}，${latexEscape(resLabel)}，${latexEscape(sizeLabel)}）。${latexEscape(deltaStr)}；脱敏初检：${latexEscape(redlineStatus)}。

认可点「已确认」放行发布；需修改写红字批注点「已批注」自动派生 \\codeinline{v${version + 1}} 重剪节点。
\\end{leadbox}

\\section{成片技术规格与版本变更对齐}

\\begin{studytable}[htbp]
  \\caption{v${version} 成片编码规格、源文件锚点与验收状态\\label{tab:specs}}
  \\begin{tabularx}{\\linewidth}{L{3.2cm} Y}
    \\toprule
    \\rowcolor{psTableHeader}
    \\thcell{核验维度} & \\thcell{实测值与溯源锚点} \\\\
    \\midrule
    成片路径（1003） & \\codeinline{${latexEscape(mp4RelPath)}} \\\\
    作品目录 / 父计划 & \\codeinline{${latexEscape(episodeRelDir || '-')}} \\enspace / \\enspace \\codeinline{${latexEscape(parentPlanId || '未指定')}} \\\\
    时长与分辨率 & ${latexEscape(durLabel)}（${Number(probe.durationSec || 0).toFixed(2)}\\,s）· ${latexEscape(resLabel)} @ ${latexEscape(fpsLabel)} \\\\
    视频 / 音频编码 & \\codeinline{${latexEscape(probe.videoCodec || 'h264')}} / \\codeinline{${latexEscape(probe.audioCodec || 'aac')}} · 码率 ${latexEscape(String(probe.bitrateKbps || '-'))}\\,kbps · 体积 ${latexEscape(sizeLabel)} \\\\
    版本对比（$\\Delta$） & ${latexEscape(deltaStr)} \\\\
    字幕与脱敏初检 & 字幕条数 ${cues.length} 条 · ${latexEscape(redlineStatus)} \\\\
    \\bottomrule
  \\end{tabularx}
\\end{studytable}

\\begin{studytable}[htbp]
  \\caption{分镜章节与时间码结构\\label{tab:chapters}}
  \\begin{tabularx}{\\linewidth}{L{1.2cm} L{3.2cm} Y}
    \\toprule
    \\rowcolor{psTableHeader}
    \\thcell{序号} & \\thcell{时间范围} & \\thcell{章节 / 分镜主题} \\\\
    \\midrule
    ${chapterRows}
    \\bottomrule
  \\end{tabularx}
\\end{studytable}

\\clearpage
\\section{分镜关键帧接触表（v${version}）}

以下 ${kfCells.length} 帧按全片时间轴均匀/章节采样自最终交付成片 \\codeinline{${latexEscape(path.basename(mp4RelPath))}}，用于在 \\codeinline{1001} 快速核验构图比例、字体清晰度、字幕遮挡与镜头转场，无需切换至 \\codeinline{1003} 翻找目录：

\\vspace{6pt}
\\noindent
${kfRows.join('\n')}

\\clearpage
\\section{字幕抽检与脱敏审计}

\\begin{studytable}[htbp]
  \\caption{关键字幕时间码抽检（全片均匀采样 ${sampledCues.length} 条）\\label{tab:cues}}
  \\begin{tabularx}{\\linewidth}{L{3.1cm} Y}
    \\toprule
    \\rowcolor{psTableHeader}
    \\thcell{时间码} & \\thcell{字幕文案} \\\\
    \\midrule
    ${cueRows}
    \\bottomrule
  \\end{tabularx}
\\end{studytable}

\\begin{studytable}[htbp]
  \\caption{公开发布脱敏红线自动审计\\label{tab:redline}}
  \\begin{tabularx}{\\linewidth}{L{2.0cm} L{2.8cm} L{2.8cm} Y}
    \\toprule
    \\rowcolor{psTableHeader}
    \\thcell{定位} & \\thcell{规则类别} & \\thcell{命中项} & \\thcell{上下文与处置建议} \\\\
    \\midrule
    ${redlineRows}
    \\bottomrule
  \\end{tabularx}
\\end{studytable}

\\begin{leadbox}
\\textbf{人工门禁操作指南（1001 Zotero 阅读器顶栏）：}
\\begin{itemize}
  \\item \\textbf{认可成片 $\\to$ 点「已确认」}：本 \\codeinline{[v${version} 成片确认]} 节点立即标为 \\codeinline{done}，自动放行下游发布或下一阶段波次。
  \\item \\textbf{需要重剪 $\\to$ 写红字批注点「已批注」}：Mind 自动派生 \\codeinline{[v${version + 1} 重剪]} 与 \\codeinline{[v${version + 1} 成片确认]} 节点并切换下游依赖，携全部批注回派 \\codeinline{1003:motion}。
\\end{itemize}
\\end{leadbox}

\\end{document}
`;
}

function withEnvPath(env = process.env) {
	const extra = [
		DEFAULT_PATH_PREFIX,
		path.join(os.homedir(), '.cargo', 'bin'),
		path.join(os.homedir(), 'bin'),
	];
	const nvmBase = path.join(os.homedir(), '.nvm', 'versions', 'node');
	if (fs.existsSync(nvmBase)) {
		const vers = fs.readdirSync(nvmBase).sort();
		if (vers.length) extra.unshift(path.join(nvmBase, vers[vers.length - 1], 'bin'));
	}
	return { ...env, PATH: `${extra.join(':')}:${env.PATH || ''}` };
}

function runCmd(cmd, args, opts = {}) {
	return spawnSync(cmd, args, {
		encoding: 'utf8',
		env: withEnvPath(opts.env || process.env),
		maxBuffer: 20 * 1024 * 1024,
		...opts,
	});
}

function shellQuote(s) {
	return `'${String(s ?? '').replace(/'/g, "'\\''")}'`;
}

function probeVideo(mp4Path) {
	const stat = fs.statSync(mp4Path);
	const res = runCmd('ffprobe', [
		'-v', 'error',
		'-print_format', 'json',
		'-show_format',
		'-show_streams',
		'-show_chapters',
		mp4Path,
	]);
	if (res.status !== 0) {
		throw new Error(`ffprobe failed for ${mp4Path}: ${(res.stderr || res.stdout || '').trim()}`);
	}
	const data = JSON.parse(res.stdout || '{}');
	const vStream = (data.streams || []).find(s => s.codec_type === 'video') || {};
	const aStream = (data.streams || []).find(s => s.codec_type === 'audio') || {};
	let fps = 30;
	if (vStream.avg_frame_rate && vStream.avg_frame_rate.includes('/')) {
		const [n, d] = vStream.avg_frame_rate.split('/').map(Number);
		if (n > 0 && d > 0) fps = Math.round((n / d) * 10) / 10;
	}
	const durationSec = Number(data.format?.duration || vStream.duration || 0);
	const bitrateKbps = data.format?.bit_rate ? Math.round(Number(data.format.bit_rate) / 1000) : 0;
	const chapters = (data.chapters || []).map(ch => ({
		startSec: Number(ch.start_time || 0),
		endSec: Number(ch.end_time || 0),
		title: ch.tags?.title || '',
	}));
	return {
		durationSec,
		width: Number(vStream.width || 1920),
		height: Number(vStream.height || 1080),
		fps,
		videoCodec: vStream.codec_name || 'h264',
		audioCodec: aStream.codec_name || 'none',
		bitrateKbps,
		fileSizeBytes: stat.size,
		fileSizeMB: stat.size / (1024 * 1024),
		chapters,
	};
}

function loadEpisodeMetadata(epDir, mp4Path, version) {
	const deliverDir = path.dirname(mp4Path);
	const prodDir = path.join(epDir, '03-制作');

	// Find sibling SRT
	const candidates = [
		mp4Path.replace(/\.mp4$/i, '.srt'),
		path.join(deliverDir, '正片.srt'),
	];
	let srtPath = '';
	let cues = [];
	for (const p of candidates) {
		if (fs.existsSync(p)) {
			srtPath = p;
			cues = parseSrt(fs.readFileSync(p, 'utf8'));
			break;
		}
	}

	// Find chapters from storyboard.json / beat-sheet.json / timeline.json
	let chapters = [];
	for (const metaName of ['storyboard.json', 'beat-sheet.json', 'timeline.json']) {
		const p = path.join(prodDir, metaName);
		if (!fs.existsSync(p)) continue;
		try {
			const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
			const list = obj.beats || obj.scenes || obj.chapters || [];
			if (Array.isArray(list) && list.length) {
				chapters = list.map((b, idx) => ({
					startSec: Number(b.startSec ?? b.start ?? 0),
					endSec: Number(b.endSec ?? b.end ?? 0),
					title: (b.chapterNum && b.chapterTitle) ? `${b.chapterNum} ${b.chapterTitle}` : (b.chapter || b.title || b.id || `分段 ${idx + 1}`),
				}));
				break;
			}
		}
		catch (_) {}
	}

	// Find previous version MP4 in deliverDir
	let prevMp4 = '';
	let prevVersion = 0;
	if (fs.existsSync(deliverDir)) {
		for (const f of fs.readdirSync(deliverDir)) {
			if (!/\.mp4$/i.test(f)) continue;
			const parsed = parseVersionFromFilename(f);
			if (parsed && parsed.version < version && parsed.version > prevVersion) {
				prevVersion = parsed.version;
				prevMp4 = path.join(deliverDir, f);
			}
		}
	}

	return { srtPath, cues, chapters, prevMp4, prevVersion };
}

function extractKeyframes(mp4Path, probe, chapters, cues, outFiguresDir, count = 6) {
	fs.mkdirSync(outFiguresDir, { recursive: true });
	const dur = Math.max(1, probe.durationSec || 10);
	const n = Math.max(2, Math.min(8, Number(count) || 6));
	const times = [];

	if (chapters.length >= n) {
		for (let i = 0; i < n; i++) {
			const ch = chapters[Math.floor((i * chapters.length) / n)];
			const mid = ch.startSec + Math.max(0.4, (ch.endSec - ch.startSec) * 0.45);
			times.push({
				sec: Math.min(dur - 0.3, Math.max(0.3, mid)),
				label: ch.title || '',
			});
		}
	}
	else {
		for (let i = 0; i < n; i++) {
			const ratio = (i + 0.5) / n;
			const sec = Math.min(dur - 0.3, Math.max(0.3, dur * ratio));
			const matchedCh = chapters.find(ch => sec >= ch.startSec && sec <= ch.endSec);
			times.push({ sec, label: matchedCh?.title || '' });
		}
	}

	const keyframes = [];
	for (let i = 0; i < times.length; i++) {
		const t = times[i];
		const idx = i + 1;
		const fname = `kf-${String(idx).padStart(2, '0')}.png`;
		const absOut = path.join(outFiguresDir, fname);
		const r = runCmd('ffmpeg', [
			'-y',
			'-v', 'error',
			'-ss', t.sec.toFixed(2),
			'-i', mp4Path,
			'-frames:v', '1',
			'-vf', 'scale=960:-2',
			absOut,
		]);
		if (r.status !== 0 || !fs.existsSync(absOut)) {
			throw new Error(`ffmpeg keyframe extraction failed at ${t.sec.toFixed(2)}s: ${(r.stderr || '').trim()}`);
		}
		const cueNear = cues.find(c => t.sec >= c.startSec - 0.8 && t.sec <= c.endSec + 0.8);
		keyframes.push({
			index: idx,
			sec: t.sec,
			timeLabel: formatDuration(t.sec),
			caption: t.label || cueNear?.text || `采样帧 ${idx}`,
			relPath: `figures/${fname}`,
			absPath: absOut,
		});
	}
	return keyframes;
}

function compileVerificationPdf(srcDir, outPdfPath, { compileHost = '' } = {}) {
	const buildScript = path.join(os.homedir(), '.gemini', 'skills', 'print-study-pdf', 'scripts', 'build_pdf.py');
	const texPath = path.join(srcDir, 'monograph.tex');

	const compileViaRemoteHost = (host) => {
		const remoteDir = `/tmp/motion-pdf-build-${Date.now().toString(36)}`;
		const tarRes = spawnSync('tar', ['czf', '-', '-C', srcDir, '.'], { maxBuffer: 50 * 1024 * 1024 });
		if (tarRes.status !== 0) throw new Error(`tar pack source failed: ${tarRes.stderr?.toString()}`);
		const remoteBuildCmd = [
			'export PATH="/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin:$PATH";',
			`mkdir -p ${shellQuote(remoteDir)} && tar xzf - -C ${shellQuote(remoteDir)}`,
			`&& python3 ~/.gemini/skills/print-study-pdf/scripts/build_pdf.py ${shellQuote(`${remoteDir}/monograph.tex`)} -o ${shellQuote(`${remoteDir}/out.pdf`)} --skip-lint >/dev/null`,
			`&& cat ${shellQuote(`${remoteDir}/out.pdf`)}`,
			`; EC=$?; rm -rf ${shellQuote(remoteDir)}; exit $EC`,
		].join(' ');
		const res = spawnSync('ssh', ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remoteBuildCmd], {
			input: tarRes.stdout,
			env: withEnvPath(process.env),
			timeout: 90000,
			maxBuffer: 50 * 1024 * 1024,
		});
		if (res.status !== 0 || !res.stdout || res.stdout.length < 1000 || !res.stdout.subarray(0, 4).equals(Buffer.from('%PDF'))) {
			throw new Error(`remote PDF build on ${host} failed (status=${res.status}): ${(res.stderr?.toString() || '').slice(-400)}`);
		}
		fs.writeFileSync(outPdfPath, res.stdout);
		return { engine: `remote-build_pdf.py@${host}`, outPdfPath };
	};

	if (compileHost && compileHost !== 'local') {
		return compileViaRemoteHost(compileHost);
	}

	let localErr = '';
	if (fs.existsSync(buildScript)) {
		const r = runCmd('python3', [buildScript, texPath, '--output', outPdfPath, '--skip-lint'], { cwd: srcDir });
		if (r.status === 0 && fs.existsSync(outPdfPath)) {
			return { engine: 'build_pdf.py', outPdfPath };
		}
		localErr = (r.stderr || r.stdout || '').trim().slice(-400);
	}
	else {
		const r = runCmd('tectonic', ['-X', 'compile', texPath, '--outdir', path.dirname(outPdfPath)], { cwd: srcDir });
		if (r.status === 0) {
			const built = path.join(path.dirname(outPdfPath), 'monograph.pdf');
			if (built !== outPdfPath && fs.existsSync(built)) fs.renameSync(built, outPdfPath);
			if (fs.existsSync(outPdfPath)) return { engine: 'tectonic', outPdfPath };
		}
		localErr = (r.stderr || r.stdout || '').trim().slice(-400);
	}

	// Automatic fallback to 1002 compute host if local tectonic fails (e.g. macOS native font panic)
	const fallbackHost = process.env.MIND_COMPILE_HOST || process.env.MIND_RELAY_HOST || '1002';
	if (fallbackHost && fallbackHost !== 'local') {
		return compileViaRemoteHost(fallbackHost);
	}
	throw new Error(`PDF compile failed: ${localErr}`);
}

function createMindTransport({ mindHost = '1001', relayHost = '1002' } = {}) {
	const remotePathInit = 'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/bin:$PATH";';
	let resolvedMode = mindHost === 'local' ? 'local' : null;

	function execRemote(cmdStr, timeoutMs = 20000) {
		if (resolvedMode === 'local') {
			return runCmd('zsh', ['-c', `${remotePathInit} ${cmdStr}`], { timeout: timeoutMs });
		}
		if (!resolvedMode) {
			// Probe direct SSH first
			const directTest = runCmd('ssh', ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', mindHost, `${remotePathInit} ~/bin/zmind --json ping`], { timeout: 10000 });
			if (directTest.status === 0 && directTest.stdout.includes('"ok"')) {
				resolvedMode = 'direct';
			}
			else if (relayHost) {
				const relayCmd = `ssh -x -o BatchMode=yes -o ConnectTimeout=8 ${shellQuote(mindHost)} ${shellQuote(`${remotePathInit} ~/bin/zmind --json ping`)}`;
				const relayTest = runCmd('ssh', ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', relayHost, relayCmd], { timeout: 15000 });
				if (relayTest.status === 0 && relayTest.stdout.includes('"ok"')) {
					resolvedMode = 'relay';
				}
				else {
					throw new Error(`Cannot reach Mind host (${mindHost}) directly or via relay (${relayHost}). Direct: ${(directTest.stderr || '').trim()} | Relay: ${(relayTest.stderr || '').trim()}`);
				}
			}
			else {
				throw new Error(`Cannot reach Mind host (${mindHost}): ${(directTest.stderr || '').trim()}`);
			}
		}

		if (resolvedMode === 'direct') {
			return runCmd('ssh', ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mindHost, `${remotePathInit} ${cmdStr}`], { timeout: timeoutMs });
		}
		const hopCmd = `ssh -x -o BatchMode=yes -o ConnectTimeout=10 ${shellQuote(mindHost)} ${shellQuote(`${remotePathInit} ${cmdStr}`)}`;
		return runCmd('ssh', ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', relayHost, hopCmd], { timeout: timeoutMs });
	}

	function zmindJson(args) {
		const cmd = `~/bin/zmind --json ${args.map(shellQuote).join(' ')}`;
		const r = execRemote(cmd, 30000);
		if (r.status !== 0) {
			throw new Error(`zmind failed (${args.slice(0, 3).join(' ')}): ${(r.stderr || r.stdout || '').trim()}`);
		}
		const text = (r.stdout || '').trim();
		const jsonStart = text.indexOf('{');
		if (jsonStart < 0) throw new Error(`zmind returned non-JSON: ${text.slice(0, 200)}`);
		return JSON.parse(text.slice(jsonStart));
	}

	function pushDirToRemote(localDir, remoteDir) {
		if (resolvedMode === 'local') {
			return localDir;
		}
		// Stream tar archive over ssh (works identically for direct & nested relay!)
		const tarProc = runCmd('tar', ['czf', '-', '-C', localDir, '.']);
		if (tarProc.status !== 0) throw new Error(`tar pack failed: ${tarProc.stderr}`);
		const unpackCmd = `mkdir -p ${shellQuote(remoteDir)} && tar xzf - -C ${shellQuote(remoteDir)}`;
		const sshArgs = resolvedMode === 'direct'
			? ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mindHost, unpackCmd]
			: ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', relayHost, `ssh -x -o BatchMode=yes -o ConnectTimeout=10 ${shellQuote(mindHost)} ${shellQuote(unpackCmd)}`];
		const pushRes = spawnSync('ssh', sshArgs, {
			input: Buffer.from(tarProc.stdout, 'binary'),
			encoding: 'utf8',
			env: withEnvPath(process.env),
			timeout: 45000,
			maxBuffer: 20 * 1024 * 1024,
		});
		if (pushRes.status !== 0) {
			throw new Error(`SSH tar push failed (${resolvedMode}): ${(pushRes.stderr || pushRes.stdout || '').trim()}`);
		}
		return remoteDir;
	}

	return {
		getMode: () => resolvedMode || 'unprobed',
		execRemote,
		zmindJson,
		pushDirToRemote,
	};
}

function parseCliArgs(argv) {
	const opts = {
		mp4Path: '',
		parentPlanId: process.env.MOTION_PLAN_PARENT || '',
		editNodeId: '',
		gateNodeId: '',
		project: '',
		versionOverride: '',
		collection: 'plan',
		date: '',
		startTime: '21:00',
		endTime: '21:45',
		frames: 6,
		mindHost: process.env.MIND_HOST || (os.hostname().toLowerCase().includes('1001') ? 'local' : '1001'),
		relayHost: process.env.MIND_RELAY_HOST || '1002',
		compileHost: process.env.MIND_COMPILE_HOST || '',
		skipPdf: false,
		dryRun: false,
		json: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith('--') && !opts.mp4Path) opts.mp4Path = a;
		else if (a === '--parent') opts.parentPlanId = argv[++i] || '';
		else if (a === '--edit-node') opts.editNodeId = argv[++i] || '';
		else if (a === '--gate-node') opts.gateNodeId = argv[++i] || '';
		else if (a === '--project') opts.project = argv[++i] || '';
		else if (a === '--version') opts.versionOverride = argv[++i] || '';
		else if (a === '--collection') opts.collection = argv[++i] || 'plan';
		else if (a === '--date') opts.date = argv[++i] || '';
		else if (a === '--start') opts.startTime = argv[++i] || '21:00';
		else if (a === '--end') opts.endTime = argv[++i] || '21:45';
		else if (a === '--frames') opts.frames = Number.parseInt(argv[++i] || '6', 10) || 6;
		else if (a === '--mind-host') opts.mindHost = argv[++i] || '1001';
		else if (a === '--relay-host') opts.relayHost = argv[++i] || '';
		else if (a === '--compile-host') opts.compileHost = argv[++i] || '';
		else if (a === '--skip-pdf') opts.skipPdf = true;
		else if (a === '--dry-run') opts.dryRun = true;
		else if (a === '--json') opts.json = true;
		else if (a === '-h' || a === '--help') {
			console.log(`Usage: motion-version-gate.mjs <mp4Path> [options]
  --parent <planId>     Parent Mind Plan card ID (or set in <episodeDir>/.motion-gate.json)
  --edit-node <id>      Optional [vN 重剪] node ID to mark done
  --gate-node <id>      Optional existing [vN 成片确认] node ID to update in place
  --project <name>      Override video project name
  --version <N|vN>      Override version number
  --collection <path>   Zotero collection for PDF (default: plan)
  --date <YYYY-MM-DD>   Preferred review date (auto-shifts on humanGate overlap)
  --start <HH:MM>       Preferred start time (default: 21:00)
  --end <HH:MM>         Preferred end time (default: 21:45)
  --frames <N>          Keyframes count (2-8, default: 6)
  --mind-host <host>    Target 1001 host or "local" (default: 1001)
  --relay-host <host>   Fallback SSH hop host if direct 1001 fails (default: 1002)
  --skip-pdf            Skip PDF build & Zotero import
  --dry-run             Probe and preview without writing Zotero or Plan
  --json                Output JSON`);
			process.exit(0);
		}
	}
	return opts;
}

export async function runMotionVersionGate(opts) {
	if (!opts.mp4Path) throw new Error('Missing required argument: <mp4Path>');
	const mp4Path = path.resolve(opts.mp4Path);
	if (!fs.existsSync(mp4Path)) throw new Error(`MP4 file not found: ${mp4Path}`);

	const deliverDir = path.dirname(mp4Path);
	const epDir = path.basename(deliverDir) === '04-交付' ? path.dirname(deliverDir) : deliverDir;
	const motionRoot = fs.existsSync(path.join(epDir, '..', '..', 'studio'))
		? path.resolve(epDir, '..', '..')
		: (fs.existsSync(path.join(epDir, '..', '..', '..', 'studio')) ? path.resolve(epDir, '..', '..', '..') : path.dirname(epDir));

	// Read episode-local .motion-gate.json defaults
	const cfgPath = path.join(epDir, '.motion-gate.json');
	let epCfg = {};
	if (fs.existsSync(cfgPath)) {
		try { epCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (_) {}
	}

	const parsedVer = parseVersionFromFilename(mp4Path);
	const explicitVer = opts.versionOverride ? Number.parseInt(String(opts.versionOverride).replace(/^v/i, ''), 10) : null;
	const version = (Number.isFinite(explicitVer) && explicitVer >= 1) ? explicitVer : (parsedVer?.version || 1);
	const baseName = opts.project || epCfg.baseName || epCfg.project || parsedVer?.stem || path.basename(epDir);
	const parentPlanId = opts.parentPlanId || epCfg.parentPlanId || '';
	const collection = opts.collection || epCfg.collection || 'plan';

	const probe = probeVideo(mp4Path);
	const epMeta = loadEpisodeMetadata(epDir, mp4Path, version);
	const chapters = probe.chapters.length ? probe.chapters : epMeta.chapters;
	let prevProbe = null;
	if (epMeta.prevMp4 && fs.existsSync(epMeta.prevMp4)) {
		try {
			prevProbe = { ...probeVideo(epMeta.prevMp4), version: epMeta.prevVersion, mp4Path: epMeta.prevMp4 };
		}
		catch (_) {}
	}
	const redlineFindings = scanRedLines(epMeta.cues, `${baseName} ${path.basename(mp4Path)}`, epCfg.redlineKeywords || []);

	const now = new Date();
	const dateStr = opts.date || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	const mp4RelPath = path.relative(motionRoot, mp4Path) || mp4Path;
	const epRelDir = path.relative(motionRoot, epDir) || epDir;
	const durLabel = formatDuration(probe.durationSec);
	const resLabel = `${probe.width}x${probe.height}`;
	const gateTitle = `[v${version} 成片确认] ${baseName}（${durLabel} · ${resLabel}）`;
	const pdfTitle = `${dateStr} ${baseName} v${version} 成片核验单`;

	const result = {
		ok: true,
		dryRun: Boolean(opts.dryRun),
		version,
		baseName,
		mp4Path,
		mp4RelPath,
		episodeRelDir: epRelDir,
		parentPlanId,
		gateTitle,
		pdfTitle,
		probe: {
			durationSec: probe.durationSec,
			durationLabel: durLabel,
			width: probe.width,
			height: probe.height,
			fps: probe.fps,
			fileSizeMB: Number(probe.fileSizeMB.toFixed(2)),
			videoCodec: probe.videoCodec,
			audioCodec: probe.audioCodec,
		},
		prevVersion: prevProbe?.version || null,
		cuesCount: epMeta.cues.length,
		chaptersCount: chapters.length,
		redlineFindingsCount: redlineFindings.length,
		redlineFindings: redlineFindings.slice(0, 10),
		pdfKey: '',
		gateNodeId: opts.gateNodeId || '',
		editNodeId: opts.editNodeId || '',
		transportMode: '',
	};

	if (opts.dryRun) {
		return result;
	}

	const transport = createMindTransport({ mindHost: opts.mindHost, relayHost: opts.relayHost });

	// Step 1: Extract keyframes + build 2-4 page Verification PDF on compute host (1003)
	let pdfKey = '';
	if (!opts.skipPdf) {
		const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `motion-gate-v${version}-`));
		const srcDir = path.join(stageDir, 'source');
		const figuresDir = path.join(srcDir, 'figures');
		const safePdfFile = `${pdfTitle.replace(/[\\/:*?"<>|]/g, '_')}.pdf`;
		const localPdfPath = path.join(stageDir, safePdfFile);

		try {
			const keyframes = extractKeyframes(mp4Path, probe, chapters, epMeta.cues, figuresDir, opts.frames);
			const texContent = buildLatexSource({
				dateStr,
				baseName,
				version,
				mp4RelPath,
				probe,
				prevProbe,
				keyframes,
				chapters,
				cues: epMeta.cues,
				redlineFindings,
				parentPlanId,
				episodeRelDir: epRelDir,
			});
			fs.writeFileSync(path.join(srcDir, 'monograph.tex'), texContent, 'utf8');
			const compiled = compileVerificationPdf(srcDir, localPdfPath, { compileHost: opts.compileHost });
			result.pdfEngine = compiled.engine;

			// Transfer to 1001 and import with native sources
			const remoteStage = transport.getMode() === 'local'
				? stageDir
				: `/tmp/motion-gate-${Date.now().toString(36)}`;
			// Ensure transport probed before deciding remoteStage
			transport.zmindJson(['ping']);
			const actualStage = transport.getMode() === 'local' ? stageDir : remoteStage;
			if (transport.getMode() !== 'local') {
				// Use spawnSync with binary buffer for tar streaming
				const tarRes = spawnSync('tar', ['czf', '-', '-C', stageDir, '.'], { maxBuffer: 50 * 1024 * 1024 });
				if (tarRes.status !== 0) throw new Error(`tar pack failed: ${tarRes.stderr?.toString()}`);
				const unpackCmd = `mkdir -p ${shellQuote(actualStage)} && tar xzf - -C ${shellQuote(actualStage)}`;
				const sshArgs = transport.getMode() === 'direct'
					? ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', opts.mindHost, unpackCmd]
					: ['-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', opts.relayHost, `ssh -x -o BatchMode=yes -o ConnectTimeout=10 ${shellQuote(opts.mindHost)} ${shellQuote(unpackCmd)}`];
				const pushRes = spawnSync('ssh', sshArgs, { input: tarRes.stdout, encoding: 'utf8', env: withEnvPath(process.env), timeout: 60000 });
				if (pushRes.status !== 0) throw new Error(`tar push failed: ${(pushRes.stderr || pushRes.stdout || '').trim()}`);
			}

			const remotePdf = path.join(actualStage, safePdfFile);
			const remoteSrc = path.join(actualStage, 'source');
			const importRes = transport.zmindJson([
				'item', 'import', remotePdf,
				'--collection', collection,
				'--title', pdfTitle,
				'--source-dir', remoteSrc,
				'--note', `1003 Motion v${version} 自动关键帧核验 PDF (${mp4RelPath})`,
			]);
			pdfKey = importRes?.attachmentKey || importRes?.item?.key || importRes?.key || '';
			result.pdfKey = pdfKey;

			if (transport.getMode() !== 'local') {
				transport.execRemote(`rm -rf ${shellQuote(actualStage)}`, 10000);
			}
		}
		finally {
			fs.rmSync(stageDir, { recursive: true, force: true });
		}
	}
	else {
		transport.zmindJson(['ping']);
	}
	result.transportMode = transport.getMode();

	// Step 2: Idempotent create/update of [vN 成片确认] Plan gate node + completion of [vN 重剪] edit node
	let existingGateId = opts.gateNodeId || '';
	let existingEditId = opts.editNodeId || '';

	if (parentPlanId) {
		const listRes = transport.zmindJson(['plan', 'list', '--parent', parentPlanId]);
		const children = (listRes.nodes || []).filter(n => n.parentId === parentPlanId);
		if (!existingGateId) {
			const matchedGate = children.find(n =>
				new RegExp(`\\[\\s*v${version}\\s*成片确认`, 'i').test(n.title || '')
				|| (String(n.note || '').includes('[motion-version-gate]') && String(n.note || '').includes('role=gate') && String(n.note || '').includes(`version=${version}`))
			);
			if (matchedGate) existingGateId = matchedGate.id;
		}
		if (!existingEditId) {
			const matchedEdit = children.find(n =>
				new RegExp(`\\[\\s*v${version}\\s*重剪\\s*\\]`, 'i').test(n.title || '')
				|| (String(n.note || '').includes('[motion-version-gate]') && String(n.note || '').includes('role=edit') && String(n.note || '').includes(`version=${version}`))
			);
			if (matchedEdit) existingEditId = matchedEdit.id;
		}
	}

	const deliverableStr = `${mp4RelPath}${pdfKey ? ` | PDF:${pdfKey}` : ''} | ${durLabel} ${resLabel} ${probe.fileSizeMB.toFixed(1)}MB`;
	const criteriaStr = `核验 v${version} 关键帧构图、中文字幕时间码、脱敏红线与音画节奏；点「已确认」封板放行发布，点「已批注」自动派生 v${version + 1} 重剪与确认节点。`;
	const gateMeta = buildGateMetaBlock({
		role: 'gate',
		version,
		prevVersion: prevProbe?.version || (version > 1 ? version - 1 : null),
		editPlanId: existingEditId,
		project: baseName,
		baseName,
		episodeDir: epRelDir,
		mp4Path: mp4RelPath,
		parentPlanId,
		collection,
		env: '1003',
		repoName: 'motion',
	});

	let gateNodeId = existingGateId;
	if (gateNodeId) {
		const upArgs = [
			'plan', 'update', gateNodeId,
			'--title', gateTitle,
			'--deliverable', deliverableStr,
			'--criteria', criteriaStr,
			'--note', gateMeta,
			'--need-review',
			'--status', 'todo',
			'--actor', 'motion-version-gate',
		];
		if (pdfKey) upArgs.push('--add-doc', pdfKey);
		transport.zmindJson(upArgs);
	}
	else {
		const createArgs = [
			'plan', 'create', gateTitle,
			'--need-review',
			'--date', dateStr,
			'--start', opts.startTime || '21:00',
			'--end', opts.endTime || '21:45',
			'--auto-shift',
			'--deliverable', deliverableStr,
			'--criteria', criteriaStr,
			'--note', gateMeta,
			'--actor', 'motion-version-gate',
		];
		if (parentPlanId) createArgs.push('--parent', parentPlanId);
		if (existingEditId) createArgs.push('--after', existingEditId);
		if (pdfKey) createArgs.push('--add-doc', pdfKey);
		const created = transport.zmindJson(createArgs);
		gateNodeId = created?.node?.id || created?.id || '';
		if (gateNodeId) {
			try {
				transport.zmindJson(['orca', 'bind', 'plan', gateNodeId, '--env', '1003', '--repo', 'motion']);
			}
			catch (_) {}
		}
	}

	result.gateNodeId = gateNodeId;
	result.editNodeId = existingEditId;

	// If a prior [vN 重剪] edit node exists, attach deliverable & mark it done
	if (existingEditId) {
		if (gateNodeId) {
			try {
				transport.zmindJson(['plan', 'dep', 'add', gateNodeId, existingEditId]);
			}
			catch (_) {}
		}
		transport.zmindJson([
			'plan', 'update', existingEditId,
			'--deliverable', deliverableStr,
			'--append-note', `[${dateStr}] 1003 已渲染 v${version} 并由 motion-version-gate 自动更新确认门禁 [${gateNodeId}]${pdfKey ? `（PDF ${pdfKey}）` : ''}`,
			'--actor', 'motion-version-gate',
		]);
		transport.zmindJson(['plan', 'done', existingEditId, '--actor', 'motion-version-gate']);
	}

	// Persist episode-local .motion-gate.json so subsequent versions inherit parentPlanId automatically
	try {
		const nextCfg = {
			...epCfg,
			parentPlanId: parentPlanId || epCfg.parentPlanId || '',
			project: baseName,
			baseName,
			collection,
			lastVersion: version,
			lastGateId: gateNodeId,
			lastPdfKey: pdfKey || epCfg.lastPdfKey || '',
			updatedAt: new Date().toISOString(),
		};
		fs.writeFileSync(cfgPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
	}
	catch (_) {}

	return result;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
	const opts = parseCliArgs(process.argv.slice(2));
	runMotionVersionGate(opts)
		.then((res) => {
			if (opts.json) {
				console.log(JSON.stringify(res, null, 2));
			}
			else {
				console.log(`[motion-version-gate] ${res.dryRun ? '(dry-run) ' : ''}v${res.version} ${res.baseName} (${res.probe.durationLabel} · ${res.probe.width}x${res.probe.height} · ${res.probe.fileSizeMB}MB)`);
				if (res.pdfKey) console.log(`  PDF Key  : ${res.pdfKey} (${res.pdfTitle})`);
				if (res.gateNodeId) console.log(`  Gate Node: ${res.gateNodeId} (${res.gateTitle})`);
				if (res.editNodeId) console.log(`  Edit Node: ${res.editNodeId} (marked done)`);
				if (res.transportMode) console.log(`  Transport: ${res.transportMode}`);
			}
		})
		.catch((err) => {
			if (opts.json) {
				console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
			}
			else {
				console.error(`[motion-version-gate] Error: ${err?.message || err}`);
			}
			process.exit(1);
		});
}
