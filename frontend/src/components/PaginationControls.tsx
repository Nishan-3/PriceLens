import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PaginationMeta } from "../types/api";
import { formatNumber } from "../lib/format";

interface PaginationControlsProps {
  pagination: PaginationMeta;
  onPageChange: (page: number) => void;
  isFetching?: boolean;
}

export function PaginationControls({ pagination, onPageChange, isFetching }: PaginationControlsProps) {
  const { page, limit, total, totalPages } = pagination;
  if (totalPages <= 1) {
    return (
      <p className="text-xs text-slate-500">
        Showing {formatNumber(total)} {total === 1 ? "result" : "results"}
      </p>
    );
  }

  const start = (page - 1) * limit + 1;
  const end = Math.min(total, page * limit);

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4"
    >
      <p className="text-sm text-slate-600">
        Showing <span className="font-medium text-slate-900">{formatNumber(start)}</span>–
        <span className="font-medium text-slate-900">{formatNumber(end)}</span> of{" "}
        <span className="font-medium text-slate-900">{formatNumber(total)}</span>
        {isFetching ? <span className="ml-2 text-xs text-indigo-600">Updating…</span> : null}
      </p>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Previous
        </button>

        <span className="px-2 text-sm tabular-nums text-slate-700">
          Page <span className="font-semibold text-slate-900">{page}</span> of{" "}
          <span className="font-semibold text-slate-900">{formatNumber(totalPages)}</span>
        </span>

        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Next
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
