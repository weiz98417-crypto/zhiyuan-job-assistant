"use client";

/** 票34 F12：扫描进度里的公司名用 CSS 省略号截断，保留完整名称提示。 */
export default function ScanCompanyChip({ name, jobsFound, status }: { name: string; jobsFound?: number; status?: string }) {
  const tone = status === "error"
    ? "bg-red-50 text-red-600"
    : (jobsFound || 0) > 0 ? "bg-green-50 text-green-700" : "bg-[var(--color-divider)] text-[var(--color-muted)]";
  return (
    <span title={name} className={`inline-flex max-w-[9rem] items-center gap-1 text-xs px-1.5 py-0.5 rounded-full ${tone}`}>
      <span className="truncate">{name}</span>
      {jobsFound ? <span className="shrink-0">{jobsFound}</span> : null}
    </span>
  );
}
