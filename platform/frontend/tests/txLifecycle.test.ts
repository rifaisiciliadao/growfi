import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  confirmTxWithReconciliation,
  isUserRejection,
  shortenTxError,
  TxRevertedError,
  TxStatusUnverifiedError,
} from "../src/lib/txLifecycle.ts";

const HASH = "0x1111111111111111111111111111111111111111111111111111111111111111" as const;

function timerSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

test("confirms receipt and retries onSynced until lagging RPC catches up", async () => {
  let syncCalls = 0;
  let verifyCalls = 0;

  const result = await confirmTxWithReconciliation({
    hash: HASH,
    waitReceipt: async () => ({ status: "success" }),
    verifyOnChain: async () => {
      verifyCalls += 1;
      return verifyCalls >= 3;
    },
    onSynced: async () => {
      syncCalls += 1;
    },
    syncRetries: 5,
    syncDelayMs: 1,
    verifyInitialDelayMs: 500,
    sleep: timerSleep,
  });

  assert.equal(result.status, "confirmed");
  assert.equal(result.verifiedByState, false);
  assert.equal(verifyCalls, 3);
  assert.equal(syncCalls, 3);
});

test("throws TxRevertedError when receipt status is reverted", async () => {
  let synced = 0;

  await assert.rejects(
    () =>
      confirmTxWithReconciliation({
        hash: HASH,
        waitReceipt: async () => ({ status: "reverted" }),
        verifyOnChain: async () => false,
        onSynced: async () => {
          synced += 1;
        },
        verifyInitialDelayMs: 500,
        sleep: timerSleep,
      }),
    (err: unknown) => err instanceof TxRevertedError && err.hash === HASH,
  );
  assert.equal(synced, 1);
});

test("reconciles to confirmed when waitReceipt fails (RPC error) but on-chain state changed", async () => {
  let checks = 0;
  let synced = 0;

  const result = await confirmTxWithReconciliation({
    hash: HASH,
    waitReceipt: async () => {
      throw new Error("HTTP 525 SSL handshake failed");
    },
    verifyOnChain: async () => {
      checks += 1;
      return checks >= 2;
    },
    onSynced: async () => {
      synced += 1;
    },
    verifyInitialDelayMs: 500,
    reconcileGraceChecks: 3,
    reconcileDelayMs: 1,
    sleep: timerSleep,
  });

  assert.equal(result.status, "confirmed");
  assert.equal(result.verifiedByState, true);
  assert.equal(checks, 2);
  assert.equal(synced, 1);
});

test("resolves via periodic on-chain check when receipt hangs (EIP-7702 relayer / replaced tx)", async () => {
  let aborted = false;
  let checks = 0;
  let synced = 0;

  const result = await confirmTxWithReconciliation({
    hash: HASH,
    waitReceipt: (_hash, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
    verifyOnChain: async () => {
      checks += 1;
      return checks >= 2;
    },
    onSynced: async () => {
      synced += 1;
    },
    verifyInitialDelayMs: 2,
    verifyIntervalMs: 2,
    sleep: timerSleep,
  });

  assert.equal(result.status, "confirmed");
  assert.equal(result.verifiedByState, true);
  assert.equal(aborted, true);
  assert.equal(synced, 1);
});

test("throws TxStatusUnverifiedError when receipt fails and on-chain state has not changed", async () => {
  let checks = 0;
  let synced = 0;

  await assert.rejects(
    () =>
      confirmTxWithReconciliation({
        hash: HASH,
        waitReceipt: async () => {
          throw new Error("RPC timeout");
        },
        verifyOnChain: async () => {
          checks += 1;
          return false;
        },
        onSynced: async () => {
          synced += 1;
        },
        verifyInitialDelayMs: 500,
        reconcileGraceChecks: 3,
        reconcileDelayMs: 1,
        sleep: timerSleep,
      }),
    (err: unknown) => err instanceof TxStatusUnverifiedError && err.hash === HASH,
  );
  assert.equal(checks, 3);
  assert.equal(synced, 1);
});

test("isUserRejection and shortenTxError handle wallet errors cleanly", () => {
  assert.equal(isUserRejection({ code: 4001 }), true);
  assert.equal(isUserRejection({ name: "UserRejectedRequestError" }), true);
  assert.equal(isUserRejection({ cause: { shortMessage: "User rejected the request." } }), true);
  assert.equal(isUserRejection(new Error("execution reverted: MinCapNotReached")), false);

  assert.equal(
    shortenTxError({ shortMessage: "Execution reverted", message: "huge\nstack\ndump" }),
    "Execution reverted",
  );
  assert.equal(
    shortenTxError(new Error("First line error\nRequest Arguments:\n  from: 0x123")),
    "First line error",
  );
});

test("all 5 frontend locales share identical i18n keys for tx, activateCta, stake, and manage", () => {
  const messagesDir = path.resolve(import.meta.dirname, "../src/messages");
  const locales = ["en", "it", "es", "fr", "pt"];
  const collectKeys = (obj: Record<string, unknown>, prefix = ""): string[] => {
    const out: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      const next = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        out.push(...collectKeys(v as Record<string, unknown>, next));
      } else {
        out.push(next);
      }
    }
    return out.sort();
  };

  const en = JSON.parse(fs.readFileSync(path.join(messagesDir, "en.json"), "utf8"));
  const enTx = collectKeys(en.tx);
  const enActivate = collectKeys(en.detail.activateCta);
  const enStake = collectKeys(en.detail.stake);

  for (const locale of locales.slice(1)) {
    const data = JSON.parse(fs.readFileSync(path.join(messagesDir, `${locale}.json`), "utf8"));
    assert.deepEqual(collectKeys(data.tx), enTx, `tx keys mismatch in ${locale}`);
    assert.deepEqual(
      collectKeys(data.detail.activateCta),
      enActivate,
      `detail.activateCta keys mismatch in ${locale}`,
    );
    assert.deepEqual(
      collectKeys(data.detail.stake),
      enStake,
      `detail.stake keys mismatch in ${locale}`,
    );
    assert.equal(
      typeof data.detail.manage.lifecycleConfirmedBody,
      "string",
      `missing detail.manage.lifecycleConfirmedBody in ${locale}`,
    );
  }
});

test("mainnet RPC fallback excludes dead eth.llamarpc.com", () => {
  const providersSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/app/providers.tsx"),
    "utf8",
  );
  assert.equal(providersSrc.includes("eth.llamarpc.com"), false);
  assert.equal(providersSrc.includes("https://ethereum-rpc.publicnode.com"), true);
  assert.equal(providersSrc.includes("https://eth.drpc.org"), true);
});
