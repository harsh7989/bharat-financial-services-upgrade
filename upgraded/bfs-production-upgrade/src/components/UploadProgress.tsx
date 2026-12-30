import { CheckCircle2, Loader2 } from 'lucide-react';

interface UploadProgressProps {
  /** Primary status text, e.g. "Uploading document..." or "Generating signed link..." */
  label: string;
  /** Optional subtle sub-label, e.g. filename or security check step */
  detail?: string;
  /** 0–100 numeric percentage. Omit for indeterminate loading bar. */
  percent?: number;
  /** Visual tone */
  tone?: 'primary' | 'success';
  /** Compact spacing for inline row bars */
  compact?: boolean;
}

export function UploadProgress({
  label,
  detail,
  percent,
  tone = 'primary',
  compact = false,
}: UploadProgressProps) {
  const isSuccess = tone === 'success';
  const clamped = typeof percent === 'number' ? Math.max(0, Math.min(100, Math.round(percent))) : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={compact ? 'space-y-1.5' : 'bg-white border border-[#CBD5E1] rounded-lg px-3.5 py-2.5 space-y-1.5'}
    >
      <div className="flex items-center justify-between gap-3 text-[12px]">
        <div className="flex items-center gap-2 min-w-0">
          {isSuccess ? (
            <CheckCircle2 size={14} className="text-[#15803D] shrink-0" aria-hidden="true" />
          ) : (
            <Loader2 size={14} className="text-[#1D4ED8] shrink-0 animate-spin" aria-hidden="true" />
          )}
          <span className={`font-semibold truncate ${isSuccess ? 'text-[#15803D]' : 'text-[#0F172A]'}`}>
            {label}
          </span>
        </div>
        {clamped !== null && (
          <span
            className={`font-mono tabular-nums font-semibold shrink-0 ${
              isSuccess ? 'text-[#15803D]' : 'text-[#1D4ED8]'
            }`}
          >
            {clamped}%
          </span>
        )}
      </div>

      {clamped !== null ? (
        <progress
          value={clamped}
          max={100}
          aria-label={label}
          className={`w-full h-1.5 rounded-full overflow-hidden appearance-none bg-[#E2E8F0] [&::-webkit-progress-bar]:bg-[#E2E8F0] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:transition-[width] [&::-webkit-progress-value]:duration-200 ${
            isSuccess
              ? '[&::-webkit-progress-value]:bg-[#15803D] [&::-moz-progress-bar]:bg-[#15803D]'
              : '[&::-webkit-progress-value]:bg-[#1D4ED8] [&::-moz-progress-bar]:bg-[#1D4ED8]'
          }`}
        />
      ) : (
        <div className="w-full h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden" aria-hidden="true">
          <div className="h-full w-1/3 rounded-full bg-[#1D4ED8] bfs-progress-indeterminate" />
        </div>
      )}

      {detail && <p className="text-[11.5px] text-[#64748B] truncate">{detail}</p>}
    </div>
  );
}
