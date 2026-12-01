import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../services/audioEngine';

interface AudioVisualizerProps {
  isPlaying: boolean;
}

const BAR_COUNT = 52;
const FFT_BINS = 128;

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ isPlaying }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlayingRef = useRef<boolean>(isPlaying);

  const barValuesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const peakValuesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const peakVelocitiesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const freqBufferRef = useRef<Uint8Array>(new Uint8Array(FFT_BINS));
  const rafIdRef = useRef<number | null>(null);
  const phaseRef = useRef<number>(0);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let logicalWidth = canvas.clientWidth || 560;
    let logicalHeight = canvas.clientHeight || 110;

    const updateCanvasResolution = () => {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const rect = canvas.getBoundingClientRect();
      logicalWidth = Math.max(240, rect.width || 560);
      logicalHeight = Math.max(48, rect.height || 110);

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

    const drawRoundedRect = (x: number, y: number, w: number, h: number, radius: number) => {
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

      const activePlaying = isPlayingRef.current || audioEngine.isAudioPlaying();
      const bars = barValuesRef.current;
      const peaks = peakValuesRef.current;
      const peakVels = peakVelocitiesRef.current;
      const freqData = freqBufferRef.current;

      const hasRealAudioData = activePlaying && audioEngine.getFrequencyData(freqData);
      phaseRef.current += 0.052;
      const t = phaseRef.current;

      let allSettledAtRest = true;

      for (let i = 0; i < BAR_COUNT; i++) {
        const normalizedPos = i / (BAR_COUNT - 1); // 0 to 1 across width
        let targetAmplitude = 0;

        if (activePlaying) {
          if (hasRealAudioData) {
            // Map frequency bins across the 52 vertical bars with bass in center/left, treble on right
            const binIndex = Math.min(
              FFT_BINS - 1,
              Math.floor(Math.pow(normalizedPos, 1.2) * 50) + (i % 2)
            );
            const rawVal = freqData[binIndex] / 255;
            const envelope = 1 - Math.abs(normalizedPos - 0.5) * 0.2;
            targetAmplitude = Math.min(1, Math.pow(rawVal, 1.15) * envelope * 1.1);
          } else {
            // Realistic fallback rhythmic envelope when CORS restricts external streams
            const distCenter = Math.abs(normalizedPos - 0.5);
            const bassPulse = Math.pow(0.5 + 0.5 * Math.sin(t * 1.6), 2.5) * Math.exp(-distCenter * 2.2);
            const midWave = (0.5 + 0.5 * Math.sin(t * 2.4 - normalizedPos * 8 + (i % 3) * 0.4)) * 0.7;
            const highShimmer = (0.5 + 0.5 * Math.cos(t * 4.2 + i * 0.6)) * (0.3 + normalizedPos * 0.5) * 0.5;
            const microMod = 0.88 + 0.12 * Math.sin(t * 0.8 + i * 0.25);

            targetAmplitude = Math.min(
              0.96,
              Math.max(0.04, (bassPulse * 0.6 + midWave * 0.5 + highShimmer * 0.35) * microMod)
            );
          }
        } else {
          targetAmplitude = 0;
        }

        const current = bars[i];
        if (targetAmplitude > current) {
          bars[i] = current + (targetAmplitude - current) * 0.42;
        } else {
          bars[i] = current + (targetAmplitude - current) * 0.15;
        }

        if (bars[i] < 0.003) {
          bars[i] = 0;
        } else {
          allSettledAtRest = false;
        }

        if (bars[i] >= peaks[i]) {
          peaks[i] = bars[i];
          peakVels[i] = 0;
        } else {
          peakVels[i] += 0.0014;
          peaks[i] = Math.max(0, peaks[i] - peakVels[i]);
        }

        if (peaks[i] > 0.005) {
          allSettledAtRest = false;
        } else {
          peaks[i] = 0;
        }
      }

      ctx.clearRect(0, 0, logicalWidth, logicalHeight);

      const horizontalPadding = 10;
      const availableWidth = logicalWidth - horizontalPadding * 2;
      const step = availableWidth / BAR_COUNT;
      const barWidth = Math.max(2.5, Math.min(5.5, step * 0.65));
      const maxHeight = logicalHeight - 8; // leave 8px headroom for peak caps

      // Create vertical gradient spanning the entire container height (0 to logicalHeight)
      // Low (0% - 55%): Cyan (#38BDF8 -> #3B82F6)
      // Mid (55% - 82%): Emerald to Yellow (#10B981 -> #FACC15)
      // High peaks (82% - 100%): Orange to Red (#F97316 -> #EF4444)
      const vertGradient = ctx.createLinearGradient(0, logicalHeight, 0, 0);
      vertGradient.addColorStop(0.0, '#38BDF8');   // Bright Cyan base
      vertGradient.addColorStop(0.45, '#3B82F6');  // Blue mid-low
      vertGradient.addColorStop(0.70, '#10B981');  // Emerald mid
      vertGradient.addColorStop(0.85, '#FACC15');  // Warm Yellow upper-mid
      vertGradient.addColorStop(0.95, '#F97316');  // Orange peak
      vertGradient.addColorStop(1.0, '#EF4444');   // Coral Red crests

      for (let i = 0; i < BAR_COUNT; i++) {
        const amp = bars[i];
        const peakAmp = peaks[i];
        const x = horizontalPadding + i * step + (step - barWidth) / 2;

        const barHeight = Math.max(3, amp * maxHeight);
        const y = logicalHeight - barHeight;

        // Draw vertical bar growing upwards from bottom baseline
        ctx.fillStyle = vertGradient;
        if (amp > 0.7) {
          ctx.shadowColor = 'rgba(249, 115, 22, 0.45)';
          ctx.shadowBlur = 6 * amp;
        } else {
          ctx.shadowBlur = 0;
        }

        drawRoundedRect(x, y, barWidth, barHeight, 3);

        // Peak-hold floating cap (2px line dropping with gravity)
        if (peakAmp > 0.05) {
          ctx.shadowBlur = 0;
          const peakHeight = Math.max(3, peakAmp * maxHeight);
          const peakY = logicalHeight - peakHeight - 3.5;
          const capHeight = 2.2;
          const capAlpha = Math.min(0.95, 0.4 + peakAmp * 0.6);

          ctx.fillStyle = peakAmp > 0.8 ? `rgba(239, 68, 68, ${capAlpha})` : `rgba(56, 189, 248, ${capAlpha})`;
          drawRoundedRect(x, Math.max(2, peakY), barWidth, capHeight, 1);
        }
      }

      ctx.shadowBlur = 0;

      if (!activePlaying && allSettledAtRest) {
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
    <div className="w-full h-20 lg:h-28 [@media(max-height:700px)]:h-16 relative flex items-end justify-center">
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        aria-label="Analizador de espectro vertical clásico tipo Hi-Fi"
      />
    </div>
  );
};
