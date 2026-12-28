/* global Zotero, Zotero_Preferences, Services */
'use strict';

Zotero_Preferences.Shortcuts = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const PREF_KEY = 'mind.shortcuts';

	let _recordingID = null;
	let _container = null;
	let _observerID = null;

	const SCHEMA = [
		{ id: 'toggleSidebar', group: '界面与侧栏', label: '收起 / 展开左侧边栏', desc: '同时保留 ⌘\\ 兼容', defaultCombo: 'Meta+KeyB' },
		{ id: 'toggleAnnotations', group: '界面与侧栏', label: '收起 / 展开右侧注释栏', desc: '阅读器内快速开关批注列表', defaultCombo: 'Meta+KeyI' },
		{ id: 'toggleOutline', group: '界面与侧栏', label: '收起 / 展开右侧目录栏', desc: '阅读器内快速开关文档章节目录', defaultCombo: 'Meta+KeyU' },
		{ id: 'openGraph', group: '界面与侧栏', label: '打开笔记图谱', desc: '查看全部笔记与文档的关联关系图谱', defaultCombo: 'Meta+KeyG' },
		{ id: 'openPlan', group: '界面与侧栏', label: '打开我的计划', desc: '打开无限画布思维导图式计划看板', defaultCombo: 'Meta+KeyP' },
		{ id: 'globalSearch', group: '界面与侧栏', label: '全局搜索', desc: '检索文档标题、全文、标注、笔记与分类', defaultCombo: 'Meta+KeyK' },
		{ id: 'selectLibrary', group: '界面与侧栏', label: '返回我的书库', desc: '一键切回书库文件浏览器视图', defaultCombo: 'Meta+Digit0' },
		{ id: 'prevPanel', group: '阅读与导航', label: '上一个左侧列表入口', desc: '在「正在阅读 / 同级目录 / 最近添加」之间向上循环切换', defaultCombo: 'Meta+ArrowUp' },
		{ id: 'nextPanel', group: '阅读与导航', label: '下一个左侧列表入口', desc: '在「正在阅读 / 同级目录 / 最近添加」之间向下循环切换', defaultCombo: 'Meta+ArrowDown' },
		{ id: 'prevTab', group: '阅读与导航', label: '上一个横向标签页', desc: '向左切换顶部横向标签页', defaultCombo: 'Alt+ArrowLeft' },
		{ id: 'nextTab', group: '阅读与导航', label: '下一个横向标签页', desc: '向右切换顶部横向标签页', defaultCombo: 'Alt+ArrowRight' },
		{ id: 'prevDoc', group: '阅读与导航', label: '上一篇文档', desc: '按左侧当前激活列表向上切换文档', defaultCombo: 'Alt+ArrowUp' },
		{ id: 'nextDoc', group: '阅读与导航', label: '下一篇文档', desc: '按左侧当前激活列表向下切换文档', defaultCombo: 'Alt+ArrowDown' },
		{ id: 'closeActive', group: '阅读与导航', label: '关闭当前标签页', desc: '关闭顶部当前选中的横向标签页（不移出左侧列表）', defaultCombo: 'Meta+KeyW' },
		{ id: 'toolArea', group: '标注工具', label: '框选标注工具（默认绿色）', desc: 'PDF 阅读器内快速切换框选工具', defaultCombo: 'KeyK' },
		{ id: 'toolHighlight', group: '标注工具', label: '高亮标注工具', desc: '阅读文档时快速切换高亮工具', defaultCombo: 'KeyA' },
		{ id: 'toolUnderline', group: '标注工具', label: '下划线标注工具', desc: '阅读文档时快速切换下划线工具', defaultCombo: 'KeyL' },
		{ id: 'toolPointer', group: '标注工具', label: '选择 / 指针工具', desc: '退出标注工具，恢复文本选择', defaultCombo: 'KeyS' },
	];

	const CODE_LABELS = {
		ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
		Backslash: '\\', Slash: '/', BracketLeft: '[', BracketRight: ']',
		Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Minus: '-',
		Equal: '=', Backquote: '`', Space: 'Space', Enter: '↵',
		Tab: 'Tab', Backspace: '⌫', Delete: '⌦', Escape: 'Esc',
	};

	const MOD_CODES = new Set([
		'MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight',
		'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'OSLeft', 'OSRight',
	]);

	function h(tag, attrs, ...children) {
		let el = document.createElementNS(HTML_NS, tag);
		if (attrs) {
			for (let [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'style' && typeof v === 'object') {
					for (let [sk, sv] of Object.entries(v)) el.style[sk] = sv;
				}
				else if (k === 'className') el.className = v;
				else el.setAttribute(k, String(v));
			}
		}
		for (let c of children) {
			if (c === null || c === undefined || c === false) continue;
			el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
		}
		return el;
	}

	function loadOverrides() {
		try {
			let raw = Zotero.Prefs.get(PREF_KEY);
			if (!raw) return {};
			let parsed = JSON.parse(raw);
			return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
		}
		catch (_) {
			return {};
		}
	}

	function getBindings() {
		let overrides = loadOverrides();
		let map = {};
		for (let item of SCHEMA) {
			map[item.id] = Object.prototype.hasOwnProperty.call(overrides, item.id) && typeof overrides[item.id] === 'string'
				? overrides[item.id]
				: item.defaultCombo;
		}
		return map;
	}

	function saveBinding(id, combo) {
		let def = SCHEMA.find(x => x.id === id);
		if (!def) return;
		let overrides = loadOverrides();
		if (combo === def.defaultCombo) delete overrides[id];
		else overrides[id] = combo || '';
		Zotero.Prefs.set(PREF_KEY, JSON.stringify(overrides));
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
		let label = CODE_LABELS[keyCode] || keyCode;
		if (keyCode.startsWith('Key')) label = keyCode.slice(3);
		else if (keyCode.startsWith('Digit')) label = keyCode.slice(5);
		return mods + label;
	}

	function eventToCombo(e) {
		if (!e || MOD_CODES.has(e.code)) return null;
		let parts = [];
		if (e.ctrlKey) parts.push('Control');
		if (e.altKey) parts.push('Alt');
		if (e.shiftKey) parts.push('Shift');
		if (e.metaKey) parts.push('Meta');
		if (!e.code) return null;
		parts.push(e.code);
		return parts.join('+');
	}

	function isDark() {
		return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
	}

	function render() {
		if (!_container) return;
		let bindings = getBindings();
		let dark = isDark();

		// Detect duplicates
		let counts = new Map();
		for (let item of SCHEMA) {
			let c = bindings[item.id];
			if (!c) continue;
			counts.set(c, (counts.get(c) || 0) + 1);
		}

		let groups = [];
		let groupMap = new Map();
		for (let item of SCHEMA) {
			if (!groupMap.has(item.group)) {
				let g = { name: item.group, items: [] };
				groupMap.set(item.group, g);
				groups.push(g);
			}
			groupMap.get(item.group).items.push(item);
		}

		_container.textContent = '';

		let borderCol = dark ? 'rgba(255,255,255,0.12)' : 'rgba(20,20,19,0.09)';
		let rowHover = dark ? 'rgba(255,255,255,0.045)' : 'rgba(20,20,19,0.025)';
		let cardBg = dark ? '#0e0e0e' : '#fffdf9';
		let pillBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(20,20,19,0.045)';
		let pillActiveBg = dark ? 'rgba(121,168,255,0.2)' : 'rgba(37,99,235,0.1)';
		let accent = dark ? '#79a8ff' : '#2563eb';
		let muted = dark ? '#a6a6a6' : '#736f67';

		for (let g of groups) {
			let header = h('div', {
				style: {
					fontSize: '11.5px',
					fontWeight: '650',
					color: muted,
					letterSpacing: '0.03em',
					padding: '0 4px 5px',
				},
			}, g.name);

			let card = h('div', {
				style: {
					display: 'flex',
					flexDirection: 'column',
					border: `1px solid ${borderCol}`,
					borderRadius: '10px',
					background: cardBg,
					overflow: 'hidden',
				},
			});

			g.items.forEach((item, idx) => {
				let combo = bindings[item.id];
				let isModified = combo !== item.defaultCombo;
				let isRecording = _recordingID === item.id;
				let isConflict = !!(combo && (counts.get(combo) || 0) > 1);

				let row = h('div', {
					style: {
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'space-between',
						gap: '12px',
						padding: '10px 14px',
						borderTop: idx > 0 ? `1px solid ${borderCol}` : 'none',
					},
				});
				row.addEventListener('mouseenter', () => { row.style.background = rowHover; });
				row.addEventListener('mouseleave', () => { row.style.background = 'transparent'; });

				let info = h('div', { style: { minWidth: '0', flex: '1' } },
					h('div', { style: { fontSize: '13px', fontWeight: '550', lineHeight: '1.35' } }, item.label),
					h('div', { style: { fontSize: '11.5px', color: isConflict ? '#dc2626' : muted, marginTop: '2px' } },
						isConflict ? '⚠ 与其他快捷键冲突，建议重新录制' : item.desc
					)
				);

				let keyBtn = h('button', {
					type: 'button',
					style: {
						minWidth: '88px',
						height: '28px',
						padding: '0 10px',
						borderRadius: '7px',
						border: `1px solid ${isRecording ? accent : (isConflict ? '#dc2626' : borderCol)}`,
						background: isRecording ? pillActiveBg : pillBg,
						color: isRecording ? accent : (isConflict ? '#dc2626' : 'inherit'),
						fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
						fontSize: '12px',
						fontWeight: '600',
						cursor: 'pointer',
						whiteSpace: 'nowrap',
					},
				}, isRecording ? '按下快捷键…' : formatCombo(combo));
				keyBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					_recordingID = isRecording ? null : item.id;
					render();
				});

				let resetBtn = h('button', {
					type: 'button',
					title: `恢复默认 (${formatCombo(item.defaultCombo)})`,
					style: {
						height: '26px',
						padding: '0 8px',
						borderRadius: '6px',
						border: 'none',
						background: 'transparent',
						color: isModified ? accent : muted,
						fontSize: '11.5px',
						cursor: isModified ? 'pointer' : 'default',
						opacity: isModified ? '1' : '0.3',
						whiteSpace: 'nowrap',
					},
				}, '重置');
				resetBtn.disabled = !isModified;
				resetBtn.addEventListener('click', () => {
					if (!isModified) return;
					_recordingID = null;
					saveBinding(item.id, item.defaultCombo);
					render();
				});

				let controls = h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: '0' } },
					keyBtn,
					resetBtn
				);

				row.appendChild(info);
				row.appendChild(controls);
				card.appendChild(row);
			});

			_container.appendChild(h('div', null, header, card));
		}
	}

	function onKeyDown(e) {
		if (!_recordingID) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.code === 'Escape') {
			_recordingID = null;
			render();
			return;
		}
		if ((e.code === 'Backspace' || e.code === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey) {
			saveBinding(_recordingID, '');
			_recordingID = null;
			render();
			return;
		}
		let combo = eventToCombo(e);
		if (!combo) return;
		saveBinding(_recordingID, combo);
		_recordingID = null;
		render();
	}

	function onDocClick() {
		if (_recordingID) {
			_recordingID = null;
			render();
		}
	}

	return {
		init() {
			_container = document.getElementById('zms-shortcuts-container');
			window.addEventListener('keydown', onKeyDown, true);
			window.addEventListener('mousedown', onDocClick, false);
			_observerID = Zotero.Prefs.registerObserver(PREF_KEY, () => render());
			render();
		},

		uninit() {
			window.removeEventListener('keydown', onKeyDown, true);
			window.removeEventListener('mousedown', onDocClick, false);
			if (_observerID) {
				Zotero.Prefs.unregisterObserver(_observerID);
				_observerID = null;
			}
		},

		resetAll() {
			let ok = Services.prompt.confirm(window, '恢复默认快捷键', '确定要将所有快捷键恢复为默认设置吗？');
			if (!ok) return;
			_recordingID = null;
			Zotero.Prefs.set(PREF_KEY, '{}');
			render();
		},
	};
})();
