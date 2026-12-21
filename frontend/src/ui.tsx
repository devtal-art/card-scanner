import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { lastSeen, messageOf, remember } from './api';
import type { ScanStatus, User } from './types';

// ---------------------------------------------------------------- session
export interface Session { user: User; offline: boolean; signOut: () => Promise<void> }
export const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext)!;

// ---------------------------------------------------------------- loading data
/** With a key, the last answer is shown at once while a new one loads. Use it for lists, never for something being edited. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], key?: string) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>(() => ({ data: key ? lastSeen<T>(key) : undefined, loading: true }));
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => (key ? remember(key, load) : load()), [...deps, key]);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    setState((s) => ({ ...s, data: (key && lastSeen<T>(key)) || s.data, loading: true }));
    try {
      const data = await run();
      if (turn === latest.current) setState({ data, loading: false }); // ignore answers that arrive out of order
    } catch (error) {
      if (turn === latest.current) setState((s) => ({ data: s.data, error, loading: false }));
    }
  }, [run, key]);
  useEffect(() => { void reload(); return () => { latest.current++; }; }, [reload]);
  const set = useCallback((data: T) => setState({ data, loading: false }), []);
  return { ...state, reload, set };
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(timer);
  }, []);
  return <div className="cc-loading" role="status"><span className="lh-loader-ring" /><span>{slow ? 'Still loading. After a quiet spell the server needs up to a minute to start' : `${label}…`}</span></div>;
}
export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="lh-alert lh-alert-danger" role="alert">
      <i className="bi bi-exclamation-triangle-fill" aria-hidden />
      <div className="cc-grow">{messageOf(error)}</div>
      {retry && <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" onClick={retry}>Try again</button>}
    </div>
  );
}
/** Shows loading, an error, or the content once there is data. */
export function Loaded<T>({ from, children }: { from: { data?: T; error?: unknown; reload: () => void }; children: (data: T) => ReactNode }) {
  if (from.data === undefined) return from.error ? <Problem error={from.error} retry={from.reload} /> : <Loading />;
  return <>{Boolean(from.error) && <Problem error={from.error} retry={from.reload} />}{children(from.data)}</>;
}

// ---------------------------------------------------------------- small pieces
export function Alert({ tone = 'info', icon, children }: { tone?: 'info' | 'success' | 'warning' | 'danger'; icon?: string; children: ReactNode }) {
  const icons = { info: 'bi-info-circle-fill', success: 'bi-check-circle-fill', warning: 'bi-exclamation-triangle-fill', danger: 'bi-exclamation-triangle-fill' };
  return <div className={`lh-alert lh-alert-${tone}`} role={tone === 'danger' ? 'alert' : undefined}><i className={`bi ${icon ?? icons[tone]}`} aria-hidden /><div className="cc-grow">{children}</div></div>;
}

export function PageHeader({ icon, title, desc, actions }: { icon: string; title: string; desc?: ReactNode; actions?: ReactNode }) {
  useEffect(() => { document.title = `${title} - CardCapture`; }, [title]);
  return (
    <div className="lh-page-header">
      <div className="lh-header-main">
        <div className="lh-header-icon"><i className={`bi ${icon}`} aria-hidden /></div>
        <div className="lh-header-titles"><h1 className="lh-page-title">{title}</h1>{desc && <p className="lh-page-desc">{desc}</p>}</div>
      </div>
      {actions && <div className="cc-actions">{actions}</div>}
    </div>
  );
}

export function Card({ title, icon, actions, children, className = '' }: { title?: string; icon?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`lh-card ${className}`}>
      {title && <div className="lh-card-header"><h2 className="lh-card-title">{icon && <i className={`bi ${icon}`} aria-hidden />}{title}</h2>{actions}</div>}
      {children}
    </section>
  );
}

export function Empty({ icon, children }: { icon: string; children: ReactNode }) {
  return <div className="lh-dash-empty"><i className={`bi ${icon}`} aria-hidden /><span>{children}</span></div>;
}

