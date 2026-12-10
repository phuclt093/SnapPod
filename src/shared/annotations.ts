import type { Annotation, Rect } from './types';

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return { x, y, w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export function clampRect(r: Rect, maxW: number, maxH: number): Rect {
  const x = Math.max(0, Math.min(maxW, Math.round(r.x)));
  const y = Math.max(0, Math.min(maxH, Math.round(r.y)));
  const x2 = Math.max(x, Math.min(maxW, Math.round(r.x + r.w)));
  const y2 = Math.max(y, Math.min(maxH, Math.round(r.y + r.h)));
  return { x, y, w: x2 - x, h: y2 - y };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function nextStepNumber(items: Annotation[]): number {
  let max = 0;
  for (const a of items) {
    if (a.kind === 'step' && typeof a.stepNumber === 'number' && a.stepNumber > max) {
      max = a.stepNumber;
    }
  }
  return max + 1;
}

export function moveAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  return {
    ...a,
    x1: a.x1 + dx,
    y1: a.y1 + dy,
    x2: a.x2 + dx,
    y2: a.y2 + dy,
    points: a.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}

export function hitTestAnnotation(a: Annotation, px: number, py: number, tolerance = 10): boolean {
  if (a.kind === 'step') {
    const rad = Math.max(16, a.strokeWidth * 4 + 8);
    return Math.hypot(px - a.x1, py - a.y1) <= rad + tolerance / 2;
  }
  if (a.kind === 'text') {
    const fs = a.fontSize || 22;
    const w = Math.max(40, (a.text?.length || 1) * fs * 0.62);
    const h = fs * 1.4;
    return px >= a.x1 - tolerance && px <= a.x1 + w + tolerance && py >= a.y1 - h && py <= a.y1 + tolerance;
  }
  if (a.kind === 'pen' && a.points?.length) {
    for (const p of a.points) {
      if (Math.hypot(px - p.x, py - p.y) <= tolerance + a.strokeWidth) return true;
    }
    return false;
  }
  if (a.kind === 'arrow') {
    const dx = a.x2 - a.x1;
    const dy = a.y2 - a.y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) return Math.hypot(px - a.x1, py - a.y1) <= tolerance;
    const t = Math.max(0, Math.min(1, ((px - a.x1) * dx + (py - a.y1) * dy) / lenSq));
    return Math.hypot(px - (a.x1 + t * dx), py - (a.y1 + t * dy)) <= tolerance + a.strokeWidth;
  }
  const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
  return px >= r.x - tolerance && px <= r.x + r.w + tolerance && py >= r.y - tolerance && py <= r.y + r.h + tolerance;
}

/** Áp dụng hiệu ứng làm mờ kiểu Mosaic (pixelate) trực tiếp lên 1 vùng Canvas 2D để che mật khẩu/thông tin nhạy cảm */
export function drawMosaic(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  rect: Rect,
  blockSize = 12,
): void {
  const r = clampRect(rect, sourceCanvas.width, sourceCanvas.height);
  if (r.w < 2 || r.h < 2) return;
  const bs = Math.max(6, Math.round(blockSize));
  const sw = Math.max(1, Math.ceil(r.w / bs));
  const sh = Math.max(1, Math.ceil(r.h / bs));
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d');
  if (!tctx) return;
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(sourceCanvas, r.x, r.y, r.w, r.h, 0, 0, sw, sh);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, sw, sh, r.x, r.y, r.w, r.h);
  ctx.restore();
}

export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  baseCanvas: HTMLCanvasElement,
  a: Annotation,
  selected = false,
): void {
  ctx.save();
  ctx.strokeStyle = a.color;
  ctx.fillStyle = a.color;
  ctx.lineWidth = a.strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (a.kind === 'blur') {
    const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
    drawMosaic(ctx, baseCanvas, r, Math.max(10, a.strokeWidth * 3));
    if (selected) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    ctx.restore();
    return;
  }

  if (a.kind === 'highlight') {
    const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = a.color;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = 1;
  } else if (a.kind === 'rect') {
    const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  } else if (a.kind === 'ellipse') {
    const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
    ctx.beginPath();
    ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(1, r.w / 2), Math.max(1, r.h / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (a.kind === 'arrow') {
    const dx = a.x2 - a.x1;
    const dy = a.y2 - a.y1;
    const angle = Math.atan2(dy, dx);
    const head = Math.max(14, a.strokeWidth * 4.2);
    ctx.beginPath();
    ctx.moveTo(a.x1, a.y1);
    ctx.lineTo(a.x2 - Math.cos(angle) * head * 0.55, a.y2 - Math.sin(angle) * head * 0.55);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(a.x2, a.y2);
    ctx.lineTo(a.x2 - head * Math.cos(angle - Math.PI / 6), a.y2 - head * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(a.x2 - head * Math.cos(angle + Math.PI / 6), a.y2 - head * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (a.kind === 'step') {
    const rad = Math.max(15, a.strokeWidth * 3.5 + 8);
    ctx.beginPath();
    ctx.arc(a.x1, a.y1, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(rad * 1.15)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(a.stepNumber ?? 1), a.x1, a.y1 + 1);
  } else if (a.kind === 'text' && a.text) {
    const fs = a.fontSize || Math.max(18, a.strokeWidth * 5 + 8);
    ctx.font = `700 ${fs}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = 'alphabetic';
    // Viền nền nhẹ giúp chữ đọc rõ trên mọi nền ảnh sáng/tối
    ctx.lineWidth = Math.max(3, fs * 0.16);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.strokeText(a.text, a.x1, a.y1);
    ctx.fillStyle = a.color;
    ctx.fillText(a.text, a.x1, a.y1);
  } else if (a.kind === 'pen' && a.points && a.points.length > 1) {
    ctx.beginPath();
    ctx.moveTo(a.points[0].x, a.points[0].y);
    for (let i = 1; i < a.points.length; i++) {
      ctx.lineTo(a.points[i].x, a.points[i].y);
    }
    ctx.stroke();
  }

  if (selected) {
    const r = normalizeRect(a.x1, a.y1, a.x2, a.y2);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(r.x - 6, r.y - 6, Math.max(12, r.w + 12), Math.max(12, r.h + 12));
  }
  ctx.restore();
}
