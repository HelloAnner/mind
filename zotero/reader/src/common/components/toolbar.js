import React, { useEffect, useRef, useContext, Fragment, useState } from 'react';
import { Localized, useLocalization } from "@fluent/react";
import cx from 'classnames';
import CustomSections from './common/custom-sections';
import { ReaderContext } from '../reader';
import { IconColor20, IconCopyFile20, IconCopyTitle20, IconCheck20, IconOrcaRevise20, IconOrcaMore20 } from './common/icons';

import IconSidebar from '../../../res/icons/20/sidebar.svg';
import IconSidebarBottom from '../../../res/icons/20/sidebar-bottom.svg';
import IconFormatText from '../../../res/icons/20/format-text.svg';
import IconHighlight from '../../../res/icons/20/annotate-highlight.svg';
import IconUnderline from '../../../res/icons/20/annotate-underline.svg';
import IconNote from '../../../res/icons/20/annotate-note.svg';
import IconText from '../../../res/icons/20/annotate-text.svg';
import IconImage from '../../../res/icons/20/annotate-area.svg';
import IconInk from '../../../res/icons/20/annotate-ink.svg';
import IconEraser from '../../../res/icons/20/annotate-eraser.svg';
import IconFind from '../../../res/icons/20/magnifier.svg';
import IconAnnotations from '../../../res/icons/20/annotation.svg';
import IconOutline from '../../../res/icons/20/outline.svg';
import IconChevronDown8 from '../../../res/icons/8/chevron-8.svg';

