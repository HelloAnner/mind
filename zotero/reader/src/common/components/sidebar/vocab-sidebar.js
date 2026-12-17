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

function VocabTTSButton({ sourceId, text, category, title, size = 'normal' }) {
	const ttsStatus = useVocabTTSStatus(sourceId);
	const isPlaying = ttsStatus === 'playing';
	const isLoading = ttsStatus === 'loading';

	function handleClick(event) {
		event.stopPropagation();
		event.preventDefault();
		if (!text) return;
		window.dispatchEvent(new CustomEvent('zotero-mind-tts-toggle', {
			detail: { id: sourceId, text, category },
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

function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightedSentence({ sentence, word }) {
	if (!sentence) return null;
	if (!word) return sentence;
	let regex;
	try {
		regex = new RegExp(`(\\b${escapeRegExp(word)}\\b)`, 'gi');
	}
	catch {
		return sentence;
	}
	let parts = sentence.split(regex);
	if (parts.length <= 1) {
		return sentence;
	}
	let lowerWord = word.toLowerCase();
	return parts.map((part, idx) => (
		part.toLowerCase() === lowerWord
			? <mark key={idx} className="vocab-word-highlight">{part}</mark>
			: <React.Fragment key={idx}>{part}</React.Fragment>
	));
}

function formatDocTitle(title, isCurrentDoc) {
	if (isCurrentDoc) return '本文';
	let clean = String(title || '').trim();
	if (!clean) return '其他文档';
	return clean.length > 24 ? `${clean.slice(0, 23)}…` : clean;
}

function VocabCard({ entry, scope, currentDocKey, onLocateEntry, onDeleteEntry, onDeleteExample }) {
	const [expanded, setExpanded] = useState(false);

	let examples = Array.isArray(entry.examples) && entry.examples.length
		? entry.examples
		: (entry.sentence
			? [{
				id: `fallback:${entry.id}`,
				docKey: entry.docKey || currentDocKey,
				docTitle: entry.docTitle || '',
				pageIndex: entry.pageIndex,
				pageLabel: entry.pageLabel || String((entry.pageIndex ?? 0) + 1),
				rects: entry.rects || [],
				sentence: entry.sentence,
				isCurrentDoc: !entry.docKey || entry.docKey === currentDocKey,
			}]
			: []);

	let visibleExamples = expanded ? examples : examples.slice(0, 3);
	let hiddenCount = examples.length - visibleExamples.length;
	let pageDisplay = entry.pageLabel || String((entry.pageIndex ?? 0) + 1);
	let showExampleSource = scope === 'all' || examples.length > 1 || examples.some(ex => !ex.isCurrentDoc);

	function handleDelete(event) {
		event.stopPropagation();
		event.preventDefault();
		onDeleteEntry?.(entry.id, scope);
	}

	function handleExampleClick(event, ex) {
		event.stopPropagation();
		onLocateEntry?.({
			docKey: ex.docKey,
			pageIndex: ex.pageIndex,
			rects: ex.rects,
		});
	}

	return (
		<div
			className="vocab-card"
			role="button"
			tabIndex={0}
			onClick={() => onLocateEntry?.(entry)}
			onKeyDown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					onLocateEntry?.(entry);
				}
			}}
		>
			<div className="vocab-card-header">
				<div className="vocab-word-group">
					<span className="vocab-word">{entry.word}</span>
					{entry.phonetic && (
						<span className="vocab-phonetic">{entry.phonetic}</span>
					)}
					<VocabTTSButton
						sourceId={`vocab-word:${entry.id}`}
						text={entry.word}
						category="word"
						title="朗读单词"
						size="small"
					/>
				</div>
				<div className="vocab-card-meta">
					{entry.docCount > 1 && (
						<span className="vocab-doc-count-badge" title={`已在 ${entry.docCount} 篇文档中出现`}>
							{entry.docCount}篇
						</span>
					)}
					{scope === 'doc' && (
						<span className="vocab-page-badge" title="点击定位原文">P.{pageDisplay}</span>
					)}
					<button
						type="button"
						tabIndex={-1}
						className="vocab-delete-btn"
						title={scope === 'all'
							? '彻底删除该词及关联例句与语音文件'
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

			<div className={cx('vocab-translation', { 'is-pending': !entry.translation })}>
				{entry.translation || '正在获取释义…'}
			</div>

			{visibleExamples.length > 0 && (
				<div className="vocab-examples-list">
					{visibleExamples.map((ex) => {
						let isCurrent = ex.isCurrentDoc ?? (!ex.docKey || ex.docKey === currentDocKey);
						let exPage = ex.pageLabel || String((ex.pageIndex ?? 0) + 1);
						return (
							<div
								key={ex.id}
								className={cx('vocab-sentence-box', { 'is-other-doc': !isCurrent })}
								title={isCurrent ? `点击定位本文第 ${exPage} 页` : `点击打开《${ex.docTitle || '来源文档'}》第 ${exPage} 页`}
								onClick={e => handleExampleClick(e, ex)}
							>
								<div className="vocab-sentence-body">
									{showExampleSource && (
										<div className="vocab-example-source">
											<span className={cx('vocab-source-title', { 'is-current': isCurrent })}>
												{formatDocTitle(ex.docTitle, isCurrent)}
											</span>
											<span className="vocab-source-page">P.{exPage}</span>
										</div>
									)}
									<div className="vocab-sentence-text">
										<HighlightedSentence sentence={ex.sentence} word={entry.word}/>
									</div>
									<div
										className={cx('vocab-sentence-translation', {
											'is-pending': !ex.sentenceTranslation
										})}
									>
										{ex.sentenceTranslation || '正在翻译例句…'}
									</div>
								</div>
								<div className="vocab-example-actions">
									<VocabTTSButton
										sourceId={`vocab-sent:${ex.id}`}
										text={ex.sentence}
										category="sentence"
										title="朗读例句"
										size="small"
									/>
									{examples.length > 1 && onDeleteExample && (
										<button
											type="button"
											tabIndex={-1}
											className="vocab-example-delete-btn"
											title="删除此条例句及关联例句语音"
											onMouseDown={e => e.stopPropagation()}
											onClick={(e) => {
												e.stopPropagation();
												e.preventDefault();
												onDeleteExample(entry.id, ex.id);
											}}
										>
											<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
												<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>
											</svg>
										</button>
									)}
								</div>
							</div>
						);
					})}
					{hiddenCount > 0 && (
						<button
							type="button"
							tabIndex={-1}
							className="vocab-more-examples-btn"
							onMouseDown={e => e.stopPropagation()}
							onClick={(e) => {
								e.stopPropagation();
								setExpanded(true);
							}}
						>
							展开其余 {hiddenCount} 条跨文档例句
						</button>
					)}
					{expanded && examples.length > 3 && (
						<button
							type="button"
							tabIndex={-1}
							className="vocab-more-examples-btn"
							onMouseDown={e => e.stopPropagation()}
							onClick={(e) => {
								e.stopPropagation();
								setExpanded(false);
							}}
						>
							收起例句
						</button>
					)}
				</div>
			)}
		</div>
	);
}

function VocabSidebar(props) {
	const [scope, setScope] = useState('doc');
	const [query, setQuery] = useState('');
	const docEntries = props.entries || [];
	const allEntries = props.allEntries || docEntries;
	const activeEntries = scope === 'all' ? allEntries : docEntries;

	const filteredEntries = useMemo(() => {
		let q = query.trim().toLowerCase();
		if (!q) return activeEntries;
		return activeEntries.filter((entry) => {
			if (entry.word && entry.word.toLowerCase().includes(q)) return true;
			if (entry.translation && entry.translation.toLowerCase().includes(q)) return true;
			if (entry.sentence && entry.sentence.toLowerCase().includes(q)) return true;
			if (Array.isArray(entry.examples)) {
				return entry.examples.some((ex) => (
					(ex.sentence && ex.sentence.toLowerCase().includes(q))
					|| (ex.sentenceTranslation && ex.sentenceTranslation.toLowerCase().includes(q))
					|| (ex.docTitle && ex.docTitle.toLowerCase().includes(q))
				));
			}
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
						<span>词汇表</span>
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
						placeholder="筛选单词、中文、例句或来源文档…"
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
										? (scope === 'doc' ? '本文档暂无收录词汇' : '词汇库暂无收录词汇')
										: '未找到匹配词汇'}
								</div>
								<div className="vocab-empty-hint">
									{totalCount === 0
										? '按住 ⌘ Command + 单击 PDF 中的英文单词即可翻译朗读（高亮/批注框内同样生效），不同文章的同词例句会自动累加汇总到这里'
										: '尝试更换关键词筛选'}
								</div>
							</div>
						) : (
							filteredEntries.map(entry => (
								<VocabCard
									key={entry.id}
									entry={entry}
									scope={scope}
									currentDocKey={props.currentDocKey}
									onLocateEntry={props.onLocateEntry}
									onDeleteEntry={props.onDeleteEntry}
									onDeleteExample={props.onDeleteExample}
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
