import React, { useState, useEffect, useMemo } from 'react';
import { PlaylistFolder, Track } from '../types/audio';
import {
  Folder,
  FolderOpen,
  Music,
  Search,
  Download,
  CheckCircle2,
  ChevronRight,
  ArrowUp,
  Home,
  Play,
  Shuffle,
  LayoutGrid,
  List,
  X,
  Disc
} from 'lucide-react';

interface FolderExplorerProps {
  library: PlaylistFolder;
  currentTrack: Track | null;
  isPlaying: boolean;
  shuffle?: boolean;
  selectedFolderId?: string;
  onFolderChange?: (folderId: string, folderName: string) => void;
  onSelectTrack: (track: Track, allTracks: Track[], enableShuffle?: boolean) => void;
  onDownloadTrack: (track: Track) => void;
  downloadedTrackIds: Set<string>;
  onSwitchToPlayer?: () => void;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const WindowsFolderIcon: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 7C3 5.89543 3.89543 5 5 5H9.58579C10.1162 5 10.6235 5.21071 11 5.58579L12.4142 7H19C20.1046 7 21 7.89543 21 9V17C21 18.1046 20.1046 19 19 19H5C3.89543 19 3 18.1046 3 17V7Z" fill="#D97706"/>
    <path d="M3 9C3 8.44772 3.44772 8 4 8H20C20.5523 8 21 8.44772 21 9V18C21 18.5523 20.5523 19 20 19H4C3.44772 19 3 18.5523 3 18V9Z" fill="url(#winFolderGrad)"/>
    <path d="M3 9.5H21" stroke="rgba(255,255,255,0.35)" strokeWidth="1"/>
    <defs>
      <linearGradient id="winFolderGrad" x1="12" y1="8" x2="12" y2="19" gradientUnits="userSpaceOnUse">
        <stop stopColor="#FCD34D"/>
        <stop offset="1" stopColor="#F59E0B"/>
      </linearGradient>
    </defs>
  </svg>
);

