import React from 'react';
import { useLocalization } from '@fluent/react';
import IconAnnotations from '../../../../res/icons/20/annotation.svg';
import SearchBox from './search-box';

function AnnotationsSidebar(props) {
	let { l10n } = useLocalization();

	function handleSearchInput(query) {
		props.onChangeFilter({ ...props.filter, query });
	}

	return (
		<div id="annotationsSidebarContainer" className="annotationsSidebarOpen" role="application">
			<div className="sidebar-toolbar">
				<div className="start" data-tabstop={1}>
					<div className="annotations-sidebar-title">
						<IconAnnotations/>
						<span>{l10n.getString('reader-annotations')}</span>
					</div>
				</div>
				<div className="end">
					<SearchBox
						query={props.filter.query}
						onInput={handleSearchInput}
						placeholder={l10n.getString('reader-search-annotations')}
					/>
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
