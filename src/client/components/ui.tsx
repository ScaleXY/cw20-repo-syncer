import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FormEvent,
  type ReactNode,
} from "react";
import type { JobStatus } from "../../shared/api";
import { absoluteTime, relativeTime } from "../lib/format";
import { useNow } from "../lib/hooks";
import { IconAlert, IconCheck, IconCopy, IconEye, IconEyeOff, IconX } from "./icons";

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  icon?: ReactNode;
  busy?: boolean;
}

export function Button({ variant = "secondary", size = "md", icon, busy, disabled, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", busy && "is-busy", className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : icon}
      {children != null && <span>{children}</span>}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  busy?: boolean;
  tone?: "default" | "danger";
}

export function IconButton({ label, busy, tone = "default", disabled, className, children, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      className={cx("icon-btn", tone === "danger" && "icon-btn-danger", className)}
      aria-label={label}
      title={label}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <Spinner /> : children}
    </button>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

/* ------------------------------------------------------------------ */
/* Toggle                                                              */
/* ------------------------------------------------------------------ */

interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  /** Visually show the label next to the switch. */
  showLabel?: boolean;
  disabled?: boolean;
  busy?: boolean;
}

export function Toggle({ checked, onChange, label, showLabel, disabled, busy }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={showLabel ? undefined : label}
      title={showLabel ? undefined : label}
      className={cx("toggle", checked && "is-on", busy && "is-busy")}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      {showLabel && <span className="toggle-label">{label}</span>}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Pills & status                                                      */
/* ------------------------------------------------------------------ */

export type Tone = "ok" | "err" | "warn" | "info" | "muted" | "accent";

export function Pill({ tone = "muted", children, title, dot }: { tone?: Tone; children: ReactNode; title?: string; dot?: boolean }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {dot && <span className="pill-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export const jobTone: Record<JobStatus, Tone> = {
  queued: "info",
  running: "info",
  succeeded: "ok",
  failed: "err",
  skipped: "muted",
};

export function StatusPill({ status, title }: { status: JobStatus; title?: string }) {
  return (
    <span className={cx("pill", `pill-${jobTone[status]}`, status === "running" && "is-live")} title={title}>
      <span className="pill-dot" aria-hidden="true" />
      {status}
    </span>
  );
}

export function StatusDot({ status, title }: { status: JobStatus | null; title?: string }) {
  const tone = status ? jobTone[status] : "muted";
  return (
    <span
      className={cx("status-dot", `status-dot-${tone}`, status === "running" && "is-live")}
      title={title ?? status ?? "no jobs yet"}
      aria-label={title ?? status ?? "no jobs yet"}
      role="img"
    />
  );
}

/* ------------------------------------------------------------------ */
/* Text bits                                                           */
/* ------------------------------------------------------------------ */

/** "owner/repo" with the owner de-emphasised. */
export function RepoName({ fullName, className }: { fullName: string; className?: string }) {
  const slash = fullName.indexOf("/");
  if (slash < 0) return <span className={cx("repo", className)}>{fullName}</span>;
  return (
    <span className={cx("repo", className)}>
      <span className="repo-owner">{fullName.slice(0, slash + 1)}</span>
      <span className="repo-name">{fullName.slice(slash + 1)}</span>
    </span>
  );
}

export function RelTime({ iso, className }: { iso: string | null | undefined; className?: string }) {
  const now = useNow();
  if (!iso) return <span className={cx("muted", className)}>—</span>;
  return (
    <time dateTime={iso} title={absoluteTime(iso)} className={cx("reltime", className)}>
      {relativeTime(iso, now)}
    </time>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/* ------------------------------------------------------------------ */
/* Copy                                                                */
/* ------------------------------------------------------------------ */

function useCopy(): [boolean, (text: string) => Promise<void>] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return [copied, copy];
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, copy] = useCopy();
  return (
    <IconButton label={copied ? "Copied" : label} onClick={() => void copy(text)} className={cx(copied && "is-copied")}>
      {copied ? <IconCheck /> : <IconCopy />}
    </IconButton>
  );
}

/** Read-only value with copy, optionally masked until revealed. */
export function CopyField({ value, secret, label }: { value: string; secret?: boolean; label: string }) {
  const [revealed, setRevealed] = useState(!secret);
  const id = useId();
  return (
    <div className="copy-field">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        className="copy-field-input mono"
        readOnly
        value={revealed ? value : "•".repeat(Math.min(32, Math.max(12, value.length)))}
        onFocus={(e) => revealed && e.currentTarget.select()}
        spellCheck={false}
      />
      {secret && (
        <IconButton label={revealed ? "Hide" : "Reveal"} onClick={() => setRevealed((r) => !r)}>
          {revealed ? <IconEyeOff /> : <IconEye />}
        </IconButton>
      )}
      <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {description && <p className="page-desc">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({ title, description, actions, children, className, flush }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cx("card", flush && "card-flush", className)}>
      {(title || actions) && (
        <header className="card-header">
          <div>
            {title && <h2 className="card-title">{title}</h2>}
            {description && <p className="card-desc">{description}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorNotice({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="notice notice-err" role="alert">
      <IconAlert />
      <div className="notice-body">
        <strong>Couldn't load this.</strong> {error.message}
      </div>
      {onRetry && (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = "info", children, icon }: { tone?: "info" | "warn" | "err" | "ok"; children: ReactNode; icon?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`}>
      {icon}
      <div className="notice-body">{children}</div>
    </div>
  );
}

export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="skeleton-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          <span className="skeleton" style={{ width: `${30 + ((i * 17) % 35)}%` }} />
          <span className="skeleton" style={{ width: "14%" }} />
          <span className="skeleton" style={{ width: "10%" }} />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Forms                                                               */
/* ------------------------------------------------------------------ */

export function Field({ label, hint, error, htmlFor, children, optional }: { label: string; hint?: ReactNode; error?: string | null; htmlFor?: string; children: ReactNode; optional?: boolean }) {
  return (
    <div className={cx("field", error && "has-error")}>
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {optional && <span className="field-optional">optional</span>}
      </label>
      {children}
      {error ? <p className="field-error">{error}</p> : hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

export function Checkbox({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="checkbox">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <label htmlFor={id}>
        <span className="checkbox-label">{label}</span>
        {hint && <span className="checkbox-hint">{hint}</span>}
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dialogs                                                             */
/* ------------------------------------------------------------------ */

interface DialogProps {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Wraps content in a <form>; footer buttons with type=submit submit it. */
  onSubmit?: () => void;
  width?: "sm" | "md" | "lg";
  /** Prevent closing (e.g. while a request is in flight). */
  locked?: boolean;
}

/** Modal dialog. Mount it to open; it calls onClose on Escape, backdrop click or ×. */
export function Dialog({ title, description, onClose, children, footer, onSubmit, width = "md", locked }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => {
      if (d?.open) d.close();
    };
  }, []);

  const requestClose = () => {
    if (!lockedRef.current) onClose();
  };

  const body = (
    <>
      <header className="dialog-header">
        <div>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {description && <p className="dialog-desc">{description}</p>}
        </div>
        <IconButton label="Close" onClick={requestClose} disabled={locked}>
          <IconX />
        </IconButton>
      </header>
      <div className="dialog-body">{children}</div>
      {footer && <footer className="dialog-footer">{footer}</footer>}
    </>
  );

  return (
    <dialog
      ref={ref}
      className={`dialog dialog-${width}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) requestClose();
      }}
    >
      {onSubmit ? (
        <form
          className="dialog-inner"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          {body}
        </form>
      ) : (
        <div className="dialog-inner">{body}</div>
      )}
    </dialog>
  );
}

interface ConfirmProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "danger" | "primary";
  onConfirm: () => Promise<void>;
  onClose: () => void;
  /** When set, the user must type this text to enable the confirm button. */
  typeToConfirm?: string;
}

export function ConfirmDialog({ title, children, confirmLabel, tone = "danger", onConfirm, onClose, typeToConfirm }: ConfirmProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const blocked = typeToConfirm !== undefined && typed.trim() !== typeToConfirm;

  const submit = async () => {
    if (blocked) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={title}
      width="sm"
      onClose={onClose}
      locked={busy}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant={tone} busy={busy} disabled={blocked}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="confirm-body">{children}</div>
      {typeToConfirm !== undefined && (
        <Field label={`Type ${typeToConfirm} to confirm`} htmlFor={inputId}>
          <input id={inputId} className="input mono" value={typed} onChange={(e) => setTyped(e.currentTarget.value)} autoComplete="off" spellCheck={false} autoFocus />
        </Field>
      )}
      {error && <FormError message={error} />}
    </Dialog>
  );
}

export function FormError({ message }: { message: string }) {
  return (
    <div className="notice notice-err" role="alert">
      <IconAlert />
      <div className="notice-body">{message}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Utils                                                               */
/* ------------------------------------------------------------------ */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
