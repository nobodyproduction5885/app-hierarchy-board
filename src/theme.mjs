export const THEME_PREFERENCES = Object.freeze(['system', 'light', 'dark']);

export function normalizeTheme(value) {
    return THEME_PREFERENCES.includes(value) ? value : 'system';
}

// Keep the original local key and JSON representation from the shipped
// pre-React renderer. Theme is display state, never board/workspace state.
export const THEME_STORAGE_KEY = 'hb:theme';

export function readThemePreference(storage) {
    try {
        // Access the getter inside try: restricted webviews can throw SecurityError.
        const raw = (storage ?? globalThis.localStorage)?.getItem(THEME_STORAGE_KEY);
        return raw == null ? 'system' : normalizeTheme(JSON.parse(raw));
    } catch { return 'system'; }
}

export function saveThemePreference(preference, storage) {
    const normalized = normalizeTheme(preference);
    try {
        (storage ?? globalThis.localStorage)?.setItem(THEME_STORAGE_KEY, JSON.stringify(normalized));
    } catch { /* Optional display-only setting. Never block rendering or board writes. */ }
    return normalized;
}

export function resolveTheme(preference, systemDark = false) {
    const normalized = normalizeTheme(preference);
    return normalized === 'system' ? (systemDark ? 'dark' : 'light') : normalized;
}

export function themeColor(resolvedTheme) {
    return resolvedTheme === 'dark' ? '#0d121a' : '#f6f7fa';
}

export function applyTheme(preference, { root = globalThis.document?.documentElement, systemDark = globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false, meta = globalThis.document?.querySelector?.('meta[name="theme-color"]') } = {}) {
    const normalized = normalizeTheme(preference);
    const resolved = resolveTheme(normalized, systemDark);
    if (root) {
        root.dataset.theme = resolved;
        root.dataset.themePreference = normalized;
        if (root.style)
            root.style.colorScheme = resolved;
    }
    if (meta) {
        if (typeof meta.setAttribute === 'function')
            meta.setAttribute('content', themeColor(resolved));
        else
            meta.content = themeColor(resolved);
    }
    return resolved;
}
