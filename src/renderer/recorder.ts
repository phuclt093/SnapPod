import { formatDuration } from '../shared/annotations';
import type { CaptureSourceItem, RecordPayload } from '../shared/types';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const srcList = $<HTMLDivElement>('src-list');
const regionBox = $<HTMLDivElement>('region-box');
const regionLabel = $<HTMLSpanElement>('region-label');
const chkMic = $<HTMLInputElement>('chk-mic');
const selFps = $<HTMLSelectElement>('sel-fps');
const setupOpts = $<HTMLDivElement>('setup-opts');
const setupActions = $<HTMLDivElement>('setup-actions');
const recPanel = $<HTMLDivElement>('rec-panel');
const recDot = $<HTMLSpanElement>('rec-dot');
const recClock = $<HTMLSpanElement>('rec-clock');
const recInfo = $<HTMLDivElement>('rec-info');
const doneBox = $<HTMLDivElement>('done-box');
const doneMsg = $<HTMLDivElement>('done-msg');
const errMsg = $<HTMLSpanElement>('err-msg');
const btnPause = $<HTMLButtonElement>('btn-pause');

let sources: CaptureSourceItem[] = [];
let selectedSourceId = '';
let regionPayload: RecordPayload | null = null;

let recorder: MediaRecorder | null = null;
let busy = false;
let activeStreams: MediaStream[] = [];
let cropTimer: number | undefined;
let clockTimer: number | undefined;
let elapsedMs = 0;
let lastTick = 0;
let paused = false;
let lastSavedPath = '';

async function loadSources() {
  srcList.innerHTML = '<div class="muted">Đang tải danh sách màn hình…</div>';
  sources = await window.snappod.captureWindowList();
  srcList.innerHTML = '';
  if (!selectedSourceId && sources.length) selectedSourceId = sources[0].id;
  for (const s of sources) {
    const card = document.createElement('button');
    card.className = 'src-card' + (s.id === selectedSourceId ? ' selected' : '');
    const img = document.createElement('img');
    img.src = s.thumbnailDataUrl;
    const label = document.createElement('span');
    label.textContent = `${s.kind === 'screen' ? '🖥 ' : '🪟 '}${s.name}`;
    label.title = s.name;
    card.append(img, label);
    card.onclick = () => {
      regionPayload = null;
      regionBox.style.display = 'none';
      selectedSourceId = s.id;
      srcList.querySelectorAll('.src-card').forEach((el) => el.classList.remove('selected'));
      card.classList.add('selected');
    };
    srcList.append(card);
  }
}

function showSetupUi() {
  recPanel.style.display = 'none';
  doneBox.style.display = 'none';
  srcList.style.display = regionPayload ? 'none' : 'grid';
  regionBox.style.display = regionPayload ? 'flex' : 'none';
  setupOpts.style.display = 'flex';
  setupActions.style.display = 'flex';
}

function pickBestMimeType(): string {
  const list = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return list.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
}

