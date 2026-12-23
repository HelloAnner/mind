import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_GRAPH_ROOT = process.env.ZMIND_GRAPH_DIR
	|| path.join(os.homedir(), 'Zotero', 'mind-graph');

export const DEFAULT_CATEGORIES = [
	{ id: 'references', label: '引用', color: '#4f46e5', description: '直接引用或提及另一篇文档/笔记' },
	{ id: 'extends', label: '延伸', color: '#2563eb', description: '在目标基础上深化或拓展' },
	{ id: 'supports', label: '佐证', color: '#059669', description: '提供证据、数据或案例支持' },
	{ id: 'contradicts', label: '矛盾', color: '#dc2626', description: '观点冲突、反例或修正' },
	{ id: 'prerequisite', label: '前置', color: '#d97706', description: '阅读当前文档前建议先了解' },
	{ id: 'related', label: '相关', color: '#64748b', description: '主题相近或存在一般关联' },
];

export function getGraphPath() {
	return path.join(DEFAULT_GRAPH_ROOT, 'graph.json');
}

export function loadGraphFile() {
	const filePath = getGraphPath();
	try {
		if (fs.existsSync(filePath)) {
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
			return {
				version: 1,
				updatedAt: parsed.updatedAt || new Date().toISOString(),
				categories: Array.isArray(parsed.categories) && parsed.categories.length
					? parsed.categories
					: DEFAULT_CATEGORIES,
				relations: Array.isArray(parsed.relations) ? parsed.relations : [],
			};
		}
	}
	catch (_) {}
	return {
		version: 1,
		updatedAt: new Date().toISOString(),
		categories: DEFAULT_CATEGORIES.map(c => ({ ...c })),
		relations: [],
	};
}

export function saveGraphFile(graph) {
	fs.mkdirSync(DEFAULT_GRAPH_ROOT, { recursive: true });
	const filePath = getGraphPath();
	graph.updatedAt = new Date().toISOString();
	const tmpPath = `${filePath}.tmp`;
	fs.writeFileSync(tmpPath, JSON.stringify(graph, null, 2), 'utf8');
	fs.renameSync(tmpPath, filePath);
	return graph;
}

function makeEdgeID() {
	return `rel_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function addGraphRelationLocal({ sourceKey, targetKey, type = 'references', label = '', origin = 'cli', annotationKey = '', snippet = '' }) {
	const g = loadGraphFile();
	if (!sourceKey || !targetKey) throw new Error('sourceKey and targetKey are required.');
	if (sourceKey === targetKey) throw new Error('Cannot link a note/document to itself.');
	const normType = String(type || 'related').trim().toLowerCase();
	if (!g.categories.some(c => c.id === normType)) {
		g.categories.push({ id: normType, label: normType, color: '#0d9488', description: '自定义关联分类' });
	}
	const existing = g.relations.find(r => r.sourceKey === sourceKey && r.targetKey === targetKey && r.type === normType && (r.annotationKey || '') === (annotationKey || ''));
	const now = new Date().toISOString();
	if (existing) {
		if (label) existing.label = label;
		if (snippet) existing.snippet = snippet;
		existing.updatedAt = now;
		saveGraphFile(g);
		return existing;
	}
	const edge = {
		id: makeEdgeID(),
		sourceKey,
		targetKey,
		type: normType,
		label: String(label || ''),
		origin: String(origin || 'cli'),
		annotationKey: String(annotationKey || ''),
		snippet: String(snippet || ''),
		createdAt: now,
		updatedAt: now,
	};
	g.relations.push(edge);
	saveGraphFile(g);
	return edge;
}

export function updateGraphRelationLocal(id, patch = {}) {
	const g = loadGraphFile();
	const edge = g.relations.find(r => r.id === id);
	if (!edge) throw new Error(`Relation not found: ${id}`);
	if (patch.type) {
		const normType = String(patch.type).trim().toLowerCase();
		if (!g.categories.some(c => c.id === normType)) {
			g.categories.push({ id: normType, label: normType, color: '#0d9488', description: '自定义关联分类' });
		}
		edge.type = normType;
	}
	if (patch.label !== undefined) edge.label = String(patch.label);
	if (patch.snippet !== undefined) edge.snippet = String(patch.snippet);
	edge.updatedAt = new Date().toISOString();
	saveGraphFile(g);
	return edge;
}

export function deleteGraphRelationLocal(id) {
	const g = loadGraphFile();
	const idx = g.relations.findIndex(r => r.id === id);
	if (idx === -1) throw new Error(`Relation not found: ${id}`);
	const [removed] = g.relations.splice(idx, 1);
	saveGraphFile(g);
	return removed;
}
