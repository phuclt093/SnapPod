import {
  clampRect,
  drawAnnotation,
  hitTestAnnotation,
  moveAnnotation,
  nextStepNumber,
  normalizeRect,
} from '../shared/annotations';
import type { Annotation, EditorPayload, Rect, ToolKind } from '../shared/types';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const cv = $<HTMLCanvasElement>('cv');
const ctx = cv.getContext('2d')!;
const stage = $<HTMLDivElement>('stage');
const textIn = $<HTMLInputElement>('text-in');
const cropBar = $<HTMLDivElement>('crop-bar');
const cropInfo = $<HTMLSpanElement>('crop-info');
const stLeft = $<HTMLSpanElement>('st-left');
const stRight = $<HTMLSpanElement>('st-right');
const toastEl = $<HTMLDivElement>('toast');
const inColor = $<HTMLInputElement>('in-color');
const selWidth = $<HTMLSelectElement>('sel-width');

const baseCanvas = document.createElement('canvas');
const baseCtx = baseCanvas.getContext('2d')!;

interface Snapshot {
  baseDataUrl: string;
  width: number;
  height: number;
  annotations: Annotation[];
}

let tool: ToolKind = 'arrow';
let color = '#ef4444';
let strokeWidth = 4;
let zoom = 1;
let annotations: Annotation[] = [];
let selectedId: string | null = null;
let undoStack: Snapshot[] = [];
let redoStack: Snapshot[] = [];

let draft: Annotation | null = null;
let cropRect: Rect | null = null;
let dragging = false;
let dragStart = { x: 0, y: 0 };
let textPos = { x: 0, y: 0 };
let toastTimer: number | undefined;

function showToast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function makeSnapshot(): Snapshot {
  return {
    baseDataUrl: baseCanvas.toDataURL('image/png'),
    width: baseCanvas.width,
    height: baseCanvas.height,
    annotations: annotations.map((a) => ({ ...a, points: a.points?.map((p) => ({ ...p })) })),
  };
}

function pushUndo() {
  undoStack.push(makeSnapshot());
  if (undoStack.length > 40) undoStack.shift();
  redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  ($<HTMLButtonElement>('btn-undo')).disabled = undoStack.length === 0;
  ($<HTMLButtonElement>('btn-redo')).disabled = redoStack.length === 0;
  ($<HTMLButtonElement>('btn-del')).disabled = !selectedId;
}

function restoreSnapshot(snap: Snapshot) {
  const img = new Image();
  img.onload = () => {
    baseCanvas.width = snap.width;
    baseCanvas.height = snap.height;
    baseCtx.clearRect(0, 0, snap.width, snap.height);
    baseCtx.drawImage(img, 0, 0);
    cv.width = snap.width;
    cv.height = snap.height;
    annotations = snap.annotations.map((a) => ({ ...a, points: a.points?.map((p) => ({ ...p })) }));
    selectedId = null;
    applyZoom();
    render();
    updateUndoButtons();
  };
  img.src = snap.baseDataUrl;
}

function applyZoom() {
  cv.style.width = `${Math.round(cv.width * zoom)}px`;
  cv.style.height = `${Math.round(cv.height * zoom)}px`;
  stLeft.textContent = `Kích thước: ${cv.width} × ${cv.height} px · ${annotations.length} ghi chú`;
  stRight.textContent = `${Math.round(zoom * 100)}%`;
}

function fitToWindow() {
  if (!cv.width || !cv.height) return;
  const maxW = Math.max(100, stage.clientWidth - 48);
  const maxH = Math.max(100, stage.clientHeight - 48);
  zoom = Math.min(1, maxW / cv.width, maxH / cv.height);
  applyZoom();
}

function render(includeSelection = true) {
  if (!baseCanvas.width || !baseCanvas.height) return;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(baseCanvas, 0, 0);
  for (const a of annotations) {
    drawAnnotation(ctx, baseCanvas, a, includeSelection && a.id === selectedId);
  }
  if (draft) {
    drawAnnotation(ctx, baseCanvas, draft, false);
  }
  if (tool === 'crop' && cropRect && cropRect.w > 2 && cropRect.h > 2) {
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.48)';
    ctx.fillRect(0, 0, cv.width, cv.height);
    // Hiện vùng sẽ giữ lại
    ctx.beginPath();
    ctx.rect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
    ctx.clip();
    ctx.drawImage(baseCanvas, 0, 0);
    for (const a of annotations) drawAnnotation(ctx, baseCanvas, a, false);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(cropRect.x + 0.5, cropRect.y + 0.5, cropRect.w, cropRect.h);
    ctx.restore();
  }
}

function exportCleanDataUrl(format: 'png' | 'jpeg' = 'png'): string {
  const out = document.createElement('canvas');
  out.width = baseCanvas.width;
  out.height = baseCanvas.height;
  const octx = out.getContext('2d')!;
  octx.drawImage(baseCanvas, 0, 0);
  for (const a of annotations) drawAnnotation(octx, baseCanvas, a, false);
  return format === 'jpeg' ? out.toDataURL('image/jpeg', 0.92) : out.toDataURL('image/png');
}

