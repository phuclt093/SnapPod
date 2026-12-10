import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  shell,
  Tray,
} from 'electron';
import { isAutoStartEnabled, setAutoStartEnabled } from './autostart';
import { loadSettings, saveSettings } from './settings';
import type { CaptureSourceItem, EditorPayload, OverlayMode, OverlayPayload, RecordPayload, Rect, SnapSettings } from '../shared/types';

let settings: SnapSettings = loadSettings();
let tray: Tray | null = null;
let toolbarWin: BrowserWindow | null = null;
let overlayWin: BrowserWindow | null = null;
let recorderWin: BrowserWindow | null = null;
let isQuitting = false;

const preloadPath = () => path.join(__dirname, 'preload.js');
const rendererFile = (name: string) => path.join(__dirname, '..', 'renderer', name);
const assetFile = (name: string) => {
  const candidates = [
    path.join(app.getAppPath(), 'build', name),
    path.join(process.resourcesPath || '', 'build', name),
    path.join(__dirname, '..', '..', 'build', name),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
};

function timestampName(prefix: string, ext: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

function notify(title: string, body: string): void {
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: assetFile('icon.png') }).show();
    }
  } catch { /* ignore */ }
  toolbarWin?.webContents.send('ui:toast', body);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function createToolbarWindow(): BrowserWindow {
  if (toolbarWin && !toolbarWin.isDestroyed()) return toolbarWin;
  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const w = 520;
  const h = 58;
  toolbarWin = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(disp.workArea.x + (disp.workArea.width - w) / 2),
    y: disp.workArea.y + 18,
    frame: false,
    transparent: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: '#0f172a',
    icon: assetFile('icon.png'),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  toolbarWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  void toolbarWin.loadFile(rendererFile('toolbar.html'));
  toolbarWin.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      toolbarWin?.hide();
    }
  });
  return toolbarWin;
}

function openEditorWindow(payload: EditorPayload): void {
  const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const w = Math.min(disp.workArea.width - 80, Math.max(840, payload.width + 120));
  const h = Math.min(disp.workArea.height - 80, Math.max(580, payload.height + 160));
  const win = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 720,
    minHeight: 460,
    title: payload.title || 'SnapPod — Chỉnh sửa & Ghi chú ảnh',
    backgroundColor: '#0b1220',
    icon: assetFile('icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void win.loadFile(rendererFile('editor.html'));
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('editor:init', payload);
    win.focus();
  });
}

function openRecorderWindow(payload: RecordPayload | null = null): void {
  if (recorderWin && !recorderWin.isDestroyed()) {
    recorderWin.show();
    recorderWin.focus();
    if (payload) recorderWin.webContents.send('recorder:init', payload);
    return;
  }
  const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  recorderWin = new BrowserWindow({
    width: 480,
    height: 360,
    x: disp.workArea.x + disp.workArea.width - 500,
    y: disp.workArea.y + disp.workArea.height - 380,
    minWidth: 380,
    minHeight: 240,
    alwaysOnTop: true,
    title: 'SnapPod — Quay video màn hình',
    backgroundColor: '#0f172a',
    icon: assetFile('icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void recorderWin.loadFile(rendererFile('recorder.html'));
  recorderWin.webContents.once('did-finish-load', () => {
    recorderWin?.webContents.send('recorder:init', payload);
  });
  recorderWin.on('closed', () => {
    recorderWin = null;
  });
}

async function captureActiveDisplay(): Promise<{
  dataUrl: string;
  display: Electron.Display;
  sourceId: string;
  width: number;
  height: number;
}> {
  const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const pw = Math.round(disp.size.width * disp.scaleFactor);
  const ph = Math.round(disp.size.height * disp.scaleFactor);
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: pw, height: ph },
  });
  const match =
    sources.find((s) => s.display_id === String(disp.id)) ||
    sources[0];
  if (!match) throw new Error('Không lấy được ảnh màn hình. Hãy kiểm tra quyền Ghi màn hình của hệ điều hành.');
  const size = match.thumbnail.getSize();
  return {
    dataUrl: match.thumbnail.toDataURL(),
    display: disp,
    sourceId: match.id,
    width: size.width,
    height: size.height,
  };
}

