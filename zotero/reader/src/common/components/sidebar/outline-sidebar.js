import React, { useMemo } from 'react';
import IconOutline from '../../../../res/icons/20/outline.svg';

function countOutlineItems(items) {
	if (!Array.isArray(items) || !items.length) return 0;
	let total = 0;
	const walk = (list) => {
		for (let item of list) {
			total++;
			if (Array.isArray(item.items) && item.items.length) {
				walk(item.items);
			}
		}
	};
	walk(items);
	return total;
}

function OutlineSidebar(props) {
	let outline = props.outline;
	let totalCount = useMemo(() => countOutlineItems(outline), [outline]);

	return (
		<div id="outlineSidebarContainer" className="outlineSidebarOpen" role="application">
			<div className="sidebar-toolbar">
				<div className="start" data-tabstop={1}>
					<div className="outline-sidebar-title">
						<IconOutline/>
						<span>目录</span>
						{totalCount > 0 && (
							<span className="annotations-count-badge">{totalCount}</span>
						)}
					</div>
				</div>
				<div className="end">
					<span className="outline-shortcut-hint">⌘U</span>
				</div>
			</div>
			<div id="outlineSidebarContent" className="sidebar-content">
				{outline === null ? (
					<div className="outline-empty-state">
						<div className="outline-empty-title">正在读取目录…</div>
					</div>
				) : totalCount === 0 ? (
					<div className="outline-empty-state">
						<div className="outline-empty-title">当前文档暂无目录</div>
						<div className="outline-empty-hint">该文档未内置章节书签信息</div>
					</div>
				) : (
					<div id="rightOutlineView" role="tabpanel" aria-labelledby="outlineSidebarToggle" className="viewWrapper">
						{props.outlineView}
					</div>
				)}
			</div>
		</div>
	);
}

export default React.memo(OutlineSidebar);
