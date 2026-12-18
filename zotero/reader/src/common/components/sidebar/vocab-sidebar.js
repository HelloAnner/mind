import React, { useEffect, useMemo, useState } from 'react';
import cx from 'classnames';
import { IconVocab20 } from '../common/icons';

let _vocabTtsState = { status: 'idle', sourceId: null };
const _vocabTtsSubscribers = new Set();
let _vocabTtsListenerAttached = false;

function useVocabTTSStatus(sourceId) {
	const [status, setStatus] = useState(() => (
		_vocabTtsState.sourceId === sourceId ? _vocabTtsState.status : 'idle'
	));

	useEffect(() => {
		if (!_vocabTtsListenerAttached && typeof window !== 'undefined') {
			_vocabTtsListenerAttached = true;
			window.addEventListener('zotero-mind-tts-state', (e) => {
				let detail = e.detail || {};
				_vocabTtsState = {
					status: detail.status || 'idle',
					sourceId: detail.sourceId || null,
				};
				for (let fn of _vocabTtsSubscribers) {
					fn(_vocabTtsState);
				}
			});
		}
		let listener = (next) => {
			setStatus(next.sourceId === sourceId ? next.status : 'idle');
		};
		_vocabTtsSubscribers.add(listener);
		listener(_vocabTtsState);
		return () => {
			_vocabTtsSubscribers.delete(listener);
		};
	}, [sourceId]);

	return status;
}

function VocabTTSButton({ sourceId, text, title, size = 'normal' }) {
	const ttsStatus = useVocabTTSStatus(sourceId);
	const isPlaying = ttsStatus === 'playing';
	const isLoading = ttsStatus === 'loading';

	function handleClick(event) {
		event.stopPropagation();
		event.preventDefault();
		if (!text) return;
		window.dispatchEvent(new CustomEvent('zotero-mind-tts-toggle', {
			detail: { id: sourceId, text, category: 'sentence' },
		}));
	}

	function handleMouseDown(event) {
		event.stopPropagation();
	}

	return (
		<button
			type="button"
			tabIndex={-1}
			className={cx('vocab-tts-btn', {
				'is-small': size === 'small',
				'is-loading': isLoading,
				'is-playing': isPlaying,
			})}
			title={isPlaying ? '停止朗读' : (isLoading ? '正在合成语音…' : title)}
			onMouseDown={handleMouseDown}
			onClick={handleClick}
		>
			{isPlaying ? (
				<span className="tts-eq" aria-hidden="true">
					<span className="bar b1"/>
					<span className="bar b2"/>
					<span className="bar b3"/>
				</span>
			) : isLoading ? (
				<svg className="tts-spinner-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.7"/>
					<path d="M13.5 8a5.5 5.5 0 0 0-5.5-5.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>
				</svg>
			) : (
				<svg className="tts-speaker-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<path d="M3.5 8.2h2.7l3.7-3.1c.4-.35 1-.06 1 .48v8.84c0 .54-.6.83-1 .48L6.2 11.8H3.5a.8.8 0 0 1-.8-.8V9a.8.8 0 0 1 .8-.8z"/>
					<path d="M13.6 7.4a3.6 3.6 0 0 1 0 5.2"/>
					<path d="M15.8 5.2a6.6 6.6 0 0 1 0 9.6"/>
				</svg>
			)}
		</button>
	);
}

function formatDocTitle(title, isCurrentDoc) {
	if (isCurrentDoc) return '本文';
	let clean = String(title || '').trim();
	if (!clean) return '其他文档';
	return clean.length > 24 ? `${clean.slice(0, 23)}…` : clean;
}

