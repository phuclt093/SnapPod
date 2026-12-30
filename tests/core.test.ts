import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  clampRect,
  formatDuration,
  hitTestAnnotation,
  moveAnnotation,
  nextStepNumber,
  normalizeRect,
  rgbToHex,
} from '../src/shared/annotations';
import {
  computeCaptureThumbnailSize,
  computeVirtualBounds,
  computeVirtualCropRect,
  findDisplayAtPhysicalPoint,
  findDisplayAtPoint,
  findWindowAtPoint,
  matchActiveWindowSource,
  matchScreenSourceForDisplay,
  normalizeWindowRectsForDisplay,
  parseCursorPointOutput,
} from '../src/shared/displays';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutLabel,
  keyEventToAccelerator,
  sanitizeShortcut,
} from '../src/shared/shortcuts';
import { defaultSettings, loadSettings, saveSettings } from '../src/main/settings';
import { compareVersions, selectSnapPodAsset } from '../src/shared/updater-utils';
import type { Annotation } from '../src/shared/types';

test('annotations: normalizeRect & clampRect', () => {
  assert.deepEqual(normalizeRect(100, 200, 40, 80), { x: 40, y: 80, w: 60, h: 120 });
  assert.deepEqual(clampRect({ x: -10, y: 50, w: 300, h: 400 }, 200, 300), { x: 0, y: 50, w: 200, h: 250 });
});

test('annotations: rgbToHex & formatDuration', () => {
  assert.equal(rgbToHex(239, 68, 68), '#EF4444');
  assert.equal(rgbToHex(0, 255, 16), '#00FF10');
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(65_000), '01:05');
  assert.equal(formatDuration(3_661_000), '01:01:01');
});

test('annotations: nextStepNumber, moveAnnotation, hitTestAnnotation', () => {
  const step1: Annotation = { id: '1', kind: 'step', color: '#ef4444', strokeWidth: 4, x1: 100, y1: 100, x2: 100, y2: 100, stepNumber: 1 };
  const arrow: Annotation = { id: '2', kind: 'arrow', color: '#ef4444', strokeWidth: 4, x1: 10, y1: 10, x2: 110, y2: 10 };
  assert.equal(nextStepNumber([step1, arrow]), 2);
  assert.equal(hitTestAnnotation(step1, 105, 105), true);
  assert.equal(hitTestAnnotation(step1, 200, 200), false);
  assert.equal(hitTestAnnotation(arrow, 60, 12), true);
  assert.equal(hitTestAnnotation(arrow, 60, 50), false);

  const moved = moveAnnotation(arrow, 20, 30);
  assert.equal(moved.x1, 30);
  assert.equal(moved.y1, 40);
  assert.equal(moved.x2, 130);
  assert.equal(moved.y2, 40);
});

