import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	isEditableNodeType,
	isMarkdownPath,
	validateLinkUrl,
	applyNodePatch,
	floatingActionKey,
	isCanvasColorPreset,
} from '../src/node-data.ts';

test('editable node types', () => {
	for (const t of ['text', 'file', 'link', 'group']) assert.equal(isEditableNodeType(t), true);
	assert.equal(isEditableNodeType('edge'), false);
	assert.equal(isEditableNodeType(undefined), false);
});

test('markdown path detection', () => {
	assert.equal(isMarkdownPath('Notes/a.md'), true);
	assert.equal(isMarkdownPath('a.MARKDOWN'), true);
	assert.equal(isMarkdownPath('a.png'), false);
});

test('link url validation', () => {
	assert.deepEqual(validateLinkUrl(' https://example.com/x '), { ok: true, url: 'https://example.com/x' });
	assert.equal(validateLinkUrl('').ok, false);
	assert.equal(validateLinkUrl('example.com').ok, false);
	assert.equal(validateLinkUrl('javascript:alert(1)').errorKey, 'urlScheme');
	assert.equal(validateLinkUrl('data:text/html,hi').ok, false);
	assert.equal(validateLinkUrl('obsidian://open?vault=x').ok, false);
	assert.equal(validateLinkUrl('blob:https://example.com/1').ok, false);
	assert.equal(validateLinkUrl('view-source:https://example.com').ok, false);
	assert.equal(validateLinkUrl('ms-msdt:/id').ok, false);
	assert.equal(validateLinkUrl('mailto:a@example.com').ok, true);
	assert.deepEqual(validateLinkUrl('https://example.com'), { ok: true, url: 'https://example.com/' });
});

test('applyNodePatch preserves unknown fields and removes undefined', () => {
	const data = { id: '1', type: 'group', label: 'Old', color: '1', custom: { keep: true } };
	const next = applyNodePatch(data, { label: undefined, color: '3' });
	assert.deepEqual(next, { id: '1', type: 'group', color: '3', custom: { keep: true } });
	assert.equal(data.label, 'Old');
});

test('action labels and color presets', () => {
	assert.equal(floatingActionKey('text'), 'floatingEdit');
	assert.equal(floatingActionKey('file', 'a.md'), 'floatingEdit');
	assert.equal(floatingActionKey('file', 'a.canvas'), 'floatingEdit');
	assert.equal(floatingActionKey('file', 'a.base'), 'floatingEdit');
	assert.equal(floatingActionKey('file', 'a.png'), 'floatingOpen');
	assert.equal(isCanvasColorPreset('6'), true);
	assert.equal(isCanvasColorPreset('#FF0000'), false);
});
