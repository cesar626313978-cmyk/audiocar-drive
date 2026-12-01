import React from 'react';
import { Track } from '../types/audio';
import {
  ShieldCheck,
  Radio,
  Disc,
  Folder,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Volume1,
  Volume2,
  VolumeX,
  Clock
} from 'lucide-react';
import { AudioVisualizer } from './AudioVisualizer';

interface PlayerPanelProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  repeatMode: 'off' | 'all' | 'one';
  shuffle: boolean;
  isOffline: boolean;
  eqBands: { bass: number; mid: number; treble: number };
  hasTeslaSession?: boolean;
  teslaShiftState?: string | null;
  showResumeOverlay?: boolean;
  resumeTime?: number;
  onResumeNow?: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleRepeat: () => void;
  onToggleShuffle: () => void;
  onTeslaVolumeDown?: () => void;
  onTeslaVolumeUp?: () => void;
  onOpenFolders?: () => void;
}

export const PlayerPanel: React.FC<PlayerPanelProps> = ({
  currentTrack,
  isPlaying,
  currentTime,
  duration,
  volume,
  repeatMode,
  shuffle,
  isOffline,
  eqBands,
  hasTeslaSession,
  teslaShiftState,
  showResumeOverlay,
  resumeTime = 0,
  onResumeNow,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onVolumeChange,
  onToggleRepeat,
  onToggleShuffle,
  onTeslaVolumeDown,
  onTeslaVolumeUp,
  onOpenFolders
}) => {
  const formatTime = (sec: number) => {
    if (!sec || isNaN(sec) || !isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const formatEqVal = (val: number) => (val >= 0 ? `+${val}` : `${val}`);
  const remainingTime = Math.max(0, (duration || 0) - (currentTime || 0));
  const volumePercent = Math.round((volume || 0) * 100);

  return (
    <div className="flex flex-col justify-between h-full bg-white dark:bg-[#1C1E22] rounded-2xl border border-[#E2E8F0] dark:border-[#2A2D34] p-3 sm:p-4 lg:p-6 shadow-sm dark:shadow-none relative overflow-hidden transition-colors gap-2 sm:gap-3 lg:gap-4">
      {/* 1. ZONA SUPERIOR: Carátula 48x48px en móvil (96x96px en escritorio) + Metadatos, Título y Carpeta/Artista */}
      <div className="w-full flex items-center justify-between gap-2.5 sm:gap-4">
        <div className="flex items-center gap-2.5 sm:gap-5 min-w-0 flex-1">
          {/* 48x48px (w-12 h-12) on phone, 80x80px on sm, 96x96px on lg */}
          <div className="relative w-12 h-12 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-xl sm:rounded-2xl overflow-hidden bg-[#16181C] border border-[#E2E8F0] dark:border-[#2A2D34] shadow-md shrink-0 flex items-center justify-center">
            <img
              src="https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=400&h=400&fit=crop"
              alt="Carátula"
              referrerPolicy="no-referrer"
              className={`w-full h-full object-cover transition-transform duration-500 ${
                isPlaying ? 'scale-105' : 'scale-100'
              }`}
            />
            <div className="absolute bottom-1 right-1 sm:bottom-1.5 sm:right-1.5 w-4 h-4 sm:w-6 sm:h-6 rounded-full bg-[#3B82F6]/90 backdrop-blur-xs flex items-center justify-center text-white shadow-sm">
              <Disc className={`w-2.5 h-2.5 sm:w-3.5 sm:h-3.5 ${isPlaying ? 'animate-spin-slow' : ''}`} />
            </div>
          </div>

          {/* Left-Aligned Metadata + Track Title + Folder/Artist */}
          <div className="min-w-0 flex-1">
            <div className="hidden sm:flex flex-wrap items-center gap-1.5 sm:gap-2 mb-1">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold uppercase tracking-wider bg-[#DCFCE7] text-[#15803D] border border-[#86EFAC] dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30">
                <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-[#16A34A] dark:bg-emerald-400 animate-pulse"></span>
                TESLA STREAM
              </span>

              {isOffline ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold uppercase tracking-wider bg-[#DCFCE7] text-[#15803D] border border-[#86EFAC] dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30">
                  <ShieldCheck className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  OFFLINE
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold uppercase tracking-wider bg-[#DBEAFE] text-[#1D4ED8] border border-[#93C5FD] dark:bg-[#3B82F6]/15 dark:text-[#4DA8FF] dark:border-[#3B82F6]/30">
                  <Radio className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  CLOUD
                </span>
              )}

              {hasTeslaSession && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] dark:bg-[#16181C] dark:text-[#4DA8FF] dark:border-[#2A2D34]">
                  Fleet API {teslaShiftState ? `[${teslaShiftState}]` : ''}
                </span>
              )}
            </div>

            <h2 className="text-sm sm:text-xl lg:text-2xl font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate leading-tight">
              {currentTrack?.name || 'Selecciona una pista'}
            </h2>
            <p className="text-[11px] sm:text-sm font-medium text-[#475569] dark:text-[#94A3B8] truncate mt-0.5">
              {currentTrack?.album || currentTrack?.artist || 'mimusica · Google Drive'}
            </p>
          </div>
        </div>
      </div>

      {/* 2. ZONA CENTRAL: Espectro de Onda Vertical (h-16 en móvil, h-28 en escritorio) + Barra de Progreso */}
      <div className="w-full my-auto space-y-1.5 sm:space-y-2.5 lg:space-y-3.5 relative">
        {/* Spectrum Box */}
        <div className="w-full bg-[#F8FAFC] dark:bg-[#16181C] border border-[#E2E8F0] dark:border-[#2A2D34] rounded-xl sm:rounded-2xl p-2 sm:p-3 lg:p-4">
          <div className="flex items-center justify-between text-[10px] sm:text-xs mb-1 sm:mb-2 gap-2">
            <span className="font-semibold text-[#475569] dark:text-[#94A3B8] uppercase tracking-wider truncate">
              Espectro de Onda en Tiempo Real
            </span>
            <span className="font-mono font-semibold text-[#3B82F6] dark:text-[#4DA8FF] shrink-0">
              EQ: {formatEqVal(eqBands.bass)}/{formatEqVal(eqBands.mid)}/{formatEqVal(eqBands.treble)} dB
            </span>
          </div>

          <AudioVisualizer isPlaying={isPlaying} />
        </div>

        {/* Interactive Progress Bar directly below visualizer */}
        <div className="w-full flex items-center gap-2 sm:gap-3 px-0.5 sm:px-1">
          <span className="text-[11px] sm:text-xs font-mono font-semibold text-[#475569] dark:text-[#94A3B8] w-9 sm:w-11 text-left shrink-0">
            {formatTime(currentTime)}
          </span>

          <div className="relative flex-1 flex items-center">
            <input
              type="range"
              min={0}
              max={duration || 100}
              value={Math.min(currentTime, duration || 100)}
              onChange={(e) => onSeek(Number(e.target.value))}
              className="w-full h-1.5 sm:h-2 bg-[#E2E8F0] dark:bg-[#16181C] rounded-lg appearance-none cursor-pointer accent-[#3B82F6]"
              aria-label="Progreso de la pista"
            />
          </div>

          <span className="text-[11px] sm:text-xs font-mono font-semibold text-[#475569] dark:text-[#94A3B8] w-10 sm:w-12 text-right shrink-0">
            -{formatTime(remainingTime)}
          </span>
        </div>

        {/* Autoplay-Blocked Session Resume Overlay Card */}
        {showResumeOverlay && currentTrack && (
          <div
            onClick={onResumeNow}
            className="absolute inset-0 z-30 flex items-center justify-center p-3 sm:p-4 bg-white/95 dark:bg-[#1C1E22]/95 backdrop-blur-md rounded-2xl cursor-pointer animate-fade-in"
          >
            <div className="w-full max-w-md bg-white dark:bg-[#16181C] border-2 border-[#93C5FD] dark:border-[#3B82F6] rounded-2xl p-4 sm:p-5 shadow-2xl flex flex-col items-center text-center gap-3 sm:gap-4">
              <div className="flex items-center gap-3 w-full text-left">
                <div className="relative w-12 h-12 sm:w-14 sm:h-14 rounded-xl overflow-hidden bg-[#1C1E22] border border-[#E2E8F0] dark:border-[#2A2D34] shrink-0">
                  <img
                    src="https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=200&h=200&fit=crop"
                    alt="Carátula"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold bg-[#DBEAFE] text-[#1D4ED8] dark:bg-[#3B82F6]/20 dark:text-[#4DA8FF] mb-0.5">
                    <Clock className="w-3 h-3" />
                    Sesión guardada · {formatTime(resumeTime)}
                  </span>
                  <h3 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                    {currentTrack.name}
                  </h3>
                  <p className="text-xs font-medium text-[#475569] dark:text-[#94A3B8] truncate">
                    {currentTrack.album || currentTrack.artist || 'mimusica'}
                  </p>
                </div>
              </div>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onResumeNow) onResumeNow();
                }}
                className="w-full min-h-[44px] sm:min-h-[52px] py-2.5 sm:py-3 px-5 rounded-xl bg-[#3B82F6] hover:bg-blue-500 active:scale-[0.98] text-white font-bold text-sm sm:text-base shadow-lg shadow-[#3B82F6]/30 flex items-center justify-center gap-2 transition-all"
              >
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
                <span>Reanudar ahora ({formatTime(resumeTime)})</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 3. ZONA INFERIOR: Botonera Principal Centrada [Aleatorio] [Anterior] [Play/Pausa] [Siguiente] [Repetir] + Volumen */}
      <div className="w-full space-y-2 lg:space-y-4">
        {/* Centered Transport Controls Row */}
        <div className="w-full flex items-center justify-center gap-2.5 sm:gap-5">
          {/* [Aleatorio] */}
          <button
            onClick={onToggleShuffle}
            className={`w-9 h-9 sm:w-11 sm:h-11 rounded-xl border flex items-center justify-center transition-all active:scale-95 ${
              shuffle
                ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8] dark:bg-[#3B82F6]/20 dark:border-[#4DA8FF]/60 dark:text-[#4DA8FF]'
                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] hover:border-[#93C5FD] dark:bg-[#16181C] dark:border-[#2A2D34] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
            }`}
            title="Modo Aleatorio (Shuffle)"
          >
            <Shuffle className="w-4 h-4" />
          </button>

          {/* [Anterior] */}
          <button
            onClick={onPrev}
            className="w-10 h-10 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-[#F8FAFC] hover:bg-[#EFF6FF] border border-[#E2E8F0] hover:border-[#93C5FD] text-[#0F172A] dark:bg-[#16181C] dark:hover:bg-[#22252B] dark:border-[#2A2D34] dark:text-[#F8FAFC] flex items-center justify-center transition-all active:scale-95"
            title="Anterior"
          >
            <SkipBack className="w-5 h-5 sm:w-6 sm:h-6" />
          </button>

          {/* [Play / Pausa] */}
          <button
            onClick={onTogglePlay}
            className="w-12 h-12 sm:w-[62px] sm:h-[62px] lg:w-[72px] lg:h-[72px] rounded-xl sm:rounded-2xl bg-[#3B82F6] hover:bg-blue-500 text-white shadow-lg shadow-[#3B82F6]/30 flex items-center justify-center transition-all active:scale-95"
            title={isPlaying ? 'Pausar' : 'Reproducir'}
          >
            {isPlaying ? (
              <Pause className="w-6 h-6 sm:w-8 sm:h-8" />
            ) : (
              <Play className="w-6 h-6 sm:w-8 sm:h-8 ml-0.5 fill-current" />
            )}
          </button>

          {/* [Siguiente] */}
          <button
            onClick={onNext}
            className="w-10 h-10 sm:w-12 sm:h-12 lg:w-14 lg:h-14 rounded-xl sm:rounded-2xl bg-[#F8FAFC] hover:bg-[#EFF6FF] border border-[#E2E8F0] hover:border-[#93C5FD] text-[#0F172A] dark:bg-[#16181C] dark:hover:bg-[#22252B] dark:border-[#2A2D34] dark:text-[#F8FAFC] flex items-center justify-center transition-all active:scale-95"
            title="Siguiente"
          >
            <SkipForward className="w-5 h-5 sm:w-6 sm:h-6" />
          </button>

          {/* [Repetir] */}
          <button
            onClick={onToggleRepeat}
            className={`w-9 h-9 sm:w-11 sm:h-11 rounded-xl border relative flex items-center justify-center transition-all active:scale-95 ${
              repeatMode !== 'off'
                ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8] dark:bg-[#3B82F6]/20 dark:border-[#4DA8FF]/60 dark:text-[#4DA8FF]'
                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] hover:border-[#93C5FD] dark:bg-[#16181C] dark:border-[#2A2D34] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
            }`}
            title="Modo Repetición"
          >
            <Repeat className="w-4 h-4" />
            {repeatMode === 'one' && (
              <span className="absolute -top-1 -right-1 w-4 h-4 bg-[#3B82F6] text-[9px] font-bold text-white rounded-full flex items-center justify-center">
                1
              </span>
            )}
          </button>
        </div>

        {/* Bottom Wide Horizontal Volume Bar (shown on sm+ / Tesla / Tablet so phone top player stays at ~44% height) */}
        <div className="hidden sm:flex w-full items-center gap-3 bg-[#F8FAFC] dark:bg-[#16181C] border border-[#E2E8F0] dark:border-[#2A2D34] rounded-xl px-4 py-2.5">
          <button
            onClick={() => onVolumeChange(volume > 0 ? 0 : 0.8)}
            className="text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] transition-colors shrink-0"
            title={volume === 0 ? 'Restaurar volumen' : 'Silenciar'}
          >
            {volume === 0 ? (
              <VolumeX className="w-5 h-5 text-rose-500" />
            ) : volume < 0.5 ? (
              <Volume1 className="w-5 h-5 text-[#3B82F6] dark:text-[#4DA8FF]" />
            ) : (
              <Volume2 className="w-5 h-5 text-[#3B82F6] dark:text-[#4DA8FF]" />
            )}
          </button>

          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="flex-1 h-2 bg-[#E2E8F0] dark:bg-[#2A2D34] rounded-lg appearance-none cursor-pointer accent-[#3B82F6]"
            aria-label="Volumen de reproducción"
          />

          <span className="text-xs font-mono font-bold text-[#0F172A] dark:text-[#F8FAFC] w-10 text-right shrink-0">
            {volumePercent}%
          </span>

          {hasTeslaSession && (
            <div className="flex items-center gap-1.5 pl-2 border-l border-[#E2E8F0] dark:border-[#2A2D34]">
              <button
                onClick={onTeslaVolumeDown}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1C1E22] hover:bg-[#EFF6FF] border border-[#E2E8F0] dark:border-[#2A2D34] text-[#0F172A] dark:text-[#F8FAFC] font-bold text-xs active:scale-95"
                title="Bajar Volumen Coche (Vol -)"
              >
                Vol -
              </button>
              <button
                onClick={onTeslaVolumeUp}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1C1E22] hover:bg-[#EFF6FF] border border-[#E2E8F0] dark:border-[#2A2D34] text-[#0F172A] dark:text-[#F8FAFC] font-bold text-xs active:scale-95"
                title="Subir Volumen Coche (Vol +)"
              >
                Vol +
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
