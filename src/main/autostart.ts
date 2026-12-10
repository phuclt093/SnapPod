import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { app } from 'electron';

function linuxAutostartFile(): string {
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(cfg, 'autostart', 'snappod.desktop');
}

export function isAutoStartEnabled(): boolean {
  if (process.platform === 'linux') {
    const f = linuxAutostartFile();
    if (!fs.existsSync(f)) return false;
    const text = fs.readFileSync(f, 'utf8');
    return !/^\s*Hidden\s*=\s*true\s*$/im.test(text);
  }
  try {
    return !!app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

export function setAutoStartEnabled(enabled: boolean): boolean {
  if (process.platform === 'linux') {
    const f = linuxAutostartFile();
    try {
      if (!enabled) {
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
        return true;
      }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const execPath = process.execPath.includes('electron') ? `snappod` : `"${process.execPath}"`;
      const content = [
        '[Desktop Entry]',
        'Type=Application',
        'Version=1.0',
        'Name=SnapPod',
        'GenericName=Chụp & Quay màn hình',
        'Comment=SnapPod — Chụp màn hình, ghi chú ảnh và quay video đa nền tảng',
        `Exec=${execPath} --background`,
        'Icon=snappod',
        'Terminal=false',
        'Categories=Utility;',
        'StartupNotify=false',
        'X-GNOME-Autostart-enabled=true',
        '',
      ].join('\n');
      fs.writeFileSync(f, content, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      args: ['--background'],
    });
    return true;
  } catch {
    return false;
  }
}
