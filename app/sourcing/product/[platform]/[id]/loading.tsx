export default function Loading() {
  return (
    <div className="animate-pulse space-y-4" aria-live="polite">
      <div className="h-4 w-40 rounded bg-neutral-200" />
      <div className="h-40 rounded-xl border border-[var(--border-subtle)] bg-white" />
      <div className="h-64 rounded-xl border border-[var(--border-subtle)] bg-white" />
      <p className="text-sm text-[var(--text-secondary)]">선택 상품 분석 화면을 여는 중…</p>
    </div>
  );
}
