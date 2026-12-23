import React, { useContext, useEffect, useRef, useState } from 'react';
import { useLocalization } from '@fluent/react';
import cx from 'classnames';
import Editor from './editor';
import ExpandableEditor from './expandable-editor';
import { getPopupCoordinatesFromClickEvent } from '../../lib/utilities';
import { ReaderContext } from '../../reader';
import CustomSections from './custom-sections';
import { getPositionBoundingRect } from '../../../pdf/lib/utilities';
import { calculateInkImageRect } from '../../../pdf/pdf-renderer';

import IconHighlight from '../../../../res/icons/16/annotate-highlight.svg';
import IconUnderline from '../../../../res/icons/16/annotate-underline.svg';
import IconNote from '../../../../res/icons/16/annotate-note.svg';
import IconArea from '../../../../res/icons/16/annotate-area.svg';
import IconInk from '../../../../res/icons/16/annotate-ink.svg';
import IconText from '../../../../res/icons/16/annotate-text.svg';
import IconOptions from '../../../../res/icons/16/options.svg';
import IconLock from '../../../../res/icons/16/lock.svg';

// TODO: Don't allow to select UI text in popup header and footer
// TODO: Rename to annotation-preview

export function PopupPreview(props) {
	const { l10n } = useLocalization();

	function handlePageLabelDoubleClick(event) {
		if (props.type !== 'pdf' || props.readOnly) {
			return;
		}
		props.onOpenPageLabelPopup(props.annotation.id);
	}

	function handleTagsClick(event) {
		if (props.readOnly) {
			return;
		}
		let rect = event.target.closest('.tags').getBoundingClientRect();
		props.onOpenTagsPopup(props.annotation.id, rect.left, rect.top);
	}

	function handleCommentChange(text) {
		props.onChange({ id: props.annotation.id, comment: text });
	}

	function handleClickMore(event) {
		// Prevent selecting annotation
		event.stopPropagation();
		let { x, y } = getPopupCoordinatesFromClickEvent(event);
		props.onOpenContextMenu({ ids: [props.annotation.id], currentID: props.annotation.id, x, y, popup: true, view: true });
	}

	let { annotation } = props;

	return (
		<div className={cx('preview', { 'read-only': props.readOnly })}>
			<header
				title={
					(new Date(annotation.dateModified)).toLocaleDateString()
					+ ' ' + (new Date(annotation.dateModified)).toLocaleTimeString() +
					(annotation.lastModifiedByUser ? ` (${annotation.lastModifiedByUser})` : '')
				}
			>
				<div className="start">
					<div
						className={cx('icon', 'icon-' + annotation.type)}
						style={{ color: annotation.color }}
					>
						{
							annotation.type === 'highlight' && <IconHighlight/>
							|| annotation.type === 'underline' && <IconUnderline/>
							|| annotation.type === 'note' && <IconNote/>
							|| annotation.type === 'image' && <IconArea/>
							|| annotation.type === 'ink' && <IconInk/>
							|| annotation.type === 'text' && <IconText/>
						}
					</div>
					{(annotation.pageLabel || props.type === 'pdf') && (
						<div className="page" onDoubleClick={handlePageLabelDoubleClick}>
							<div>{l10n.getString('reader-page')}</div>
							<div className="label">{annotation.pageLabel || '-'}</div>
						</div>
					)}
				</div>
				<div className="end">
					{annotation.authorName && (
						<div className={cx('author', { 'non-authoritative': !annotation.isAuthorNameAuthoritative })}>
							{annotation.authorName}
						</div>
					)}
					<button
						data-tabstop={!props.readOnly ? 1 : undefined}
						tabIndex={-1}
						className="more"
						title={l10n.getString('reader-open-menu')}
						disabled={props.readOnly}
						onClick={handleClickMore}
					>{props.readOnly ? <IconLock/> : <IconOptions/>}</button>
				</div>
			</header>

			{!['ink', 'text'].includes(annotation.type) && (
				<div className="comment">
					<Editor
						id={annotation.id}
						annotationKey={annotation.key || annotation.id}
						text={annotation.comment}
						ariaLabel={l10n.getString('reader-annotation-comment')}
						placeholder={
							props.readOnly
								? l10n.getString('reader-read-only')
								: l10n.getString('reader-add-comment')
						}
						readOnly={props.readOnly}
						enableRichText={annotation.type !== 'text'}
						enableMentions={true}
						onChange={handleCommentChange}
					/>
				</div>
			)}

			{(!props.readOnly || !!annotation.tags.length) && (
				<button
					className="tags"
					data-tabstop={1}
					onClick={handleTagsClick}
					aria-description={l10n.getString('reader-manage-tags')}
					aria-haspopup={true}
				>{annotation.tags.length ? annotation.tags.map((tag, index) => (
					<span className="tag" key={index} style={{ color: tag.color }}>{tag.name}</span>
				)) : l10n.getString('reader-add-tags')}</button>
			)}

		</div>
	);
}

