// Synchronized local fandub audio track controller attached to a <video> element.
(function () {
  if (window.CRPlusFandub) return;

  const SUPPORTED_EXT_RE = /\.(mp3|m4a|opus|ogg|wav)$/i;
  const DRIFT_THRESHOLD_SEC = 0.12;

  function isSupportedAudioFile(fileOrName) {
    const name = typeof fileOrName === 'string' ? fileOrName : fileOrName?.name || '';
    return SUPPORTED_EXT_RE.test(name);
  }

  function createController(videoOrOpts) {
    const video = videoOrOpts && videoOrOpts.tagName === 'VIDEO' ? videoOrOpts : videoOrOpts?.video;
    const onStateChange = typeof videoOrOpts?.onStateChange === 'function' ? videoOrOpts.onStateChange : null;
    if (!video) {
      throw new Error('CRPlusFandub.createController requires a <video> element');
    }

    const audio = new Audio();
    audio.preload = 'auto';

    let objectUrl = null;
    let filename = '';
    let loaded = false;
    let active = false;
    let offsetSec = 0;
    let savedVideoMuted = false;
    let hasSavedMuted = false;
    let internalMuteGuard = false;
    let disposed = false;

    function notify() {
      if (onStateChange) {
        try {
          onStateChange(getState());
        } catch {
          // ignore listener errors
        }
      }
    }

    function setVideoMutedInternal(muted) {
      internalMuteGuard = true;
      try {
        video.muted = Boolean(muted);
      } finally {
        internalMuteGuard = false;
      }
    }

    function computeTargetTime() {
      const raw = (Number(video.currentTime) || 0) + offsetSec;
      if (raw < 0) return 0;
      if (Number.isFinite(audio.duration) && audio.duration > 0 && raw > audio.duration) {
        return audio.duration;
      }
      return raw;
    }

    function isInAudioRange() {
      const raw = (Number(video.currentTime) || 0) + offsetSec;
      if (raw < 0) return false;
      if (Number.isFinite(audio.duration) && audio.duration > 0 && raw >= audio.duration) {
        return false;
      }
      return true;
    }

    function snapAudioTime(force) {
      if (!active || !loaded || audio.readyState < 1) return;
      const target = computeTargetTime();
      if (force || Math.abs(audio.currentTime - target) > DRIFT_THRESHOLD_SEC) {
        try {
          audio.currentTime = target;
        } catch {
          // ignore seek errors while media is still loading
        }
      }
    }

    function syncPlaybackState() {
      if (!active || !loaded) return;
      audio.playbackRate = video.playbackRate || 1;
      audio.volume = typeof video.volume === 'number' ? video.volume : 1;

      if (video.paused || video.ended || !isInAudioRange()) {
        if (!audio.paused) audio.pause();
        return;
      }

      snapAudioTime(false);
      if (audio.paused) {
        audio.play().catch(() => {});
      }
    }

    // --- Video event handlers ---

    function onVideoPlay() {
      if (!active || !loaded) return;
      snapAudioTime(false);
      syncPlaybackState();
    }

    function onVideoPause() {
      if (!active) return;
      if (!audio.paused) audio.pause();
    }

    function onVideoWaiting() {
      if (!active) return;
      if (!audio.paused) audio.pause();
    }

    function onVideoPlaying() {
      if (!active || !loaded) return;
      snapAudioTime(false);
      syncPlaybackState();
    }

    function onVideoSeeked() {
      if (!active || !loaded) return;
      snapAudioTime(true);
      syncPlaybackState();
    }

    function onVideoRateChange() {
      if (!active) return;
      audio.playbackRate = video.playbackRate || 1;
    }

    function onVideoVolumeChange() {
      if (!active) return;
      audio.volume = typeof video.volume === 'number' ? video.volume : 1;
      // Keep original video muted while fandub is active.
      if (!internalMuteGuard && !video.muted) {
        setVideoMutedInternal(true);
      }
    }

    function onVideoTimeUpdate() {
      if (!active || !loaded) return;
      if (!isInAudioRange()) {
        if (!audio.paused) audio.pause();
        return;
      }
      snapAudioTime(false);
      if (!video.paused && !video.ended && audio.paused && audio.readyState >= 2) {
        audio.play().catch(() => {});
      }
    }

    function onAudioLoadedMetadata() {
      if (!active || !loaded) return;
      snapAudioTime(true);
      syncPlaybackState();
      notify();
    }

    video.addEventListener('play', onVideoPlay);
    video.addEventListener('pause', onVideoPause);
    video.addEventListener('waiting', onVideoWaiting);
    video.addEventListener('playing', onVideoPlaying);
    video.addEventListener('seeked', onVideoSeeked);
    video.addEventListener('ratechange', onVideoRateChange);
    video.addEventListener('volumechange', onVideoVolumeChange);
    video.addEventListener('timeupdate', onVideoTimeUpdate);
    audio.addEventListener('loadedmetadata', onAudioLoadedMetadata);

    function revokeCurrentUrl() {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    }

    function activate() {
      if (disposed || !loaded) return false;
      if (!active) {
        savedVideoMuted = Boolean(video.muted);
        hasSavedMuted = true;
        active = true;
        setVideoMutedInternal(true);
      }
      audio.volume = typeof video.volume === 'number' ? video.volume : 1;
      audio.playbackRate = video.playbackRate || 1;
      snapAudioTime(true);
      syncPlaybackState();
      notify();
      return true;
    }

    function loadFile(file) {
      if (disposed || !file || !isSupportedAudioFile(file)) {
        return { ok: false, error: 'Unsupported audio format' };
      }

      revokeCurrentUrl();
      objectUrl = URL.createObjectURL(file);
      filename = file.name || 'fandub';
      loaded = true;

      audio.pause();
      audio.src = objectUrl;
      audio.load();

      activate();
      return { ok: true, state: getState() };
    }

    function setOffset(sec) {
      const next = Number(sec);
      offsetSec = Number.isFinite(next) ? Math.round(next * 100) / 100 : 0;
      if (active && loaded) {
        snapAudioTime(true);
        syncPlaybackState();
      }
      notify();
      return offsetSec;
    }

    function disable() {
      if (!active) return;
      active = false;
      audio.pause();
      if (hasSavedMuted) {
        setVideoMutedInternal(savedVideoMuted);
        hasSavedMuted = false;
      }
      notify();
    }

    function dispose() {
      if (disposed) return;
      disable();
      disposed = true;
      loaded = false;
      filename = '';
      revokeCurrentUrl();
      audio.removeAttribute('src');
      audio.load();

      video.removeEventListener('play', onVideoPlay);
      video.removeEventListener('pause', onVideoPause);
      video.removeEventListener('waiting', onVideoWaiting);
      video.removeEventListener('playing', onVideoPlaying);
      video.removeEventListener('seeked', onVideoSeeked);
      video.removeEventListener('ratechange', onVideoRateChange);
      video.removeEventListener('volumechange', onVideoVolumeChange);
      video.removeEventListener('timeupdate', onVideoTimeUpdate);
      audio.removeEventListener('loadedmetadata', onAudioLoadedMetadata);
    }

    function getState() {
      return {
        active,
        loaded,
        filename,
        offsetSec,
        readyState: audio.readyState,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0
      };
    }

    return {
      loadFile,
      enable: activate,
      setOffset,
      disable,
      dispose,
      getState
    };
  }

  window.CRPlusFandub = {
    createController,
    isSupportedAudioFile
  };
})();
