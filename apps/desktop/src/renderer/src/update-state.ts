import type { DesktopEvent, UpdateProgress, UpdateState } from '@osmaref/contracts';

export const INITIAL_UPDATE_STATE: UpdateState = {
  supported: false,
  mode: 'auto',
  status: 'idle',
  update: null,
  progress: null,
};

export function reduceUpdateState(state: UpdateState, event: DesktopEvent): UpdateState {
  switch (event.type) {
    case 'update_state':
      return event.state;
    case 'update_available': {
      const keepDownloaded =
        state.status === 'downloaded' && state.update?.version === event.version;
      return {
        supported: state.supported,
        mode: state.mode,
        status: keepDownloaded ? 'downloaded' : 'available',
        update: {
          version: event.version,
          size: event.size,
          notes: event.notes,
        },
        progress: keepDownloaded ? state.progress : null,
      };
    }
    case 'update_progress': {
      const progress: UpdateProgress = {
        percent: event.percent,
        transferred: event.transferred,
        total: event.total,
        bytesPerSecond: event.bytesPerSecond,
      };
      return {
        ...state,
        status: 'downloading',
        progress,
      };
    }
    case 'update_downloaded': {
      const finalTotal = state.progress?.total || state.update?.size || 0;
      const progress: UpdateProgress | null =
        finalTotal > 0
          ? { percent: 100, transferred: finalTotal, total: finalTotal, bytesPerSecond: 0 }
          : state.progress
            ? { ...state.progress, percent: 100, bytesPerSecond: 0 }
            : null;
      return {
        ...state,
        status: 'downloaded',
        progress,
      };
    }
    case 'update_error':
      if (state.status !== 'downloading') return state;
      return {
        ...state,
        status: state.update ? 'available' : 'idle',
        progress: null,
      };
    default:
      return state;
  }
}

export function mergeInitialUpdateState(
  snapshot: UpdateState,
  current: UpdateState,
): UpdateState {
  if (snapshot.status === 'downloading' && current.status === 'downloading' && current.progress) {
    return {
      ...snapshot,
      progress: current.progress,
    };
  }
  return snapshot;
}