function Toolbar(props) {
	const copyResetTimerRef = useRef(null);
	const copyTitleResetTimerRef = useRef(null);
	const [copiedFile, setCopiedFile] = useState(false);
	const [copyingFile, setCopyingFile] = useState(false);
	const [copiedTitle, setCopiedTitle] = useState(false);
	const [orcaState, setOrcaState] = useState(null);
	const [hotSwapInfo, setHotSwapInfo] = useState(null);
	const { platform } = useContext(ReaderContext);

	const { l10n } = useLocalization();

	useEffect(() => {
		let cancelled = false;
		const refreshOrcaState = async () => {
			if (!props.getOrcaState) return;
			try {
				let st = await props.getOrcaState();
				if (!cancelled && st) setOrcaState(st);
			}
			catch (_) {}
		};
		void refreshOrcaState();
		const onOrcaUpdate = () => { void refreshOrcaState(); };
		const onReplaced = (ev) => {
			let d = ev?.detail;
			if (!cancelled && d?.newKey) {
				setHotSwapInfo({ newKey: d.newKey, pageIndex: props.pageIndex || 0 });
			}
		};
		window.addEventListener('zotero-mind-orca-toolbar-update', onOrcaUpdate);
		window.addEventListener('zotero-mind-item-replaced-banner', onReplaced);
		return () => {
			cancelled = true;
			window.removeEventListener('zotero-mind-orca-toolbar-update', onOrcaUpdate);
			window.removeEventListener('zotero-mind-item-replaced-banner', onReplaced);
			if (copyResetTimerRef.current) {
				clearTimeout(copyResetTimerRef.current);
			}
			if (copyTitleResetTimerRef.current) {
				clearTimeout(copyTitleResetTimerRef.current);
			}
		};
	}, [props.getOrcaState]);

	function handleOrcaClick(action, e) {
		if (!props.onOrcaAction) return;
		let rect = e?.currentTarget?.getBoundingClientRect?.();
		void props.onOrcaAction(action, {
			clientX: rect ? rect.left + rect.width / 2 : 0,
			clientY: rect ? rect.bottom + 8 : 44,
			shiftKey: !!e?.shiftKey,
			altKey: !!e?.altKey,
			runId: orcaState?.runId || '',
			planId: orcaState?.linkedPlanId || '',
			newKey: hotSwapInfo?.newKey || '',
			pageIndex: hotSwapInfo ? hotSwapInfo.pageIndex : (props.pageIndex || 0),
		});
	}

	async function handleCopyTitleClick() {
		if (!props.onCopyTitle) {
			return;
		}
		try {
			let ok = await props.onCopyTitle();
			if (ok) {
				setCopiedTitle(true);
				if (copyTitleResetTimerRef.current) {
					clearTimeout(copyTitleResetTimerRef.current);
				}
				copyTitleResetTimerRef.current = setTimeout(() => {
					setCopiedTitle(false);
					copyTitleResetTimerRef.current = null;
				}, 1600);
			}
		}
		catch (e) {
			// Ignore copy errors in UI
		}
	}

	async function handleCopyFileClick() {
		if (!props.onCopyFile || copyingFile) {
			return;
		}
		setCopyingFile(true);
		try {
			let ok = await props.onCopyFile();
			if (ok) {
				setCopiedFile(true);
				if (copyResetTimerRef.current) {
					clearTimeout(copyResetTimerRef.current);
				}
				copyResetTimerRef.current = setTimeout(() => {
					setCopiedFile(false);
					copyResetTimerRef.current = null;
				}, 1600);
			}
		}
		catch (e) {
			// Ignore copy errors in UI
		}
		finally {
			setCopyingFile(false);
		}
	}

	function handleToolColorClick(event) {
		let br = event.currentTarget.getBoundingClientRect();
		props.onOpenColorContextMenu({ x: br.left, y: br.bottom });
	}

	function handleFindClick(event) {
		props.onToggleFind();
	}

	function handleToolClick(type) {
		if (props.tool.type === type) {
			type = 'pointer';
		}
		if (type === 'ink' && ['ink', 'eraser'].includes(props.tool.type)) {
			type = 'pointer';
		}
		props.onChangeTool({ type });
	}

	return (
		<div className="toolbar" data-tabstop={1} role="application">
			<div className="center tools">
				<Localized id="reader-toolbar-highlight" attrs={{ title: true, 'aria-description': true }}>
					<button
						tabIndex={-1}
						className={cx('toolbar-button highlight', { active: props.tool.type === 'highlight' })}
						disabled={props.readOnly}
						onClick={() => handleToolClick('highlight')}
					><IconHighlight/></button>
				</Localized>
				<Localized id="reader-toolbar-underline" attrs={{ title: true, 'aria-description': true }}>
					<button
						tabIndex={-1}
						className={cx('toolbar-button underline', { active: props.tool.type === 'underline' })}
						disabled={props.readOnly}
						onClick={() => handleToolClick('underline')}
					><IconUnderline/></button>
				</Localized>
				<Localized id="reader-toolbar-note" attrs={{ title: true, 'aria-description': true }}>
					<button
						tabIndex={-1}
						className={cx('toolbar-button note', { active: props.tool.type === 'note' })}
						disabled={props.readOnly}
						onClick={() => handleToolClick('note')}
					><IconNote/></button>
				</Localized>
				{props.type === 'pdf' && !props.readingModeEnabled && (
					<Localized id="reader-toolbar-text" attrs={{ title: true, 'aria-description': true }}>
						<button
							tabIndex={-1}
							className={cx('toolbar-button text', { active: props.tool.type === 'text' })}
							disabled={props.readOnly}
							onClick={() => handleToolClick('text')}
						><IconText/></button>
					</Localized>
				)}
				{props.type === 'pdf' && !props.readingModeEnabled && (
					<Localized id="reader-toolbar-area" attrs={{ title: true, 'aria-description': true }}>
						<button
							tabIndex={-1}
							className={cx('toolbar-button area', { active: props.tool.type === 'image' })}
							disabled={props.readOnly}
							onClick={() => handleToolClick('image')}
						><IconImage/></button>
					</Localized>
				)}
				{props.type === 'pdf' && !props.readingModeEnabled && (
					<Localized id="reader-toolbar-draw" attrs={{ title: true, 'aria-description': true }}>
						<button
							tabIndex={-1}
							className={cx('toolbar-button ink', { active: ['ink', 'eraser'].includes(props.tool.type) })}
							disabled={props.readOnly}
							onClick={() => handleToolClick('ink')}
						><IconInk/></button>
					</Localized>
				)}
				<div className="divider"/>
				<button
					tabIndex={-1}
					className="toolbar-button toolbar-dropdown-button"
					disabled={props.readOnly || ['pointer', 'hand'].includes(props.tool.type)}
					title={l10n.getString('reader-pick-color')}
					onClick={handleToolColorClick}
				>
					{
						props.tool.type === 'eraser'
						? <IconEraser/>
						: <IconColor20 color={props.tool.color || ['pointer', 'hand'].includes(props.tool.type) && 'transparent'}/>
					}
					<IconChevronDown8/>
				</button>
			</div>
			<div className="end">
				{platform === 'zotero' && props.onOrcaAction && (
					<div className="orca-toolbar-cluster">
						{hotSwapInfo?.newKey ? (
							<button
								type="button"
								className="orca-hotswap-btn"
								title={`新版 PDF (${hotSwapInfo.newKey}) 已入库，点击切换并恢复第 ${(hotSwapInfo.pageIndex || 0) + 1} 页`}
								tabIndex={-1}
								onClick={(e) => handleOrcaClick('hotswap', e)}
							>新版已入库 · 切换</button>
						) : null}
						{orcaState && ['dispatching', 'working', 'waiting_input'].includes(orcaState.state) ? (
							<Fragment>
								<button
									type="button"
									className={cx('orca-btn orca-status-pill', {
										'is-working': orcaState.state === 'working' || orcaState.state === 'dispatching',
										'is-error': orcaState.state === 'waiting_input',
									})}
									title={`Orca ${orcaState.runEnv || ''} · ${orcaState.runTitle || orcaState.targetLabel || ''}${orcaState.lastMessage ? `\n最新进展：${orcaState.lastMessage.slice(0, 220)}` : '\n正在后台定时异步追踪当前文档状态（点击查看详情或追加指令）'}`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('inspect', e)}
								>
									<span className="orca-dot"/>
									<span className="orca-status-label">
										{orcaState.state === 'waiting_input'
											? 'Orca 待回复'
											: orcaState.state === 'dispatching'
												? 'Orca 派发中'
												: `Orca ${orcaState.activePreset === 'pdf-to-code' ? '编码中' : '修订中'}${orcaState.elapsedMin > 0 ? ` · ${orcaState.elapsedMin}m` : ''}`}
									</span>
									{orcaState.lastMessageSnippet && (
										<span className="orca-status-snippet">· {orcaState.lastMessageSnippet}</span>
									)}
								</button>
								<button
									type="button"
									className="orca-btn"
									title={`更多动作与模型配置 · ${orcaState?.targetLabel || ''}`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('more', e)}
								>
									<IconOrcaMore20/>
								</button>
							</Fragment>
						) : (
							<Fragment>
								{orcaState && ['done', 'error', 'stale'].includes(orcaState.state) && orcaState.runId && (
									<button
										type="button"
										className={cx('orca-btn orca-status-pill', {
											'is-done': orcaState.state === 'done',
											'is-error': orcaState.state === 'error' || orcaState.state === 'stale',
										})}
										title={orcaState.state === 'done'
											? `Orca 已完成 (${orcaState.runTitle || orcaState.targetLabel || ''})${orcaState.lastMessage ? `\n${orcaState.lastMessage.slice(0, 220)}` : ''}\n点击查看完整结果`
											: `Orca ${orcaState.state === 'stale' ? '会话已关闭' : '运行异常'}${orcaState.runError ? `：${orcaState.runError}` : ''}\n点击查看或重试`}
										tabIndex={-1}
										onClick={(e) => handleOrcaClick('inspect', e)}
									>
										<span>
											{orcaState.state === 'done'
												? 'Orca 已完成'
												: orcaState.state === 'stale'
													? 'Orca 已关闭'
													: 'Orca 异常'}
										</span>
									</button>
								)}
								<button
									type="button"
									className={cx('orca-btn', {
										'is-complete': orcaState?.linkedPlanHumanGate === 'review' || (orcaState?.canCompletePlan && !orcaState?.linkedPlanHumanGate),
									})}
									title={`已确认通过${orcaState?.linkedPlanTitle ? `「${orcaState.linkedPlanTitle}」` : ''}：Plan 标完成、携本文档批注自动触发下一轮（留在当前文档）`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('decision-confirmed', e)}
								>
									<IconCheck20/>
									<span>已确认</span>
								</button>
								<button
									type="button"
									className={cx('orca-btn', {
										'is-read-focus': orcaState?.linkedPlanHumanGate === 'reading',
									})}
									title={`已阅读完毕${orcaState?.linkedPlanTitle ? `「${orcaState.linkedPlanTitle}」` : ''}：Plan 标完成、若解锁下游则携批注触发下一轮（留在当前文档）`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('decision-read', e)}
								>
									<span>已阅读</span>
								</button>
								<button
									type="button"
									className={cx('orca-btn', {
										'is-annotate-focus': orcaState?.linkedPlanHumanGate === 'annotate' || (orcaState?.revisionCount || 0) > 0,
									})}
									title={`已批注（打回更新）→ ${orcaState?.targetLabel || '1002'}：保持 Plan 进行中、派发 Orca 按批注修订并原地追踪状态（Option+点击调模型/配置）`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('decision-annotated', e)}
								>
									<IconOrcaRevise20/>
									<span>已批注</span>
									{(orcaState?.revisionCount || 0) > 0 && (
										<span className="orca-badge">{orcaState.revisionCount}</span>
									)}
								</button>
								<button
									type="button"
									className="orca-btn"
									title={`更多动作（转代码 / 讨论 / 导飞书）与模型配置 · ${orcaState?.targetLabel || ''}`}
									tabIndex={-1}
									onClick={(e) => handleOrcaClick('more', e)}
								>
									<IconOrcaMore20/>
								</button>
							</Fragment>
						)}
					</div>
				)}
				<CustomSections type="Toolbar"/>
				{platform === 'zotero' && props.onCopyTitle && (
					<button
						id="copyTitle"
						className={cx('toolbar-button copy-title', { copied: copiedTitle })}
						title={copiedTitle ? '已复制文档名称' : '复制当前文档名称'}
						tabIndex={-1}
						onClick={handleCopyTitleClick}
					>{copiedTitle ? <IconCheck20/> : <IconCopyTitle20/>}</button>
				)}
				<button
					id="outlineSidebarToggle"
					className={cx('toolbar-button outline-sidebar-toggle', { active: props.outlineSidebarOpen })}
					title="目录 (⌘U)"
					tabIndex={-1}
					aria-pressed={props.outlineSidebarOpen}
					onClick={() => props.onToggleOutlineSidebar(!props.outlineSidebarOpen)}
				><IconOutline/></button>
				<button
					id="annotationsSidebarToggle"
					className={cx('toolbar-button annotations-sidebar-toggle', { active: props.annotationsSidebarOpen })}
					title={l10n.getString('reader-show-annotations')}
					tabIndex={-1}
					aria-pressed={props.annotationsSidebarOpen}
					onClick={() => props.onToggleAnnotationsSidebar(!props.annotationsSidebarOpen)}
				><IconAnnotations/></button>
				<button
					id="appearance"
					className={cx('toolbar-button', { active: props.appearancePopup })}
					title={l10n.getString('reader-appearance')}
					tabIndex={-1}
					onClick={() => props.onToggleAppearancePopup()}
				><IconFormatText/></button>
				{platform === 'zotero' && props.onCopyFile && (
					<button
						id="copyFile"
						className={cx('toolbar-button copy-file', { copied: copiedFile, copying: copyingFile })}
						title={copyingFile ? '正在导出含批注文件…' : (copiedFile ? '已复制含批注文件' : '复制文件（含批注，可直接粘贴发送）')}
						tabIndex={-1}
						disabled={copyingFile}
						onClick={handleCopyFileClick}
					>{copiedFile ? <IconCheck20/> : <IconCopyFile20/>}</button>
				)}
				<button
					className={cx('toolbar-button find', { active: props.findPopupOpen })}
					title={l10n.getString('reader-find-in-document')}
					tabIndex={-1}
					onClick={handleFindClick}
				><IconFind/></button>
				{platform === 'zotero' && props.showContextPaneToggle && (
					<Fragment>
						<button
							className="toolbar-button context-pane-toggle"
							title={l10n.getString('reader-toggle-context-pane')}
							tabIndex={-1}
							onClick={props.onToggleContextPane}
						>{props.stackedView ? <IconSidebarBottom/> : <IconSidebar className="standard-view"/>}</button>
					</Fragment>
				)}
			</div>
			{props.type === 'epub' && (
				<ReadingProgress
					pageIndex={props.pageIndex}
					pagesCount={props.pagesCount}
					onChangePageIndex={props.onChangePageIndex}
				/>
			)}
		</div>
	);
}

