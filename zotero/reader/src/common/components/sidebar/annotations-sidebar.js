import React from 'react';
import { useLocalization } from '@fluent/react';
import IconAnnotations from '../../../../res/icons/20/annotation.svg';

function AnnotationsSidebar(props) {
	let { l10n } = useLocalization();
	let hasActiveFilter = !!(
		props.filter?.colors?.length
		|| props.filter?.tags?.length
		|| props.filter?.authors?.length
		|| props.filter?.query?.length
	);
	let totalCount = props.annotationsCount ?? 0;
	let visibleCount = props.visibleCount ?? totalCount;

	function handleResetFilter() {
		props.onChangeFilter({
			query: '',
			colors: [],
			tags: [],
			authors: [],
		});
	}

	return (
		<div id="annotationsSidebarContainer" className="annotationsSidebarOpen" role="application">
			<div className="sidebar-toolbar">
				<div className="start" data-tabstop={1}>
					<div className="annotations-sidebar-title">
						<IconAnnotations/>
						<span>{l10n.getString('reader-annotations')}</span>
						{totalCount > 0 && (
							<span className="annotations-count-badge">
								{hasActiveFilter && visibleCount !== totalCount
									? `${visibleCount} / ${totalCount}`
									: totalCount}
							</span>
						)}
					</div>
				</div>
				<div className="end">
					{hasActiveFilter && (
						<button
							type="button"
							tabIndex={-1}
							className="annotations-reset-filter"
							onClick={handleResetFilter}
						>清除筛选</button>
					)}
				</div>
			</div>
			<div id="annotationsSidebarContent" className="sidebar-content">
				<div id="annotationsView" role="tabpanel" aria-labelledby="annotationsSidebarToggle" className="viewWrapper">
					{props.annotationsView}
				</div>
			</div>
		</div>
	);
}

export default React.memo(AnnotationsSidebar);
