import type { TransactionReceipt } from "viem";

export class TxRevertedError extends Error {
  readonly hash: `0x${string}`;

  constructor(hash: `0x${string}`, message = "Transaction reverted on-chain") {
    super(message);
    this.name = "TxRevertedError";
    this.hash = hash;
  }
}

export class TxStatusUnverifiedError extends Error {
  readonly hash: `0x${string}`;
  readonly causeError: unknown;

  constructor(
    hash: `0x${string}`,
    causeError?: unknown,
    message = "Transaction was submitted, but confirmation could not be verified yet.",
  ) {
    super(message);
    this.name = "TxStatusUnverifiedError";
    this.hash = hash;
    this.causeError = causeError;
  }
}

export interface ConfirmTxResult {
  status: "confirmed";
  hash: `0x${string}`;
  verifiedByState: boolean;
}

export interface ConfirmTxParams {
  hash: `0x${string}`;
  waitReceipt: (
    hash: `0x${string}`,
    signal?: AbortSignal,
  ) => Promise<Pick<TransactionReceipt, "status">>;
  verifyOnChain?: () => Promise<boolean>;
  onSynced?: () => Promise<void> | void;
  /** Number of post-confirmation read checks to let lagging public RPCs catch up. */
  syncRetries?: number;
  syncDelayMs?: number;
  /** Periodic on-chain state check while waiting (handles EIP-7702 relayers / tx speed-up). */
  verifyInitialDelayMs?: number;
  verifyIntervalMs?: number;
  /** Final on-chain state checks if waitReceipt errors or times out. */
  reconcileGraceChecks?: number;
  reconcileDelayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const DEFAULT_SYNC_RETRIES = 5;
const DEFAULT_SYNC_DELAY_MS = 1000;
const DEFAULT_VERIFY_INITIAL_DELAY_MS = 4000;
const DEFAULT_VERIFY_INTERVAL_MS = 4000;
const DEFAULT_RECONCILE_GRACE_CHECKS = 3;
const DEFAULT_RECONCILE_DELAY_MS = 1500;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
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

export function isUserRejection(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    const maybe = err as { code?: unknown; name?: unknown; shortMessage?: unknown; cause?: unknown };
    if (maybe.code === 4001 || maybe.code === "ACTION_REJECTED") return true;
    if (maybe.name === "UserRejectedRequestError") return true;
    if (
      typeof maybe.shortMessage === "string" &&
      /user (rejected|denied)|rejected by user/i.test(maybe.shortMessage)
    ) {
      return true;
    }
    if (maybe.cause && maybe.cause !== err && isUserRejection(maybe.cause)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /user (rejected|denied)|rejected by user|action_rejected/i.test(msg);
}

export function shortenTxError(err: unknown): string {
  if (err && typeof err === "object") {
    const shortMessage = (err as { shortMessage?: unknown }).shortMessage;
    if (typeof shortMessage === "string" && shortMessage.trim().length > 0) {
      return clampLine(shortMessage.trim());
    }
  }
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = raw.split("\n")[0]?.trim() || raw;
  return clampLine(firstLine);
}

function clampLine(line: string): string {
  if (line.length <= 220) return line;
  return `${line.slice(0, 217)}...`;
}

async function safeVerify(verifyOnChain?: () => Promise<boolean>): Promise<boolean> {
  if (!verifyOnChain) return false;
  try {
    return Boolean(await verifyOnChain());
  } catch {
    return false;
  }
}

async function safeSync(onSynced?: () => Promise<void> | void): Promise<void> {
  if (!onSynced) return;
  try {
    await onSynced();
  } catch {
    // Best-effort cache refresh; callers still keep polling via react-query.
  }
}

export async function waitForOnChainSync(opts: {
  verifyOnChain?: () => Promise<boolean>;
  onSynced?: () => Promise<void> | void;
  retries?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<boolean> {
  const retries = Math.max(1, opts.retries ?? DEFAULT_SYNC_RETRIES);
  const delayMs = opts.delayMs ?? DEFAULT_SYNC_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => defaultSleep(ms));

  if (!opts.verifyOnChain) {
    await safeSync(opts.onSynced);
    return true;
  }

  for (let attempt = 0; attempt < retries; attempt++) {
    await safeSync(opts.onSynced);
    if (await safeVerify(opts.verifyOnChain)) {
      return true;
    }
    if (attempt < retries - 1) {
      await sleep(delayMs);
    }
  }
  await safeSync(opts.onSynced);
  return false;
}

/**
 * Waits for a submitted transaction and reconciles against on-chain state.
 *
 * Handles three real-world failure modes on Ethereum mainnet:
 * 1. Public RPC lagging behind receipt block: keeps refreshing until reads
 *    reflect the new state before returning.
 * 2. EIP-7702 Smart Account / Gas Station / speed-up replacement tx: a
 *    periodic on-chain state check confirms the state transition even if the
 *    original hash never yields a direct receipt on public RPCs.
 * 3. Transient RPC failure during wait: verifies on-chain state first, and if
 *    still unconfirmed throws TxStatusUnverifiedError instead of claiming a
 *    definite failure that would encourage duplicate submissions.
 */
export async function confirmTxWithReconciliation(
  params: ConfirmTxParams,
): Promise<ConfirmTxResult> {
  const {
    hash,
    waitReceipt,
    verifyOnChain,
    onSynced,
    syncRetries = DEFAULT_SYNC_RETRIES,
    syncDelayMs = DEFAULT_SYNC_DELAY_MS,
    verifyInitialDelayMs = DEFAULT_VERIFY_INITIAL_DELAY_MS,
    verifyIntervalMs = DEFAULT_VERIFY_INTERVAL_MS,
    reconcileGraceChecks = DEFAULT_RECONCILE_GRACE_CHECKS,
    reconcileDelayMs = DEFAULT_RECONCILE_DELAY_MS,
    sleep = defaultSleep,
  } = params;

  const controller = new AbortController();

  type RaceOutcome =
    | { kind: "receipt"; status: TransactionReceipt["status"] }
    | { kind: "receipt-error"; error: unknown }
    | { kind: "verified-by-state" };

  const receiptPromise: Promise<RaceOutcome> = waitReceipt(hash, controller.signal)
    .then((receipt) => ({ kind: "receipt" as const, status: receipt.status }))
    .catch((error) => ({ kind: "receipt-error" as const, error }));

  const outcome: RaceOutcome = verifyOnChain
    ? await new Promise<RaceOutcome>((resolve) => {
        let settled = false;
        const finish = (value: RaceOutcome) => {
          if (settled) return;
          settled = true;
          controller.abort();
          resolve(value);
        };

        void receiptPromise.then(finish);

        void (async () => {
          await sleep(verifyInitialDelayMs, controller.signal);
          while (!controller.signal.aborted && !settled) {
            if (await safeVerify(verifyOnChain)) {
              finish({ kind: "verified-by-state" });
              return;
            }
            if (controller.signal.aborted || settled) return;
            await sleep(verifyIntervalMs, controller.signal);
          }
        })();
      })
    : await receiptPromise;

  if (outcome.kind === "receipt") {
    if (outcome.status !== "success") {
      await safeSync(onSynced);
      throw new TxRevertedError(hash);
    }
    await waitForOnChainSync({
      verifyOnChain,
      onSynced,
      retries: syncRetries,
      delayMs: syncDelayMs,
      sleep: (ms) => sleep(ms),
    });
    return { status: "confirmed", hash, verifiedByState: false };
  }

  if (outcome.kind === "verified-by-state") {
    await safeSync(onSynced);
    return { status: "confirmed", hash, verifiedByState: true };
  }

  // Receipt lookup failed (RPC outage, timeout, replaced/relayed tx).
  // Reconcile against on-chain state before reporting anything to the user.
  if (verifyOnChain) {
    for (let check = 0; check < reconcileGraceChecks; check++) {
      if (await safeVerify(verifyOnChain)) {
        await safeSync(onSynced);
        return { status: "confirmed", hash, verifiedByState: true };
      }
      if (check < reconcileGraceChecks - 1) {
        await sleep(reconcileDelayMs);
      }
    }
  }

  await safeSync(onSynced);
  throw new TxStatusUnverifiedError(hash, outcome.error);
}
