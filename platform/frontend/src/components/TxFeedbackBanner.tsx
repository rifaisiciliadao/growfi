"use client";

import { useTranslations } from "next-intl";
import { txUrl } from "@/lib/explorer";
import { Spinner } from "./Spinner";

export function TxConfirmedBanner({
  title,
  body,
  hash,
  onDismiss,
  className = "",
}: {
  title: string;
  body?: string;
  hash?: `0x${string}`;
  onDismiss?: () => void;
  className?: string;
}) {
  const tx = useTranslations("tx");

  return (
    <div
      role="status"
      className={`bg-primary-fixed/30 border border-primary/30 rounded-xl p-4 flex items-start justify-between gap-3 ${className}`}
    >
      <div className="flex items-start gap-3 min-w-0">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="currentColor"
          className="text-primary shrink-0 mt-0.5"
          aria-hidden="true"
        >
          <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
        </svg>
        <div className="min-w-0">
          <div className="font-semibold text-on-primary-fixed-variant text-sm">
            {title}
          </div>
          {body && (
            <p className="text-xs text-on-surface mt-0.5 leading-relaxed">
              {body}
            </p>
          )}
          {hash && (
            <a
              href={txUrl(hash)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-primary underline hover:opacity-80"
            >
              {tx("viewOnExplorer")} ↗
            </a>
          )}
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={tx("dismiss")}
          className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-on-primary-fixed-variant/70 hover:bg-primary/10 hover:text-on-primary-fixed-variant transition"
        >
          ✕
        </button>
      )}
    </div>
  );
}

export function TxUnverifiedBanner({
  hash,
  checking,
  statusNote,
  onCheckStatus,
  onAllowRetry,
  className = "",
}: {
  hash: `0x${string}`;
  checking: boolean;
  statusNote?: string | null;
  onCheckStatus: () => void;
  onAllowRetry: () => void;
  className?: string;
}) {
  const tx = useTranslations("tx");

  return (
    <div
      role="alert"
      className={`bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col gap-3 ${className}`}
    >
      <div className="flex items-start gap-3">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="currentColor"
          className="text-amber-600 shrink-0 mt-0.5"
          aria-hidden="true"
        >
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
        </svg>
        <div className="min-w-0">
          <div className="font-semibold text-amber-900 text-sm">
            {tx("unverifiedTitle")}
          </div>
          <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
            {statusNote || tx("unverifiedBody")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 pl-8">
        <button
          type="button"
          onClick={onCheckStatus}
          disabled={checking}
          className="inline-flex items-center gap-2 rounded-full bg-amber-900 text-white px-4 h-9 text-xs font-semibold hover:bg-amber-800 transition disabled:opacity-50"
        >
          {checking && <Spinner size={13} />}
          {checking ? tx("checkingStatus") : tx("checkStatus")}
        </button>
        <a
          href={txUrl(hash)}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-semibold text-amber-900 underline hover:opacity-80"
        >
          {tx("viewOnExplorer")} ↗
        </a>
        <button
          type="button"
          onClick={onAllowRetry}
          disabled={checking}
          className="text-xs font-medium text-amber-800/80 underline hover:text-amber-950 disabled:opacity-50"
        >
          {tx("allowRetry")}
        </button>
      </div>
    </div>
  );
}