export const FolderExplorer: React.FC<FolderExplorerProps> = ({
  library,
  currentTrack,
  isPlaying,
  shuffle,
  selectedFolderId,
  onFolderChange,
  onSelectTrack,
  onDownloadTrack,
  downloadedTrackIds,
  onSwitchToPlayer
}) => {
  const [currentFolderId, setCurrentFolderId] = useState<string>(selectedFolderId || library.id);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<'explorer' | 'all-tracks'>('explorer');
  const [folderDisplayStyle, setFolderDisplayStyle] = useState<'list' | 'grid'>('list');

  const findFolderPath = (
    node: PlaylistFolder,
    targetId: string,
    path: PlaylistFolder[] = []
  ): PlaylistFolder[] | null => {
    const nextPath = [...path, node];
    if (node.id === targetId) return nextPath;
    if (node.subfolders) {
      for (const sub of node.subfolders) {
        const res = findFolderPath(sub, targetId, nextPath);
        if (res) return res;
      }
    }
    return null;
  };

  useEffect(() => {
    if (selectedFolderId && findFolderPath(library, selectedFolderId)) {
      setCurrentFolderId(selectedFolderId);
    } else if (!findFolderPath(library, currentFolderId)) {
      setCurrentFolderId(library.id);
    }
  }, [library, selectedFolderId]);

  const breadcrumbPath = useMemo(() => {
    return findFolderPath(library, currentFolderId) || [library];
  }, [library, currentFolderId]);

  const activeFolder = breadcrumbPath[breadcrumbPath.length - 1] || library;
  const parentFolder = breadcrumbPath.length > 1 ? breadcrumbPath[breadcrumbPath.length - 2] : null;

  useEffect(() => {
    if (onFolderChange && activeFolder && activeFolder.id !== 'root-empty') {
      onFolderChange(activeFolder.id, activeFolder.name);
    }
  }, [activeFolder.id, activeFolder.name]);

  const getFolderAllTracks = (folder: PlaylistFolder): Track[] => {
    let list = [...folder.tracks];
    if (folder.subfolders) {
      for (const sub of folder.subfolders) {
        list = list.concat(getFolderAllTracks(sub));
      }
    }
    return list;
  };

  const allLibraryTracks = useMemo(() => getFolderAllTracks(library), [library]);

  const activeSubfolders = useMemo(() => {
    if (!activeFolder.subfolders) return [];
    return [...activeFolder.subfolders].sort((a, b) => collator.compare(a.name, b.name));
  }, [activeFolder]);

  const activeFolderTracks = useMemo(() => {
    return [...activeFolder.tracks].sort((a, b) => collator.compare(a.name, b.name));
  }, [activeFolder]);

  const displayedTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return allLibraryTracks.filter(
        t =>
          t.name.toLowerCase().includes(q) ||
          (t.artist && t.artist.toLowerCase().includes(q)) ||
          (t.album && t.album.toLowerCase().includes(q))
      );
    }
    if (viewMode === 'all-tracks') {
      return allLibraryTracks;
    }
    return activeFolderTracks;
  }, [searchQuery, viewMode, allLibraryTracks, activeFolderTracks]);

  const searchedSubfolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results: PlaylistFolder[] = [];
    const traverse = (folder: PlaylistFolder) => {
      if (folder.id !== library.id && folder.name.toLowerCase().includes(q)) {
        results.push(folder);
      }
      folder.subfolders?.forEach(traverse);
    };
    traverse(library);
    return results.sort((a, b) => collator.compare(a.name, b.name));
  }, [searchQuery, library]);

  const formatFileSize = (bytes?: number) => {
    if (!bytes) return '';
    const mb = bytes / (1024 * 1024);
    return `${mb.toFixed(1)} MB`;
  };

  const handlePlayCurrentFolder = () => {
    const tracksToPlay =
      viewMode === 'all-tracks'
        ? allLibraryTracks
        : activeFolderTracks.length > 0
        ? activeFolderTracks
        : getFolderAllTracks(activeFolder);

    if (tracksToPlay.length > 0) {
      onSelectTrack(tracksToPlay[0], tracksToPlay, false);
    }
  };

  const handleShuffleCurrentFolder = () => {
    const tracksToPlay =
      viewMode === 'all-tracks'
        ? allLibraryTracks
        : activeFolderTracks.length > 0
        ? activeFolderTracks
        : getFolderAllTracks(activeFolder);

    if (tracksToPlay.length > 0) {
      const randomIdx = Math.floor(Math.random() * tracksToPlay.length);
      onSelectTrack(tracksToPlay[randomIdx], tracksToPlay, true);
    }
  };

  return (
    <div className="flex flex-col h-full bg-white dark:bg-[#1C1E22] rounded-2xl border border-[#E2E8F0] dark:border-[#2A2D34] shadow-sm dark:shadow-none p-2.5 sm:p-4 overflow-hidden transition-colors">
      {/* Top Search & Mode Bar */}
      <div className="flex items-center gap-2 mb-2.5 sm:mb-3">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#475569] dark:text-[#94A3B8]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar carpeta o canción..."
            className="w-full h-10 pl-9 pr-8 py-1.5 bg-white dark:bg-[#16181C] border border-[#E2E8F0] dark:border-[#2A2D34] rounded-xl text-xs sm:text-sm text-[#0F172A] dark:text-[#F8FAFC] placeholder-[#475569] dark:placeholder-[#94A3B8] focus:outline-none focus:border-[#3B82F6] dark:focus:border-[#4DA8FF] transition-colors"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]"
              title="Limpiar búsqueda"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Toggle Explorer vs All Tracks */}
        <div className="flex items-center bg-[#F8FAFC] dark:bg-[#16181C] p-1 rounded-xl border border-[#E2E8F0] dark:border-[#2A2D34] shrink-0">
          <button
            onClick={() => {
              setViewMode('explorer');
              setSearchQuery('');
            }}
            className={`h-8 flex items-center gap-1 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-colors ${
              viewMode === 'explorer' && !searchQuery
                ? 'bg-[#3B82F6] text-white shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
            }`}
            title="Explorador por carpetas"
          >
            <WindowsFolderIcon className="w-3.5 h-3.5 shrink-0" />
            <span>Carpetas</span>
          </button>
          <button
            onClick={() => {
              setViewMode('all-tracks');
              setSearchQuery('');
            }}
            className={`h-8 flex items-center gap-1 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-colors ${
              viewMode === 'all-tracks' && !searchQuery
                ? 'bg-[#3B82F6] text-white shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
            }`}
            title="Ver todas las canciones"
          >
            <Music className="w-3.5 h-3.5 shrink-0" />
            <span>Todas ({allLibraryTracks.length})</span>
          </button>
        </div>
      </div>

      {/* Breadcrumb Bar with [Aleatorio] and [Reproducir] */}
      {viewMode === 'explorer' && !searchQuery && (
        <div className="flex items-center justify-between gap-3 mb-3 px-3 py-2 bg-[#F8FAFC] dark:bg-[#16181C] border border-[#E2E8F0] dark:border-[#2A2D34] rounded-xl">
          {/* Left Block: Up button [↑] + Breadcrumb path [🏠 > 📁] */}
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto scrollbar-none">
            <button
              onClick={() => parentFolder && setCurrentFolderId(parentFolder.id)}
              disabled={!parentFolder}
              className="h-10 w-10 flex items-center justify-center rounded-xl bg-white dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 disabled:pointer-events-none transition-colors shrink-0 border border-slate-200 dark:border-slate-700"
              title="Subir un nivel"
            >
              <ArrowUp className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5 min-w-0">
              {breadcrumbPath.map((node, index) => {
                const isRoot = index === 0;
                const isLast = index === breadcrumbPath.length - 1;
                return (
                  <React.Fragment key={node.id}>
                    {index > 0 && (
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    )}
                    <button
                      onClick={() => setCurrentFolderId(node.id)}
                      className={`h-10 flex items-center gap-2 px-3 rounded-xl text-xs sm:text-sm font-medium transition-colors shrink-0 ${
                        isLast
                          ? 'bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 max-w-[180px] sm:max-w-[240px]'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800/60'
                      }`}
                      title={node.name}
                    >
                      {isRoot ? (
                        <Home className="w-4 h-4 text-sky-500 dark:text-sky-400 shrink-0" />
                      ) : (
                        <WindowsFolderIcon className="w-4 h-4 shrink-0" />
                      )}
                      {(!isRoot || isLast) && (
                        <span className="truncate">{node.name}</span>
                      )}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Right Block: Symmetrical Folder Actions [Aleatorio] and [Reproducir] */}
          {(activeFolderTracks.length > 0 || activeSubfolders.length > 0) && (
            <div className="ml-auto flex items-center gap-2.5 shrink-0">
              <button
                onClick={handleShuffleCurrentFolder}
                className={`h-10 min-w-[124px] px-3.5 flex items-center justify-center gap-2 rounded-xl border text-xs sm:text-sm font-medium transition-colors ${
                  shuffle
                    ? 'bg-sky-500/15 border-sky-400 text-slate-900 dark:text-slate-100'
                    : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-900 dark:bg-slate-800/80 dark:hover:bg-slate-700 dark:border-slate-700 dark:text-slate-100'
                }`}
                title="Reproducir esta carpeta en modo aleatorio"
              >
                <Shuffle className="w-4 h-4 text-sky-500 dark:text-sky-400 shrink-0" />
                <span>Aleatorio</span>
              </button>

              <button
                onClick={handlePlayCurrentFolder}
                className="h-10 min-w-[124px] px-3.5 flex items-center justify-center gap-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-900 dark:bg-slate-800/80 dark:hover:bg-slate-700 dark:border-slate-700 dark:text-slate-100 text-xs sm:text-sm font-medium transition-colors"
                title="Reproducir esta carpeta en orden"
              >
                <Play className="w-4 h-4 text-sky-500 dark:text-sky-400 fill-current shrink-0" />
                <span>Reproducir</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Scrollable Content Area (Cards with min-h-[60px], rounded-[12px], bg-[#F8FAFC] / dark:bg-[#16181C], border-[#E2E8F0] / dark:border-[#2A2D34]) */}
      <div className="flex-1 overflow-y-auto pr-1 space-y-4 scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-[#2A2D34]">
        {/* Back Row (".. Carpeta superior") when inside a subfolder */}
        {viewMode === 'explorer' && !searchQuery && parentFolder && (
          <div
            onClick={() => setCurrentFolderId(parentFolder.id)}
            className="min-h-[60px] flex items-center justify-between p-3 rounded-[12px] bg-amber-500/10 hover:bg-amber-500/15 border border-amber-400/20 hover:border-amber-400/40 text-[#0F172A] dark:text-[#F8FAFC] transition-colors active:scale-[0.99]"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[10px] bg-white/80 dark:bg-[#1C1E22] border border-amber-400/30 dark:border-amber-400/20 text-[#3B82F6] dark:text-[#4DA8FF] flex items-center justify-center">
                <ArrowUp className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">.. (Subir a {parentFolder.name})</p>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">Volver a la carpeta anterior</p>
              </div>
            </div>
          </div>
        )}

        {/* SUBFOLDERS SECTION */}
        {((viewMode === 'explorer' && !searchQuery && activeSubfolders.length > 0) ||
          (searchQuery && searchedSubfolders.length > 0)) && (
          <div>
            <div className="flex items-center justify-between px-1 mb-2">
              <h3 className="text-xs font-bold text-[#475569] dark:text-[#94A3B8] uppercase tracking-wider flex items-center gap-1.5">
                <WindowsFolderIcon className="w-4 h-4" />
                <span>
                  Carpetas ({searchQuery ? searchedSubfolders.length : activeSubfolders.length})
                </span>
              </h3>
            </div>

            <div
              className={
                folderDisplayStyle === 'grid' && !searchQuery
                  ? 'grid grid-cols-1 sm:grid-cols-2 gap-2'
                  : 'space-y-2'
              }
            >
              {(searchQuery ? searchedSubfolders : activeSubfolders).map((sub) => {
                const subAllTracks = getFolderAllTracks(sub);
                const subCount = sub.subfolders?.length || 0;
                const isContainingCurrentTrack =
                  currentTrack && subAllTracks.some(t => t.id === currentTrack.id);

                return (
                  <div
                    key={sub.id}
                    onClick={() => {
                      setCurrentFolderId(sub.id);
                      setViewMode('explorer');
                      setSearchQuery('');
                    }}
                    className={`group min-h-[60px] flex items-center justify-between p-3 rounded-[12px] transition-all cursor-pointer border active:scale-[0.99] ${
                      isContainingCurrentTrack
                        ? 'bg-amber-500/20 border-amber-400/60 text-[#0F172A] dark:bg-amber-500/20 dark:border-amber-400/60 dark:text-[#F8FAFC]'
                        : 'bg-amber-500/10 border border-amber-400/20 rounded-xl hover:bg-amber-500/15 hover:border-amber-400/40 text-[#0F172A] dark:bg-amber-500/10 dark:border-amber-400/20 dark:hover:bg-amber-500/15 dark:hover:border-amber-400/40 dark:text-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 border transition-colors ${
                          isContainingCurrentTrack
                            ? 'bg-amber-500/30 border-amber-400/60 text-amber-500'
                            : 'bg-white/80 border-amber-400/30 dark:bg-[#1C1E22] dark:border-amber-400/20'
                        }`}
                      >
                        <WindowsFolderIcon className="w-6 h-6" />
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-sm font-bold truncate transition-colors ${
                            isContainingCurrentTrack
                              ? 'text-[#1D4ED8] dark:text-[#4DA8FF]'
                              : 'text-[#0F172A] group-hover:text-[#1D4ED8] dark:text-[#F8FAFC] dark:group-hover:text-[#4DA8FF]'
                          }`}
                        >
                          {sub.name}
                        </p>
                        <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate flex items-center gap-1.5 mt-0.5">
                          <span>{subAllTracks.length} canciones</span>
                          {subCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{subCount} subcarpetas</span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 ml-2">
                      {subAllTracks.length > 0 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectTrack(subAllTracks[0], subAllTracks);
                          }}
                          className="w-9 h-9 flex items-center justify-center rounded-[10px] bg-white hover:bg-[#3B82F6] text-[#0F172A] hover:text-white border border-[#E2E8F0] hover:border-[#3B82F6] dark:bg-[#1C1E22] dark:hover:bg-[#3B82F6] dark:text-[#F8FAFC] dark:border-[#2A2D34] transition-colors"
                          title={`Reproducir carpeta ${sub.name}`}
                        >
                          <Play className="w-4 h-4 fill-current" />
                        </button>
                      )}
                      <ChevronRight className="w-4 h-4 text-[#475569] group-hover:text-[#0F172A] dark:text-[#94A3B8] dark:group-hover:text-[#F8FAFC] transition-colors" />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TRACKS SECTION */}
        {(displayedTracks.length > 0 || activeSubfolders.length === 0) && (
          <div>
            <div className="flex items-center justify-between px-1 mb-2">
              <h3 className="text-xs font-bold text-[#475569] dark:text-[#94A3B8] uppercase tracking-wider flex items-center gap-1.5">
                <Music className="w-3.5 h-3.5 text-[#3B82F6] dark:text-[#4DA8FF]" />
                <span>
                  {searchQuery
                    ? `Canciones encontradas (${displayedTracks.length})`
                    : viewMode === 'all-tracks'
                    ? `Todas las canciones (${displayedTracks.length})`
                    : `Pistas en ${activeFolder.name} (${displayedTracks.length})`}
                </span>
              </h3>
            </div>

            {displayedTracks.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-40 text-center p-6 text-[#475569] dark:text-[#94A3B8] bg-[#F8FAFC] dark:bg-[#16181C] border border-dashed border-[#E2E8F0] dark:border-[#2A2D34] rounded-[12px]">
                <Music className="w-8 h-8 mb-2 opacity-50" />
                <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">No hay canciones sueltas en esta carpeta</p>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-1">
                  {activeSubfolders.length > 0
                    ? 'Toca cualquiera de las carpetas superiores para abrir sus canciones.'
                    : 'Añade archivos .mp3 o .flac en tu carpeta "mimusica" de Google Drive.'}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {displayedTracks.map((track) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const isOffline = downloadedTrackIds.has(track.id) || track.offlineReady;

                  return (
                    <div
                      key={track.id}
                      onClick={() => onSelectTrack(track, displayedTracks)}
                      className={`group min-h-[60px] flex items-center justify-between p-3 rounded-[12px] transition-all cursor-pointer border active:scale-[0.99] ${
                        isCurrent
                          ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#0F172A] dark:bg-[#3B82F6]/15 dark:border-[#4DA8FF]/60 dark:text-[#F8FAFC]'
                          : 'bg-[#F8FAFC] border-[#E2E8F0] hover:bg-[#EFF6FF] hover:border-[#93C5FD] text-[#0F172A] dark:bg-[#16181C] dark:border-[#2A2D34] dark:hover:bg-[#22252B] dark:hover:border-[#3B82F6]/50 dark:text-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 border transition-colors ${
                            isCurrent
                              ? 'bg-[#3B82F6] text-white border-[#3B82F6]'
                              : 'bg-white border-[#E2E8F0] text-[#475569] group-hover:text-[#3B82F6] dark:bg-[#1C1E22] dark:border-[#2A2D34] dark:text-[#94A3B8] dark:group-hover:text-[#4DA8FF]'
                          }`}
                        >
                          {isCurrent && isPlaying ? (
                            <div className="flex items-end gap-0.5 h-4">
                              <span className="w-1 bg-white animate-bounce h-full"></span>
                              <span className="w-1 bg-white animate-bounce h-2/3 delay-75"></span>
                              <span className="w-1 bg-white animate-bounce h-4/5 delay-150"></span>
                            </div>
                          ) : (
                            <Music className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p
                            className={`text-sm truncate ${
                              isCurrent
                                ? 'text-[#1D4ED8] dark:text-[#4DA8FF] font-bold'
                                : 'text-[#0F172A] dark:text-[#F8FAFC] font-semibold'
                            }`}
                          >
                            {track.name}
                          </p>
                          <p className="text-xs text-[#475569] dark:text-[#94A3B8] truncate flex items-center gap-2 mt-0.5">
                            <span>{track.album || track.artist || 'mimusica'}</span>
                            {track.size ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-[11px]">
                                  {formatFileSize(track.size)}
                                </span>
                              </>
                            ) : null}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        {isOffline ? (
                          <span className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#DCFCE7] border border-[#86EFAC] text-[#15803D] dark:bg-emerald-500/10 dark:border-emerald-500/25 dark:text-emerald-400 text-[10px] font-bold tracking-wide">
                            <CheckCircle2 className="w-3 h-3" />
                            OFFLINE
                          </span>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onDownloadTrack(track);
                            }}
                            className="w-9 h-9 flex items-center justify-center rounded-[10px] text-[#475569] hover:text-[#0F172A] bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] dark:bg-[#1C1E22] dark:hover:bg-[#22252B] dark:border-[#2A2D34] transition-colors"
                            title="Guardar en caché anti-túneles"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
