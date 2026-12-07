export function createHunterMusic({ panel, title, filterControl, cutoffReadout, volumeControl, muteButton, playButton, progressControl, timeReadout, status }) {
  const storageKey = "lcb.hunter-music";
  const settings = { filter: 0, volume: 65, muted: false };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const key of ["filter", "volume"]) {
      if (Number.isFinite(saved?.[key])) settings[key] = Math.min(100, Math.max(0, saved[key]));
    }
    settings.muted = saved?.muted === true;
  } catch { /* optional browser storage */ }

  let context;
  let lowpass;
  let selectedTrack;
  let current;
  let playing = false;

  function updateControls() {
    const cutoff = (context?.sampleRate ?? 48000) * .49;
    const frequency = cutoff * (150 / cutoff) ** (settings.filter / 100);
    filterControl.value = settings.filter;
    const cutoffLabel = settings.filter ? `${Math.round(frequency)} Hz` : "原声";
    cutoffReadout.textContent = cutoffLabel;
    filterControl.setAttribute("aria-valuetext", cutoffLabel);
    volumeControl.value = settings.volume;
    volumeControl.setAttribute("aria-valuetext", `${settings.volume}%`);
    muteButton.setAttribute("aria-pressed", String(settings.muted));
    const muteLabel = settings.muted ? "恢复音量" : "静音";
    muteButton.setAttribute("aria-label", muteLabel);
    muteButton.title = muteLabel;
    if (current) {
      current.media.volume = (settings.volume / 100) ** 2;
      current.media.muted = settings.muted;
    }
    if (lowpass) lowpass.frequency.setTargetAtTime(frequency, context.currentTime, .02);
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  }

  function syncProgress(media = current?.media) {
    const duration = Number(media?.duration);
    const currentTime = Number(media?.currentTime) || 0;
    const available = Number.isFinite(duration) && duration > 0;
    progressControl.disabled = !available;
    if (available && document.activeElement !== progressControl) {
      progressControl.value = String(Math.round(currentTime / duration * Number(progressControl.max)));
    }
    timeReadout.value = `${formatTime(currentTime)} / ${formatTime(available ? duration : 0)}`;
    timeReadout.textContent = timeReadout.value;
  }

  function saveSettings() {
    updateControls();
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* optional browser storage */ }
  }

  async function enableFilter() {
    const playback = current;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!playing || !settings.filter || !AudioContextClass) return;
    try {
      if (!context) {
        context = new AudioContextClass();
        lowpass = context.createBiquadFilter();
        lowpass.type = "lowpass";
        lowpass.Q.value = -3;
        lowpass.connect(context.destination);
      }
      if (context.state !== "running") await context.resume();
      if (current !== playback || !playing || !settings.filter || playback.source || context.state !== "running") return;
      updateControls();
      playback.source = context.createMediaElementSource(playback.media);
      playback.source.connect(lowpass);
    } catch (error) {
      console.warn("背景音乐低通滤波器无法启动", error);
    }
  }

  function setBuffering(value) {
    status.textContent = value ? "正在缓冲音乐…" : "";
    if (value) playButton.setAttribute("aria-busy", "true");
    else playButton.removeAttribute("aria-busy");
  }

  function stop() {
    const playback = current;
    current = null;
    playing = false;
    playButton.setAttribute("aria-pressed", "false");
    playButton.setAttribute("aria-label", "播放音乐");
    playButton.title = "播放音乐";
    syncProgress(null);
    setBuffering(false);
    if (!playback) return;
    playback.media.pause();
    playback.source?.disconnect();
    playback.media.removeAttribute("src");
    playback.media.load();
  }

  function showPlaybackError(playback, error) {
    if (current !== playback) return;
    stop();
    status.textContent = error?.name === "NotAllowedError"
      ? "浏览器阻止了音乐播放。请允许本站播放声音后重试。"
      : "音乐加载失败，请重试。";
    console.warn("背景音乐播放失败", error);
  }

  function select(track, { restart = false } = {}) {
    panel.hidden = !track;
    if (track && title.textContent !== track.title) title.textContent = track.title;
    if (restart || track?.key !== selectedTrack?.key || track?.intro !== selectedTrack?.intro || track?.loop !== selectedTrack?.loop) {
      stop();
    }
    selectedTrack = track;
  }

  function playMedia(playback) {
    setBuffering(true);
    playback.media.play().catch((error) => {
      if (playing && error.name !== "AbortError") showPlaybackError(playback, error);
    });
  }

  function createPlayback(track) {
    const media = new Audio();
    const playback = { media, source: null };
    media.addEventListener("waiting", () => {
      if (current === playback && playing && !media.paused) setBuffering(true);
    });
    media.addEventListener("playing", () => {
      if (current === playback && playing && !media.paused) setBuffering(false);
    });
    media.addEventListener("error", () => showPlaybackError(playback, media.error));
    for (const event of ["timeupdate", "loadedmetadata", "durationchange", "ended"]) {
      media.addEventListener(event, () => { if (current === playback) syncProgress(media); });
    }
    media.addEventListener("ended", () => {
      if (current !== playback || media.loop) return;
      // Reuse the media element that was started by the user's click.
      media.loop = true;
      media.src = track.loop;
      if (playing) playMedia(playback);
    });
    media.loop = !track.intro;
    media.src = track.intro || track.loop;
    return playback;
  }

  filterControl.addEventListener("input", () => {
    settings.filter = filterControl.valueAsNumber;
    saveSettings();
    enableFilter();
  });
  volumeControl.addEventListener("input", () => { settings.volume = volumeControl.valueAsNumber; saveSettings(); });
  muteButton.addEventListener("click", () => { settings.muted = !settings.muted; saveSettings(); });
  progressControl.addEventListener("input", () => {
    const duration = Number(current?.media.duration);
    if (!Number.isFinite(duration) || duration <= 0) return;
    current.media.currentTime = Number(progressControl.value) / Number(progressControl.max) * duration;
    syncProgress(current.media);
  });
  playButton.addEventListener("click", () => {
    if (!selectedTrack) return;
    if (playing) {
      playing = false;
      current.media.pause();
      playButton.setAttribute("aria-pressed", "false");
      playButton.setAttribute("aria-label", "播放音乐");
      playButton.title = "播放音乐";
      setBuffering(false);
      return;
    }
    current ??= createPlayback(selectedTrack);
    playing = true;
    playButton.setAttribute("aria-pressed", "true");
    playButton.setAttribute("aria-label", "暂停音乐");
    playButton.title = "暂停音乐";
    updateControls();
    playMedia(current);
    enableFilter();
  });

  filterControl.addEventListener("dblclick", () => { settings.filter = 0; saveSettings(); });
  updateControls();
  syncProgress(null);
  return { select, stop };
}
