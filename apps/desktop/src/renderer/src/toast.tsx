import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Toast } from './components/Toast';
import { useI18n } from './i18n';

type ToastKind = 'error' | 'info' | 'success';

interface ToastChannel {
  show(message: string, kind?: ToastKind): void;
  error(message: string): void;
  info(message: string): void;
  success(message: string): void;
}

const ToastContext = createContext<ToastChannel | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<
    {
      id: number;
      kind: ToastKind;
      message: string;
    }[]
  >([]);
  const nextId = useRef(0);

  // New toasts are appended, so the newest one sits at the bottom (the old
  // single-toast position) and older ones stack upwards.
  const show = useCallback(
    (message: string, kind: ToastKind = 'info') => {
      nextId.current += 1;
      const id = nextId.current;
      // The main process and the adapters report in English; the catalogue is
      // also the message dictionary. Unknown texts fall back to themselves.
      const text = kind === 'error' ? t(message) : message;
      setToasts((previous) => [...previous, { id, kind, message: text }]);
    },
    [t],
  );

  const dismiss = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  useEffect(
    () =>
      window.osmaRef.app.onEvent((event) => {
        if (event.type === 'toast') {
          show(event.message, event.kind);
        } else if (event.type === 'tracking_updated') {
          show(t('Updated: {name}', { name: event.name }), 'success');
        } else if (event.type === 'tracking_failed') {
          show(t('Update failed: {name}', { name: event.name }), 'error');
        } else if (event.type === 'update_downloaded') {
          show(t('Update ready to install'), 'success');
        } else if (event.type === 'update_error') {
          show(event.message, 'error');
        }
      }),
    [show, t],
  );

  const value = useMemo<ToastChannel>(
    () => ({
      show,
      error: (message) => show(message, 'error'),
      info: (message) => show(message, 'info'),
      success: (message) => show(message, 'success'),
    }),
    [show],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 ? (
        <div className="toast-stack">
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              kind={toast.kind}
              message={toast.message}
              onClose={() => dismiss(toast.id)}
            />
          ))}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastChannel {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast must be used inside ToastProvider');
  return value;
}
