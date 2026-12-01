import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../services/audioEngine';

interface AudioVisualizerProps {
  isPlaying: boolean;
}

const BAR_COUNT = 48;
const FFT_BINS = 128;

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ isPlaying }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlayingRef = useRef<boolean>(isPlaying);

  const barValuesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const peakValuesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const peakVelocitiesRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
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

    const drawRoundedBar = (x: number, y: number, w: number, h: number, radius: number) => {
      if (h <= 0) return;
      const r = Math.min(radius, w / 2, h / 2);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, [r, r, r, r]);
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

      const isAudible = isPlayingRef.current && audioEngine.isAudioPlaying();
      const bars = barValuesRef.current;
      const peaks = peakValuesRef.current;
      const peakVels = peakVelocitiesRef.current;
      const freqData = freqBufferRef.current;

      const hasRealAudioData = isAudible && audioEngine.getFrequencyData(freqData);
      let allSettledAtRest = true;

      for (let i = 0; i < BAR_COUNT; i++) {
        if (!isAudible || !hasRealAudioData) {
          // Strict lock when paused, downloading, or silent: keep completely still at bottom (2px)
          bars[i] = 0;
          peaks[i] = 0;
          peakVels[i] = 0;
        } else {
          const normalizedPos = i / (BAR_COUNT - 1);
          const binIndex = Math.min(
            FFT_BINS - 1,
            Math.floor(Math.pow(normalizedPos, 1.18) * 52) + (i % 2)
          );
          const rawVal = freqData[binIndex] / 255;
          const eqBoost = 1 + normalizedPos * 0.45;
          const targetAmplitude = Math.min(1, Math.pow(rawVal * eqBoost, 1.12));

          const current = bars[i];
          if (targetAmplitude > current) {
            bars[i] = current + (targetAmplitude - current) * 0.44;
          } else {
            bars[i] = current + (targetAmplitude - current) * 0.18;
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
            peakVels[i] += 0.0016;
            peaks[i] = Math.max(0, peaks[i] - peakVels[i]);
          }

          if (peaks[i] > 0.005) {
            allSettledAtRest = false;
          } else {
            peaks[i] = 0;
          }
        }
      }

      ctx.clearRect(0, 0, logicalWidth, logicalHeight);

      const horizontalPadding = 6;
      const availableWidth = logicalWidth - horizontalPadding * 2;
      const step = availableWidth / BAR_COUNT;
      const barWidth = Math.max(2.5, Math.min(6, step * 0.66));
      const maxBarHeight = Math.max(12, logicalHeight - 6);

      // Vertical Blue Gradient (#2563EB at bottom -> #38BDF8 at top)
      const blueGradient = ctx.createLinearGradient(0, logicalHeight, 0, 0);
      blueGradient.addColorStop(0.0, '#2563EB');
      blueGradient.addColorStop(0.55, '#3B82F6');
      blueGradient.addColorStop(1.0, '#38BDF8');

      for (let i = 0; i < BAR_COUNT; i++) {
        const amp = bars[i];
        const peakAmp = peaks[i];
        const x = horizontalPadding + i * step + (step - barWidth) / 2;

        // Minimum 2px resting baseline height anchored at the bottom
        const barHeight = !isAudible || amp <= 0.003 ? 2 : Math.max(2, amp * maxBarHeight);
        const y = logicalHeight - barHeight;

        ctx.fillStyle = blueGradient;
        drawRoundedBar(x, y, barWidth, barHeight, Math.min(3, barWidth / 2));

        // White floating peak-hold segment (2px height) falling with gravity when audible
        if (isAudible && peakAmp > 0.02) {
          const peakHeight = Math.max(2, peakAmp * maxBarHeight);
          const peakY = Math.max(1, logicalHeight - peakHeight - 3.5);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
          drawRoundedBar(x, peakY, barWidth, 2, 1);
        }
      }

      if (!isAudible && allSettledAtRest) {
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
