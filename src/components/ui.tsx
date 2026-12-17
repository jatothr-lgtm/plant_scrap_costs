import { cn } from '@/lib/utils';
import type { ComponentProps, ReactNode } from 'react';

/* Form controls are 44px tall with 16px text on phones (no iOS zoom-on-focus,
   easy to hit with a thumb) and tighten to 40px / 14px from the sm breakpoint. */
const field =
  'w-full rounded-lg border border-neutral-300 bg-white px-3 h-11 text-base sm:h-10 sm:text-sm ' +
  'text-neutral-900 placeholder:text-neutral-400 shadow-xs outline-none transition ' +
  'focus:border-brand-600 focus:ring-4 focus:ring-brand-600/15 ' +
  'disabled:cursor-not-allowed disabled:bg-neutral-50 disabled:text-neutral-500 ' +
  'dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:disabled:bg-neutral-900/50';

export function Card({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('rounded-2xl border border-neutral-200/80 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:border-neutral-800 dark:bg-neutral-950', className)} {...p} />;
}
export function CardHeader({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('border-b border-neutral-100 px-4 py-4 sm:px-6 dark:border-neutral-900', className)} {...p} />;
}
export function CardBody({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('px-4 py-4 sm:px-6 sm:py-5', className)} {...p} />;
}
export function Label({ className, ...p }: ComponentProps<'label'>) {
  return <label className={cn('mb-1.5 block text-sm font-medium text-neutral-700 dark:text-neutral-300', className)} {...p} />;
}
export function Hint({ className, ...p }: ComponentProps<'p'>) {
  return <p className={cn('mt-1.5 text-xs leading-relaxed text-neutral-500', className)} {...p} />;
}
export function Input({ className, ...p }: ComponentProps<'input'>) {
  return <input className={cn(field, className)} {...p} />;
}
export function Select({ className, ...p }: ComponentProps<'select'>) {
  return (
    <div className="relative">
      <select className={cn(field, 'appearance-none pr-9', className)} {...p} />
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
           className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </div>
  );
}
export function Textarea({ className, ...p }: ComponentProps<'textarea'>) {
  return <textarea className={cn(field, 'h-auto py-2.5', className)} {...p} />;
}
export function Button({ className, variant = 'primary', ...p }: ComponentProps<'button'> & { variant?: 'primary' | 'ghost' | 'danger' | 'soft' }) {
  const styles = {
    primary: 'bg-brand-700 text-white shadow-xs hover:bg-brand-800 focus-visible:ring-brand-600/30',
    soft: 'bg-brand-50 text-brand-800 hover:bg-brand-100 dark:bg-brand-900/30 dark:text-brand-200',
    ghost: 'border border-neutral-300 bg-white text-neutral-800 shadow-xs hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800',
    danger: 'bg-red-600 text-white shadow-xs hover:bg-red-700',
  }[variant];
  return <button className={cn('inline-flex h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition outline-none focus-visible:ring-4 disabled:cursor-not-allowed disabled:opacity-50 sm:h-10', styles, className)} {...p} />;
}
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue'; children: ReactNode }) {
  const styles = {
    neutral: 'bg-neutral-100 text-neutral-700 ring-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:ring-neutral-700',
    green: 'bg-brand-50 text-brand-700 ring-brand-200 dark:bg-brand-900/30 dark:text-brand-200 dark:ring-brand-800',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900',
    red: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900',
    blue: 'bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:ring-blue-900',
  }[tone];
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ring-inset', styles)}>{children}</span>;
}
export function Alert({ tone = 'red', title, children }: { tone?: 'red' | 'amber' | 'green' | 'blue' | 'neutral'; title?: string; children: ReactNode }) {
  const styles = {
    neutral: 'border-neutral-200 bg-neutral-50 text-neutral-800 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300',
    red: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200',
    amber: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
    green: 'border-brand-200 bg-brand-50 text-brand-900 dark:border-brand-800 dark:bg-brand-900/30 dark:text-brand-100',
    blue: 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200',
  }[tone];
  return (
    <div role={tone === 'red' ? 'alert' : 'status'} className={cn('rounded-xl border px-4 py-3 text-sm leading-relaxed', styles)}>
      {title && <p className="mb-0.5 font-semibold">{title}</p>}
      {children}
    </div>
  );
}

/** Page title block: big on laptops, compact on phones. */
export function PageHeader({ title, description, action }: { title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900 sm:text-2xl dark:text-neutral-50">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-neutral-500">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/** A numbered group of fields inside a form card. */
export function FormSection({ step, title, children, className }: { step?: number; title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-4', className)}>
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neutral-500">
        {step !== undefined && (
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-50 text-[11px] text-brand-700 ring-1 ring-brand-200 dark:bg-brand-900/30 dark:text-brand-200 dark:ring-brand-800">
            {step}
          </span>
        )}
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Pill buttons for a short list of choices (payment mode). */
export function Segmented<T extends string>({ value, onChange, options, disabled, name }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; disabled?: boolean; name: string;
}) {
  return (
    <div role="radiogroup" aria-label={name} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} disabled={disabled}
                  onClick={() => onChange(o.value)}
                  className={cn('h-10 rounded-full border px-4 text-sm font-medium transition disabled:opacity-50',
                    on ? 'border-brand-600 bg-brand-50 text-brand-800 ring-2 ring-brand-600/20 dark:bg-brand-900/30 dark:text-brand-100'
                       : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300')}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** One headline figure. */
export function Stat({ label, value, tone = 'neutral', hint, icon }: { label: string; value: string; tone?: 'neutral' | 'green' | 'red'; hint?: string; icon?: ReactNode }) {
  const color = { neutral: 'text-neutral-900 dark:text-neutral-50', green: 'text-brand-700 dark:text-brand-200', red: 'text-red-600 dark:text-red-400' }[tone];
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-neutral-500">{label}</p>
        {icon && <span className="text-neutral-400">{icon}</span>}
      </div>
      <p className={cn('tabular mt-2 text-2xl font-semibold tracking-tight sm:text-[1.75rem]', color)}>{value}</p>
      {hint && <p className="mt-1 text-xs text-neutral-500">{hint}</p>}
    </Card>
  );
}