// Shared lightweight TTS state subscription (single window listener for all cards)
let _ttsState = { status: 'idle', sourceId: null };
const _ttsSubscribers = new Set();
let _ttsListenerAttached = false;

function useAnnotationTTSStatus(annotationId) {
	const [status, setStatus] = useState(() => (
		_ttsState.sourceId === annotationId ? _ttsState.status : 'idle'
	));

	useEffect(() => {
		if (!_ttsListenerAttached && typeof window !== 'undefined') {
			_ttsListenerAttached = true;
			window.addEventListener('zotero-mind-tts-state', (e) => {
				let detail = e.detail || {};
				_ttsState = {
					status: detail.status || 'idle',
					sourceId: detail.sourceId || null,
				};
				for (let fn of _ttsSubscribers) {
					fn(_ttsState);
				}
			});
		}
		let listener = (next) => {
			setStatus(next.sourceId === annotationId ? next.status : 'idle');
		};
		_ttsSubscribers.add(listener);
		// Sync immediately in case state changed before mount
		listener(_ttsState);
		return () => {
			_ttsSubscribers.delete(listener);
		};
	}, [annotationId]);

	return status;
}

function SidebarTTSButton({ annotationId, text }) {
	const ttsStatus = useAnnotationTTSStatus(annotationId);
	const isPlaying = ttsStatus === 'playing';
	const isLoading = ttsStatus === 'loading';

	function handleClick(event) {
		event.stopPropagation();
		event.preventDefault();
		window.dispatchEvent(new CustomEvent('zotero-mind-tts-toggle', {
			detail: { id: annotationId, text },
		}));
	}

	function handleMouseDown(event) {
		event.stopPropagation();
	}

	return (
		<button
			type="button"
			tabIndex={-1}
			className={cx('tts-play-btn', {
				'is-loading': isLoading,
				'is-playing': isPlaying,
			})}
			title={isPlaying ? '停止朗读' : (isLoading ? '正在合成语音…' : '朗读（自动识别中英文）')}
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

export function SidebarPreview(props) {
	const { l10n } = useLocalization();
	const { platform } = useContext(ReaderContext);
	const lastImageRef = useRef();

	// Store and render the last image to avoid flickering when annotation manager removes
	// old image, but the new one isn't generated yet
	if (props.annotation.image) {
		lastImageRef.current = props.annotation.image;
	}

	function handlePageLabelClick(event) {
		event.stopPropagation();
	}

	function handlePageLabelDoubleClick(event) {
		if (props.type !== 'pdf' || props.readOnly) {
			return;
		}
		props.onOpenPageLabelPopup(props.annotation.id);
	}

	function handleSectionClick(event, section) {
		props.onClickSection(props.annotation.id, section, event);
	}

	function handleTextChange(text) {
		props.onChange({ id: props.annotation.id, text });
	}

	function handleCommentChange(text) {
		props.onChange({ id: props.annotation.id, comment: text });
	}

	function handleClickMore(event) {
		// Prevent selecting annotation
		event.stopPropagation();
		let { x, y } = getPopupCoordinatesFromClickEvent(event);
		props.onOpenContextMenu({ ids: [props.annotation.id], currentID: props.annotation.id, x, y, button: true });
	}

	function handleDragStart(event) {
		if (!event.target.getAttribute('draggable')) {
			return;
		}

		let target = event.target.closest('.preview');

		let br = target.getBoundingClientRect();
		let offsetX = event.clientX - br.left;
		let offsetY = event.clientY - br.top;

		let x = offsetX;
		let y = offsetY;

		event.dataTransfer.setDragImage(event.target.closest('.annotation'), x, y);

		props.onSetDataTransferAnnotations(event.dataTransfer, props.annotation);
	}

	function handleEditorBlur() {
		props.onEditorBlur(props.annotation.id);
	}

	function handleTextDoubleClick() {
		props.onDoubleClickText(props.annotation.id);
	}

	function handleContextMenu(event) {
		let editorNode = event.target.closest('div[contenteditable="true"]');
		if (platform !== 'web' && event.button === 2 && (!editorNode || document.activeElement !== editorNode)) {
			event.stopPropagation();
			event.preventDefault();
			props.onOpenContextMenu({ ids: [props.annotation.id], currentID: props.annotation.id, x: event.clientX, y: event.clientY });
			return false;
		}
	}

	function handleKeyDown(event) {
		let { key } = event;
		if (['Enter', 'Space'].includes(key)) {
			if ([1, 2].includes(state)) {
				if (props.readOnly) {
					handleSectionClick(event, 'text');
				}
				else {
					handleTextDoubleClick();
				}
			}
		}
	}

	let { annotation, state, type } = props;

	let text = ['highlight', 'underline'].includes(annotation.type) && (
		<div
			className="text"
			onClick={e => handleSectionClick(e, 'text')}
			onDoubleClick={handleTextDoubleClick}
			draggable={state !== 3 || props.readOnly}
			data-tabstop={[1, 2].includes(state) ? 1 : undefined}
			tabIndex={[1, 2].includes(state) ? -1 : undefined}
			onDragStart={handleDragStart}
			onKeyDown={handleKeyDown}
		>
			<div className="blockquote-border" style={{ backgroundColor: annotation.color }}/>
			<ExpandableEditor
				id={annotation.id}
				text={annotation.text}
				placeholder={l10n.getString('reader-no-extracted-text')}
				ariaLabel={l10n.getString('reader-annotation-text')}
				readOnly={props.readOnly || state !== 3}
				expanded={props.state >= 2}
				enableRichText={annotation.type !== 'text'}
				onChange={handleTextChange}
			/>
		</div>
	);

	let comment = (state >= 1 || annotation.comment)
		&& annotation.type !== 'ink'
		&& !(props.readOnly && !annotation.comment)
		&& <div
			className="comment"
			onClick={e => handleSectionClick(e, 'comment')}
			draggable={state === 0 || props.readOnly}
			onDragStart={handleDragStart}
		>
			<ExpandableEditor
				id={annotation.id}
				annotationKey={annotation.key || annotation.id}
				text={annotation.comment}
				readOnly={props.readOnly || !(state === 1 || state === 2 || state === 3)}
				expanded={state >= 1}
				placeholder={l10n.getString('reader-add-comment')}
				ariaLabel={l10n.getString('reader-annotation-comment')}
				enableRichText={annotation.type !== 'text'}
				enableMentions={true}
				onChange={handleCommentChange}
			/>
		</div>;

	let tags = annotation.tags.length ? annotation.tags.map((tag, index) => (
		<span
			className="tag" key={index}
			style={{ color: tag.color }}
		>{tag.name}</span>
	)) : l10n.getString('reader-add-tags');

	let expandedState = {};
	expandedState['expanded' + props.state] = true;

	let image = annotation.image || lastImageRef.current;
	let imageRect;
	if (image) {
		imageRect = getPositionBoundingRect(annotation.position);
		if (annotation.type === 'ink') {
			imageRect = calculateInkImageRect(annotation.position);
		}
	}

	let resolvedPageLabel = annotation.pageLabel
		|| (typeof annotation.position?.pageIndex === 'number' ? String(annotation.position.pageIndex + 1) : '');
	let readableText = (annotation.text || annotation.comment || '').trim();

	return (
		<div
			onContextMenu={handleContextMenu}
			className={cx('preview', 'sidebar-preview', 'type-' + annotation.type, {
				'read-only': props.readOnly,
				'has-comment': !!annotation.comment,
				'has-text': ['highlight', 'underline'].includes(annotation.type) && !!annotation.text,
				...expandedState
			})}
			style={{ '--ann-accent': annotation.color || '#ffd400' }}
		>
			<header
				title={
					(new Date(annotation.dateModified)).toLocaleDateString()
					+ ' ' + (new Date(annotation.dateModified)).toLocaleTimeString() +
					(annotation.lastModifiedByUser ? ` (${annotation.lastModifiedByUser})` : '')
				}
				onClick={e => handleSectionClick(e, 'header')}
				draggable={true}
				onDragStart={handleDragStart}
			>
				<div className="start">
					<span
						className={cx('color-indicator', 'indicator-' + annotation.type)}
						style={{ backgroundColor: annotation.color }}
					/>
					<div
						className={cx('icon', 'icon-' + annotation.type)}
						style={{ color: annotation.color }}
					>
						{
							annotation.type === 'highlight' && <IconHighlight/>
							|| annotation.type === 'underline' && <IconUnderline/>
							|| annotation.type === 'note' && <IconNote/>
							|| annotation.type === 'image' && <IconArea/>
							|| annotation.type === 'ink' && <IconInk/>
							|| annotation.type === 'text' && <IconText/>
						}
					</div>
					{(resolvedPageLabel || props.type === 'pdf') && (
						<div
							className="page"
							onClick={handlePageLabelClick}
							onDoubleClick={handlePageLabelDoubleClick}
							id={`page_${annotation.id}`}
						>
							<div className="page-prefix">P.</div>
							<div className="label">{resolvedPageLabel || '1'}</div>
						</div>
					)}
					{readableText && (
						<SidebarTTSButton annotationId={annotation.id} text={readableText}/>
					)}
				</div>
				<div className="end">
					{annotation.authorName && (
						<div className={cx('author', { 'non-authoritative': !annotation.isAuthorNameAuthoritative })}>
							{annotation.authorName}
						</div>
					)}
					<CustomSections type="SidebarAnnotationHeader" annotation={annotation}/>
					<button
						data-tabstop={props.selected && !props.readOnly ? 1 : undefined}
						tabIndex={props.selected && !props.readOnly ? -1 : undefined}
						className="more"
						disabled={props.readOnly}
						title={l10n.getString('reader-open-menu')}
						onClick={handleClickMore}
						// Make sure 'more' button focusing never triggers annotation element focusing,
						// which triggers annotation selection
						onFocus={e => e.stopPropagation()}
					>{props.readOnly ? <IconLock/> : <IconOptions/>}</button>
				</div>
			</header>
			{image && (
				<div
					className="image"
					onClick={e => handleSectionClick(e, 'image')}
					draggable={true}
					onDragStart={handleDragStart}
				>
					<img src={image} style={{ maxWidth: Math.round(imageRect[2] - imageRect[0]) * 2 + 'px' }}/>
				</div>
			)}
			{text}
			{comment}
			{(state >= 1 && !props.readOnly || annotation.tags.length > 0)
			&& (
				<button
					className="tags"
					data-tabstop={props.selected && !props.readOnly ? 1 : undefined}
					onClick={e => handleSectionClick(e, 'tags')}
					draggable={true}
					onDragStart={handleDragStart}
					aria-haspopup={true}
					aria-description={l10n.getString('reader-manage-tags')}
				>{tags}</button>
			)}
		</div>
	);
}