async function startRecording() {
  errMsg.textContent = '';
  const sourceId = regionPayload?.sourceId || selectedSourceId;
  if (!sourceId) {
    errMsg.textContent = 'Hãy chọn màn hình hoặc vùng cần quay.';
    return;
  }

  if (busy) return;
  busy = true;
  const fps = Number(selFps.value) || 30;
  try {
    const videoStream = await (navigator.mediaDevices as any).getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxFrameRate: fps,
        },
      },
    }) as MediaStream;
    activeStreams.push(videoStream);

    let finalVideoTrack = videoStream.getVideoTracks()[0];

    // Nếu người dùng khoanh vùng riêng: cắt trực tiếp bằng Canvas ở tốc độ FPS đã chọn
    if (regionPayload?.crop && regionPayload.displayWidth && regionPayload.displayHeight) {
      const videoEl = document.createElement('video');
      videoEl.srcObject = videoStream;
      videoEl.muted = true;
      await videoEl.play();
      const vw = videoEl.videoWidth || regionPayload.displayWidth;
      const vh = videoEl.videoHeight || regionPayload.displayHeight;
      const sx = vw / regionPayload.displayWidth;
      const sy = vh / regionPayload.displayHeight;
      const cx = Math.max(0, Math.round(regionPayload.crop.x * sx));
      const cy = Math.max(0, Math.round(regionPayload.crop.y * sy));
      // Chẵn kích thước để codec H.264/VP9 tương thích tối đa
      const cw = Math.max(16, Math.round(regionPayload.crop.w * sx) & ~1);
      const ch = Math.max(16, Math.round(regionPayload.crop.h * sy) & ~1);

      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const cctx = canvas.getContext('2d')!;
      const drawFrame = () => {
        if (!paused) cctx.drawImage(videoEl, cx, cy, cw, ch, 0, 0, cw, ch);
      };
      drawFrame();
      cropTimer = window.setInterval(drawFrame, Math.round(1000 / fps));
      const croppedStream = canvas.captureStream(fps);
      activeStreams.push(croppedStream);
      finalVideoTrack = croppedStream.getVideoTracks()[0];
    }

    const tracks: MediaStreamTrack[] = [finalVideoTrack];

    if (chkMic.checked) {
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        activeStreams.push(micStream);
        tracks.push(...micStream.getAudioTracks());
      } catch {
        // Máy không có micro: vẫn tiếp tục quay hình bình thường
      }
    }

    const combined = new MediaStream(tracks);
    const mimeType = pickBestMimeType();
    const session = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 3_500_000 });
    recorder = session;
    let writes = Promise.resolve();
    let failure: Error | undefined;
    let queued = 0;
    session.ondataavailable = ({ data }) => {
      if (!data.size || failure) return;
      queued += data.size;
      if (queued > 32 * 1024 * 1024) {
        failure = new Error('Ổ đĩa ghi quá chậm. Dữ liệu đã ghi nằm trong tệp .part.');
        if (session.state !== 'inactive') session.stop();
        return;
      }
      writes = writes.then(async () => {
        if (!failure) await window.snappod.appendVideo(await data.arrayBuffer(), mimeType);
      }).catch((err) => {
        failure = new Error(String(err));
        if (session.state !== 'inactive') session.stop();
      }).finally(() => { queued -= data.size; });
    };
    session.onstop = async () => {
      recorder = null;
      cleanupStreams();
      recInfo.textContent = 'Đang lưu & đóng gói video…';
      await writes;
      await finishSave(failure);
      busy = false;
    };
    recorder.start(500);

    paused = false;
    elapsedMs = 0;
    lastTick = Date.now();
    recClock.textContent = '00:00';
    recDot.classList.remove('paused');
    btnPause.textContent = '⏸ Tạm dừng';
    recInfo.textContent = regionPayload
      ? `Đang quay: ${regionPayload.sourceName} · ${fps} FPS`
      : `Đang quay màn hình / cửa sổ · ${fps} FPS`;

    srcList.style.display = 'none';
    regionBox.style.display = 'none';
    setupOpts.style.display = 'none';
    setupActions.style.display = 'none';
    doneBox.style.display = 'none';
    recPanel.style.display = 'flex';

    clockTimer = window.setInterval(() => {
      const now = Date.now();
      if (!paused) elapsedMs += now - lastTick;
      lastTick = now;
      recClock.textContent = formatDuration(elapsedMs);
    }, 250);
  } catch (e) {
    busy = false;
    cleanupStreams();
    errMsg.textContent = `Không quay được: ${e instanceof Error ? e.message : String(e)}`;
  }
}

function cleanupStreams() {
  if (cropTimer) { window.clearInterval(cropTimer); cropTimer = undefined; }
  if (clockTimer) { window.clearInterval(clockTimer); clockTimer = undefined; }
  for (const s of activeStreams) {
    for (const t of s.getTracks()) t.stop();
  }
  activeStreams = [];
}

async function finishSave(failure?: Error) {
  try {
    if (failure) {
      await window.snappod.abortVideo();
      throw failure;
    }
    const res = await window.snappod.finishVideo();
    lastSavedPath = res.filePath;
    recPanel.style.display = 'none';
    doneBox.style.display = 'flex';
    const name = res.filePath.split(/[\\/]/).pop() || res.filePath;
    doneMsg.textContent = `✓ Đã lưu video: ${name}${res.convertedMp4 ? ' (MP4 chuẩn gửi Zalo/Teams)' : ''}`;
  } catch (e) {
    showSetupUi();
    errMsg.textContent = `Lưu video lỗi: ${e instanceof Error ? e.message : String(e)}`;
  }
}

$('btn-pick-region').onclick = () => void window.snappod.startRecordRegion();
$('btn-refresh').onclick = () => void loadSources();
$('btn-clear-region').onclick = () => {
  regionPayload = null;
  showSetupUi();
  void loadSources();
};
$('btn-start').onclick = () => void startRecording();
btnPause.onclick = () => {
  if (!recorder || recorder.state === 'inactive') return;
  if (paused) {
    recorder.resume();
    paused = false;
    lastTick = Date.now();
    recDot.classList.remove('paused');
    btnPause.textContent = '⏸ Tạm dừng';
  } else {
    recorder.pause();
    paused = true;
    recDot.classList.add('paused');
    btnPause.textContent = '▶ Tiếp tục';
  }
};
$('btn-stop').onclick = () => {
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
  }
};
$('btn-play').onclick = () => { if (lastSavedPath) void window.snappod.openFile(lastSavedPath); };
$('btn-reveal').onclick = () => { if (lastSavedPath) void window.snappod.revealFile(lastSavedPath); };
$('btn-again').onclick = () => { showSetupUi(); void loadSources(); };

window.snappod.onRecorderInit(async (p) => {
  if (busy) return;
  const s = await window.snappod.getSettings();
  chkMic.checked = s.recordMic;
  selFps.value = String(s.recordFps);
  if (p) {
    regionPayload = p;
    selectedSourceId = p.sourceId;
    regionLabel.textContent = `📐 ${p.sourceName}`;
    showSetupUi();
  } else {
    regionPayload = null;
    showSetupUi();
    await loadSources();
  }
});