function canvasPoint(e: MouseEvent): { x: number; y: number } {
  const r = cv.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) * (cv.width / r.width),
    y: (e.clientY - r.top) * (cv.height / r.height),
  };
}

function setTool(next: ToolKind) {
  tool = next;
  if (next !== 'select') selectedId = null;
  if (next !== 'crop') {
    cropRect = null;
    cropBar.classList.remove('show');
  }
  document.querySelectorAll<HTMLButtonElement>('#tool-group .tool-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === next);
  });
  cv.style.cursor = next === 'select' ? 'default' : next === 'text' ? 'text' : 'crosshair';
  render();
  updateUndoButtons();
}

function setColor(hex: string) {
  color = hex;
  inColor.value = hex;
  document.querySelectorAll<HTMLButtonElement>('#color-group .swatch').forEach((b) => {
    b.classList.toggle('active', b.dataset.color?.toLowerCase() === hex.toLowerCase());
  });
  if (selectedId) {
    const idx = annotations.findIndex((a) => a.id === selectedId);
    if (idx >= 0) {
      pushUndo();
      annotations[idx] = { ...annotations[idx], color };
      render();
    }
  }
}

function openTextBox(pt: { x: number; y: number }) {
  textPos = pt;
  textIn.style.display = 'block';
  textIn.style.left = `${Math.round(pt.x * zoom)}px`;
  textIn.style.top = `${Math.max(0, Math.round(pt.y * zoom - 26))}px`;
  textIn.style.color = color;
  const isLightText = color.toLowerCase() === '#ffffff' || color.toLowerCase() === '#fff';
  textIn.style.background = isLightText ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.96)';
  textIn.style.fontSize = `${Math.max(14, Math.round((strokeWidth * 5 + 8) * zoom))}px`;
  textIn.value = '';
  textIn.focus();
}

function commitTextBox() {
  if (textIn.style.display === 'none') return;
  const txt = textIn.value.trim();
  textIn.style.display = 'none';
  if (!txt) return;
  pushUndo();
  const fs = Math.max(18, strokeWidth * 5 + 8);
  annotations.push({
    id: `a_${Date.now()}_${Math.random()}`,
    kind: 'text',
    color,
    strokeWidth,
    x1: textPos.x,
    y1: textPos.y,
    x2: textPos.x + txt.length * fs * 0.6,
    y2: textPos.y - fs,
    text: txt,
    fontSize: fs,
  });
  render();
  applyZoom();
}

textIn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); commitTextBox(); }
  else if (e.key === 'Escape') { textIn.style.display = 'none'; }
});
textIn.addEventListener('blur', commitTextBox);

cv.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !baseCanvas.width) return;
  const pt = canvasPoint(e);

  if (tool === 'text') {
    openTextBox(pt);
    return;
  }

  if (tool === 'step') {
    pushUndo();
    const num = nextStepNumber(annotations);
    annotations.push({
      id: `a_${Date.now()}_${Math.random()}`,
      kind: 'step',
      color,
      strokeWidth,
      x1: pt.x,
      y1: pt.y,
      x2: pt.x,
      y2: pt.y,
      stepNumber: num,
    });
    render();
    applyZoom();
    return;
  }

  if (tool === 'select') {
    let hit: string | null = null;
    for (let i = annotations.length - 1; i >= 0; i--) {
      if (hitTestAnnotation(annotations[i], pt.x, pt.y)) {
        hit = annotations[i].id;
        break;
      }
    }
    selectedId = hit;
    if (hit) {
      pushUndo();
      dragging = true;
      dragStart = pt;
    }
    render();
    updateUndoButtons();
    return;
  }

  dragging = true;
  dragStart = pt;

  if (tool === 'crop') {
    cropRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    cropBar.classList.remove('show');
    return;
  }

  const drawColor = tool === 'highlight' && color === '#ef4444' ? '#facc15' : color;
  draft = {
    id: `a_${Date.now()}_${Math.random()}`,
    kind: tool,
    color: drawColor,
    strokeWidth,
    x1: pt.x,
    y1: pt.y,
    x2: pt.x,
    y2: pt.y,
    points: tool === 'pen' ? [pt] : undefined,
  };
  render();
});

window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const pt = canvasPoint(e);
  if (tool === 'select' && selectedId) {
    const dx = pt.x - dragStart.x;
    const dy = pt.y - dragStart.y;
    dragStart = pt;
    annotations = annotations.map((a) => (a.id === selectedId ? moveAnnotation(a, dx, dy) : a));
    render();
    return;
  }
  if (tool === 'crop') {
    cropRect = clampRect(normalizeRect(dragStart.x, dragStart.y, pt.x, pt.y), cv.width, cv.height);
    render();
    return;
  }
  if (draft) {
    draft.x2 = pt.x;
    draft.y2 = pt.y;
    if (draft.kind === 'pen' && draft.points) draft.points.push(pt);
    render();
  }
});