async function startOverlay(mode: OverlayMode, delaySec = 0): Promise<void> {
  if (overlayWin && !overlayWin.isDestroyed()) {
    overlayWin.close();
    overlayWin = null;
  }
  const wasVisible = !!toolbarWin?.isVisible();
  if (wasVisible) toolbarWin?.hide();
  if (delaySec > 0) {
    notify('SnapPod', `Sẽ chụp sau ${delaySec} giây…`);
    await sleep(delaySec * 1000);
  } else {
    await sleep(160);
  }

  let cap;
  try {
    cap = await captureActiveDisplay();
  } catch (e) {
    if (wasVisible) toolbarWin?.show();
    notify('SnapPod lỗi', e instanceof Error ? e.message : String(e));
    return;
  }

  const { display } = cap;
  overlayWin = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    fullscreen: process.platform !== 'darwin',
    simpleFullscreen: process.platform === 'darwin',
    skipTaskbar: true,
    enableLargerThanScreen: true,
    backgroundColor: '#000000',
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  void overlayWin.loadFile(rendererFile('overlay.html'));
  const payload: OverlayPayload = {
    mode,
    dataUrl: cap.dataUrl,
    displayId: display.id,
    displayWidth: display.bounds.width,
    displayHeight: display.bounds.height,
    scaleFactor: display.scaleFactor,
    sourceId: cap.sourceId,
  };
  overlayWin.webContents.once('did-finish-load', () => {
    overlayWin?.webContents.send('overlay:init', payload);
    overlayWin?.focus();
  });
  overlayWin.on('closed', () => {
    overlayWin = null;
    if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) {
      toolbarWin.showInactive();
    }
  });
}

async function captureFullscreen(delaySec = 0): Promise<void> {
  const wasVisible = !!toolbarWin?.isVisible();
  if (wasVisible) toolbarWin?.hide();
  if (delaySec > 0) {
    notify('SnapPod', `Sẽ chụp toàn màn hình sau ${delaySec} giây…`);
    await sleep(delaySec * 1000);
  } else {
    await sleep(160);
  }
  try {
    const cap = await captureActiveDisplay();
    handleCapturedImage(cap.dataUrl, cap.width, cap.height, 'Toàn màn hình');
  } catch (e) {
    notify('SnapPod lỗi', e instanceof Error ? e.message : String(e));
  } finally {
    if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.showInactive();
  }
}

function handleCapturedImage(dataUrl: string, width: number, height: number, title: string): void {
  if (settings.autoCopyAfterCapture) {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
  }
  if (settings.openEditorAfterCapture) {
    openEditorWindow({ dataUrl, width, height, title: `SnapPod — ${title}` });
  } else {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    const ext = settings.imageFormat === 'jpeg' ? 'jpg' : 'png';
    const out = path.join(settings.saveDir, timestampName('SnapPod', ext));
    const img = nativeImage.createFromDataURL(dataUrl);
    fs.writeFileSync(out, settings.imageFormat === 'jpeg' ? img.toJPEG(settings.jpegQuality) : img.toPNG());
    notify('SnapPod đã chụp xong', `Đã lưu: ${path.basename(out)}${settings.autoCopyAfterCapture ? ' (và chép vào Clipboard)' : ''}`);
  }
}

function registerShortcuts(): void {
  globalShortcut.unregisterAll();
  const bind = (acc: string, fn: () => void) => {
    if (!acc) return;
    try { globalShortcut.register(acc, fn); } catch { /* phím bị app khác giữ */ }
  };
  bind(settings.shortcutRegion, () => void startOverlay('capture-region', 0));
  bind(settings.shortcutFull, () => void captureFullscreen(0));
  bind(settings.shortcutRecord, () => openRecorderWindow(null));
  bind(settings.shortcutColor, () => void startOverlay('color-picker', 0));
}

