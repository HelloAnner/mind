/* global Zotero */
'use strict';

/**
 * ZoteroMindShortcuts — Single source of truth for customizable Mind shortcuts.
 *
 * Persisted in Zotero.Prefs under 'extensions.zotero.mind.shortcuts' as JSON.
 * Combo format: optional sorted modifiers joined by '+' followed by KeyboardEvent.code
 *   e.g. 'Meta+KeyB', 'Alt+ArrowUp', 'Meta+Shift+KeyK', 'KeyK', '' (disabled)
 */
var ZoteroMindShortcuts = window.ZoteroMindShortcuts = (function () {
	const PREF_KEY = 'mind.shortcuts';

	const SCHEMA = [
		// 界面与侧栏
		{
			id: 'toggleSidebar',
			group: '界面与侧栏',
			label: '收起 / 展开左侧边栏',
			desc: '控制工作区侧边栏显示状态（同时保留 ⌘\\ 兼容）',
			defaultCombo: 'Meta+KeyB',
		},
		{
			id: 'toggleAnnotations',
			group: '界面与侧栏',
			label: '收起 / 展开右侧注释栏',
			desc: '阅读器内快速开关批注列表',
			defaultCombo: 'Meta+KeyI',
		},
		{
			id: 'toggleOutline',
			group: '界面与侧栏',
			label: '收起 / 展开右侧目录栏',
			desc: '阅读器内快速开关文档章节目录',
			defaultCombo: 'Meta+KeyU',
		},
		{
			id: 'openGraph',
			group: '界面与侧栏',
			label: '打开笔记图谱',
			desc: '查看全部笔记与文档的关联关系图谱',
			defaultCombo: 'Meta+KeyG',
		},
		{
			id: 'openPlan',
			group: '界面与侧栏',
			label: '打开我的计划',
			desc: '打开无限画布思维导图式计划看板',
			defaultCombo: 'Meta+KeyP',
		},
		{
			id: 'globalSearch',
			group: '界面与侧栏',
			label: '全局搜索',
			desc: '检索文档标题、全文、标注、笔记与分类',
			defaultCombo: 'Meta+KeyK',
		},
		{
			id: 'selectLibrary',
			group: '界面与侧栏',
			label: '返回我的书库',
			desc: '一键切回书库文件浏览器视图',
			defaultCombo: 'Meta+Digit0',
		},
		// 阅读与导航
		{
			id: 'prevPanel',
			group: '阅读与导航',
			label: '上一个左侧列表入口',
			desc: '在「正在阅读 / 同级目录 / 最近添加」之间向上循环切换',
			defaultCombo: 'Meta+ArrowUp',
		},
		{
			id: 'nextPanel',
			group: '阅读与导航',
			label: '下一个左侧列表入口',
			desc: '在「正在阅读 / 同级目录 / 最近添加」之间向下循环切换',
			defaultCombo: 'Meta+ArrowDown',
		},
		{
			id: 'prevTab',
			group: '阅读与导航',
			label: '上一个横向标签页',
			desc: '向左切换顶部横向标签页',
			defaultCombo: 'Alt+ArrowLeft',
		},
		{
			id: 'nextTab',
			group: '阅读与导航',
			label: '下一个横向标签页',
			desc: '向右切换顶部横向标签页',
			defaultCombo: 'Alt+ArrowRight',
		},
		{
			id: 'prevDoc',
			group: '阅读与导航',
			label: '上一篇文档',
			desc: '按左侧当前激活的列表（正在阅读 / 同级目录 / 最近添加）向上切换',
			defaultCombo: 'Alt+ArrowUp',
		},
		{
			id: 'nextDoc',
			group: '阅读与导航',
			label: '下一篇文档',
			desc: '按左侧当前激活的列表（正在阅读 / 同级目录 / 最近添加）向下切换',
			defaultCombo: 'Alt+ArrowDown',
		},
		{
			id: 'closeActive',
			group: '阅读与导航',
			label: '关闭当前标签页',
			desc: '关闭顶部当前选中的横向标签页（不移出左侧列表）',
			defaultCombo: 'Meta+KeyW',
		},
		// 标注工具
		{
			id: 'toolArea',
			group: '标注工具',
			label: '框选标注工具（默认绿色）',
			desc: '阅读 PDF 时快速切换到框选工具',
			defaultCombo: 'KeyK',
		},
		{
			id: 'toolHighlight',
			group: '标注工具',
			label: '高亮标注工具',
			desc: '阅读文档时快速切换到高亮工具',
			defaultCombo: 'KeyA',
		},
		{
			id: 'toolUnderline',
			group: '标注工具',
			label: '下划线标注工具',
			desc: '阅读文档时快速切换到下划线工具',
			defaultCombo: 'KeyL',
		},
		{
			id: 'toolPointer',
			group: '标注工具',
			label: '选择 / 指针工具',
			desc: '退出标注工具，恢复文本选择',
			defaultCombo: 'KeyS',
		},
	];

	const CODE_LABELS = {
		ArrowUp: '↑',
		ArrowDown: '↓',
		ArrowLeft: '←',
		ArrowRight: '→',
		Backslash: '\\',
		Slash: '/',
		BracketLeft: '[',
		BracketRight: ']',
		Semicolon: ';',
		Quote: "'",
		Comma: ',',
		Period: '.',
		Minus: '-',
		Equal: '=',
		Backquote: '`',
		Space: 'Space',
		Enter: '↵',
		Tab: 'Tab',
		Backspace: '⌫',
		Delete: '⌦',
		Escape: 'Esc',
	};

	const MODIFIER_CODES = new Set([
		'MetaLeft', 'MetaRight',
		'ControlLeft', 'ControlRight',
		'AltLeft', 'AltRight',
		'ShiftLeft', 'ShiftRight',
		'OSLeft', 'OSRight',
	]);

	function getDefaults() {
		let map = {};
		for (let item of SCHEMA) map[item.id] = item.defaultCombo;
		return map;
	}

	function loadCustomOverrides() {
		try {
			let raw = Zotero.Prefs.get(PREF_KEY);
			if (!raw) return {};
			let parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed;
			}
		}
		catch (_) {}
		return {};
	}

	function getBindings() {
		let defaults = getDefaults();
		let custom = loadCustomOverrides();
		let out = {};
		for (let item of SCHEMA) {
			if (Object.prototype.hasOwnProperty.call(custom, item.id) && typeof custom[item.id] === 'string') {
				out[item.id] = custom[item.id];
			}
			else {
				out[item.id] = defaults[item.id];
			}
		}
		return out;
	}

	function saveOverrides(overrides) {
		try {
			Zotero.Prefs.set(PREF_KEY, JSON.stringify(overrides));
		}
		catch (e) {
			Zotero.logError(e);
		}
	}

	function setBinding(id, combo) {
		let def = SCHEMA.find(x => x.id === id);
		if (!def) return;
		let overrides = loadCustomOverrides();
		if (combo === def.defaultCombo) {
			delete overrides[id];
		}
		else {
			overrides[id] = combo || '';
		}
		saveOverrides(overrides);
	}

	function resetBinding(id) {
		let overrides = loadCustomOverrides();
		if (Object.prototype.hasOwnProperty.call(overrides, id)) {
			delete overrides[id];
			saveOverrides(overrides);
		}
	}

	function resetAll() {
		saveOverrides({});
	}

	function eventToCombo(e) {
		if (!e || MODIFIER_CODES.has(e.code)) return null;
		let parts = [];
		if (e.ctrlKey) parts.push('Control');
		if (e.altKey) parts.push('Alt');
		if (e.shiftKey) parts.push('Shift');
		if (e.metaKey) parts.push('Meta');
		let code = e.code || '';
		if (!code) return null;
		parts.push(code);
		return parts.join('+');
	}

	function matchesCombo(e, combo) {
		if (!combo) return false;
		let actual = eventToCombo(e);
		return !!actual && actual === combo;
	}

	function formatCombo(combo) {
		if (!combo) return '未设置';
		let tokens = combo.split('+');
		let keyCode = tokens.pop();
		let mods = '';
		if (tokens.includes('Control')) mods += '⌃';
		if (tokens.includes('Alt')) mods += '⌥';
		if (tokens.includes('Shift')) mods += '⇧';
		if (tokens.includes('Meta')) mods += '⌘';

		let keyLabel = CODE_LABELS[keyCode] || keyCode;
		if (keyCode.startsWith('Key')) keyLabel = keyCode.slice(3);
		else if (keyCode.startsWith('Digit')) keyLabel = keyCode.slice(5);
		return mods + keyLabel;
	}

	function isToolAction(id) {
		return id === 'toolArea' || id === 'toolHighlight' || id === 'toolUnderline' || id === 'toolPointer';
	}

	return {
		PREF_KEY,
		SCHEMA,
		getDefaults,
		getBindings,
		setBinding,
		resetBinding,
		resetAll,
		eventToCombo,
		matchesCombo,
		formatCombo,
		isToolAction,
	};
})();
