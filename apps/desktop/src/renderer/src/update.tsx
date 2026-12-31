import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { UpdateCheckResult, UpdateState } from '@osmaref/contracts';
import { errorText } from './errors';
import { useToast } from './toast';
import {
  INITIAL_UPDATE_STATE,
  mergeInitialUpdateState,
  reduceUpdateState,
} from './update-state';

interface UpdateContextValue {
  state: UpdateState;
  dialogOpen: boolean;
  openDialog: () => void;
  closeDialog: () => void;
  check: () => Promise<UpdateCheckResult>;
  download: () => Promise<boolean>;
  cancelDownload: () => Promise<void>;
  install: () => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [state, setState] = useState<UpdateState>(INITIAL_UPDATE_STATE);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedFullState = false;

    const unsubscribe = window.osmaRef.app.onEvent((event) => {
      if (event.type === 'update_state') {
        receivedFullState = true;
      } else if (event.type === 'update_available') {
        setDialogOpen(true);
      }
      setState((previous) => reduceUpdateState(previous, event));
    });

    void window.osmaRef.app
      .getUpdateState()
      .then((snapshot) => {
        if (!active || receivedFullState) return;
        setState((current) => mergeInitialUpdateState(snapshot, current));
      })
      .catch(() => {
        // Keep the initial unsupported/idle state when the query fails.
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const openDialog = useCallback(() => setDialogOpen(true), []);
  const closeDialog = useCallback(() => setDialogOpen(false), []);

  const check = useCallback(() => window.osmaRef.app.checkUpdate(), []);

  const download = useCallback(async () => {
    try {
      await window.osmaRef.app.downloadUpdate();
      return true;
    } catch {
      // The updater reports failures through `update_error`, which ToastProvider already shows.
      return false;
    }
  }, []);

  const cancelDownload = useCallback(async () => {
    try {
      await window.osmaRef.app.cancelUpdateDownload();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }, [toast]);

  const install = useCallback(async () => {
    try {
      await window.osmaRef.app.installUpdate();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }, [toast]);

  const value = useMemo<UpdateContextValue>(
    () => ({
      state,
      dialogOpen,
      openDialog,
      closeDialog,
      check,
      download,
      cancelDownload,
      install,
    }),
    [state, dialogOpen, openDialog, closeDialog, check, download, cancelDownload, install],
  );

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdate(): UpdateContextValue {
  const value = useContext(UpdateContext);
  if (!value) throw new Error('useUpdate must be used inside UpdateProvider');
  return value;
}
