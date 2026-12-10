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
import { defaultSettings, loadSettings, saveSettings } from '../src/main/settings';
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

    const custom = { ...defaultSettings(), imageFormat: 'jpeg' as const, countdownSeconds: 5, recordMic: false };
    saveSettings(custom, file);
    const loaded = loadSettings(file);
    assert.equal(loaded.imageFormat, 'jpeg');
    assert.equal(loaded.countdownSeconds, 5);
    assert.equal(loaded.recordMic, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
