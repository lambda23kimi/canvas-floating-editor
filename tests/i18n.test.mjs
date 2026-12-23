import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLanguage, translate, SUPPORTED_LANGUAGES, TRANSLATION_KEYS } from '../src/i18n.ts';

test('resolveLanguage maps app codes, falls back to English', () => {
	assert.equal(resolveLanguage('en'), 'en');
	assert.equal(resolveLanguage('zh'), 'zh');
	assert.equal(resolveLanguage('zh-TW'), 'zh-TW');
	assert.equal(resolveLanguage('zh-HK'), 'zh-TW');
	assert.equal(resolveLanguage('ja'), 'ja');
	assert.equal(resolveLanguage('pt-BR'), 'pt');
	assert.equal(resolveLanguage('de-DE'), 'de');
	assert.equal(resolveLanguage('xx'), 'en');
	assert.equal(resolveLanguage(undefined), 'en');
	assert.equal(resolveLanguage(null), 'en');
});

test('translate localizes, interpolates, and never returns empty', () => {
	assert.equal(translate('en', 'floatingEdit'), 'Floating edit');
	assert.equal(translate('zh', 'floatingEdit'), '悬浮编辑');
	assert.equal(translate('ja', 'floatingEdit'), 'フローティング編集');
	assert.match(translate('zh', 'missingFile', { path: 'a.md' }), /a\.md/);
	assert.match(translate('en', 'urlScheme', { scheme: 'file:' }), /file:/);
	for (const lang of SUPPORTED_LANGUAGES) {
		assert.ok(translate(lang, 'commandName').length > 0, lang);
		assert.ok(translate(lang, 'editorWidth').length > 0, lang);
	}
});

test('every language has every key, non-empty, placeholders intact', () => {
	const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
	for (const key of TRANSLATION_KEYS) {
		const expected = placeholders(translate('en', key));
		for (const lang of SUPPORTED_LANGUAGES) {
			const text = translate(lang, key);
			assert.ok(text.trim().length > 0, `${lang}:${key} empty`);
			assert.deepEqual(placeholders(text), expected, `${lang}:${key} placeholders`);
		}
	}
});