function ReadingProgress(props) {
	let { pageIndex, pagesCount, onChangePageIndex } = props;
	pageIndex ??= 0;
	pagesCount ??= 0;

	let [progress, setProgress] = useState(0);
	let [isCaptured, setCaptured] = useState(false);
	let [releaseTime, setReleaseTime] = useState(Number.NEGATIVE_INFINITY);

	useEffect(() => {
		if (isCaptured || performance.now() - releaseTime < 500) return;
		setProgress(pagesCount === 0 ? 0 : (pageIndex + 1) / pagesCount);
	}, [isCaptured, releaseTime, pageIndex, pagesCount]);

	function handlePointerDown(event) {
		event.currentTarget.setPointerCapture(event.pointerId);
		setCaptured(true);
		updateProgress(event);
	}

	function handlePointerUp(event) {
		event.currentTarget.releasePointerCapture(event.pointerId);
		setCaptured(false);
		setReleaseTime(performance.now());
	}

	function handlePointerMove(event) {
		updateProgress(event);
	}

	function updateProgress(event) {
		if (event.buttons !== 1) return;
		let rect = event.currentTarget.getBoundingClientRect();
		let newProgress = (event.clientX - rect.left) / rect.width;
		newProgress = Math.min(Math.max(newProgress, 0), 1);
		onChangePageIndex(Math.floor(pagesCount * newProgress), { behavior: 'instant' });
		setProgress(newProgress);
	}

	return (
		<div
			className="reading-progress"
			style={{ '--value': progress }}
			role="meter"
			aria-valuemin="0"
			aria-valuemax="100"
			aria-valuenow={Math.round(progress * 100)}
			onPointerDown={handlePointerDown}
			onPointerUp={handlePointerUp}
			onPointerCancel={handlePointerUp}
			onPointerMove={handlePointerMove}
		>
			<div className="track"/>
			<div className="handle"/>
		</div>
	);
}

export default React.memo(Toolbar);
