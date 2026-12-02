import { Track, AudioSettings } from '../types/audio';
import { AudioCacheDB } from './db';
import { GoogleDriveService } from './drive';

const TRACK_GAIN_STORAGE_KEY = 'audiocar_track_gain_v1';
const TARGET_RMS = 0.16;
const MIN_AUTO_GAIN = 0.55;
const MAX_AUTO_GAIN = 1.85;

export class AudioEngine {
  private audio: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private autoGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;

  private keepAliveOsc: OscillatorNode | null = null;
  private keepAliveGain: GainNode | null = null;
  private wakeLock: any = null;

  // Auto-Gain (RMS volume normalization) state and persistent localStorage cache
  private agcEnabled: boolean = true;
  private trackGainMap: Record<string, number> = {};
  private pendingGainCalculations: Set<string> = new Set();

  // Atomic request counter & AbortController to prevent track overlap on rapid skips
  private playRequestId: number = 0;
  private currentAbortController: AbortController | null = null;
  private prewarmAbortController: AbortController | null = null;
  private activeTrack: Track | null = null;
  private currentBlobUrl: string | null = null;
  private userIntendedPlaying: boolean = false;
  private isSearchingOrBuffering: boolean = false;
  private earlyTransitionTriggered: boolean = false;
  private watchdogInterval: any = null;

  // In-memory Map of ready-to-use Blob URLs so track transitions while minimized need zero network/async wait
  private memoryBlobUrls: Map<string, { blobUrl: string; fromCache: boolean }> = new Map();
  private nextPreparedTrack: {
    track: Track;
    queueIndex: number;
    blobUrl: string | null;
    fromCache: boolean;
  } | null = null;

  private onTimeUpdateCallback: ((time: number, duration: number) => void) | null = null;
  private onTrackEndCallback: (() => void) | null = null;
  private onStateChangeCallback: ((isPlaying: boolean) => void) | null = null;
  private onPrevTrackCallback: (() => void) | null = null;
  private onNextTrackCallback: (() => void) | null = null;
  private onPlayActionCallback: (() => void) | null = null;
  private onPauseActionCallback: (() => void) | null = null;
  private onAutoAdvanceTrackCallback:
    | ((track: Track, queueIndex: number, isOffline: boolean) => void)
    | null = null;
  private onTrackPlayingCallback: ((track: Track) => void) | null = null;
  private mediaSessionHandlersRegistered: boolean = false;

  private positionStateInterval: any = null;

  constructor() {
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.audio.dataset.engine = 'audiocar-drive-primary';
    this.loadTrackGainCache();
    this.setupListeners();
    this.setupVisibilityAndWakeLockListeners();
    this.registerExclusiveMediaSessionHandlers();
    this.startAntiFreezeWatchdog();
  }

