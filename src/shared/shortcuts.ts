export type ShortcutSettingKey =
  | 'shortcutRegion'
  | 'shortcutFull'
  | 'shortcutWindow'
  | 'shortcutRecord'
  | 'shortcutColor';

export const DEFAULT_SHORTCUTS: Record<ShortcutSettingKey, string> = {
  shortcutRegion: 'CommandOrControl+Shift+S',
  shortcutFull: 'CommandOrControl+Shift+F',
  shortcutWindow: 'CommandOrControl+Shift+W',
  shortcutRecord: 'CommandOrControl+Shift+R',
  shortcutColor: 'CommandOrControl+Shift+K',
};

export interface KeyComboLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIER_ONLY_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const CODE_TO_ACCEL: Record<string, string> = {
  PrintScreen: 'PrintScreen',
  Space: 'Space',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

const STANDALONE_KEYS = new Set(['PrintScreen', 'Insert']);

function resolveMainKey(ev: KeyComboLike): string | null {
  if (MODIFIER_ONLY_KEYS.has(ev.key)) return null;
  const code = ev.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (CODE_TO_ACCEL[code]) return CODE_TO_ACCEL[code];

  const k = (ev.key || '').trim();
  if (/^[a-zA-Z0-9]$/.test(k)) return k.toUpperCase();
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(k)) return k.toUpperCase();
  if (k === 'PrintScreen') return 'PrintScreen';
  return null;
}

/**
 * Chuyển đổi sự kiện phím DOM sang chuỗi Electron Accelerator hợp lệ (vd `CommandOrControl+Shift+W`).
 * Trả về `null` nếu người dùng mới chỉ nhấn phím bổ trợ hoặc phím đơn không hợp lệ làm phím tắt toàn cục.
 */
export function keyEventToAccelerator(ev: KeyComboLike, isMac = false): string | null {
  const mainKey = resolveMainKey(ev);
  if (!mainKey) return null;

  const mods: string[] = [];
  if (isMac) {
    if (ev.metaKey) mods.push('CommandOrControl');
    if (ev.ctrlKey) mods.push('Control');
  } else {
    if (ev.ctrlKey) mods.push('CommandOrControl');
    if (ev.metaKey) mods.push('Super');
  }
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');

  const isStandaloneAllowed = /^F([1-9]|1[0-9]|2[0-4])$/.test(mainKey) || STANDALONE_KEYS.has(mainKey);
  if (mods.length === 0 && !isStandaloneAllowed) {
    return null;
  }

  return [...mods, mainKey].join('+');
}

/** Hiển thị phím tắt gọn gàng, thân thiện người dùng (vd `Ctrl+Shift+W`) */
export function formatShortcutLabel(acc: string | null | undefined, isMac = false): string {
  const raw = (acc || '').trim();
  if (!raw) return 'Chưa gán';
  return raw
    .split('+')
    .map((part) => {
      if (part === 'CommandOrControl' || part === 'CmdOrCtrl') return isMac ? '⌘' : 'Ctrl';
      if (part === 'Control') return 'Ctrl';
      if (part === 'Super' || part === 'Meta') return isMac ? '⌘' : 'Win';
      if (part === 'PrintScreen') return 'PrtSc';
      return part;
    })
    .join('+');
}

/** Làm sạch chuỗi phím tắt khi đọc từ settings.json (cho phép chuỗi rỗng để tắt phím tắt) */
export function sanitizeShortcut(value: unknown, fallback: string): string {
  if (value === '') return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && trimmed.length <= 64) return trimmed;
  }
  return fallback;
}
