import {
  Archive,
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  CircleSlash,
  Clock,
  Infinity as InfinityIcon,
  KeyRound,
  type LucideIcon,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { CredentialStatus, Severity } from '../../shared/schemas';
import { SEVERITY_LABELS, STATUS_LABELS } from '../lib/format';
import type { Form } from '../lib/hooks';

export type Tone = 'danger' | 'warning' | 'valid' | 'neutral';
const TONES: Record<Tone, string> = {
  danger: 'bg-danger-bg text-danger',
  warning: 'bg-warning-bg text-warning',
  valid: 'bg-valid-bg text-valid',
  neutral: 'bg-neutral-bg text-neutral',
};

/** A state is always a colour, an icon and a word. */
export function Badge({
  tone,
  icon: Icon,
  children,
}: {
  tone: Tone;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm whitespace-nowrap ${TONES[tone]}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

const STATUS: Record<CredentialStatus, [Tone, LucideIcon]> = {
  needs_version: ['danger', KeyRound],
  expired: ['danger', CircleAlert],
  critical: ['danger', TriangleAlert],
  expiring: ['warning', Clock],
  no_expiry: ['neutral', InfinityIcon],
  valid: ['valid', CheckCircle2],
  closed: ['neutral', Archive],
  deleted: ['neutral', Trash2],
};
export function StatusBadge({ status }: { status: CredentialStatus }) {
  const [tone, icon] = STATUS[status];
  return (
    <Badge tone={tone} icon={icon}>
      {STATUS_LABELS[status]}
    </Badge>
  );
}

const SEVERITY: Record<Severity, [Tone, LucideIcon]> = {
  info: ['neutral', CalendarClock],
  warning: ['warning', Clock],
  critical: ['danger', TriangleAlert],
};
export function SeverityBadge({ severity }: { severity: Severity }) {
  const [tone, icon] = SEVERITY[severity];
  return (
    <Badge tone={tone} icon={icon}>
      {SEVERITY_LABELS[severity]}
    </Badge>
  );
}

export const OK_ICON = CheckCircle2;
export const OFF_ICON = CircleSlash;

export function Banner({
  tone,
  children,
  action,
}: {
  tone: Tone;
  children: ReactNode;
  action?: ReactNode;
}) {
  const Icon = tone === 'valid' ? CheckCircle2 : tone === 'neutral' ? CircleAlert : TriangleAlert;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`flex flex-wrap items-center gap-3 rounded-lg px-4 py-3 ${TONES[tone]}`}
    >
      <Icon className="size-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

export const ErrorLine = ({ children }: { children: string | null }) =>
  children ? <Banner tone="danger">{children}</Banner> : null;

/** Title of a screen; also the title of the browser tab. */
export function PageHeader({
  title,
  lead,
  children,
}: {
  title: string;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · BLASON`;
  }, [title]);
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="max-w-2xl">
        <h1 className="text-3xl">{title}</h1>
        {lead ? <p className="mt-1 text-quiet">{lead}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

export function Section({
  title,
  lead,
  action,
  children,
}: {
  title: string;
  lead?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="panel space-y-4 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 id={id} className="text-xl">
            {title}
          </h2>
          {lead ? <p className="mt-1 text-sm text-quiet">{lead}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="text-lg">{title}</p>
      {children ? <div className="mx-auto mt-2 max-w-lg text-quiet">{children}</div> : null}
    </div>
  );
}

export function Pager({
  page,
  size,
  total,
  onPage,
}: {
  page: number;
  size: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-end gap-3 p-3 text-sm">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Précédente
      </Button>
      <span>
        Page {page} sur {pages}
      </span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Suivante
      </Button>
    </nav>
  );
}

// --- Forms ---------------------------------------------------------------------

type Options = readonly (readonly [value: string, label: string])[];
type FieldProps<T extends Record<string, unknown>> = {
  form: Form<T>;
  name: keyof T & string;
  label: string;
  hint?: ReactNode;
  type?: 'text' | 'date' | 'time' | 'number' | 'email' | 'password' | 'url';
  options?: Options;
  multiline?: boolean;
  required?: boolean;
  placeholder?: string;
  autoComplete?: string;
  className?: string;
};

export function Field<T extends Record<string, unknown>>({
  form,
  name,
  label,
  hint,
  type = 'text',
  options,
  multiline,
  required,
  placeholder,
  autoComplete = 'off',
  className,
}: FieldProps<T>) {
  const id = useId();
  const error = form.errors[name];
  const common = {
    id,
    required,
    value: String(form.values[name] ?? ''),
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error || hint ? `${id}-help` : undefined,
    onChange: (event: { target: { value: string } }) =>
      form.set(name, event.target.value as T[typeof name]),
  };
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm">
        {label}
        {required ? null : <span className="text-quiet"> (facultatif)</span>}
      </label>
      {options ? (
        <select className="select w-full" {...common}>
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      ) : multiline ? (
        <Textarea rows={3} placeholder={placeholder} {...common} />
      ) : (
        <Input type={type} placeholder={placeholder} autoComplete={autoComplete} {...common} />
      )}
      {error || hint ? (
        <p id={`${id}-help`} className={`mt-1 text-sm ${error ? 'text-danger' : 'text-quiet'}`}>
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}

export function Check({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <label htmlFor={id}>{children}</label>
    </div>
  );
}

/** Errors, the "not a key" confirmation and the buttons, at the end of each form. */
export function FormEnd<T extends Record<string, unknown>>({
  form,
  submit,
  onCancel,
  danger,
}: {
  form: Form<T>;
  submit: string;
  onCancel?: () => void;
  danger?: boolean;
}) {
  return (
    <div className="space-y-4">
      <ErrorLine>{form.error}</ErrorLine>
      {form.suspected ? (
        <Check checked={form.notSecret} onChange={form.setNotSecret}>
          Je confirme que ce texte n’est pas une clé
        </Check>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={danger ? 'destructive' : 'default'} disabled={form.busy}>
          {submit}
        </Button>
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            Annuler
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function Modal({
  title,
  lead,
  onClose,
  wide,
  children,
}: {
  title: string;
  lead?: ReactNode;
  onClose: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  // The dialog has no trigger of its own: remember the button that opened it.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={`max-h-[90vh] overflow-y-auto ${wide ? 'sm:max-w-3xl' : ''}`}
        onCloseAutoFocus={() => opener?.focus()}
      >
        <DialogHeader>
          <DialogTitle className="text-2xl font-light">{title}</DialogTitle>
          <DialogDescription className={lead ? '' : 'sr-only'}>{lead ?? title}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** Asks before an action that needs no other information. */
export function Confirm({
  title,
  lead,
  action,
  danger,
  onConfirm,
  onClose,
  busy,
  error,
}: {
  title: string;
  lead: ReactNode;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
}) {
  return (
    <Modal title={title} lead={lead} onClose={onClose}>
      <ErrorLine>{error}</ErrorLine>
      <div className="flex gap-2">
        <Button variant={danger ? 'destructive' : 'default'} disabled={busy} onClick={onConfirm}>
          {action}
        </Button>
        <Button variant="outline" onClick={onClose}>
          Annuler
        </Button>
      </div>
    </Modal>
  );
}
