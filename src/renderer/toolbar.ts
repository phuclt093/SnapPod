import type { SnapSettings } from '../shared/types';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const panelWin = $<HTMLDivElement>('panel-windows');
const panelSet = $<HTMLDivElement>('panel-settings');
const winGrid = $<HTMLDivElement>('win-grid');
const inDir = $<HTMLInputElement>('in-dir');
const selFmt = $<HTMLSelectElement>('sel-fmt');
const inDelay = $<HTMLInputElement>('in-delay');
const chkCopy = $<HTMLInputElement>('chk-copy');
const chkEditor = $<HTMLInputElement>('chk-editor');
const chkMic = $<HTMLInputElement>('chk-mic');
const chkAutostart = $<HTMLInputElement>('chk-autostart');
const setStatus = $<HTMLDivElement>('set-status');

let currentSettings: SnapSettings | null = null;
let openPanel: 'none' | 'windows' | 'settings' = 'none';

function idealToolbarWidth(): number {
  const bar = document.getElementById('bar');
  return Math.max(520, (bar?.scrollWidth || 500) + 14);
}

async function fitToolbarHeight(minH: number, maxH: number) {
  const w = idealToolbarWidth();
  await window.snappod.resizeToolbar(w, minH);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const barH = document.getElementById('bar')?.offsetHeight || 58;
  const activePanel = openPanel === 'settings' ? panelSet : openPanel === 'windows' ? panelWin : null;
  const contentH = activePanel ? activePanel.scrollHeight : 0;
  const h = openPanel === 'none' ? barH + 2 : Math.min(maxH, Math.max(minH, barH + contentH + 12));
  await window.snappod.resizeToolbar(w, h);
}

async function setPanel(next: 'none' | 'windows' | 'settings') {
  openPanel = next;
  panelWin.classList.toggle('open', next === 'windows');
  panelSet.classList.toggle('open', next === 'settings');
  if (next === 'none') {
    await window.snappod.resizeToolbar(idealToolbarWidth(), 58);
  } else if (next === 'settings') {
    await loadSettingsIntoUi();
    await fitToolbarHeight(420, 520);
  } else if (next === 'windows') {
    await fitToolbarHeight(380, 520);
    await loadWindows();
    await fitToolbarHeight(300, 520);
  }
}

async function loadSettingsIntoUi() {
  currentSettings = await window.snappod.getSettings();
  inDir.value = currentSettings.saveDir;
  selFmt.value = currentSettings.imageFormat;
  inDelay.value = String(currentSettings.countdownSeconds);
  chkCopy.checked = currentSettings.autoCopyAfterCapture;
  chkEditor.checked = currentSettings.openEditorAfterCapture;
  chkMic.checked = currentSettings.recordMic;
  chkAutostart.checked = currentSettings.autoStart;
}

async function savePatch(patch: Partial<SnapSettings>) {
  currentSettings = await window.snappod.saveSettings(patch);
  setStatus.textContent = '✓ Đã tự động lưu cài đặt';
  setTimeout(() => { if (setStatus.textContent.startsWith('✓')) setStatus.textContent = ''; }, 1800);
}

async function loadWindows() {
  winGrid.innerHTML = '<div class="muted">Đang quét cửa sổ đang mở…</div>';
  const items = await window.snappod.captureWindowList();
  winGrid.innerHTML = '';
  if (!items.length) {
    winGrid.innerHTML = '<div class="muted">Không tìm thấy cửa sổ nào.</div>';
    return;
  }
  for (const it of items) {
    const card = document.createElement('button');
    card.className = 'src-card';
    const img = document.createElement('img');
    img.src = it.thumbnailDataUrl;
    const label = document.createElement('span');
    label.textContent = `${it.kind === 'screen' ? '🖥 ' : '🪟 '}${it.name}`;
    label.title = it.name;
    card.append(img, label);
    card.onclick = async () => {
      await setPanel('none');
      await window.snappod.captureSourceById(it.id);
    };
    winGrid.append(card);
  }
}

$('btn-region').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureRegion(0);
};
$('btn-full').onclick = async () => {
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureFullscreen(0);
};
$('btn-delay').onclick = async () => {
  const s = currentSettings || (await window.snappod.getSettings());
  if (openPanel !== 'none') await setPanel('none');
  await window.snappod.captureRegion(s.countdownSeconds || 3);
};
$('btn-win').onclick = () => void setPanel(openPanel === 'windows' ? 'none' : 'windows');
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
$('btn-settings').onclick = () => void setPanel(openPanel === 'settings' ? 'none' : 'settings');
$('btn-set-close').onclick = () => void setPanel('none');
$('btn-hide').onclick = () => void window.snappod.hideToolbar();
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

void loadSettingsIntoUi();
requestAnimationFrame(() => void window.snappod.resizeToolbar(idealToolbarWidth(), 58));
