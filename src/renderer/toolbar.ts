import type { SnapSettings } from '../shared/types';
import type { UpdaterState } from '../shared/updater-utils';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const panelWin = $<HTMLDivElement>('panel-windows');
const panelSet = $<HTMLDivElement>('panel-settings');
const dispRow = $<HTMLDivElement>('disp-row');
const winGrid = $<HTMLDivElement>('win-grid');
const lblDelay = $<HTMLSpanElement>('lbl-delay');
const btnWin = $<HTMLButtonElement>('btn-win');
const btnSettings = $<HTMLButtonElement>('btn-settings');
const inDir = $<HTMLInputElement>('in-dir');
const selFmt = $<HTMLSelectElement>('sel-fmt');
const inDelay = $<HTMLInputElement>('in-delay');
const chkCopy = $<HTMLInputElement>('chk-copy');
const chkEditor = $<HTMLInputElement>('chk-editor');
const chkMic = $<HTMLInputElement>('chk-mic');
const chkAutostart = $<HTMLInputElement>('chk-autostart');
const setStatus = $<HTMLDivElement>('set-status');
const toastEl = $<HTMLDivElement>('toast');
const updVersion = $<HTMLElement>('upd-version');
const updMsg = $<HTMLDivElement>('upd-msg');
const btnCheckUpdate = $<HTMLButtonElement>('btn-check-update');
const updBar = $<HTMLDivElement>('upd-bar');
const updBarFill = $<HTMLDivElement>('upd-bar-fill');

let currentSettings: SnapSettings | null = null;
let currentUpdaterState: UpdaterState | null = null;
let openPanel: 'none' | 'windows' | 'settings' = 'none';
let toastTimer: number | undefined;

function showToast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function idealToolbarWidth(): number {
  const bar = document.getElementById('bar');
  return Math.max(656, (bar?.scrollWidth || 642) + 12);
}

async function fitToolbarHeight(minH: number, maxH: number) {
  const w = idealToolbarWidth();
  await window.snappod.resizeToolbar(w, minH);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const barH = document.getElementById('bar')?.offsetHeight || 74;
  const activePanel = openPanel === 'settings' ? panelSet : openPanel === 'windows' ? panelWin : null;
  const contentH = activePanel ? activePanel.scrollHeight : 0;
  const h = openPanel === 'none' ? barH + 2 : Math.min(maxH, Math.max(minH, barH + contentH + 10));
  await window.snappod.resizeToolbar(w, h);
}

async function setPanel(next: 'none' | 'windows' | 'settings') {
  openPanel = next;
  panelWin.classList.toggle('open', next === 'windows');
  panelSet.classList.toggle('open', next === 'settings');
  btnWin.classList.toggle('open-state', next === 'windows');
  btnSettings.classList.toggle('open-state', next === 'settings');
  if (next === 'none') {
    await window.snappod.resizeToolbar(idealToolbarWidth(), 76);
  } else if (next === 'settings') {
    await loadSettingsIntoUi();
    await loadUpdaterIntoUi();
    await fitToolbarHeight(500, 620);
  } else if (next === 'windows') {
    await fitToolbarHeight(420, 560);
    await loadWindows();
    await fitToolbarHeight(340, 560);
  }
}

async function loadSettingsIntoUi() {
  currentSettings = await window.snappod.getSettings();
  inDir.value = currentSettings.saveDir;
  selFmt.value = currentSettings.imageFormat;
  inDelay.value = String(currentSettings.countdownSeconds);
  lblDelay.textContent = `Hẹn ${currentSettings.countdownSeconds || 3}s`;
  chkCopy.checked = currentSettings.autoCopyAfterCapture;
  chkEditor.checked = currentSettings.openEditorAfterCapture;
  chkMic.checked = currentSettings.recordMic;
  chkAutostart.checked = currentSettings.autoStart;
}

