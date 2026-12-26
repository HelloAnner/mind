import React, { useEffect, useRef, useContext, Fragment, useState } from 'react';
import { useLocalization } from "@fluent/react";
import cx from 'classnames';
import CustomSections from './common/custom-sections';
import { ReaderContext } from '../reader';
import { IconCopyFile20, IconCopyTitle20, IconCheck20, IconOrcaRevise20, IconOrcaMore20 } from './common/icons';

import IconSidebar from '../../../res/icons/20/sidebar.svg';
import IconSidebarBottom from '../../../res/icons/20/sidebar-bottom.svg';
import IconFormatText from '../../../res/icons/20/format-text.svg';
import IconFind from '../../../res/icons/20/magnifier.svg';
import IconAnnotations from '../../../res/icons/20/annotation.svg';
import IconOutline from '../../../res/icons/20/outline.svg';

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

	function handleFindClick() {
		props.onToggleFind();
	}

	return (
		<div className="toolbar" data-tabstop={1} role="application">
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
								{(() => {
									const isSrsDueMode = Boolean(
										orcaState?.srs?.dueNow
										&& (!['annotate', 'review', 'reading'].includes(orcaState?.linkedPlanHumanGate) || orcaState?.linkedPlanStatus === 'done')
									);
									return (
										<Fragment>
											{isSrsDueMode ? (
												<Fragment>
													<span
														className="orca-srs-stage"
														title={`艾宾浩斯复习第 ${orcaState.srs.round}/${orcaState.srs.totalRounds} 轮（+${orcaState.srs.intervalDays}天）${orcaState.srs.nextDate ? ` · 计划日期 ${orcaState.srs.nextDate}` : ''}`}
													>
														{orcaState.srs.isConsolidation
															? `🔁 R${orcaState.srs.round} 巩固`
															: `🔁 R${orcaState.srs.round}/${orcaState.srs.totalRounds}`}
													</span>
													<button
														type="button"
														className="orca-btn is-srs-remember"
														title="记住了：推进到下一间隔周期（1→3→7→15→30天），自动关 Tab 并清出待复习列表"
														tabIndex={-1}
														onClick={(e) => handleOrcaClick('srs-remember', e)}
													>
														<IconCheck20/>
														<span>记住了</span>
													</button>
													<button
														type="button"
														className="orca-btn is-srs-fuzzy"
														title="还有些模糊：按 +1 天安排巩固复习，自动关 Tab 并清出今日列表"
														tabIndex={-1}
														onClick={(e) => handleOrcaClick('srs-fuzzy', e)}
													>
														<span>↻ 模糊</span>
													</button>
													<button
														type="button"
														className="orca-btn is-srs-end"
														title="提前毕业 / 结束复习：标记掌握，后续不再提醒"
														tabIndex={-1}
														onClick={(e) => handleOrcaClick('srs-graduate', e)}
													>
														<span>结束复习</span>
													</button>
												</Fragment>
											) : (
												<Fragment>
													<button
														type="button"
														className={cx('orca-btn', {
															'is-complete': orcaState?.linkedPlanHumanGate === 'review' || (orcaState?.canCompletePlan && !orcaState?.linkedPlanHumanGate),
														})}
														title={`已确认通过${orcaState?.linkedPlanTitle ? `「${orcaState.linkedPlanTitle}」` : ''}：Plan 标完成、携本文档批注自动触发下一轮（保留当前文档标签）`}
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
														title={`已阅读完毕${orcaState?.linkedPlanTitle ? `「${orcaState.linkedPlanTitle}」` : ''}：Plan 标完成、若解锁下游则携批注触发下一轮（保留当前文档标签）`}
														tabIndex={-1}
														onClick={(e) => handleOrcaClick('decision-read', e)}
													>
														<span>已阅读</span>
													</button>
												</Fragment>
											)}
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
											{!isSrsDueMode && (
												<button
													type="button"
													className={cx('orca-btn', {
														'is-srs-enrolled': orcaState?.srs?.active,
														'is-srs-graduated': orcaState?.srs?.graduated,
													})}
													title={orcaState?.srs?.active
														? `已加入艾宾浩斯复习：R${orcaState.srs.round}/${orcaState.srs.totalRounds} (+${orcaState.srs.intervalDays}天) · 下次复习 ${orcaState.srs.nextDate || '待定'}`
														: (orcaState?.srs?.graduated
															? '已完成艾宾浩斯复习毕业（点击可重新加入新一轮曲线）'
															: '加入艾宾浩斯间隔复习队列（默认 1→3→7→15→30 天，每日软上限 3 篇）')}
													tabIndex={-1}
													onClick={(e) => handleOrcaClick('srs-enroll', e)}
												>
													<span>
														{orcaState?.srs?.active
															? `🔁 R${orcaState.srs.round}${orcaState.srs.nextDate ? ` · ${orcaState.srs.nextDate.slice(5)}` : ''}`
															: (orcaState?.srs?.graduated ? '🎓 已毕业' : '🔁 复习')}
													</span>
												</button>
											)}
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
									);
								})()}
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
