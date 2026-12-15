import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_SHORTCUTS, sanitizeShortcut } from '../shared/shortcuts';
import type { SnapSettings } from '../shared/types';

export function configDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'SnapPod');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'SnapPod');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'snappod');
}

export function configPath(): string {
  return path.join(configDir(), 'settings.json');
}

export function defaultSaveDir(): string {
  return path.join(os.homedir(), 'Pictures', 'SnapPod');
}

export function defaultSettings(): SnapSettings {
  return {
    saveDir: defaultSaveDir(),
    autoCopyAfterCapture: true,
    openEditorAfterCapture: true,
    autoStart: true,
    imageFormat: 'png',
    jpegQuality: 92,
    countdownSeconds: 3,
    recordFps: 30,
    recordMic: true,
    shortcutRegion: DEFAULT_SHORTCUTS.shortcutRegion,
    shortcutFull: DEFAULT_SHORTCUTS.shortcutFull,
    shortcutWindow: DEFAULT_SHORTCUTS.shortcutWindow,
    shortcutRecord: DEFAULT_SHORTCUTS.shortcutRecord,
    shortcutColor: DEFAULT_SHORTCUTS.shortcutColor,
  };
}

export function loadSettings(file = configPath()): SnapSettings {
  const def = defaultSettings();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SnapSettings>;
    return {
      ...def,
      ...raw,
      saveDir: typeof raw.saveDir === 'string' && raw.saveDir.trim() ? raw.saveDir.trim() : def.saveDir,
      imageFormat: raw.imageFormat === 'jpeg' ? 'jpeg' : 'png',
      jpegQuality: Math.max(40, Math.min(100, Number(raw.jpegQuality) || def.jpegQuality)),
      countdownSeconds: Math.max(0, Math.min(15, Number(raw.countdownSeconds ?? def.countdownSeconds))),
      recordFps: [15, 24, 30, 60].includes(Number(raw.recordFps)) ? Number(raw.recordFps) : def.recordFps,
      shortcutRegion: sanitizeShortcut(raw.shortcutRegion, def.shortcutRegion),
      shortcutFull: sanitizeShortcut(raw.shortcutFull, def.shortcutFull),
      shortcutWindow: sanitizeShortcut(raw.shortcutWindow, def.shortcutWindow),
      shortcutRecord: sanitizeShortcut(raw.shortcutRecord, def.shortcutRecord),
      shortcutColor: sanitizeShortcut(raw.shortcutColor, def.shortcutColor),
    };
  } catch {
    return def;
  }
}

export function saveSettings(s: SnapSettings, file = configPath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2), 'utf8');
}
