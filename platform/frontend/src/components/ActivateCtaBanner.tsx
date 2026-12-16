"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { readContract } from "@wagmi/core";
import { useWriteContract } from "wagmi";
import type { Address } from "viem";
import { config } from "@/app/providers";
import { abis, CHAIN_ID } from "@/contracts";
import { Spinner } from "./Spinner";
import { TxConfirmedBanner, TxUnverifiedBanner } from "./TxFeedbackBanner";
import { useTxNotify } from "@/lib/useTxNotify";
import { useExpectedChain } from "@/lib/useExpectedChain";
import { waitForTx } from "@/lib/waitForTx";
import {
  confirmTxWithReconciliation,
  isUserRejection,
  shortenTxError,
  TxStatusUnverifiedError,
} from "@/lib/txLifecycle";

const WAGMI_CHAIN_ID = CHAIN_ID as never;

/**
 * Permissionless CTA once a campaign has crossed minCap but remains in
 * Funding. Any connected wallet can activate because all release
 * conditions are enforced on-chain.
 *
 * Rendered only when all conditions line up (or briefly after activation
 * so the user sees persistent confirmation with an explorer link):
 *   - state === Funding (0)
 *   - currentSupply >= minCap
 */
export function ActivateCtaBanner({
  campaignAddress,
  currentState,
  currentSupply,
  minCap,
  onActivated,
}: {
  campaignAddress: Address;
  currentState: number;
  currentSupply: bigint;
  minCap: bigint;
  onActivated?: () => Promise<void> | void;
}) {
  const t = useTranslations("detail.activateCta");
  const tx = useTranslations("tx");
  const notify = useTxNotify();
  const { expectedChain, isSwitching, isWrongChain, switchToExpectedChain } =
    useExpectedChain();
  const { writeContractAsync } = useWriteContract();
  const inFlightRef = useRef(false);

  const [pending, setPending] = useState<"sig" | "chain" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmedHash, setConfirmedHash] = useState<`0x${string}` | null>(null);
  const [unverifiedHash, setUnverifiedHash] = useState<`0x${string}` | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [unverifiedNote, setUnverifiedNote] = useState<string | null>(null);

  // If background polling confirms activation while we were showing an
  // unverified warning, immediately promote it to confirmed.
  useEffect(() => {
    if (unverifiedHash && currentState !== 0) {
      setConfirmedHash(unverifiedHash);
      setUnverifiedHash(null);
      setUnverifiedNote(null);
      notify.success(tx("activateConfirmed"), unverifiedHash);
    }
  }, [currentState, notify, tx, unverifiedHash]);

  const verifyActivatedOnChain = async (): Promise<boolean> => {
    const stateRaw = await readContract(config, {
      address: campaignAddress,
      abi: abis.Campaign as never,
      chainId: WAGMI_CHAIN_ID,
      functionName: "state",
    });
    return Number(stateRaw ?? 0) !== 0;
  };

  if (confirmedHash) {
    return (
      <TxConfirmedBanner
        title={t("confirmedTitle")}
        body={t("confirmedBody")}
        hash={confirmedHash}
        onDismiss={() => setConfirmedHash(null)}
        className="mb-6"
      />
    );
  }

  const shouldShow = currentState === 0 && minCap > 0n && currentSupply >= minCap;
  if (!shouldShow && !unverifiedHash) return null;

  const handleCheckStatus = async () => {
    if (!unverifiedHash || checkingStatus) return;
    setCheckingStatus(true);
    setUnverifiedNote(null);
    try {
      const confirmed = await verifyActivatedOnChain();
      await onActivated?.();
      if (confirmed) {
        const hash = unverifiedHash;
        setUnverifiedHash(null);
        setConfirmedHash(hash);
        notify.success(tx("activateConfirmed"), hash);
      } else {
        setUnverifiedNote(tx("statusStillPending"));
      }
    } catch {
      setUnverifiedNote(tx("statusStillPending"));
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleActivate = async () => {
    if (inFlightRef.current || pending !== null || unverifiedHash !== null) {
      return;
    }
    if (isWrongChain) {
      try {
        await switchToExpectedChain();
      } catch (err) {
        if (!isUserRejection(err)) setError(shortenTxError(err));
      }
      return;
    }

    inFlightRef.current = true;
    setError(null);
    setUnverifiedNote(null);
    setPending("sig");
    try {
      const hash = await writeContractAsync({
        address: campaignAddress,
        chainId: WAGMI_CHAIN_ID,
        abi: abis.Campaign as never,
        functionName: "activateCampaign",
      });
      setPending("chain");
      await confirmTxWithReconciliation({
        hash,
        waitReceipt: (txHash, signal) => waitForTx(txHash, { signal }),
        verifyOnChain: verifyActivatedOnChain,
        onSynced: async () => {
          await onActivated?.();
        },
      });
      setConfirmedHash(hash);
      notify.success(tx("activateConfirmed"), hash);
    } catch (err) {
      if (err instanceof TxStatusUnverifiedError) {
        setUnverifiedHash(err.hash);
        setError(null);
        notify.info(tx("unverifiedTitle"), tx("unverifiedBody"));
      } else if (!isUserRejection(err)) {
        setError(shortenTxError(err));
        notify.error(tx("activateFailed"), err);
      }
      console.error(err);
    } finally {
      inFlightRef.current = false;
      setPending(null);
    }
  };

  return (
    <div className="mb-6 flex flex-col gap-3">
      {unverifiedHash && (
        <TxUnverifiedBanner
          hash={unverifiedHash}
          checking={checkingStatus}
          statusNote={unverifiedNote}
          onCheckStatus={handleCheckStatus}
          onAllowRetry={() => {
            setUnverifiedHash(null);
            setUnverifiedNote(null);
          }}
        />
      )}

      {shouldShow && (
        <div className="bg-primary-fixed/30 border border-primary/30 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex flex-col md:flex-row md:items-center gap-3 justify-between">
            <div className="flex items-start gap-3">
              <svg
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="text-primary shrink-0 mt-0.5"
              >
                <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
              </svg>
              <div>
                <div className="font-bold text-primary-container text-sm">
                  {t("title")}
                </div>
                <p className="text-xs text-on-surface mt-0.5">{t("body")}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleActivate}
              disabled={pending !== null || unverifiedHash !== null || isSwitching}
              className="regen-gradient text-white rounded-full h-11 px-6 text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {(pending !== null || isSwitching) && <Spinner size={16} />}
              {isWrongChain
                ? tx("switchNetworkToContinue", { network: expectedChain.name })
                : pending === "sig"
                  ? t("sig")
                  : pending === "chain"
                    ? t("chain")
                    : t("cta")}
            </button>
          </div>
          {error && (
            <div className="w-full bg-red-50 border border-red-200 text-error rounded-lg p-2.5 text-xs break-words">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