function buildTray(): void {
  const icon = nativeImage.createFromPath(assetFile('tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(assetFile('icon.png')).resize({ width: 22, height: 22 }) : icon);
  tray.setToolTip('SnapPod — Chụp & Quay màn hình (MIT)');
  const refreshMenu = () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Hiện thanh công cụ SnapPod', click: () => { const w = createToolbarWindow(); w.show(); w.focus(); } },
      { type: 'separator' },
      { label: `Chụp vùng chọn (${settings.shortcutRegion})`, click: () => void startOverlay('capture-region', 0) },
      { label: `Chụp toàn màn hình (${settings.shortcutFull})`, click: () => void captureFullscreen(0) },
      { label: `Chụp hẹn giờ (${settings.countdownSeconds}s)`, click: () => void startOverlay('capture-region', settings.countdownSeconds) },
      { label: `Hút màu màn hình (${settings.shortcutColor})`, click: () => void startOverlay('color-picker', 0) },
      { type: 'separator' },
      { label: `Quay video màn hình (${settings.shortcutRecord})`, click: () => openRecorderWindow(null) },
      { label: 'Quay video vùng chọn…', click: () => void startOverlay('record-region', 0) },
      { type: 'separator' },
      { label: 'Mở thư mục lưu ảnh/video', click: () => { fs.mkdirSync(settings.saveDir, { recursive: true }); void shell.openPath(settings.saveDir); } },
      {
        label: 'Tự khởi động cùng máy',
        type: 'checkbox',
        checked: isAutoStartEnabled(),
        click: (item) => {
          settings.autoStart = item.checked;
          setAutoStartEnabled(item.checked);
          saveSettings(settings);
        },
      },
      { type: 'separator' },
      { label: 'Thoát SnapPod', click: () => { isQuitting = true; app.quit(); } },
    ]);
    tray?.setContextMenu(menu);
  };
  refreshMenu();
  tray.on('click', () => {
    const w = createToolbarWindow();
    if (w.isVisible()) w.hide(); else { w.show(); w.focus(); }
  });
}