/** Button that shows progress, and cannot be pressed twice while its work is running. */
export function Action({ run, icon, children, variant = 'primary', small, disabled, className = '' }: {
  run: () => Promise<unknown> | unknown; icon?: string; children: ReactNode; variant?: 'primary' | 'secondary' | 'success' | 'danger' | 'outline'; small?: boolean; disabled?: boolean; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const toast = useToast();
  const click = async () => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try {
      await run();
    } catch (error) {
      toast(messageOf(error), 'danger');
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`lh-btn lh-btn-${variant} ${small ? 'lh-btn-sm' : ''} ${className}`} onClick={click} disabled={disabled || busy} aria-busy={busy}>
      {busy ? <span className="lh-spinner" aria-hidden /> : icon && <i className={`bi ${icon}`} aria-hidden />}{children}
    </button>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={`cc-modal ${wide ? 'cc-modal-wide' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => e.target === ref.current && onClose()}>
      <div className="cc-modal-body">
        <div className="lh-card-header"><h2 className="lh-card-title">{title}</h2><button type="button" className="cc-icon-btn" onClick={onClose} aria-label="Close"><i className="bi bi-x-lg" aria-hidden /></button></div>
        {children}
      </div>
    </dialog>
  );
}

export function Zoomable({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cc-zoom" onClick={() => setOpen(true)} aria-label={`Enlarge: ${alt}`}><img src={src} alt={alt} /><span><i className="bi bi-zoom-in" aria-hidden /></span></button>
      {open && <Modal title={alt} onClose={() => setOpen(false)} wide><img src={src} alt={alt} className="cc-zoomed" /></Modal>}
    </>
  );
}

export function Pager({ page, pageSize, total, go }: { page: number; pageSize: number; total: number; go: (page: number) => void }) {
  if (total <= pageSize && page === 1) return null;
  const last = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav className="cc-pager" aria-label="Pages">
      <span>{Math.min((page - 1) * pageSize + 1, total)}–{Math.min(page * pageSize, total)} of {total}</span>
      <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button>
      <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" disabled={page >= last} onClick={() => go(page + 1)}>Next</button>
    </nav>
  );
}

// ---------------------------------------------------------------- status badges
type Tone = 'primary' | 'success' | 'warning' | 'danger' | 'muted';
export const SCAN_STATUS: Record<ScanStatus, [label: string, tone: Tone, icon: string]> = {
  draft: ['Draft', 'muted', 'bi-pencil'], processing: ['Processing', 'primary', 'bi-hourglass-split'], review_required: ['Review required', 'warning', 'bi-eye'],
  duplicate_review: ['Duplicate review', 'warning', 'bi-people'], approved: ['Approved', 'primary', 'bi-check'], saved: ['Saved', 'success', 'bi-check-circle'],
  failed: ['Failed', 'danger', 'bi-x-circle'],
};
export function Badge({ tone, icon, children }: { tone: Tone; icon?: string; children: ReactNode }) {
  return <span className={`lh-badge lh-badge-${tone} cc-nowrap`}>{icon && <i className={`bi ${icon}`} aria-hidden />}{children}</span>;
}
export function StatusBadge({ status }: { status: ScanStatus }) {
  const [label, tone, icon] = SCAN_STATUS[status];
  return <Badge tone={tone} icon={icon}>{label}</Badge>;
}

// ---------------------------------------------------------------- messages
type ToastTone = 'success' | 'danger' | 'info';
const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => {});
export const useToast = () => useContext(ToastContext);
export function Toasts({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; message: string; tone: ToastTone }[]>([]);
  const next = useRef(0);
  const show = useCallback((message: string, tone: ToastTone = 'success') => {
    const id = next.current++;
    setItems((list) => [...list.slice(-2), { id, message, tone }]);
    setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), tone === 'danger' ? 9000 : 5000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div className="cc-toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`lh-alert lh-alert-${t.tone}`}>
            <i className={`bi ${t.tone === 'danger' ? 'bi-exclamation-triangle-fill' : t.tone === 'info' ? 'bi-info-circle-fill' : 'bi-check-circle-fill'}`} aria-hidden /><div className="cc-grow">{t.message}</div>
            <button type="button" className="cc-icon-btn" aria-label="Dismiss" onClick={() => setItems((list) => list.filter((x) => x.id !== t.id))}><i className="bi bi-x-lg" aria-hidden /></button>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}

// ---------------------------------------------------------------- formatting
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
export const when = (value: string | null | undefined) => (value ? dateTime.format(new Date(value)) : 'Never');
export const onDay = (value: string) => dateOnly.format(new Date(value));
export const cardTypeLabel = (type: string | null) => (type === 'double' ? 'Double-sided' : type === 'single' ? 'Single-sided' : 'No card');
