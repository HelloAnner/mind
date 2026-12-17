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

function VocabCard({ entry, onLocateEntry, onDeleteEntry }) {
	let pageDisplay = entry.pageLabel || String((entry.pageIndex ?? 0) + 1);

	function handleDelete(event) {
		event.stopPropagation();
		event.preventDefault();
		onDeleteEntry?.(entry.id);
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
					<span className="vocab-page-badge" title="点击定位原文">P.{pageDisplay}</span>
					<button
						type="button"
						tabIndex={-1}
						className="vocab-delete-btn"
						title="从词汇表移除"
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

			{entry.sentence && (
				<div className="vocab-sentence-box">
					<div className="vocab-sentence-text">
						<HighlightedSentence sentence={entry.sentence} word={entry.word}/>
					</div>
					<VocabTTSButton
						sourceId={`vocab-sent:${entry.id}`}
						text={entry.sentence}
						category="sentence"
						title="朗读例句"
						size="small"
					/>
				</div>
			)}
		</div>
	);
}

function VocabSidebar(props) {
	const [query, setQuery] = useState('');
	const entries = props.entries || [];

	const filteredEntries = useMemo(() => {
		let q = query.trim().toLowerCase();
		if (!q) return entries;
		return entries.filter((entry) => (
			(entry.word && entry.word.toLowerCase().includes(q))
			|| (entry.translation && entry.translation.toLowerCase().includes(q))
			|| (entry.sentence && entry.sentence.toLowerCase().includes(q))
		));
	}, [entries, query]);

	let totalCount = entries.length;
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

			{totalCount > 0 && (
				<div className="vocab-search-wrap">
					<input
						type="text"
						className="vocab-search-input"
						value={query}
						placeholder="筛选单词、中文或例句…"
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
									{totalCount === 0 ? '暂无收录词汇' : '未找到匹配词汇'}
								</div>
								<div className="vocab-empty-hint">
									{totalCount === 0
										? '在 PDF 中单击任意英文单词，将自动翻译、朗读，并保存单词与例句到这里'
										: '尝试更换关键词筛选'}
								</div>
							</div>
						) : (
							filteredEntries.map(entry => (
								<VocabCard
									key={entry.id}
									entry={entry}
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