window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  if (tool === 'crop') {
    if (cropRect && cropRect.w >= 10 && cropRect.h >= 10) {
      cropInfo.textContent = `Vùng cắt: ${cropRect.w} × ${cropRect.h} px`;
      cropBar.classList.add('show');
    } else {
      cropRect = null;
      cropBar.classList.remove('show');
      render();
    }
    return;
  }
  if (draft) {
    const dist = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1);
    if (dist >= 4 || (draft.points && draft.points.length >= 2)) {
      pushUndo();
      annotations.push(draft);
    }
    draft = null;
    render();
    applyZoom();
  }
});

$('btn-crop-ok').onclick = () => {
  if (!cropRect || cropRect.w < 4 || cropRect.h < 4) return;
  pushUndo();
  const flattened = document.createElement('canvas');
  flattened.width = baseCanvas.width;
  flattened.height = baseCanvas.height;
  const fctx = flattened.getContext('2d')!;
  fctx.drawImage(baseCanvas, 0, 0);
  for (const a of annotations) drawAnnotation(fctx, baseCanvas, a, false);

  baseCanvas.width = cropRect.w;
  baseCanvas.height = cropRect.h;
  baseCtx.clearRect(0, 0, cropRect.w, cropRect.h);
  baseCtx.drawImage(flattened, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, cropRect.w, cropRect.h);
  cv.width = cropRect.w;
  cv.height = cropRect.h;
  annotations = [];
  selectedId = null;
  cropRect = null;
  cropBar.classList.remove('show');
  setTool('arrow');
  fitToWindow();
  render();
  showToast('✓ Đã cắt ảnh (Ctrl+Z để hoàn tác)');
};

$('btn-crop-cancel').onclick = () => {
  cropRect = null;
  cropBar.classList.remove('show');
  render();
};

document.querySelectorAll<HTMLButtonElement>('#tool-group .tool-btn').forEach((b) => {
  b.onclick = () => setTool(b.dataset.tool as ToolKind);
});
document.querySelectorAll<HTMLButtonElement>('#color-group .swatch').forEach((b) => {
  b.onclick = () => setColor(b.dataset.color || '#ef4444');
});
inColor.oninput = () => setColor(inColor.value);
selWidth.onchange = () => { strokeWidth = Number(selWidth.value) || 4; };

$('btn-undo').onclick = () => {
  const prev = undoStack.pop();
  if (!prev) return;
  redoStack.push(makeSnapshot());
  restoreSnapshot(prev);
};
$('btn-redo').onclick = () => {
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(makeSnapshot());
  restoreSnapshot(next);
};
$('btn-del').onclick = () => {
  if (!selectedId) return;
  pushUndo();
  annotations = annotations.filter((a) => a.id !== selectedId);
  selectedId = null;
  render();
  updateUndoButtons();
  applyZoom();
};
$('btn-zout').onclick = () => { zoom = Math.max(0.2, zoom / 1.2); applyZoom(); };
$('btn-zin').onclick = () => { zoom = Math.min(4, zoom * 1.2); applyZoom(); };
$('btn-zfit').onclick = fitToWindow;

async function copyImage() {
  const url = exportCleanDataUrl('png');
  await window.snappod.copyImageDataUrl(url);
  showToast('✓ Đã chép ảnh vào Clipboard — bấm Ctrl+V để dán!');
}

async function saveImage(saveAs: boolean) {
  const s = await window.snappod.getSettings();
  const url = exportCleanDataUrl(s.imageFormat);
  const saved = await window.snappod.saveImageDataUrl(url, s.imageFormat, saveAs);
  if (saved) showToast(`✓ Đã lưu: ${saved.split(/[\\/]/).pop()}`);
}

$('btn-copy').onclick = () => void copyImage();
$('btn-save').onclick = () => void saveImage(false);
$('btn-saveas').onclick = () => void saveImage(true);

window.addEventListener('keydown', (e) => {
  if (document.activeElement === textIn) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (cropRect) {
      cropRect = null;
      cropBar.classList.remove('show');
      render();
      return;
    }
    void window.snappod.closeCurrentWindow();
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); void copyImage(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void saveImage(e.shiftKey); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); $('btn-undo').click(); return; }
  if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); $('btn-redo').click(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (selectedId) { e.preventDefault(); $('btn-del').click(); } return; }
  if (mod || e.altKey) return;
  const map: Record<string, ToolKind> = {
    v: 'select', a: 'arrow', r: 'rect', o: 'ellipse', n: 'step', t: 'text', h: 'highlight', b: 'blur', p: 'pen', c: 'crop',
  };
  const k = map[e.key.toLowerCase()];
  if (k) setTool(k);
});

window.snappod.onEditorInit((p: EditorPayload) => {
  const img = new Image();
  img.onload = () => {
    baseCanvas.width = img.naturalWidth;
    baseCanvas.height = img.naturalHeight;
    baseCtx.drawImage(img, 0, 0);
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    annotations = [];
    undoStack = [];
    redoStack = [];
    selectedId = null;
    fitToWindow();
    render();
    updateUndoButtons();
  };
  img.src = p.dataUrl;
});