function tryRemuxToMp4(inputPath: string): Promise<{ filePath: string; convertedMp4: boolean }> {
  if (inputPath.endsWith('.mp4')) return Promise.resolve({ filePath: inputPath, convertedMp4: true });
  const mp4Path = inputPath.replace(/\.[^.]+$/, '.mp4');
  return new Promise((resolve) => {
    execFile(
      'ffmpeg',
      ['-y', '-i', inputPath, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', mp4Path],
      { timeout: 120_000 },
      (err) => {
        if (!err && fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 0) {
          fs.rmSync(inputPath, { force: true });
          resolve({ filePath: mp4Path, convertedMp4: true });
        } else {
          if (fs.existsSync(mp4Path)) fs.rmSync(mp4Path, { force: true });
          resolve({ filePath: inputPath, convertedMp4: false });
        }
      },
    );
  });
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => ({ ...settings, autoStart: isAutoStartEnabled() }));
  ipcMain.handle('settings:save', (_ev, patch: Partial<SnapSettings>) => {
    settings = { ...settings, ...patch };
    if (typeof patch.autoStart === 'boolean') {
      setAutoStartEnabled(patch.autoStart);
    }
    saveSettings(settings);
    registerShortcuts();
    return settings;
  });
  ipcMain.handle('settings:pickDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], defaultPath: settings.saveDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.saveDir = r.filePaths[0];
    saveSettings(settings);
    return settings.saveDir;
  });
  ipcMain.handle('settings:openDir', async () => {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    await shell.openPath(settings.saveDir);
  });

  ipcMain.handle('capture:region', (_ev, delaySec = 0) => startOverlay('capture-region', Number(delaySec) || 0));
  ipcMain.handle('capture:fullscreen', (_ev, delaySec = 0) => captureFullscreen(Number(delaySec) || 0));
  ipcMain.handle('capture:color', () => startOverlay('color-picker', 0));
  ipcMain.handle('capture:sources', async (): Promise<CaptureSourceItem[]> => {
    const list = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
    });
    return list
      .filter((s) => !s.name.startsWith('SnapPod'))
      .map((s) => ({
        id: s.id,
        name: s.name || (s.id.startsWith('screen:') ? 'Màn hình' : 'Cửa sổ'),
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnailDataUrl: s.thumbnail.toDataURL(),
      }));
  });
  ipcMain.handle('capture:source', async (_ev, sourceId: string) => {
    const wasVisible = !!toolbarWin?.isVisible();
    if (wasVisible) toolbarWin?.hide();
    await sleep(150);
    try {
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const list = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: {
          width: Math.round(disp.size.width * disp.scaleFactor),
          height: Math.round(disp.size.height * disp.scaleFactor),
        },
      });
      const src = list.find((x) => x.id === sourceId);
      if (!src) throw new Error('Không tìm thấy cửa sổ/màn hình đã chọn.');
      const sz = src.thumbnail.getSize();
      handleCapturedImage(src.thumbnail.toDataURL(), sz.width, sz.height, src.name);
    } finally {
      if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.showInactive();
    }
  });

  ipcMain.handle('overlay:regionDone', (_ev, arg: { rect: Rect; croppedDataUrl: string }) => {
    overlayWin?.close();
    const img = nativeImage.createFromDataURL(arg.croppedDataUrl);
    const sz = img.getSize();
    handleCapturedImage(arg.croppedDataUrl, sz.width || arg.rect.w, sz.height || arg.rect.h, `Vùng chọn (${sz.width}×${sz.height})`);
  });
  ipcMain.handle('overlay:recordRegionDone', (_ev, arg: { rect: Rect; sourceId: string; displayWidth: number; displayHeight: number }) => {
    overlayWin?.close();
    openRecorderWindow({
      sourceId: arg.sourceId,
      sourceName: `Vùng chọn (${Math.round(arg.rect.w)}×${Math.round(arg.rect.h)})`,
      crop: arg.rect,
      displayWidth: arg.displayWidth,
      displayHeight: arg.displayHeight,
    });
  });
  ipcMain.handle('overlay:colorDone', (_ev, arg: { hex: string; rgb: string }) => {
    overlayWin?.close();
    clipboard.writeText(arg.hex);
    notify('SnapPod — Đã hút màu', `Đã chép mã màu ${arg.hex} (${arg.rgb}) vào Clipboard!`);
  });
  ipcMain.handle('overlay:cancel', () => {
    overlayWin?.close();
  });

  ipcMain.handle('editor:copy', (_ev, dataUrl: string) => {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.handle('editor:save', async (_ev, arg: { dataUrl: string; format: 'png' | 'jpeg'; saveAs: boolean }) => {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    const ext = arg.format === 'jpeg' ? 'jpg' : 'png';
    let target = path.join(settings.saveDir, timestampName('SnapPod', ext));
    if (arg.saveAs) {
      const r = await dialog.showSaveDialog({
        defaultPath: target,
        filters: [
          { name: 'Ảnh PNG', extensions: ['png'] },
          { name: 'Ảnh JPEG', extensions: ['jpg', 'jpeg'] },
        ],
      });
      if (r.canceled || !r.filePath) return null;
      target = r.filePath;
    }
    const img = nativeImage.createFromDataURL(arg.dataUrl);
    const isJpg = /\.jpe?g$/i.test(target);
    fs.writeFileSync(target, isJpg ? img.toJPEG(settings.jpegQuality) : img.toPNG());
    return target;
  });

  ipcMain.handle('recorder:open', () => openRecorderWindow(null));
  ipcMain.handle('recorder:pickRegion', () => startOverlay('record-region', 0));
  ipcMain.handle('recorder:save', async (_ev, arg: { buf: Buffer; mimeType: string }) => {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    const ext = /mp4/i.test(arg.mimeType) ? 'mp4' : 'webm';
    const rawPath = path.join(settings.saveDir, timestampName('SnapPod-Video', ext));
    fs.writeFileSync(rawPath, Buffer.from(arg.buf));
    const result = await tryRemuxToMp4(rawPath);
    notify('SnapPod — Đã lưu video', `File: ${path.basename(result.filePath)}`);
    return result;
  });

  ipcMain.handle('shell:reveal', (_ev, filePath: string) => { shell.showItemInFolder(filePath); });
  ipcMain.handle('shell:open', async (_ev, filePath: string) => { await shell.openPath(filePath); });
  ipcMain.handle('window:resizeToolbar', (_ev, arg: { width: number; height: number }) => {
    if (toolbarWin && !toolbarWin.isDestroyed()) {
      toolbarWin.setResizable(true);
      toolbarWin.setSize(Math.round(arg.width), Math.round(arg.height));
      toolbarWin.setResizable(false);
    }
  });
  ipcMain.handle('window:hideToolbar', () => { toolbarWin?.hide(); });
  ipcMain.handle('app:quit', () => { isQuitting = true; app.quit(); });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = createToolbarWindow();
    w.show();
    w.focus();
  });

  app.whenReady().then(() => {
    // Đồng bộ auto-start lần đầu tiên chạy
    if (settings.autoStart && !isAutoStartEnabled()) {
      setAutoStartEnabled(true);
    }
    saveSettings(settings);

    registerIpc();
    buildTray();
    registerShortcuts();

    const startInBg = process.argv.includes('--background');
    const tb = createToolbarWindow();
    if (startInBg) tb.hide();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    // Giữ app chạy ở khay hệ thống (Tray) giống FSCapture
  });
}
