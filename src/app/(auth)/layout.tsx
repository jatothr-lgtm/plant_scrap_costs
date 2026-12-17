import { Logo } from '@/components/logo';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-brand-50 to-transparent dark:from-brand-900/20" />
      <div className="relative w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <Logo className="h-12 w-12" />
          <div>
            <p className="text-lg font-semibold tracking-tight">Scrap Ledger</p>
            <p className="text-sm text-neutral-500">Plant scrap sales and expenses</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