test('settings: lưu và đọc cấu hình SnapPod', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snappod-test-'));
  const file = path.join(dir, 'settings.json');
  try {
    const def = loadSettings(file);
    assert.equal(def.imageFormat, 'png');
    assert.equal(def.autoCopyAfterCapture, true);
    assert.equal(def.shortcutWindow, DEFAULT_SHORTCUTS.shortcutWindow);

    const custom = {
      ...defaultSettings(),
      imageFormat: 'jpeg' as const,
      countdownSeconds: 5,
      recordMic: false,
      shortcutWindow: 'Alt+W',
      shortcutColor: '',
    };
    saveSettings(custom, file);
    const loaded = loadSettings(file);
    assert.equal(loaded.imageFormat, 'jpeg');
    assert.equal(loaded.countdownSeconds, 5);
    assert.equal(loaded.recordMic, false);
    assert.equal(loaded.shortcutWindow, 'Alt+W');
    assert.equal(loaded.shortcutColor, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('displays: khớp màn hình đa màn hình kể cả khi display_id rỗng hoặc X11 virtual desktop', () => {
  const d1 = { id: 101, label: 'Built-in Display', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const d2 = { id: 202, label: 'DELL U2723QE', bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 1 };
  const dLeft = { id: 303, label: 'Left Monitor', bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };

  // 1. Khớp theo display_id
  const byId = matchScreenSourceForDisplay(d2, [d1, d2], [
    { id: 'screen:0:0', name: 'Screen 1', display_id: '101' },
    { id: 'screen:1:0', name: 'Screen 2', display_id: '202' },
  ], d1.id);
  assert.equal(byId?.source.id, 'screen:1:0');
  assert.equal(byId?.isCombinedVirtualDesktop, false);

  // 2. Khi display_id rỗng hoặc X11 hash khác display.id -> khớp theo thứ tự gốc của OS (không đảo khi primary ở index 1)
  const emptyId = matchScreenSourceForDisplay(d2, [d1, d2], [
    { id: 'screen:0:0', name: 'Screen 1', display_id: '' },
    { id: 'screen:1:0', name: 'Screen 2', display_id: '' },
  ], d1.id);
  assert.equal(emptyId?.source.id, 'screen:1:0');
  assert.equal(emptyId?.isCombinedVirtualDesktop, false);

  // Trường hợp thực tế Linux X11: display_id khác display.id và màn primary ở vị trí thứ 2
  const x11PrimarySecond = matchScreenSourceForDisplay(d1, [d1, d2], [
    { id: 'screen:386:0', name: 'Screen 1', display_id: '1325199681' },
    { id: 'screen:387:0', name: 'Screen 2', display_id: '2638378562' },
  ], d2.id);
  assert.equal(x11PrimarySecond?.source.id, 'screen:386:0');
  assert.equal(x11PrimarySecond?.isCombinedVirtualDesktop, false);

  // 3. Khi Linux X11 gộp tất cả màn hình thành 1 source duy nhất
  const combined = matchScreenSourceForDisplay(d2, [d1, d2], [
    { id: 'screen:0:0', name: 'Entire screen', display_id: '' },
  ], d1.id);
  assert.equal(combined?.isCombinedVirtualDesktop, true);

  const vb = computeVirtualBounds([dLeft, d1]);
  assert.deepEqual(vb, { x: -1920, y: 0, w: 3840, h: 1080 });

  // Cắt đúng nửa trái (màn hình có tọa độ x âm) và nửa phải (màn hình chính)
  assert.deepEqual(computeVirtualCropRect(dLeft, [dLeft, d1], 3840, 1080), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(computeVirtualCropRect(d1, [dLeft, d1], 3840, 1080), { x: 1920, y: 0, w: 1920, h: 1080 });

  // Kích thước thumbnail cho combined virtual desktop
  assert.deepEqual(computeCaptureThumbnailSize([dLeft, d1], 1), { width: 3840, height: 1080 });
  assert.deepEqual(computeCaptureThumbnailSize([d1, d2], 2), { width: 2560, height: 1440 });
});

test('displays: findDisplayAtPoint xác định đúng màn hình theo tọa độ con trỏ', () => {
  const rightPrimary = { id: 1, label: 'HDMI-1', bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const leftSecondary = { id: 2, label: 'DP-1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const displays = [rightPrimary, leftSecondary];

  assert.equal(findDisplayAtPoint({ x: 864, y: 603 }, displays)?.id, 2);
  assert.equal(findDisplayAtPoint({ x: 1919, y: 500 }, displays)?.id, 2);
  assert.equal(findDisplayAtPoint({ x: 1920, y: 500 }, displays)?.id, 1);
  assert.equal(findDisplayAtPoint({ x: 3000, y: 100 }, displays)?.id, 1);
  // Điểm hơi vượt biên (rounding) vẫn chọn đúng màn hình gần nhất
  assert.equal(findDisplayAtPoint({ x: 3840, y: 500 }, displays)?.id, 1);
  assert.equal(findDisplayAtPoint({ x: -5, y: 500 }, displays)?.id, 2);
});

test('displays: findDisplayAtPhysicalPoint & parseCursorPointOutput cho Linux X11 XQueryPointer', () => {
  const hidpiLeft = { id: 10, label: 'DP-1', bounds: { x: 0, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 };
  const hidpiRight = { id: 20, label: 'HDMI-1', bounds: { x: 1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 };
  const displays = [hidpiRight, hidpiLeft];

  assert.equal(findDisplayAtPhysicalPoint({ x: 500, y: 300 }, displays)?.id, 10);
  assert.equal(findDisplayAtPhysicalPoint({ x: 1919, y: 300 }, displays)?.id, 10);
  assert.equal(findDisplayAtPhysicalPoint({ x: 1920, y: 300 }, displays)?.id, 20);
  assert.equal(findDisplayAtPhysicalPoint({ x: 3500, y: 800 }, displays)?.id, 20);

  assert.deepEqual(parseCursorPointOutput('1920 540\n'), { x: 1920, y: 540 });
  assert.deepEqual(parseCursorPointOutput('-120 40'), { x: -120, y: 40 });
  assert.deepEqual(parseCursorPointOutput('X=2560\nY=720\nSCREEN=0\nWINDOW=12345\n'), { x: 2560, y: 720 });
  assert.equal(parseCursorPointOutput(''), null);
  assert.equal(parseCursorPointOutput('invalid output'), null);
});

test('updater: so sánh SemVer và chọn asset đúng cho từng HĐH (Setup/Portable/.deb/.dmg)', () => {
  assert.equal(compareVersions('1.0.2', '1.0.1'), 1);
  assert.equal(compareVersions('v1.0.1', '1.0.1'), 0);
  assert.equal(compareVersions('1.0.1', '1.1.0'), -1);
  assert.equal(compareVersions('1.1.0', '1.1.0-rc.1'), 1);

  const assets = [
    { name: 'SnapPod-Setup-1.0.2.exe.blockmap', size: 1000, browser_download_url: 'https://example/bm' },
    { name: 'SnapPod-Setup-1.0.2.exe', size: 80_000_000, browser_download_url: 'https://example/setup.exe' },
    { name: 'SnapPod-Portable-1.0.2.exe', size: 80_000_000, browser_download_url: 'https://example/portable.exe' },
    { name: 'snappod_1.0.2_amd64.deb', size: 78_000_000, browser_download_url: 'https://example/amd64.deb' },
    { name: 'SnapPod-1.0.2-macOS.dmg', size: 85_000_000, browser_download_url: 'https://example/mac.dmg' },
  ];

  assert.equal(selectSnapPodAsset(assets, 'win32', 'x64', false)?.name, 'SnapPod-Setup-1.0.2.exe');
  assert.equal(selectSnapPodAsset(assets, 'win32', 'x64', true)?.name, 'SnapPod-Portable-1.0.2.exe');
  assert.equal(selectSnapPodAsset(assets, 'linux', 'x64')?.name, 'snappod_1.0.2_amd64.deb');
  assert.equal(selectSnapPodAsset(assets, 'darwin', 'arm64')?.name, 'SnapPod-1.0.2-macOS.dmg');
});

test('matchActiveWindowSource: ưu tiên khớp nativeId (X11/HWND), fallback tiêu đề & bỏ qua SnapPod/Desktop', () => {
  const sources = [
    { id: 'window:100:0', name: 'SnapPod' },
    { id: 'window:200:0', name: 'Desktop' },
    { id: 'window:46137348:0', name: 'YouTube — Fone' },
    { id: 'window:99999:0', name: 'CodePod IDE' },
  ];
  assert.equal(matchActiveWindowSource(sources, { nativeId: 46137348 })?.id, 'window:46137348:0');
  assert.equal(matchActiveWindowSource(sources, { title: 'CodePod IDE' })?.id, 'window:99999:0');
  assert.equal(matchActiveWindowSource(sources, null)?.id, 'window:46137348:0');
  assert.equal(matchActiveWindowSource([{ id: 'window:1:0', name: 'SnapPod' }], null), null);
});

test('shortcuts: chuyển đổi phím tắt toàn cục & hiển thị gọn', () => {
  assert.equal(
    keyEventToAccelerator({ key: 'W', code: 'KeyW', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }),
    'CommandOrControl+Shift+W',
  );
  assert.equal(
    keyEventToAccelerator({ key: 'F9', code: 'F9', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }),
    'F9',
  );
  assert.equal(
    keyEventToAccelerator({ key: 'PrintScreen', code: 'PrintScreen', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }),
    'PrintScreen',
  );
  // Phím bổ trợ đơn hoặc chữ cái không có modifier phải bị từ chối
  assert.equal(
    keyEventToAccelerator({ key: 'Control', code: 'ControlLeft', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }),
    null,
  );
  assert.equal(
    keyEventToAccelerator({ key: 'a', code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }),
    null,
  );
  assert.equal(formatShortcutLabel('CommandOrControl+Shift+W', false), 'Ctrl+Shift+W');
  assert.equal(formatShortcutLabel('CommandOrControl+Shift+W', true), '⌘+Shift+W');
  assert.equal(formatShortcutLabel(''), 'Chưa gán');
  assert.equal(sanitizeShortcut('', 'CommandOrControl+Shift+W'), '');
  assert.equal(sanitizeShortcut('Alt+W', 'CommandOrControl+Shift+W'), 'Alt+W');
  assert.equal(sanitizeShortcut(undefined, 'CommandOrControl+Shift+W'), 'CommandOrControl+Shift+W');
});

test('displays: normalizeWindowRectsForDisplay & findWindowAtPoint chọn đúng cửa sổ theo Z-order trên đa màn hình', () => {
  const rightDisplay = { id: 1, label: 'HDMI-1', bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const rawWindows = [
    { id: 1, title: 'SnapPod', x: 2000, y: 20, w: 656, h: 76 },
    { id: 2, title: 'Telegram', x: 2300, y: 100, w: 800, h: 600 },
    { id: 3, title: 'CodePod IDE', x: 1920, y: 0, w: 1920, h: 1040 },
    { id: 4, title: 'Claude (Left Monitor)', x: 0, y: 0, w: 1920, h: 1080 },
  ];

  const mapped = normalizeWindowRectsForDisplay(rawWindows, rightDisplay);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].title, 'Telegram');
  assert.deepEqual({ x: mapped[0].x, y: mapped[0].y, w: mapped[0].w, h: mapped[0].h }, { x: 380, y: 100, w: 800, h: 600 });
  assert.equal(mapped[1].title, 'CodePod IDE');

  // Điểm nằm trong vùng giao nhau phải ưu tiên cửa sổ nằm trên cùng (Telegram)
  assert.equal(findWindowAtPoint(mapped, 500, 200)?.title, 'Telegram');
  // Điểm nằm ngoài Telegram phải chọn cửa sổ phía dưới (CodePod IDE)
  assert.equal(findWindowAtPoint(mapped, 100, 200)?.title, 'CodePod IDE');
  assert.equal(findWindowAtPoint(mapped, 100, 1070), null);
});

import { VideoFile } from '../src/main/video-file';

test('recorder: ghi theo thứ tự, giữ tệp tạm và chỉ đổi tên khi hoàn tất', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snappod-video-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dest = path.join(dir, 'capture.webm');
  const video = new VideoFile(dest);
  await assert.rejects(video.finish());
  await video.append(Uint8Array.of(1, 2).buffer);
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(fs.readFileSync(dest + '.part'), Buffer.from([1, 2]));
  await assert.rejects(new VideoFile(dest).append(Uint8Array.of(9).buffer));
  await video.append(Uint8Array.of(3, 4).buffer);
  assert.equal(await video.finish(), dest);
  assert.deepEqual(fs.readFileSync(dest), Buffer.from([1, 2, 3, 4]));
  assert.equal(fs.existsSync(dest + '.part'), false);
});

test('Capture defaults use Alt while recording and color picking keep Shift', () => {
  const settings = defaultSettings();
  assert.equal(settings.shortcutRegion, 'Alt+S');
  assert.equal(settings.shortcutFull, 'Alt+F');
  assert.equal(settings.shortcutWindow, 'Alt+W');
  assert.equal(settings.shortcutRecord, 'CommandOrControl+Shift+R');
  assert.equal(settings.shortcutColor, 'CommandOrControl+Shift+K');
});
