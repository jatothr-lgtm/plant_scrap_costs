/**
 * Indian conventions throughout: 1,76,085.06 and DD-MM-YYYY.
 * Intl's en-IN locale already groups in lakhs and crores.
 */
const INR_NUMBER = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

export function formatINR(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return '₹' + INR_NUMBER.format(Number(value));
}

/** The workbook's own convention, and what a plant reads without thinking. */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return String(value);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${d.getFullYear()}`;
}

export function formatMonth(yyyymm: string): string {
  const [y, m] = yyyymm.split('-');
  const name = new Date(Number(y), Number(m) - 1, 1)
    .toLocaleString('en-IN', { month: 'short' });
  return `${name} ${y}`;
}