  private loadTrackGainCache() {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(TRACK_GAIN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.trackGainMap = parsed;
        }
      }
    } catch {
      this.trackGainMap = {};
    }
  }

  private persistTrackGainCache() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(TRACK_GAIN_STORAGE_KEY, JSON.stringify(this.trackGainMap));
    } catch {
      // ignore storage quota errors
    }
  }

  private setupVisibilityAndWakeLockListeners() {
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', () => {
      if (!this.userIntendedPlaying) return;

      // Keep audio context and silent bridge alive whether entering or leaving minimized state
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      this.startAudioFocusKeepAlive();
      this.enforceTeslaExclusiveMediaSessionPlaying();

      if (!document.hidden) {
        this.acquireWakeLock();
      }
    });
  }

  private startAntiFreezeWatchdog() {
    if (this.watchdogInterval) clearInterval(this.watchdogInterval);
    this.watchdogInterval = setInterval(async () => {
      if (!this.userIntendedPlaying) {
        // Even while paused, keep MediaSession metadata, action handlers, and 'paused' state alive
        // so the Tesla steering wheel left scroll wheel can resume at any time without losing focus
        if (this.activeTrack && 'mediaSession' in navigator) {
          try {
            if (!navigator.mediaSession.metadata) {
              this.updateMediaSessionMetadata(this.activeTrack);
            }
            navigator.mediaSession.playbackState = 'paused';
            this.registerExclusiveMediaSessionHandlers(true);
          } catch {
            // ignore
          }
        }
        return;
      }

      // 1. Resume Web Audio context if Chromium attempted to suspend it
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }

      // 2. Ensure sub-audible oscillator keep-alive and WakeLock remain active
      this.startAudioFocusKeepAlive();
      await this.acquireWakeLock();

      // 3. Re-assert MediaSession playing state to Tesla OS media daemon
      this.enforceTeslaExclusiveMediaSessionPlaying();

      // 4. Recover immediately if the browser paused <audio> autonomously (without user pause)
      if (this.audio.paused && !this.audio.ended && this.audio.src && !this.isSearchingOrBuffering) {
        this.playWithBackgroundRetry(this.playRequestId).catch(() => {
          if (this.onPlayActionCallback) {
            this.onPlayActionCallback();
          }
        });
      }
    }, 25000);
  }

  public getCurrentRequestId(): number {
    return this.playRequestId;
  }

  /**
   * Stores a Blob URL in the in-memory Map with bounded LRU eviction so RAM stays clean
   * while guaranteeing instant synchronous access for the active and upcoming tracks.
   */
  private storeMemoryBlobUrl(trackId: string, blobUrl: string, fromCache: boolean) {
    const existing = this.memoryBlobUrls.get(trackId);
    if (existing && existing.blobUrl !== blobUrl && existing.blobUrl !== this.currentBlobUrl) {
      URL.revokeObjectURL(existing.blobUrl);
    }
    this.memoryBlobUrls.delete(trackId);
    this.memoryBlobUrls.set(trackId, { blobUrl, fromCache });

    // Keep up to 10 pre-created Blob URLs in RAM
    if (this.memoryBlobUrls.size > 10) {
      for (const [oldTrackId, entry] of this.memoryBlobUrls.entries()) {
        if (
          oldTrackId !== this.activeTrack?.id &&
          oldTrackId !== this.nextPreparedTrack?.track.id &&
          entry.blobUrl !== this.currentBlobUrl
        ) {
          URL.revokeObjectURL(entry.blobUrl);
          this.memoryBlobUrls.delete(oldTrackId);
          break;
        }
      }
    }
  }

  /**
   * Strict silence rule check: true only when audio is actively playing, buffered (readyState >= 3),
   * advancing (currentTime > 0), and not searching or buffering.
   */
  public isAudible(): boolean {
    return (
      !this.audio.paused &&
      this.audio.readyState >= 3 &&
      this.audio.currentTime > 0 &&
      !this.isSearchingOrBuffering
    );
  }

  /**
   * Reads real-time FFT frequency data from AnalyserNode into dataArray and returns the total energy sum.
   */
  public readFrequencyData(targetBuffer: Uint8Array): number {
    if (!this.isAudible() || !this.analyser || !this.audioCtx) {
      targetBuffer.fill(0);
      return 0;
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    try {
      this.analyser.getByteFrequencyData(targetBuffer as Uint8Array<ArrayBuffer>);
      let sum = 0;
      for (let i = 0; i < targetBuffer.length; i++) {
        sum += targetBuffer[i];
      }
      return sum;
    } catch {
      targetBuffer.fill(0);
      return 0;
    }
  }

  /**
   * Safely retrieves real-time frequency data from the Web Audio AnalyserNode.
   * Returns true if real non-zero frequency energy is present, or false if unavailable/silent/CORS-restricted.
   */
  public getFrequencyData(targetBuffer: Uint8Array): boolean {
    return this.readFrequencyData(targetBuffer) > 0;
  }

  public isAudioPlaying(): boolean {
    return this.isAudible();
  }

  public hasLoadedSourceFor(trackId: string): boolean {
    return Boolean(this.audio.src && this.activeTrack?.id === trackId && this.audio.readyState >= 1);
  }

  /**
   * Stops and cleans up any stray <audio> elements or previous radio streams in the DOM/window
   * so that only our single AudioEngine instance ever plays.
   */
  public stopAllOtherAudioSources() {
    try {
      const allAudios = document.querySelectorAll('audio');
      allAudios.forEach((el) => {
        if (el !== this.audio && el.dataset.engine !== 'audiocar-drive-primary') {
          el.pause();
          el.removeAttribute('src');
          el.load();
        }
      });

      const win = window as any;
      if (win.__audiocarRadioAudio && win.__audiocarRadioAudio !== this.audio) {
        try {
          win.__audiocarRadioAudio.pause();
          win.__audiocarRadioAudio.removeAttribute('src');
          win.__audiocarRadioAudio.load();
        } catch {
          // ignore
        }
      }
    } catch (e) {
      console.warn('Error cleaning external audio elements:', e);
    }
  }

  /**
   * Acquires Screen/System WakeLock so the automotive browser never throttles background timers or audio buffers
   */
  private async acquireWakeLock() {
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && (!this.wakeLock || this.wakeLock.released)) {
      try {
        this.wakeLock = await (navigator as any).wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
          if (this.userIntendedPlaying && typeof document !== 'undefined' && !document.hidden) {
            this.acquireWakeLock();
          }
        });
      } catch {
        // WakeLock not permitted or unsupported while hidden
      }
    }
  }

  /**
   * Silent continuity bridge (Web Audio Keep-Alive) with gain.value = 0.0001 connected to audioCtx.destination.
   * Prevents Tesla Chromium from suspending the audio process of the minimized tab during track transitions.
   */
  private startAudioFocusKeepAlive() {
    if (!this.audioCtx) return;
    if (this.keepAliveOsc && this.keepAliveGain) {
      try {
        this.keepAliveGain.gain.setValueAtTime(0.0001, this.audioCtx.currentTime);
      } catch {
        this.keepAliveGain.gain.value = 0.0001;
      }
      return;
    }
    try {
      this.keepAliveOsc = this.audioCtx.createOscillator();
      this.keepAliveGain = this.audioCtx.createGain();
      this.keepAliveOsc.type = 'sine';
      this.keepAliveOsc.frequency.value = 20;
      this.keepAliveGain.gain.value = 0.0001;
      this.keepAliveOsc.connect(this.keepAliveGain);
      this.keepAliveGain.connect(this.audioCtx.destination);
      this.keepAliveOsc.start();
    } catch (e) {
      console.warn('Keep-alive oscillator failed:', e);
    }
  }

  private stopAudioFocusKeepAlive() {
    if (this.keepAliveOsc) {
      try {
        this.keepAliveOsc.stop();
        this.keepAliveOsc.disconnect();
      } catch {
        // ignore
      }
      this.keepAliveOsc = null;
    }
    if (this.keepAliveGain) {
      try {
        this.keepAliveGain.disconnect();
      } catch {
        // ignore
      }
      this.keepAliveGain = null;
    }
  }

  private initWebAudio() {
    if (this.audioCtx) return;
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioCtx = new AudioContextClass();

      const source = this.audioCtx.createMediaElementSource(this.audio);
      this.gainNode = this.audioCtx.createGain();

      // 3-Band Cabin Equalizer filters
      this.bassFilter = this.audioCtx.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 250;

      this.midFilter = this.audioCtx.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1500;
      this.midFilter.Q.value = 1;

      this.trebleFilter = this.audioCtx.createBiquadFilter();
      this.trebleFilter.type = 'highshelf';
      this.trebleFilter.frequency.value = 4000;

      // 1. autoGainNode (GainNode): adjusts per-track base gain between 0.55x and 1.85x
      this.autoGainNode = this.audioCtx.createGain();
      this.autoGainNode.gain.value = 1.0;

      // 2. compressorNode (DynamicsCompressorNode): gentle cabin leveler & anti-clipping limiter
      this.compressorNode = this.audioCtx.createDynamicsCompressor();
      this.applyCompressorParams();

      // Real-time AnalyserNode (fftSize = 256, smoothingTimeConstant = 0.75) connected to destination
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.75;

      source
        .connect(this.gainNode)
        .connect(this.bassFilter)
        .connect(this.midFilter)
        .connect(this.trebleFilter)
        .connect(this.autoGainNode)
        .connect(this.compressorNode)
        .connect(this.analyser)
        .connect(this.audioCtx.destination);

      if (this.activeTrack) {
        this.applyTrackAutoGain(this.activeTrack.id);
      }

      this.startAudioFocusKeepAlive();
    } catch (e) {
      console.warn('Web Audio API initialization deferred or failed:', e);
    }
  }

  private applyCompressorParams() {
    if (!this.compressorNode || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    if (this.agcEnabled) {
      this.compressorNode.threshold.setValueAtTime(-18, now);
      this.compressorNode.knee.setValueAtTime(18, now);
      this.compressorNode.ratio.setValueAtTime(4, now);
      this.compressorNode.attack.setValueAtTime(0.005, now);
      this.compressorNode.release.setValueAtTime(0.25, now);
    } else {
      this.compressorNode.threshold.setValueAtTime(0, now);
      this.compressorNode.knee.setValueAtTime(0, now);
      this.compressorNode.ratio.setValueAtTime(1, now);
      this.compressorNode.attack.setValueAtTime(0.005, now);
      this.compressorNode.release.setValueAtTime(0.25, now);
    }
  }

  /**
   * Smoothly applies the cached (or default 1.0x) Auto-Gain factor for `trackId` in 0 ms via setTargetAtTime.
   */
  private applyTrackAutoGain(trackId: string | null) {
    if (!this.autoGainNode || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    if (!this.agcEnabled || !trackId) {
      this.autoGainNode.gain.setTargetAtTime(1.0, now, 0.08);
      return;
    }
    const cachedFactor = this.trackGainMap[trackId];
    const targetGain =
      cachedFactor !== undefined
        ? Math.min(MAX_AUTO_GAIN, Math.max(MIN_AUTO_GAIN, cachedFactor))
        : 1.0;
    this.autoGainNode.gain.setTargetAtTime(targetGain, now, 0.08);
  }

  /**
   * Non-blocking background RMS calculation over the first ~20 seconds of a track's Blob using OfflineAudioContext.
   * Computes correction factor for targetRMS = 0.16 (clamped 0.55x..1.85x), caches it in localStorage
   * ('audiocar_track_gain_v1') for 0 ms instant application on subsequent plays, and applies smoothly to autoGainNode.
   */
  private ensureTrackAutoGainCalculated(trackId: string, blob: Blob) {
    if (this.trackGainMap[trackId] !== undefined || this.pendingGainCalculations.has(trackId)) {
      if (this.activeTrack?.id === trackId) {
        this.applyTrackAutoGain(trackId);
      }
      return;
    }

    this.pendingGainCalculations.add(trackId);

    setTimeout(async () => {
      try {
        const OfflineCtxClass =
          window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
        if (!OfflineCtxClass) return;

        // Decode a ~950 KB slice (~25-30s of compressed audio) first; fall back to full blob if container requires it
        const sliceBytes = Math.min(blob.size, 950 * 1024);
        const partialBlob = blob.slice(0, sliceBytes);
        let audioBuffer: AudioBuffer | null = null;

        try {
          const arrayBuf = await partialBlob.arrayBuffer();
          const offlineCtx = new OfflineCtxClass(1, 1, 22050);
          audioBuffer = await offlineCtx.decodeAudioData(arrayBuf);
        } catch {
          // Container format (e.g. MP4/FLAC) needed full buffer header/atoms
          const fullBuf = await blob.slice(0, Math.min(blob.size, 5 * 1024 * 1024)).arrayBuffer();
          const offlineCtx = new OfflineCtxClass(1, 1, 22050);
          audioBuffer = await offlineCtx.decodeAudioData(fullBuf);
        }

        if (!audioBuffer) return;

        const sampleRate = audioBuffer.sampleRate || 22050;
        const maxSamples = Math.min(audioBuffer.length, Math.floor(sampleRate * 20));
        if (maxSamples <= 0) return;

        const ch0 = audioBuffer.getChannelData(0);
        const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;

        let sumSquares = 0;
        let count = 0;
        const step = 16; // Sample every 16th frame for sub-3ms CPU overhead

        for (let i = 0; i < maxSamples; i += step) {
          const sample = 0.5 * (ch0[i] + ch1[i]);
          const abs = Math.abs(sample);
          // Skip leading/digital silence (< 0.002) so silent intros don't artificially inflate gain
          if (abs > 0.002) {
            sumSquares += sample * sample;
            count++;
          }
        }

        const rms = count > 32 ? Math.sqrt(sumSquares / count) : TARGET_RMS;
        const rawFactor = rms > 0.005 ? TARGET_RMS / rms : 1.0;
        const clampedGain = Math.min(
          MAX_AUTO_GAIN,
          Math.max(MIN_AUTO_GAIN, Number(rawFactor.toFixed(3)))
        );

        this.trackGainMap[trackId] = clampedGain;
        this.persistTrackGainCache();

        if (this.activeTrack?.id === trackId) {
          this.applyTrackAutoGain(trackId);
        }
      } catch {
        // If audio decoding fails for any reason, default safely to 1.0x
      } finally {
        this.pendingGainCalculations.delete(trackId);
      }
    }, 20);
  }

  private enforceTeslaExclusiveMediaSessionPlaying() {
    if (!('mediaSession' in navigator)) return;
    if (this.activeTrack) {
      this.updateMediaSessionMetadata(this.activeTrack);
    }
    this.registerExclusiveMediaSessionHandlers();
    try {
      navigator.mediaSession.playbackState = 'playing';
    } catch {
      // ignore
    }
  }

  /**
   * Executes audio.play() on the single <audio> instance with automatic background retries
   * at 150ms and 400ms after ensuring audioCtx.resume().
   */
  private playWithBackgroundRetry(requestId = this.playRequestId): Promise<void> {
    this.initWebAudio();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    this.startAudioFocusKeepAlive();

    const attemptPlay = async (delayMs: number) => {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      if (requestId !== this.playRequestId || !this.userIntendedPlaying) return;
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }
      this.startAudioFocusKeepAlive();
      await this.audio.play();
      this.isSearchingOrBuffering = false;
      this.enforceTeslaExclusiveMediaSessionPlaying();
    };

    return attemptPlay(0).catch(() => {
      return attemptPlay(150).catch(() => {
        return attemptPlay(400);
      });
    });
  }

  /**
   * Checks whether the current track is within 0.35 seconds of finishing and triggers
   * an immediate synchronous transition on the same <audio> element without any network await.
   */
  private checkEarlyTrackTransition() {
    if (!this.userIntendedPlaying || this.earlyTransitionTriggered || this.audio.paused) {
      return;
    }
    const duration = this.audio.duration;
    const currentTime = this.audio.currentTime;
    if (
      duration > 1.5 &&
      isFinite(duration) &&
      currentTime > 0.5 &&
      duration - currentTime <= 0.35 &&
      duration - currentTime >= 0
    ) {
      this.triggerSeamlessNextTrackTransition();
    }
  }

  /**
   * Immediately assigns the pre-loaded Blob URL to the same <audio> element and calls audio.play()
   * in the same synchronous thread without intermediate network awaits or MediaSession pauses.
   */
  private triggerSeamlessNextTrackTransition() {
    if (this.earlyTransitionTriggered) return;
    this.earlyTransitionTriggered = true;
    this.userIntendedPlaying = true;
    this.isSearchingOrBuffering = false;
    this.startAudioFocusKeepAlive();

    const prepared = this.nextPreparedTrack;
    const memoryEntry = prepared ? this.memoryBlobUrls.get(prepared.track.id) : null;
    const readyBlobUrl = prepared?.blobUrl || memoryEntry?.blobUrl || null;
    const fromCache = prepared?.fromCache ?? memoryEntry?.fromCache ?? true;

    if (prepared && readyBlobUrl) {
      const nextTrack = prepared.track;
      const nextIndex = prepared.queueIndex;
      const requestId = ++this.playRequestId;

      if (this.currentAbortController) {
        this.currentAbortController.abort();
        this.currentAbortController = null;
      }

      this.activeTrack = nextTrack;
      this.currentBlobUrl = readyBlobUrl;

      // Never change MediaSession playbackState to 'paused' or 'none': update metadata and keep 'playing'
      this.updateMediaSessionMetadata(nextTrack);
      this.enforceTeslaExclusiveMediaSessionPlaying();

      // Synchronously assign pre-loaded Blob URL on the exact same <audio> element and call play()
      this.audio.src = readyBlobUrl;
      this.audio.currentTime = 0;
      if (this.gainNode) {
        this.gainNode.gain.value = 1;
      }
      this.applyTrackAutoGain(nextTrack.id);

      // Reset earlyTransitionTriggered once the new track starts advancing
      this.earlyTransitionTriggered = false;

      this.playWithBackgroundRetry(requestId).catch((err) => {
        console.warn('Background seamless play retry warning:', err);
      });

      this.startPositionStateTracker();

      if (this.onAutoAdvanceTrackCallback) {
        this.onAutoAdvanceTrackCallback(nextTrack, nextIndex, fromCache);
      }
      return;
    }

    // Fallback if nextPreparedTrack wasn't ready in RAM yet (e.g. still downloading or end of non-repeating queue)
    this.earlyTransitionTriggered = false;
    this.enforceTeslaExclusiveMediaSessionPlaying();
    if (this.onTrackEndCallback) {
      this.onTrackEndCallback();
    }
  }

  private setupListeners() {
    this.audio.addEventListener('timeupdate', () => {
      if (this.audio.readyState >= 3 && !this.audio.paused) {
        this.isSearchingOrBuffering = false;
      }
      this.checkEarlyTrackTransition();
      if (this.onTimeUpdateCallback) {
        this.onTimeUpdateCallback(this.audio.currentTime, this.audio.duration || 0);
      }
    });

    this.audio.addEventListener('play', () => {
      this.userIntendedPlaying = true;
      this.startAudioFocusKeepAlive();
      this.acquireWakeLock();
      this.enforceTeslaExclusiveMediaSessionPlaying();
      if (this.onStateChangeCallback) {
        this.onStateChangeCallback(true);
      }
    });

    this.audio.addEventListener('playing', () => {
      this.userIntendedPlaying = true;
      this.isSearchingOrBuffering = false;
      this.earlyTransitionTriggered = false;
      this.startAudioFocusKeepAlive();
      this.acquireWakeLock();
      this.enforceTeslaExclusiveMediaSessionPlaying();
      if (this.onStateChangeCallback) {
        this.onStateChangeCallback(true);
      }
      if (this.activeTrack && this.onTrackPlayingCallback) {
        this.onTrackPlayingCallback(this.activeTrack);
      }
    });

    this.audio.addEventListener('canplay', () => {
      this.isSearchingOrBuffering = false;
    });

    this.audio.addEventListener('canplaythrough', () => {
      this.isSearchingOrBuffering = false;
    });

    this.audio.addEventListener('seeked', () => {
      this.isSearchingOrBuffering = false;
    });

    this.audio.addEventListener('seeking', () => {
      this.isSearchingOrBuffering = true;
    });

    this.audio.addEventListener('pause', () => {
      this.isSearchingOrBuffering = false;
      // During automatic track transitions or while userIntendedPlaying is true, NEVER drop MediaSession to 'paused'
      if (this.userIntendedPlaying) {
        this.enforceTeslaExclusiveMediaSessionPlaying();
        return;
      }
      if ('mediaSession' in navigator) {
        try {
          if (this.activeTrack && !navigator.mediaSession.metadata) {
            this.updateMediaSessionMetadata(this.activeTrack);
          }
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // ignore
        }
      }
      if (this.onStateChangeCallback) {
        this.onStateChangeCallback(false);
      }
    });

    this.audio.addEventListener('ended', () => {
      this.isSearchingOrBuffering = false;
      // Keep MediaSession 'playing' continuously during track transition
      if (this.userIntendedPlaying) {
        this.enforceTeslaExclusiveMediaSessionPlaying();
      }
      this.triggerSeamlessNextTrackTransition();
    });

    this.audio.addEventListener('stalled', () => {
      this.isSearchingOrBuffering = true;
      if (this.userIntendedPlaying && this.audio.src) {
        this.playWithBackgroundRetry(this.playRequestId).catch(() => {});
      }
    });

    this.audio.addEventListener('waiting', () => {
      this.isSearchingOrBuffering = true;
      if (this.userIntendedPlaying && this.audio.src) {
        this.startAudioFocusKeepAlive();
      }
    });
  }

  public setCallbacks(
    onTimeUpdate: (time: number, duration: number) => void,
    onTrackEnd: () => void,
    onStateChange: (isPlaying: boolean) => void,
    onPrevTrack?: () => void,
    onNextTrack?: () => void,
    onPlayAction?: () => void,
    onPauseAction?: () => void,
    onAutoAdvanceTrack?: (track: Track, queueIndex: number, isOffline: boolean) => void,
    onTrackPlaying?: (track: Track) => void
  ) {
    this.onTimeUpdateCallback = onTimeUpdate;
    this.onTrackEndCallback = onTrackEnd;
    this.onStateChangeCallback = onStateChange;
    if (onPrevTrack) this.onPrevTrackCallback = onPrevTrack;
    if (onNextTrack) this.onNextTrackCallback = onNextTrack;
    if (onPlayAction) this.onPlayActionCallback = onPlayAction;
    if (onPauseAction) this.onPauseActionCallback = onPauseAction;
    if (onAutoAdvanceTrack) this.onAutoAdvanceTrackCallback = onAutoAdvanceTrack;
    if (onTrackPlaying) this.onTrackPlayingCallback = onTrackPlaying;
    this.registerExclusiveMediaSessionHandlers(true);
  }

  public registerExclusiveMediaSessionHandlers(force = false) {
    if (!('mediaSession' in navigator)) return;
    if (this.mediaSessionHandlersRegistered && !force) return;

    try {
      const handlePauseOrStop = () => {
        if (this.onPauseActionCallback) {
          this.onPauseActionCallback();
        } else {
          this.pausePlaybackPreservingSession();
        }
      };

      const handlePlay = () => {
        if ('mediaSession' in navigator) {
          try {
            if (this.activeTrack) {
              this.updateMediaSessionMetadata(this.activeTrack);
            }
            navigator.mediaSession.playbackState = 'playing';
          } catch {
            // ignore
          }
        }
        if (this.onPlayActionCallback) {
          this.onPlayActionCallback();
        } else {
          this.resumeOrReloadActiveTrack();
        }
      };

      navigator.mediaSession.setActionHandler('play', handlePlay);
      navigator.mediaSession.setActionHandler('pause', handlePauseOrStop);
      navigator.mediaSession.setActionHandler('stop', handlePauseOrStop);

      navigator.mediaSession.setActionHandler('previoustrack', () => {
        if (this.onPrevTrackCallback) this.onPrevTrackCallback();
      });

      navigator.mediaSession.setActionHandler('nexttrack', () => {
        if (this.onNextTrackCallback) this.onNextTrackCallback();
      });

      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details.seekTime !== undefined) {
          this.seek(details.seekTime);
        }
      });

      this.mediaSessionHandlersRegistered = true;
    } catch (e) {
      console.warn('MediaSession handler registration error:', e);
    }
  }

  public updateSettings(settings: AudioSettings) {
    this.agcEnabled = settings.agcEnabled;
    if (!this.audioCtx) return;

    this.applyCompressorParams();
    this.applyTrackAutoGain(this.activeTrack?.id || null);

    if (this.bassFilter) this.bassFilter.gain.value = settings.eqBands.bass;
    if (this.midFilter) this.midFilter.gain.value = settings.eqBands.mid;
    if (this.trebleFilter) this.trebleFilter.gain.value = settings.eqBands.treble;
  }

  private async resolveTrackBlob(
    track: Track,
    token: string | null,
    signal?: AbortSignal,
    cacheOnly = false
  ): Promise<{ blobUrl: string; fromCache: boolean } | null> {
    // 1. Check in-memory Map of pre-created Blob URLs first (zero async wait if already in RAM)
    const memoryCached = this.memoryBlobUrls.get(track.id);
    if (memoryCached) {
      return { blobUrl: memoryCached.blobUrl, fromCache: true };
    }

    // 2. Check IndexedDB audio cache
    let blob = await AudioCacheDB.getBlob(track.id);
    if (blob) {
      const blobUrl = URL.createObjectURL(blob);
      this.storeMemoryBlobUrl(track.id, blobUrl, true);
      // Calculate RMS in background if not yet cached in localStorage ('audiocar_track_gain_v1')
      this.ensureTrackAutoGainCalculated(track.id, blob);
      return { blobUrl, fromCache: true };
    }

    if (cacheOnly || !token) {
      return null;
    }

    // 3. Download from Google Drive, persist to IndexedDB, and store ready Blob URL in RAM Map
    blob = await GoogleDriveService.fetchAudioBlobWithRetry(track, token, signal);
    if (signal?.aborted) {
      throw new DOMException('Track download aborted', 'AbortError');
    }
    await AudioCacheDB.saveBlob(track.id, blob);
    const blobUrl = URL.createObjectURL(blob);
    this.storeMemoryBlobUrl(track.id, blobUrl, false);
    // Calculate RMS in background over first ~20s and save to localStorage ('audiocar_track_gain_v1')
    this.ensureTrackAutoGainCalculated(track.id, blob);
    return { blobUrl, fromCache: false };
  }

  /**
   * Anti-overlapping track playback with atomic requestId and AbortController.
   * Reuses the single <audio> element and uses pre-cached RAM Blob URLs synchronously when available.
   */
  public async playTrack(
    track: Track,
    token: string | null,
    settings: AudioSettings,
    initialSeekTime = 0
  ): Promise<{ isOffline: boolean }> {
    const requestId = ++this.playRequestId;

    // 1. Abort any previous in-flight foreground Drive download immediately
    if (this.currentAbortController) {
      this.currentAbortController.abort();
    }
    const abortController = new AbortController();
    this.currentAbortController = abortController;

    // 2. Keep userIntendedPlaying = true BEFORE pausing old track so MediaSession never drops to 'paused'
    this.userIntendedPlaying = true;
    this.earlyTransitionTriggered = false;
    this.agcEnabled = settings.agcEnabled;
    this.stopAllOtherAudioSources();
    this.activeTrack = track;
    this.acquireWakeLock();

    this.initWebAudio();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    this.startAudioFocusKeepAlive();
    this.applyCompressorParams();
    this.applyTrackAutoGain(track.id);

    // Update MediaSession metadata immediately and keep playbackState = 'playing'
    this.updateMediaSessionMetadata(track);
    this.enforceTeslaExclusiveMediaSessionPlaying();

    // Fast path: if the track's Blob URL is already pre-loaded in RAM Map, assign src and play() synchronously!
    const ramReady = this.memoryBlobUrls.get(track.id);
    if (ramReady) {
      this.isSearchingOrBuffering = false;
      this.currentBlobUrl = ramReady.blobUrl;
      this.audio.src = ramReady.blobUrl;
      this.audio.currentTime = initialSeekTime > 0 ? initialSeekTime : 0;
      this.applyTrackAutoGain(track.id);

      if (this.gainNode && this.audioCtx) {
        if (settings.crossfadeSeconds > 0) {
          const now = this.audioCtx.currentTime;
          this.gainNode.gain.setValueAtTime(0.15, now);
          this.gainNode.gain.linearRampToValueAtTime(1, now + Math.min(settings.crossfadeSeconds, 3));
        } else {
          this.gainNode.gain.value = 1;
        }
      }

      await this.playWithBackgroundRetry(requestId);
      this.startPositionStateTracker();
      return { isOffline: true };
    }

    // Slow path: track not yet in RAM Map (needs IndexedDB read or Google Drive fetch)
    this.isSearchingOrBuffering = true;
    this.audio.pause();
    this.audio.currentTime = 0;

    try {
      const resolved = await this.resolveTrackBlob(track, token, abortController.signal, false);

      // 3. Atomic guard: if another track was requested while this blob was loading, discard it
      if (requestId !== this.playRequestId || abortController.signal.aborted || !resolved) {
        return { isOffline: false };
      }

      this.currentBlobUrl = resolved.blobUrl;
      this.audio.src = resolved.blobUrl;
      if (initialSeekTime > 0) {
        this.audio.currentTime = initialSeekTime;
      } else {
        this.audio.currentTime = 0;
      }
      this.applyTrackAutoGain(track.id);

      if (this.gainNode && this.audioCtx) {
        if (settings.crossfadeSeconds > 0) {
          const now = this.audioCtx.currentTime;
          this.gainNode.gain.setValueAtTime(0.15, now);
          this.gainNode.gain.linearRampToValueAtTime(1, now + Math.min(settings.crossfadeSeconds, 3));
        } else {
          this.gainNode.gain.value = 1;
        }
      }

      await this.playWithBackgroundRetry(requestId);
      this.isSearchingOrBuffering = false;

      // Re-verify atomic request ID after async play() resolves
      if (requestId !== this.playRequestId) {
        this.audio.pause();
        return { isOffline: resolved.fromCache };
      }

      this.enforceTeslaExclusiveMediaSessionPlaying();
      this.startPositionStateTracker();
      return { isOffline: resolved.fromCache };
    } catch (err: any) {
      if (requestId === this.playRequestId) {
        this.isSearchingOrBuffering = false;
      }
      if (err?.name === 'AbortError' || requestId !== this.playRequestId) {
        return { isOffline: false };
      }
      console.error('Playback error:', err);
      throw err;
    }
  }

  /**
   * Restores a saved track session (from IndexedDB immediately or from network when token is ready)
   * at the exact saved second `seekTime`, and attempts automatic playback if `wasPlaying === true`.
   */
  public async restoreTrackFromSession(
    track: Track,
    seekTime: number,
    wasPlaying: boolean,
    token: string | null,
    settings: AudioSettings,
    cacheOnly = false
  ): Promise<{ restored: boolean; playing: boolean; autoplayBlocked: boolean; isOffline: boolean }> {
    const requestId = ++this.playRequestId;

    if (this.currentAbortController) {
      this.currentAbortController.abort();
    }
    const abortController = new AbortController();
    this.currentAbortController = abortController;

    this.agcEnabled = settings.agcEnabled;
    this.stopAllOtherAudioSources();
    this.audio.pause();

    this.activeTrack = track;
    this.updateMediaSessionMetadata(track);
    this.registerExclusiveMediaSessionHandlers();

    try {
      const resolved = await this.resolveTrackBlob(track, token, abortController.signal, cacheOnly);
      if (!resolved) {
        return { restored: false, playing: false, autoplayBlocked: false, isOffline: false };
      }

      if (requestId !== this.playRequestId || abortController.signal.aborted) {
        return { restored: false, playing: false, autoplayBlocked: false, isOffline: resolved.fromCache };
      }

      this.currentBlobUrl = resolved.blobUrl;
      this.audio.src = resolved.blobUrl;

      // Apply exact saved second as soon as metadata loads or immediately
      const applySavedTime = () => {
        if (seekTime > 0 && (!this.audio.duration || seekTime < this.audio.duration)) {
          try {
            this.audio.currentTime = seekTime;
          } catch {
            // ignore
          }
        }
      };

      if (this.audio.readyState >= 1) {
        applySavedTime();
      } else {
        this.audio.addEventListener('loadedmetadata', applySavedTime, { once: true });
      }

      if (!wasPlaying) {
        return { restored: true, playing: false, autoplayBlocked: false, isOffline: resolved.fromCache };
      }

      // Attempt automatic playback
      try {
        this.userIntendedPlaying = true;
        this.initWebAudio();
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
          await this.audioCtx.resume().catch(() => {});
        }
        this.applyCompressorParams();
        this.applyTrackAutoGain(track.id);
        applySavedTime();
        await this.audio.play();

        if (requestId !== this.playRequestId) {
          this.audio.pause();
          return { restored: true, playing: false, autoplayBlocked: false, isOffline: resolved.fromCache };
        }

        if (this.gainNode) {
          this.gainNode.gain.value = 1;
        }
        this.startAudioFocusKeepAlive();
        this.acquireWakeLock();
        this.enforceTeslaExclusiveMediaSessionPlaying();
        this.startPositionStateTracker();
        return { restored: true, playing: true, autoplayBlocked: false, isOffline: resolved.fromCache };
      } catch (playErr: any) {
        // Chromium blocked autoplay without user interaction (NotAllowedError)
        this.userIntendedPlaying = false;
        console.warn('Autoplay blocked by browser policy, awaiting user gesture:', playErr?.name);
        return { restored: true, playing: false, autoplayBlocked: true, isOffline: resolved.fromCache };
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { restored: false, playing: false, autoplayBlocked: false, isOffline: false };
      }
      console.warn('Session track restore deferred:', err);
      return { restored: false, playing: false, autoplayBlocked: false, isOffline: false };
    }
  }

  /**
   * Resumes a pre-loaded session track immediately upon the user's first touch/click.
   */
  public async resumeRestoredSession(
    track: Track,
    seekTime: number,
    token: string | null,
    settings: AudioSettings
  ): Promise<boolean> {
    this.userIntendedPlaying = true;
    this.stopAllOtherAudioSources();
    this.initWebAudio();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => {});
    }
    this.startAudioFocusKeepAlive();
    this.acquireWakeLock();

    if (this.audio.src && this.activeTrack?.id === track.id) {
      try {
        if (seekTime > 0 && Math.abs(this.audio.currentTime - seekTime) > 2) {
          this.audio.currentTime = seekTime;
        }
        await this.playWithBackgroundRetry(this.playRequestId);
        this.enforceTeslaExclusiveMediaSessionPlaying();
        this.startPositionStateTracker();
        return true;
      } catch {
        // Fall through to full playTrack
      }
    }

    await this.playTrack(track, token, settings, seekTime);
    return true;
  }

  public pausePlaybackPreservingSession(trackFallback?: Track | null) {
    this.userIntendedPlaying = false;
    if (trackFallback && !this.activeTrack) {
      this.activeTrack = trackFallback;
    }
    this.audio.pause();
    // Keep silent Web Audio bridge active even while paused so Tesla Chromium never drops media focus
    this.startAudioFocusKeepAlive();

    if ('mediaSession' in navigator) {
      try {
        if (this.activeTrack) {
          this.updateMediaSessionMetadata(this.activeTrack);
        }
        navigator.mediaSession.playbackState = 'paused';
        if (
          'setPositionState' in navigator.mediaSession &&
          !isNaN(this.audio.duration) &&
          this.audio.duration > 0
        ) {
          navigator.mediaSession.setPositionState({
            duration: this.audio.duration,
            playbackRate: this.audio.playbackRate || 1,
            position: Math.min(this.audio.currentTime, this.audio.duration)
          });
        }
        this.registerExclusiveMediaSessionHandlers(true);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Immediate steering-wheel / MediaSession play resume:
   * 1. Awaits audioCtx.resume() if suspended
   * 2. Reactivates the silent keep-alive oscillator (gain = 0.0001)
   * 3. Immediately invokes audio.play() on the single <audio> instance
   */
  public async resumeImmediateFromSteeringWheel(): Promise<boolean> {
    this.userIntendedPlaying = true;
    this.stopAllOtherAudioSources();
    this.initWebAudio();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => {});
    }
    this.startAudioFocusKeepAlive();
    this.acquireWakeLock();
    this.enforceTeslaExclusiveMediaSessionPlaying();

    if (this.audio.src) {
      try {
        await this.audio.play();
        this.isSearchingOrBuffering = false;
        this.enforceTeslaExclusiveMediaSessionPlaying();
        this.startPositionStateTracker();
        return true;
      } catch {
        try {
          await this.playWithBackgroundRetry(this.playRequestId);
          this.startPositionStateTracker();
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  public resumeOrReloadActiveTrack(): boolean {
    this.userIntendedPlaying = true;
    this.stopAllOtherAudioSources();
    this.initWebAudio();
    this.startAudioFocusKeepAlive();
    this.acquireWakeLock();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    this.enforceTeslaExclusiveMediaSessionPlaying();

    if (this.audio.src) {
      this.resumeImmediateFromSteeringWheel().catch(() => {
        if (this.onPlayActionCallback) {
          this.onPlayActionCallback();
        }
      });
      return true;
    } else if (this.onPlayActionCallback) {
      this.onPlayActionCallback();
      return true;
    }
    return false;
  }

  public togglePlayPause(): boolean {
    this.stopAllOtherAudioSources();
    if (this.audio.paused) {
      return this.resumeOrReloadActiveTrack();
    } else {
      this.pausePlaybackPreservingSession();
      return false;
    }
  }

  public stopAndCleanup() {
    this.userIntendedPlaying = false;
    this.earlyTransitionTriggered = false;
    this.playRequestId++;
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    if (this.prewarmAbortController) {
      this.prewarmAbortController.abort();
      this.prewarmAbortController = null;
    }
    this.stopAudioFocusKeepAlive();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.currentBlobUrl = null;
    this.nextPreparedTrack = null;
    for (const entry of this.memoryBlobUrls.values()) {
      URL.revokeObjectURL(entry.blobUrl);
    }
    this.memoryBlobUrls.clear();
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch {
        // ignore
      }
    }
  }

  public seek(time: number) {
    if (!isNaN(time) && isFinite(time)) {
      this.earlyTransitionTriggered = false;
      this.audio.currentTime = time;
    }
  }

  public getCurrentTime(): number {
    return this.audio.currentTime || 0;
  }

  public setVolume(vol: number) {
    this.audio.volume = vol;
  }

  /**
   * Mandatory in-memory pre-download of the exact next track in the queue (respecting Shuffle or Folder order).
   * Ensures `nextPreparedTrack` has its local `Blob URL` ready in RAM before the current song finishes.
   */
  public async prepareNextTrackInQueue(
    nextTrack: Track | null,
    nextQueueIndex: number,
    token: string | null,
    tracks: Track[] = [],
    currentIndex = 0,
    bufferAheadCount = 2
  ) {
    if (!nextTrack) {
      this.nextPreparedTrack = null;
      return;
    }

    // If already in RAM Map, bind it immediately with zero async delay
    const existingRam = this.memoryBlobUrls.get(nextTrack.id);
    if (existingRam) {
      this.nextPreparedTrack = {
        track: nextTrack,
        queueIndex: nextQueueIndex,
        blobUrl: existingRam.blobUrl,
        fromCache: true
      };
    } else {
      this.nextPreparedTrack = {
        track: nextTrack,
        queueIndex: nextQueueIndex,
        blobUrl: null,
        fromCache: false
      };

      try {
        const resolved = await this.resolveTrackBlob(nextTrack, token, undefined, !token);
        if (resolved && this.nextPreparedTrack?.track.id === nextTrack.id) {
          this.nextPreparedTrack = {
            track: nextTrack,
            queueIndex: nextQueueIndex,
            blobUrl: resolved.blobUrl,
            fromCache: resolved.fromCache
          };
        }
      } catch (e) {
        console.warn('Pre-download of exact next track failed:', nextTrack.name, e);
      }
    }

    // Also pre-warm additional upcoming tracks in background into IndexedDB + RAM Map
    if (tracks.length > 1) {
      await this.prewarmNextTracks(tracks, currentIndex, token, bufferAheadCount);
    }
  }

  public async prewarmNextTracks(tracks: Track[], currentIndex: number, token: string | null, count = 2) {
    if (tracks.length === 0) return;
    const limit = Math.max(1, Math.min(count, 3));
    for (let i = 1; i <= limit; i++) {
      const candidate = tracks[(currentIndex + i) % tracks.length];
      if (candidate && !this.memoryBlobUrls.has(candidate.id)) {
        try {
          await this.resolveTrackBlob(candidate, token, undefined, !token);
        } catch {
          // ignore background prewarm failure
        }
      }
    }
  }

  private updateMediaSessionMetadata(track: Track) {
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.name,
          artist: track.artist || 'Google Drive Music',
          album: track.album || 'AudioCar Drive',
          artwork: [
            {
              src: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=512&h=512&fit=crop',
              sizes: '512x512',
              type: 'image/jpeg'
            }
          ]
        });
      } catch {
        // ignore
      }
    }
  }

  private startPositionStateTracker() {
    if (this.positionStateInterval) clearInterval(this.positionStateInterval);
    this.positionStateInterval = setInterval(() => {
      // Also check 0.35s early transition every 250ms in case Chromium throttles timeupdate while minimized
      this.checkEarlyTrackTransition();

      if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession) {
        if (!this.audio.paused && !isNaN(this.audio.duration) && this.audio.duration > 0) {
          try {
            navigator.mediaSession.setPositionState({
              duration: this.audio.duration,
              playbackRate: this.audio.playbackRate,
              position: Math.min(this.audio.currentTime, this.audio.duration)
            });
          } catch {
            // ignore
          }
        }
      }
    }, 250);
  }
}

export const audioEngine = new AudioEngine();
