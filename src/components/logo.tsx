/** Brand mark: a stacked ledger with a rising tick. */
export function Logo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <span className={`flex items-center justify-center rounded-lg bg-brand-700 text-white shadow-sm ${className}`}>
      <svg viewBox="0 0 24 24" className="h-[60%] w-[60%]" fill="none" stroke="currentColor"
           strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 7h10M4 12h7M4 17h5" />
        <path d="m14 16 3 3 5-7" />
      </svg>
    </span>
  );
}
