import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../services/audioEngine';

interface AudioVisualizerProps {
  isPlaying: boolean;
}

const BAR_COUNT = 48;
const FFT_BINS = 128; // fftSize = 256 -> frequencyBinCount = 128

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ isPlaying }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlayingRef = useRef<boolean>(isPlaying);

  // Pixel heights for the 48 vertical bars and their floating white peak-hold indicators
  const barHeightsPxRef = useRef<Float32Array>(new Float32Array(BAR_COUNT).fill(2));
  const peakHeightsPxRef = useRef<Float32Array>(new Float32Array(BAR_COUNT).fill(2));
  // Per-band transient energy state used ONLY if an external stream blocks CORS (sum === 0 while isAudible === true)
  const corsBandEnergyRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const corsTransientStateRef = useRef<{ bassPulse: number; midPulse: number; lastTick: number }>({
    bassPulse: 0,
    midPulse: 0,
    lastTick: 0
  });
  const freqBufferRef = useRef<Uint8Array>(new Uint8Array(FFT_BINS));
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let logicalWidth = canvas.clientWidth || 560;
    let logicalHeight = canvas.clientHeight || 112;

    const updateCanvasResolution = () => {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const rect = canvas.getBoundingClientRect();
      logicalWidth = Math.max(200, rect.width || 560);
      logicalHeight = Math.max(48, rect.height || 112);

      canvas.width = Math.round(logicalWidth * dpr);
      canvas.height = Math.round(logicalHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    updateCanvasResolution();

    const resizeObserver = new ResizeObserver(() => {
      updateCanvasResolution();
      if (!rafIdRef.current) {
        renderFrame();
      }
    });
    resizeObserver.observe(canvas);

    // Draws a vertical bar anchored at the bottom baseline with rounded top corners
    const drawTopRoundedBar = (x: number, y: number, w: number, h: number, radius: number) => {
      if (h <= 0) return;
      const r = Math.min(radius, w / 2, h / 2);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, [r, r, 0, 0]);
      } else {
        ctx.moveTo(x, y + h);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h);
        ctx.closePath();
      }
      ctx.fill();
    };

    const renderFrame = () => {
      if (document.hidden) {
        rafIdRef.current = null;
        return;
      }

      // Strict silence rule: !audio.paused && audio.readyState >= 3 && audio.currentTime > 0 && !isSearchingOrBuffering
      const isAudible = isPlayingRef.current && audioEngine.isAudible();
      const barHeights = barHeightsPxRef.current;
      const peakHeights = peakHeightsPxRef.current;
      const freqData = freqBufferRef.current;
      const maxBarHeight = Math.max(12, logicalHeight - 4);

      if (!isAudible) {
        // Completely flat at the bottom baseline (2px height) with zero movement
        for (let i = 0; i < BAR_COUNT; i++) {
          barHeights[i] = 2;
          peakHeights[i] = 2;
        }
      } else {
        const sum = audioEngine.readFrequencyData(freqData);

        if (sum > 0) {
          // Real logarithmic frequency mapping:
          // Left: sub-bass & kicks (40–150 Hz, bins ~1..3) -> Right: vocals & cymbals (2–12 kHz, bins ~12..68)
          const minBin = 1;
          const maxBin = 68;
          const logRatio = Math.log(maxBin / minBin);

          for (let i = 0; i < BAR_COUNT; i++) {
            const norm = i / (BAR_COUNT - 1);
            // Logarithmic frequency position across the 48 bands
            const exactBin = minBin * Math.exp(norm * logRatio);
            const binLow = Math.min(FFT_BINS - 1, Math.floor(exactBin));
            const binHigh = Math.min(FFT_BINS - 1, Math.ceil(exactBin));
            const frac = exactBin - binLow;

            // Interpolate neighboring FFT bins for smooth 48-bar resolution
            const rawByte = freqData[binLow] * (1 - frac) + freqData[binHigh] * frac;
            const normalizedVal = rawByte / 255;

            // Logarithmic gain curve so both sub-bass (40-150Hz) and highs (2-12kHz) react with real musical dynamism
            const logFreqGain = 1.0 + Math.log10(1 + norm * 9) * 0.58;
            const boosted = Math.min(1, Math.pow(normalizedVal * logFreqGain, 1.08));
            const targetPx = Math.max(2, boosted * maxBarHeight);

            // Fast attack, responsive decay
            if (targetPx >= barHeights[i]) {
              barHeights[i] = barHeights[i] + (targetPx - barHeights[i]) * 0.58;
            } else {
              barHeights[i] = Math.max(2, barHeights[i] + (targetPx - barHeights[i]) * 0.26);
            }

            // Peak hold: rises instantaneously with rhythm hits, falls slowly by gravity (-0.8px per frame)
            if (barHeights[i] >= peakHeights[i]) {
              peakHeights[i] = barHeights[i];
            } else {
              peakHeights[i] = Math.max(2, Math.max(barHeights[i], peakHeights[i] - 0.8));
            }
          }
        } else {
          // ONLY if an external stream blocks CORS (sum === 0 while isAudible === true):
          // Per-band energy modulator driven by bass/mid transients (never a fixed double-mountain sine wave)
          const now = performance.now();
          const tState = corsTransientStateRef.current;
          const corsBands = corsBandEnergyRef.current;

          if (now - tState.lastTick > 110) {
            tState.lastTick = now;
            // Stochastic kick/snare transient impulses
            tState.bassPulse = Math.random() > 0.28 ? 0.55 + Math.random() * 0.42 : tState.bassPulse * 0.65;
            tState.midPulse = Math.random() > 0.32 ? 0.45 + Math.random() * 0.45 : tState.midPulse * 0.7;
          } else {
            tState.bassPulse *= 0.94;
            tState.midPulse *= 0.95;
          }

          for (let i = 0; i < BAR_COUNT; i++) {
            const norm = i / (BAR_COUNT - 1);
            const bassWeight = Math.exp(-norm * 3.2);
            const midWeight = Math.exp(-Math.pow((norm - 0.42) * 3.1, 2));
            const highWeight = Math.pow(norm, 1.4) * 0.65;
            const jitter = (Math.random() - 0.48) * 0.18;

            const targetEnergy = Math.max(
              0.04,
              Math.min(
                0.96,
                bassWeight * tState.bassPulse +
                  midWeight * tState.midPulse +
                  highWeight * (tState.midPulse * 0.7 + Math.random() * 0.25) +
                  jitter
              )
            );
            corsBands[i] = corsBands[i] * 0.74 + targetEnergy * 0.26;
            const targetPx = Math.max(2, corsBands[i] * maxBarHeight);
            barHeights[i] = targetPx;

            if (barHeights[i] >= peakHeights[i]) {
              peakHeights[i] = barHeights[i];
            } else {
              peakHeights[i] = Math.max(2, Math.max(barHeights[i], peakHeights[i] - 0.8));
            }
          }
        }
      }

      ctx.clearRect(0, 0, logicalWidth, logicalHeight);

      const horizontalPadding = 6;
      const availableWidth = logicalWidth - horizontalPadding * 2;
      const step = availableWidth / BAR_COUNT;
      const barWidth = Math.max(2.5, Math.min(6, step * 0.66));

      for (let i = 0; i < BAR_COUNT; i++) {
        const barHeight = Math.max(2, Math.min(maxBarHeight, barHeights[i]));
        const peakHeight = Math.max(2, Math.min(maxBarHeight, peakHeights[i]));
        const x = horizontalPadding + i * step + (step - barWidth) / 2;
        const y = logicalHeight - barHeight;
        const heightRatio = barHeight / maxBarHeight;

        // Vertical blue gradient (#2563EB at base -> #38BDF8 bright cyan at top tip),
        // illuminating slightly toward white-cyan (#E0F2FE) when band exceeds 80% height
        const barGradient = ctx.createLinearGradient(0, logicalHeight, 0, y);
        barGradient.addColorStop(0.0, '#2563EB');
        if (heightRatio > 0.8) {
          barGradient.addColorStop(0.75, '#38BDF8');
          barGradient.addColorStop(1.0, '#E0F2FE');
        } else {
          barGradient.addColorStop(1.0, '#38BDF8');
        }

        ctx.fillStyle = barGradient;
        drawTopRoundedBar(x, y, barWidth, barHeight, Math.min(3, barWidth / 2));

        // Floating white Peak Hold segment (#F8FAFC, 2px tall) right above each bar
        const peakY = !isAudible
          ? logicalHeight - 2
          : Math.max(0, Math.min(logicalHeight - 2, logicalHeight - peakHeight - 2));
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(x, peakY, barWidth, 2);
      }

      if (!isPlayingRef.current && !isAudible) {
        rafIdRef.current = null;
        return;
      }

      rafIdRef.current = requestAnimationFrame(renderFrame);
    };

    const startLoopIfNeeded = () => {
      if (!document.hidden && !rafIdRef.current) {
        rafIdRef.current = requestAnimationFrame(renderFrame);
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (rafIdRef.current) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      } else {
        startLoopIfNeeded();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    startLoopIfNeeded();

    return () => {
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [isPlaying]);

  return (
    <div className="w-full h-16 lg:h-28 [@media(orientation:landscape)_and_(min-width:740px)_and_(min-height:480px)]:h-24 relative flex items-end justify-center">
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        aria-label="Analizador de espectro vertical de 48 barras"
      />
    </div>
  );
};

