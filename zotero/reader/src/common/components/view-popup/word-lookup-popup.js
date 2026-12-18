import React, { useEffect, useState } from 'react';
import cx from 'classnames';
import ViewPopup from './common/view-popup';

let _popupTtsState = { status: 'idle', sourceId: null };
const _popupTtsSubscribers = new Set();
let _popupTtsListenerAttached = false;

function usePopupTTSStatus(sourceId) {
	const [status, setStatus] = useState(() => (
		_popupTtsState.sourceId === sourceId ? _popupTtsState.status : 'idle'
	));

	useEffect(() => {
		if (!_popupTtsListenerAttached && typeof window !== 'undefined') {
			_popupTtsListenerAttached = true;
			window.addEventListener('zotero-mind-tts-state', (e) => {
				let detail = e.detail || {};
				_popupTtsState = {
					status: detail.status || 'idle',
					sourceId: detail.sourceId || null,
				};
				for (let fn of _popupTtsSubscribers) {
					fn(_popupTtsState);
				}
			});
		}
		let listener = (next) => {
			setStatus(next.sourceId === sourceId ? next.status : 'idle');
		};
		_popupTtsSubscribers.add(listener);
		listener(_popupTtsState);
		return () => {
			_popupTtsSubscribers.delete(listener);
		};
	}, [sourceId]);

	return status;
}

function WordLookupPopup({ params }) {
	let sourceId = `vocab-sent:${params.sentenceId || params.wordId || ''}`;
	let sentenceText = params.sentence || params.word || '';
	const ttsStatus = usePopupTTSStatus(sourceId);
	const isPlaying = ttsStatus === 'playing';
	const isLoading = ttsStatus === 'loading';

	function handleStopPropagation(event) {
		event.stopPropagation();
	}

	function handleSpeakClick(event) {
		event.stopPropagation();
		event.preventDefault();
		if (!sentenceText) return;
		window.dispatchEvent(new CustomEvent('zotero-mind-tts-toggle', {
			detail: {
				id: sourceId,
				text: sentenceText,
				category: 'sentence',
			},
		}));
	}

	let displayTranslation = params.translation
		? params.translation
		: (params.loading ? '正在翻译整句…' : '暂无译文');

	return (
		<ViewPopup
			className="word-lookup-popup"
			rect={params.rect}
			uniqueRef={params.requestId}
			padding={8}
			preferTop={false}
		>
			<div
				className="word-lookup-inner"
				onPointerDown={handleStopPropagation}
				onMouseDown={handleStopPropagation}
			>
				<div className="word-lookup-sentence-row">
					<div className="word-lookup-sentence">{sentenceText}</div>
					<button
						type="button"
						tabIndex={-1}
						className={cx('vocab-tts-btn word-lookup-tts-btn', {
							'is-loading': isLoading,
							'is-playing': isPlaying,
						})}
						title={isPlaying ? '停止朗读' : (isLoading ? '正在合成语音…' : '朗读整句')}
						onClick={handleSpeakClick}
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
				</div>
				<div className={cx('word-lookup-meaning', { 'is-loading': params.loading && !params.translation })}>
					{displayTranslation}
				</div>
			</div>
		</ViewPopup>
	);
}

export default WordLookupPopup;
