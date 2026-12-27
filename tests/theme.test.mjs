import test from 'node:test';
import assert from 'node:assert/strict';
import { THEME_STORAGE_KEY, normalizeTheme, resolveTheme, themeColor, applyTheme, readThemePreference, saveThemePreference } from '../src/theme.mjs';

test('theme preference normalizes unknown values to system', () => {
    assert.equal(normalizeTheme('dark'), 'dark');
    assert.equal(normalizeTheme('light'), 'light');
    assert.equal(normalizeTheme('system'), 'system');
    assert.equal(normalizeTheme('sepia'), 'system');
    assert.equal(normalizeTheme(null), 'system');
});

test('system theme follows the current OS preference', () => {
    assert.equal(resolveTheme('system', false), 'light');
    assert.equal(resolveTheme('system', true), 'dark');
    assert.equal(resolveTheme('light', true), 'light');
    assert.equal(resolveTheme('dark', false), 'dark');
});

test('theme color matches resolved appearance', () => {
    assert.equal(themeColor('light'), '#f6f7fa');
    assert.equal(themeColor('dark'), '#0d121a');
});

test('applyTheme updates root state and theme color without a browser DOM', () => {
    const root = { dataset: {}, style: {} };
    const attributes = {};
    const meta = { setAttribute(name, value) { attributes[name] = value; } };
    assert.equal(applyTheme('system', { root, systemDark: true, meta }), 'dark');
    assert.deepEqual(root.dataset, { theme: 'dark', themePreference: 'system' });
    assert.equal(root.style.colorScheme, 'dark');
    assert.equal(attributes.content, '#0d121a');
});

test('device-local preference preserves the shipped JSON key and normalizes values', () => {
    const values = new Map([[THEME_STORAGE_KEY, JSON.stringify('dark')]]);
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => { values.set(key, value); },
    };
    assert.equal(THEME_STORAGE_KEY, 'hb:theme');
    assert.equal(readThemePreference(storage), 'dark');
    assert.equal(saveThemePreference('light', storage), 'light');
    assert.equal(values.get('hb:theme'), '"light"');
    assert.equal(readThemePreference(storage), 'light');
    assert.equal(saveThemePreference('not-a-theme', storage), 'system');
    assert.equal(values.get('hb:theme'), '"system"');
    assert.equal(readThemePreference(storage), 'system');
    values.delete('hb:theme');
    assert.equal(readThemePreference(storage), 'system');
    for (const malformed of ['{', '"sepia"', 'null', '{}', 'true']) {
        values.set('hb:theme', malformed);
        assert.equal(readThemePreference(storage), 'system');
    }
});

test('storage denial cannot prevent rendering or selecting a local theme', () => {
    const denied = {
        getItem: () => { throw new Error('SecurityError'); },
        setItem: () => { throw new Error('SecurityError'); },
    };
    assert.equal(readThemePreference(denied), 'system');
    assert.equal(saveThemePreference('dark', denied), 'dark');
    assert.equal(saveThemePreference('unexpected', denied), 'system');
});
