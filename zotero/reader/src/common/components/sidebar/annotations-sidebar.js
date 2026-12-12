import React from 'react';
import { useLocalization } from '@fluent/react';
import IconAnnotations from '../../../../res/icons/20/annotation.svg';

function AnnotationsSidebar(props) {
	let { l10n } = useLocalization();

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