function renderUpdaterState(st: UpdaterState) {
  currentUpdaterState = st;
  updVersion.textContent = `SnapPod v${st.currentVersion}`;
  updMsg.textContent = st.message || `Phiên bản hiện tại: v${st.currentVersion}`;
  btnSettings.classList.toggle('has-update', st.updateAvailable);

  if (st.status === 'checking') {
    btnCheckUpdate.textContent = 'Đang kiểm tra…';
    btnCheckUpdate.disabled = true;
    updBar.classList.add('show', 'indeterminate');
    updBarFill.style.width = '38%';
  } else if (st.status === 'downloading') {
    const pct = Math.max(2, Math.min(100, Math.round((st.progress || 0) * 100)));
    btnCheckUpdate.textContent = `Đang tải ${pct}%…`;
    btnCheckUpdate.disabled = true;
    updBar.classList.add('show');
    updBar.classList.remove('indeterminate');
    updBarFill.style.width = `${pct}%`;
  } else if (st.status === 'installing') {
    btnCheckUpdate.textContent = 'Đang cài đặt…';
    btnCheckUpdate.disabled = true;
    updBar.classList.add('show', 'indeterminate');
    updBarFill.style.width = '38%';
  } else if (st.updateAvailable) {
    btnCheckUpdate.textContent = `Cập nhật v${st.latestVersion}`;
    btnCheckUpdate.disabled = false;
    updBar.classList.remove('show', 'indeterminate');
  } else {
    btnCheckUpdate.textContent = 'Kiểm tra cập nhật';
    btnCheckUpdate.disabled = false;
    updBar.classList.remove('show', 'indeterminate');
  }
}

async function loadUpdaterIntoUi() {
  const st = await window.snappod.getUpdaterState();
  renderUpdaterState(st);
}

async function savePatch(patch: Partial<SnapSettings>) {
  currentSettings = await window.snappod.saveSettings(patch);
  lblDelay.textContent = `Hẹn ${currentSettings.countdownSeconds || 3}s`;
  setStatus.textContent = '✓ Đã tự động lưu cài đặt';
  setTimeout(() => { if (setStatus.textContent.startsWith('✓')) setStatus.textContent = ''; }, 1800);
}

async function loadWindows() {
  dispRow.innerHTML = '<div class="muted">Đang quét màn hình…</div>';
  winGrid.innerHTML = '<div class="muted">Đang quét cửa sổ đang mở…</div>';

  const [displays, items] = await Promise.all([
    window.snappod.getDisplays(),
    window.snappod.captureWindowList(),
  ]);

  dispRow.innerHTML = '';
  for (const d of displays) {
    const btn = document.createElement('button');
    btn.className = 'disp-btn' + (d.isCursorHere ? ' cursor-here' : '');
    btn.innerHTML = `
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:var(--accent)">
        <rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>
      </svg>
      <div class="disp-meta">
        <span class="disp-name"></span>
        <span class="disp-res"></span>
      </div>
    `;
    (btn.querySelector('.disp-name') as HTMLElement).textContent = d.name;
    (btn.querySelector('.disp-res') as HTMLElement).textContent =
      `${d.width} × ${d.height} px${d.isCursorHere ? ' · Có chuột' : ''}`;
    btn.onclick = async () => {
      await setPanel('none');
      await window.snappod.captureFullscreen(0, d.id);
    };
    dispRow.append(btn);
  }

  const windowItems = items.filter((it) => it.kind === 'window');
  winGrid.innerHTML = '';
  if (!windowItems.length) {
    winGrid.innerHTML = '<div class="muted">Không có cửa sổ ứng dụng nào khác đang mở.</div>';
    return;
  }
  for (const it of windowItems) {
    const card = document.createElement('button');
    card.className = 'src-card';
    const img = document.createElement('img');
    img.src = it.thumbnailDataUrl;
    const label = document.createElement('span');
    label.textContent = it.name;
    label.title = it.name;
    card.append(img, label);
    card.onclick = async () => {
      await setPanel('none');
      await window.snappod.captureSourceById(it.id);
    };
    winGrid.append(card);
  }
}

