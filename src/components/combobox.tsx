'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ComboOption { value: string; label: string; hint?: string }

/**
 * A select you can type into. Typing narrows the list (the count shows how many
 * still match); only an option from the list can be chosen — never free text.
 * Keyboard: ↑/↓ to move, Enter to pick, Esc to close.
 *
 * With `onCreate`, a "+" row at the foot of the list offers to add what was
 * typed (or a new entry, if nothing was) — the caller decides what that does.
 */
export function Combobox({
  id, value, onChange, options, placeholder, disabled, emptyText = 'No matches', noun = 'items',
  onCreate, createLabel = 'Add new',
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  options: ComboOption[];
  placeholder: string;
  disabled?: boolean;
  emptyText?: string;
  noun?: string;
  onCreate?: (typed: string) => void;
  createLabel?: string;
}) {
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const selected = options.find((o) => o.value === value);

  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const hay = `${o.label} ${o.hint ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) { setOpen(false); setQuery(''); }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function pick(o: ComboOption) {
    onChange(o.value);
    setOpen(false);
    setQuery('');
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && open) { e.preventDefault(); if (matches[active]) pick(matches[active]); }
    else if (e.key === 'Escape') { setOpen(false); setQuery(''); }
  }

  return (
    <div ref={box} className="relative">
      <div className={cn(
        'flex h-11 items-center gap-2 rounded-lg border bg-white px-3 shadow-xs transition sm:h-10 dark:bg-neutral-900',
        open ? 'border-brand-600 ring-4 ring-brand-600/15' : 'border-neutral-300 dark:border-neutral-700',
        disabled && 'cursor-not-allowed bg-neutral-50 opacity-70 dark:bg-neutral-900/50')}
        onClick={() => { if (!disabled) { setOpen(true); input.current?.focus(); } }}>
        <Search className="h-4 w-4 shrink-0 text-neutral-400" />
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          disabled={disabled}
          value={open ? query : selected?.label ?? ''}
          placeholder={selected && open ? selected.label : placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
          onKeyDown={onKey}
          className="min-w-0 flex-1 bg-transparent text-base text-neutral-900 outline-none placeholder:text-neutral-400 disabled:cursor-not-allowed sm:text-sm dark:text-neutral-100"
        />
        {selected && !disabled && !open ? (
          <button type="button" aria-label="Clear" onClick={(e) => { e.stopPropagation(); onChange(''); }}
                  className="rounded p-0.5 text-neutral-400 hover:text-neutral-700">
            <X className="h-4 w-4" />
          </button>
        ) : (
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-neutral-400 transition', open && 'rotate-180')} />
        )}
      </div>

      {open && !disabled && (
        <div className="absolute z-40 mt-1.5 w-full overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-lg dark:border-neutral-800 dark:bg-neutral-950">
          <p className="border-b border-neutral-100 px-3 py-2 text-xs text-neutral-500 dark:border-neutral-900">
            {query ? `${matches.length} of ${options.length} ${noun} match` : `${options.length} ${noun}`}
          </p>
          <ul ref={list} id={listId} role="listbox" className="max-h-64 overflow-y-auto overscroll-contain py-1">
            {matches.map((o, i) => (
              <li key={o.value} data-i={i} role="option" aria-selected={o.value === value}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); pick(o); }}
                  className={cn('flex cursor-pointer items-center gap-2 px-3 py-2.5 text-sm sm:py-2',
                    i === active && 'bg-brand-50 dark:bg-brand-900/30')}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{highlight(o.label, query)}</span>
                  {o.hint && <span className="block truncate text-xs text-neutral-500">{o.hint}</span>}
                </span>
                {o.value === value && <Check className="h-4 w-4 shrink-0 text-brand-600" />}
              </li>
            ))}
            {!matches.length && <li className="px-3 py-6 text-center text-sm text-neutral-500">{emptyText}</li>}
          </ul>
          {onCreate && (
            <button type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      const typed = query.trim();
                      setOpen(false); setQuery('');
                      onCreate(typed);
                    }}
                    className="flex w-full items-center gap-2 border-t border-neutral-100 px-3 py-2.5 text-left text-sm font-medium text-brand-700 hover:bg-brand-50 dark:border-neutral-900 dark:text-brand-200 dark:hover:bg-brand-900/30">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-white">
                <Plus className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 truncate">
                {query.trim() && !options.some((o) => o.label.toLowerCase() === query.trim().toLowerCase())
                  ? <>{createLabel}: <strong>“{query.trim()}”</strong></>
                  : createLabel}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Bold the typed words inside an option's label. */
function highlight(label: string, query: string) {
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return label;
  const parts = label.split(new RegExp(`(${words.join('|')})`, 'ig'));
  return parts.map((p, i) => (i % 2 ? <mark key={i} className="bg-transparent font-semibold text-brand-700 dark:text-brand-200">{p}</mark> : p));
}