function SentenceCard({ entry, scope, currentDocKey, onLocateEntry, onDeleteEntry }) {
	let pageDisplay = entry.pageLabel || String((entry.pageIndex ?? 0) + 1);
	let isCurrentDoc = !entry.docKey || entry.docKey === currentDocKey;

	function handleDelete(event) {
		event.stopPropagation();
		event.preventDefault();
		onDeleteEntry?.(entry.id, scope);
	}

	function handleLocate() {
		onLocateEntry?.({
			docKey: entry.docKey,
			pageIndex: entry.pageIndex,
			rects: entry.rects,
		});
	}

	return (
		<div
			className="vocab-card"
			role="button"
			tabIndex={0}
			title={isCurrentDoc ? `点击定位本文第 ${pageDisplay} 页` : `点击打开《${entry.docTitle || '来源文档'}》第 ${pageDisplay} 页`}
			onClick={handleLocate}
			onKeyDown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					handleLocate();
				}
			}}
		>
			<div className="vocab-card-header">
				<div className="vocab-sentence-meta-left">
					<VocabTTSButton
						sourceId={`vocab-sent:${entry.id}`}
						text={entry.sentence}
						title="朗读整句"
						size="small"
					/>
					{scope === 'all' ? (
						<span className={cx('vocab-source-chip', { 'is-current': isCurrentDoc })}>
							{formatDocTitle(entry.docTitle, isCurrentDoc)}
						</span>
					) : null}
					<span className="vocab-page-badge" title="点击定位原文">P.{pageDisplay}</span>
					{entry.docCount > 1 && (
						<span className="vocab-doc-count-badge" title={`已在 ${entry.docCount} 篇文档中收藏`}>
							{entry.docCount}篇
						</span>
					)}
				</div>
				<div className="vocab-card-meta">
					<button
						type="button"
						tabIndex={-1}
						className="vocab-delete-btn"
						title={scope === 'all'
							? '彻底删除该句及关联语音文件'
							: '从当前文档移除（若无其他文档引用将同步清理语音文件）'}
						onMouseDown={e => e.stopPropagation()}
						onClick={handleDelete}
					>
						<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
							<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>
						</svg>
					</button>
				</div>
			</div>

			<div className="vocab-card-sentence">
				{entry.sentence}
			</div>

			<div className={cx('vocab-card-translation', { 'is-pending': !entry.translation })}>
				{entry.translation || '正在翻译…'}
			</div>
		</div>
	);
}