function setupWindowDrag() {
  let dragging = false;
  let activePointerId: number | null = null;
  let activeEl: HTMLElement | null = null;

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    window.snappod.endToolbarDrag();
    if (activeEl) {
      activeEl.classList.remove('dragging');
      if (activePointerId !== null && activeEl.hasPointerCapture(activePointerId)) {
        try { activeEl.releasePointerCapture(activePointerId); } catch { /* ignore */ }
      }
    }
    document.getElementById('drag-handle')?.classList.remove('dragging');
    document.getElementById('bar')?.classList.remove('dragging');
    activePointerId = null;
    activeEl = null;
  };

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Không kích hoạt kéo nếu bấm vào nút, ô nhập liệu hoặc mục chọn
    if (target.closest('button, input, select, textarea, a, label')) return;
    const zone = target.closest<HTMLElement>('[data-drag-zone="true"]');
    if (!zone) return;

    dragging = true;
    activePointerId = e.pointerId;
    activeEl = zone;
    zone.classList.add('dragging');
    document.getElementById('drag-handle')?.classList.add('dragging');
    try { zone.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    window.snappod.startToolbarDrag();
    e.preventDefault();
  });

  document.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    window.snappod.moveToolbarDrag();
  });

  document.addEventListener('pointerup', stopDrag);
  document.addEventListener('pointercancel', stopDrag);
  window.addEventListener('blur', stopDrag);
}

$('btn-region').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureRegion(0);
};
$('btn-full').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureFullscreen(0, undefined, true);
};
$('btn-delay').onclick = async () => {
  const s = currentSettings || (await window.snappod.getSettings());
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureRegion(s.countdownSeconds || 3);
};
btnWin.onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureActiveWindow();
};
$('btn-win-refresh').onclick = () => void loadWindows();
$('btn-win-close').onclick = () => void setPanel('none');
$('btn-rec').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.openRecorder();
};
$('btn-color').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.startColorPicker();
};
$('btn-folder').onclick = () => void window.snappod.openSaveDir();
btnSettings.onclick = () => void setPanel(openPanel === 'settings' ? 'none' : 'settings');
$('btn-set-close').onclick = () => void setPanel('none');
$('btn-hide').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.hideToolbar();
};
$('btn-quit').onclick = () => void window.snappod.quitApp();

$('btn-pick-dir').onclick = async () => {
  const dir = await window.snappod.pickSaveDir();
  if (dir) {
    inDir.value = dir;
    setStatus.textContent = '✓ Đã đổi thư mục lưu';
  }
};
selFmt.onchange = () => void savePatch({ imageFormat: selFmt.value === 'jpeg' ? 'jpeg' : 'png' });
inDelay.onchange = () => void savePatch({ countdownSeconds: Math.max(1, Math.min(15, Number(inDelay.value) || 3)) });
chkCopy.onchange = () => void savePatch({ autoCopyAfterCapture: chkCopy.checked });
chkEditor.onchange = () => void savePatch({ openEditorAfterCapture: chkEditor.checked });
chkMic.onchange = () => void savePatch({ recordMic: chkMic.checked });
chkAutostart.onchange = () => void savePatch({ autoStart: chkAutostart.checked });
btnCheckUpdate.onclick = async () => {
  if (currentUpdaterState?.updateAvailable && currentUpdaterState.status === 'available') {
    await window.snappod.installUpdate();
  } else {
    await window.snappod.checkForUpdates(true);
  }
};

window.snappod.onToast((msg) => showToast(msg));
window.snappod.onUpdaterStatus((st) => {
  renderUpdaterState(st);
  if ((st.status === 'downloading' || st.status === 'installing') && openPanel !== 'settings') {
    void setPanel('settings');
  }
});
window.snappod.onOpenSettings(() => {
  if (openPanel !== 'settings') void setPanel('settings');
});

setupWindowDrag();
void loadSettingsIntoUi();
void loadUpdaterIntoUi();
requestAnimationFrame(() => void window.snappod.resizeToolbar(idealToolbarWidth(), 76));
