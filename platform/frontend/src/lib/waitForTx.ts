import { getTransactionReceipt, waitForTransactionReceipt } from "@wagmi/core";
import type { TransactionReceipt } from "viem";
import { config } from "@/app/providers";
import { CHAIN_ID } from "@/contracts";

const WAGMI_CHAIN_ID = CHAIN_ID as never;

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortError(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

export async function waitForTx(
  hash: `0x${string}`,
  opts: {
    minVisibleMs?: number;
    confirmations?: number;
    timeout?: number;
    pollingInterval?: number;
    signal?: AbortSignal;
  } = {},
): Promise<TransactionReceipt> {
  const minVisibleMs = opts.minVisibleMs ?? 1200;
  const confirmations = opts.confirmations ?? 1;
  const timeout = opts.timeout ?? 180_000;
  const pollingInterval = opts.pollingInterval ?? 3_000;
  const { signal } = opts;

  const started = Date.now();
  const deadline = started + timeout;
  let lastError: unknown;
  let receipt: TransactionReceipt | null = null;

  while (Date.now() < deadline) {
    if (isAbortError(signal)) {
      throw new Error("Transaction wait cancelled");
    }

    const remaining = Math.max(5_000, deadline - Date.now());
    try {
      receipt = await waitForTransactionReceipt(config, {
        chainId: WAGMI_CHAIN_ID,
        hash,
        confirmations,
        pollingInterval,
        retryCount: 6,
        timeout: Math.min(remaining, 45_000),
      });
      break;
    } catch (err) {
      lastError = err;
      if (isAbortError(signal)) {
        throw err;
      }

      // Direct receipt fallback: catches receipts that landed right as a
      // public RPC polling call failed transiently (e.g. HTTP 429/525).
      try {
        receipt = await getTransactionReceipt(config, {
          chainId: WAGMI_CHAIN_ID,
          hash,
        });
        break;
      } catch {
        // Still pending or transient RPC error; retry until overall deadline.
      }
    }

    if (Date.now() >= deadline || isAbortError(signal)) {
      break;
    }
    await sleepAbortable(pollingInterval, signal);
  }

  if (!receipt) {
    throw lastError ?? new Error("Timed out waiting for transaction receipt");
  }

  const elapsed = Date.now() - started;
  if (elapsed < minVisibleMs && !isAbortError(signal)) {
    await sleepAbortable(minVisibleMs - elapsed, signal);
  }
  return receipt;
}
