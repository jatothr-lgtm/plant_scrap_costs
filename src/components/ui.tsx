import { cn } from '@/lib/utils';
import type { ComponentProps } from 'react';

export function Card({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-950', className)} {...p} />;
}
export function CardHeader({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('border-b border-neutral-200 px-5 py-4 dark:border-neutral-800', className)} {...p} />;
}
export function CardBody({ className, ...p }: ComponentProps<'div'>) {
  return <div className={cn('px-5 py-4', className)} {...p} />;
}
export function Label({ className, ...p }: ComponentProps<'label'>) {
  return <label className={cn('mb-1.5 block text-sm font-medium text-neutral-700 dark:text-neutral-300', className)} {...p} />;
}
export function Input({ className, ...p }: ComponentProps<'input'>) {
  return <input className={cn('w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 disabled:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-100', className)} {...p} />;
}
export function Select({ className, ...p }: ComponentProps<'select'>) {
  return <select className={cn('w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900', className)} {...p} />;
}
export function Textarea({ className, ...p }: ComponentProps<'textarea'>) {
  return <textarea className={cn('w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900', className)} {...p} />;
}
export function Button({ className, variant = 'primary', ...p }: ComponentProps<'button'> & { variant?: 'primary' | 'ghost' | 'danger' }) {
  const styles = {
    primary: 'bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900',
    ghost: 'border border-neutral-300 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-900',
    danger: 'bg-red-600 text-white hover:bg-red-700',
  }[variant];
  return <button className={cn('inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50', styles, className)} {...p} />;
}
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue'; children: React.ReactNode }) {
  const styles = {
    neutral: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
    green: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    amber: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300',
    red: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    blue: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
  }[tone];
  return <span className={cn('inline-flex rounded-md px-2 py-0.5 text-xs font-medium', styles)}>{children}</span>;
}
export function Alert({ tone = 'red', title, children }: { tone?: 'red' | 'amber' | 'green' | 'blue' | 'neutral'; title?: string; children: React.ReactNode }) {
  const styles = {
    neutral: 'border-neutral-300 bg-neutral-50 text-neutral-800 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300',
    red: 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200',
    amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
    green: 'border-green-300 bg-green-50 text-green-900 dark:border-green-900 dark:bg-green-950/40 dark:text-green-200',
    blue: 'border-blue-300 bg-blue-50 text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200',
  }[tone];
  return (
    <div className={cn('rounded-lg border px-4 py-3 text-sm', styles)}>
      {title && <p className="mb-1 font-semibold">{title}</p>}
      {children}
    </div>
  );
}
