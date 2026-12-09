import React, { Fragment, useState, useCallback, useEffect, useRef, useImperativeHandle } from 'react';
import cx from 'classnames';

const SIDEBAR_DEFAULT_WIDTH = 240; // Pixels
const SIDEBAR_MIN_WIDTH = 180; // Pixels

function SidebarResizer(props) {
	const [resizing, setResizing] = useState(false);
	const isRight = props.side === 'right';
	const handlePointerMoveCallback = useCallback(handlePointerMove, [resizing, isRight]);
	const handlePointerUpCallback = useCallback(handlePointerUp, [resizing]);

	useEffect(() => {
		window.addEventListener('pointermove', handlePointerMoveCallback);
		window.addEventListener('pointerup', handlePointerUpCallback);
		return () => {
			window.removeEventListener('pointermove', handlePointerMoveCallback);
			window.removeEventListener('pointerup', handlePointerUpCallback);
		};
	}, [handlePointerMoveCallback, handlePointerUpCallback]);

	function handlePointerMove(event) {
		if (!resizing) {
			return;
		}
		let isRtl = document.documentElement.dir === 'rtl';
		let fromRight = isRight ? !isRtl : isRtl;
		let width = fromRight ? (window.innerWidth - event.clientX) : event.clientX;
		let maxWidth = Math.floor(window.innerWidth / 2);
		if (width > maxWidth) {
			width = maxWidth;
		}
		if (width < SIDEBAR_MIN_WIDTH) {
			width = SIDEBAR_MIN_WIDTH;
		}
		props.onResize(width);
	}

	function handlePointerUp() {
		setResizing(false);
	}

	function handlePointerDown() {
		setResizing(true);
	}

	return (
		<div
			className={cx('sidebar-resizer', { 'sidebar-resizer-right': isRight, resizing })}
			onPointerDown={handlePointerDown}
		/>
	);
}

export default SidebarResizer;