function VocabSidebar(props) {
	const [scope, setScope] = useState('doc');
	const [query, setQuery] = useState('');
	const [exportState, setExportState] = useState({ status: 'idle', filePath: '', fileName: '' });
	const docEntries = props.entries || [];
	const allEntries = props.allEntries || docEntries;
	const activeEntries = scope === 'all' ? allEntries : docEntries;

	useEffect(() => {
		let resetTimer = null;
		let handleResult = (event) => {
			let detail = event.detail || {};
			clearTimeout(resetTimer);
			if (detail.ok) {
				setExportState({
					status: 'done',
					filePath: detail.filePath || '',
					fileName: detail.fileName || '',
				});
				resetTimer = setTimeout(() => {
					setExportState({ status: 'idle', filePath: '', fileName: '' });
				}, 4000);
			}
			else {
				setExportState({ status: 'idle', filePath: '', fileName: '' });
			}
		};
		window.addEventListener('zotero-mind-vocab-export-pdf-result', handleResult);
		return () => {
			clearTimeout(resetTimer);
			window.removeEventListener('zotero-mind-vocab-export-pdf-result', handleResult);
		};
	}, []);

	function handleExportPdf() {
		if (exportState.status === 'done' && exportState.filePath) {
			window.dispatchEvent(new CustomEvent('zotero-mind-vocab-export-pdf', {
				detail: { revealPath: exportState.filePath },
			}));
			return;
		}
		if (exportState.status === 'exporting' || activeEntries.length === 0) return;
		setExportState({ status: 'exporting', filePath: '', fileName: '' });
		window.dispatchEvent(new CustomEvent('zotero-mind-vocab-export-pdf', {
			detail: { scope },
		}));
	}

	const filteredEntries = useMemo(() => {
		let q = query.trim().toLowerCase();
		if (!q) return activeEntries;
		return activeEntries.filter((entry) => {
			if (entry.sentence && entry.sentence.toLowerCase().includes(q)) return true;
			if (entry.translation && entry.translation.toLowerCase().includes(q)) return true;
			if (entry.docTitle && entry.docTitle.toLowerCase().includes(q)) return true;
			return false;
		});
	}, [activeEntries, query]);

	let totalCount = activeEntries.length;
	let visibleCount = filteredEntries.length;

	return (
		<div id="vocabSidebarContainer" className="vocabSidebarOpen" role="application">
			<div className="sidebar-toolbar">
				<div className="start" data-tabstop={1}>
					<div className="vocab-sidebar-title">
						<IconVocab20/>
						<span>句子本</span>
						{totalCount > 0 && (
							<span className="vocab-count-badge">
								{query.trim() && visibleCount !== totalCount
									? `${visibleCount} / ${totalCount}`
									: totalCount}
							</span>
						)}
					</div>
				</div>
				<div className="end">
					{totalCount > 0 && (
						<button
							type="button"
							tabIndex={-1}
							className={cx('vocab-export-pdf-btn', {
								'is-done': exportState.status === 'done',
								'is-exporting': exportState.status === 'exporting',
							})}
							title={exportState.status === 'done'
								? `已下载至 Downloads/${exportState.fileName}（点击在访达中显示）`
								: (scope === 'all'
									? '一键下载全部句子 PDF（纯英文大行距打印版）'
									: '一键下载本文档全部句子 PDF（纯英文大行距打印版）')}
							onClick={handleExportPdf}
						>
							{exportState.status === 'done' ? (
								<>
									<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<path d="M3.5 8.5l3 3 6-6.5"/>
									</svg>
									<span>已下载</span>
								</>
							) : (
								<>
									<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<path d="M8 2.5v7.5"/>
										<path d="M5 7.5L8 10.5l3-3"/>
										<path d="M3 12.8h10"/>
									</svg>
									<span>导出 PDF</span>
								</>
							)}
						</button>
					)}
					{query.trim() && (
						<button
							type="button"
							tabIndex={-1}
							className="vocab-clear-search"
							onClick={() => setQuery('')}
						>清除</button>
					)}
				</div>
			</div>

			<div className="vocab-scope-tabs" role="tablist">
				<button
					type="button"
					role="tab"
					tabIndex={-1}
					aria-selected={scope === 'doc'}
					className={cx('vocab-scope-tab', { active: scope === 'doc' })}
					onClick={() => setScope('doc')}
				>
					<span>本文档</span>
					<span className="tab-count">{docEntries.length}</span>
				</button>
				<button
					type="button"
					role="tab"
					tabIndex={-1}
					aria-selected={scope === 'all'}
					className={cx('vocab-scope-tab', { active: scope === 'all' })}
					onClick={() => setScope('all')}
				>
					<span>全部汇总</span>
					<span className="tab-count">{allEntries.length}</span>
				</button>
			</div>

			{totalCount > 0 && (
				<div className="vocab-search-wrap">
					<input
						type="text"
						className="vocab-search-input"
						value={query}
						placeholder="筛选英文句子、中文翻译或来源文档…"
						onChange={e => setQuery(e.target.value)}
					/>
				</div>
			)}

			<div id="vocabSidebarContent" className="sidebar-content">
				<div id="vocabView" role="tabpanel" aria-labelledby="vocabSidebarToggle" className="viewWrapper">
					<div className="vocab-list">
						{filteredEntries.length === 0 ? (
							<div className="vocab-empty-state">
								<div className="vocab-empty-title">
									{totalCount === 0
										? (scope === 'doc' ? '本文档暂无收录句子' : '句子库暂无收录内容')
										: '未找到匹配句子'}
								</div>
								<div className="vocab-empty-hint">
									{totalCount === 0
										? '按住 ⌘ Command + 单击 PDF 中的任意文字，自动识别整句、朗读、翻译并收录到这里（高亮/批注框内同样生效）'
										: '尝试更换关键词筛选'}
								</div>
							</div>
						) : (
							filteredEntries.map(entry => (
								<SentenceCard
									key={entry.id}
									entry={entry}
									scope={scope}
									currentDocKey={props.currentDocKey}
									onLocateEntry={props.onLocateEntry}
									onDeleteEntry={props.onDeleteEntry}
								/>
							))
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

export default React.memo(VocabSidebar);
