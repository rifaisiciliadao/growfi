"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { readContract } from "@wagmi/core";
import {
  useAccount,
  useReadContract,
  useReadContracts,
  useWriteContract,
} from "wagmi";
import { formatUnits, parseUnits, type Address } from "viem";
import { config } from "@/app/providers";
import { abis, CHAIN_ID } from "@/contracts";
import { erc20Abi } from "@/contracts/erc20";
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
import {
  isSocialVerificationActive,
  useBatchProducerProfiles,
  useCampaignStakers,
} from "@/lib/subgraph";
import { useBatchEnsNames } from "@/lib/ens";
import { SocialVerificationBadge } from "@/components/SocialVerificationBadge";

interface Props {
  campaignAddress: string;
  campaignToken: Address;
  stakingVault: Address;
  yieldToken: Address;
  seasonDuration: bigint; // in seconds
  onMutated?: () => Promise<void> | void;
}

type Position = {
  id: bigint;
  amount: bigint;
  startTime: bigint;
  seasonId: bigint;
  active: boolean;
  earned: bigint;
};

type StakeActionKind = "approve" | "stake" | "claim" | "unstake" | "restake";

type UnverifiedStakeTx = {
  kind: StakeActionKind;
  hash: `0x${string}`;
  verifyOnChain: () => Promise<boolean>;
  targetAmount?: bigint;
  prevPositionCount?: number;
};

const stakingAbi = abis.StakingVault as never;
const WAGMI_CHAIN_ID = CHAIN_ID as never;

export function StakingPanel({
  campaignAddress,
  campaignToken,
  stakingVault,
  yieldToken,
  seasonDuration,
  onMutated,
}: Props) {
  const t = useTranslations("detail.stake");
  const tx = useTranslations("tx");
  const notify = useTxNotify();
  const queryClient = useQueryClient();
  const { address: user, isConnected } = useAccount();
  const { expectedChain, isSwitching, isWrongChain, switchToExpectedChain } =
    useExpectedChain();

  type TxPhase = "sig" | "chain";
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState<{
    kind: StakeActionKind;
    phase: TxPhase;
  } | null>(null);
  const [stakeAmount, setStakeAmount] = useState("");
  const [txError, setTxError] = useState<string | null>(null);
  const [lastSuccess, setLastSuccess] = useState<{
    kind: StakeActionKind;
    hash: `0x${string}`;
  } | null>(null);
  const [unverifiedTx, setUnverifiedTx] = useState<UnverifiedStakeTx | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [unverifiedNote, setUnverifiedNote] = useState<string | null>(null);

  const { writeContractAsync } = useWriteContract();

  // 1) Load position IDs for the user
  const { data: positionIds, refetch: refetchIds } = useReadContract({
    address: stakingVault,
    abi: stakingAbi,
    chainId: WAGMI_CHAIN_ID,
    functionName: "getPositions",
    args: user ? [user] : undefined,
    query: { enabled: !!user, refetchInterval: 10_000 },
  }) as { data: bigint[] | undefined; refetch: () => Promise<unknown> };

  // 2) For each id, read position struct + earned
  const positionContracts = useMemo(() => {
    if (!positionIds) return [];
    return positionIds.flatMap((id) => [
      {
        address: stakingVault,
        abi: stakingAbi,
        chainId: WAGMI_CHAIN_ID,
        functionName: "positions",
        args: [id],
      },
      {
        address: stakingVault,
        abi: stakingAbi,
        chainId: WAGMI_CHAIN_ID,
        functionName: "earned",
        args: [id],
      },
    ]);
  }, [positionIds, stakingVault]);

  const { data: positionData, refetch: refetchPositions } = useReadContracts({
    contracts: positionContracts as never,
    query: { enabled: positionContracts.length > 0, refetchInterval: 10_000 },
  });

  const positions: Position[] = useMemo(() => {
    if (!positionIds || !positionData) return [];
    type MaybeResult = { result?: unknown };
    const results = positionData as readonly MaybeResult[];
    return positionIds
      .map((id, i) => {
        const posResult = results[i * 2]?.result as
          | readonly [Address, bigint, bigint, bigint, bigint, boolean]
          | undefined;
        const earned = (results[i * 2 + 1]?.result as bigint) ?? 0n;
        if (!posResult) return null;
        return {
          id,
          amount: posResult[1],
          startTime: posResult[2],
          seasonId: posResult[4],
          active: posResult[5],
          earned,
        };
      })
      .filter((p): p is Position => p !== null && p.active);
  }, [positionIds, positionData]);

  // 3) User token balance + allowance
  const { data: balAllow, refetch: refetchBalAllow } = useReadContracts({
    contracts: user
      ? [
          {
            address: campaignToken,
            abi: erc20Abi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "balanceOf",
            args: [user],
          },
          {
            address: campaignToken,
            abi: erc20Abi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "allowance",
            args: [user, stakingVault],
          },
          {
            address: campaignToken,
            abi: erc20Abi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "symbol",
          },
        ]
      : [],
    query: { enabled: !!user, refetchInterval: 10_000 },
  });

  const balance = (balAllow?.[0]?.result as bigint) ?? 0n;
  const allowance = (balAllow?.[1]?.result as bigint) ?? 0n;
  const symbol = (balAllow?.[2]?.result as string) ?? "CAMP";

  // Yield token symbol — what stakers earn (e.g. "OIL" instead of generic $YIELD)
  const { data: yieldSymbolRaw } = useReadContract({
    address: yieldToken,
    abi: erc20Abi,
    chainId: WAGMI_CHAIN_ID,
    functionName: "symbol",
  });
  const yieldSymbol = (yieldSymbolRaw as string | undefined) ?? "YIELD";

  // 4) Current season for restake eligibility + active-season guard
  const { data: currentSeasonId, refetch: refetchSeasonId } = useReadContract({
    address: stakingVault,
    abi: stakingAbi,
    chainId: WAGMI_CHAIN_ID,
    functionName: "currentSeasonId",
    query: { refetchInterval: 10_000 },
  }) as { data: bigint | undefined; refetch: () => Promise<unknown> };

  // Season struct layout (StakingVault.Season):
  //   0 startTime, 1 endTime, 2 totalYieldMinted, 3 rewardPerTokenAtEnd,
  //   4 totalYieldOwed, 5 active, 6 existed.
  // Pre-flight check avoids submitting stake txs that will revert with
  // NoActiveSeason — the contract rejects stakes when no season is running.
  const {
    data: currentSeasonData,
    isLoading: seasonLoading,
    refetch: refetchSeasonData,
  } = useReadContract({
    address: stakingVault,
    abi: stakingAbi,
    chainId: WAGMI_CHAIN_ID,
    functionName: "seasons",
    args:
      currentSeasonId !== undefined && currentSeasonId > 0n
        ? [currentSeasonId]
        : undefined,
    query: {
      enabled: currentSeasonId !== undefined && currentSeasonId > 0n,
      refetchInterval: 10_000,
    },
  }) as {
    data:
      | readonly [
          bigint, // startTime
          bigint, // endTime
          bigint, // totalYieldMinted
          bigint, // rewardPerTokenAtEnd
          bigint, // totalYieldOwed
          boolean, // active
          boolean, // existed
        ]
      | undefined;
    isLoading: boolean;
    refetch: () => Promise<unknown>;
  };

  const seasonActive =
    currentSeasonId !== undefined &&
    currentSeasonId > 0n &&
    !!currentSeasonData?.[5];
  // Don't flash the "no active season" banner during the initial fetch.
  // Wait until currentSeasonId is resolved AND the seasons() read has
  // settled before declaring there's no active season.
  const seasonDataResolved =
    currentSeasonId !== undefined &&
    (currentSeasonId === 0n || !seasonLoading);
  const showNoSeasonBanner = seasonDataResolved && !seasonActive;

  const stakeAmountWei = useMemo(() => {
    if (!stakeAmount || Number(stakeAmount) <= 0) return 0n;
    try {
      return parseUnits(stakeAmount, 18);
    } catch {
      return 0n;
    }
  }, [stakeAmount]);

  const needsApproval = stakeAmountWei > 0n && allowance < stakeAmountWei;
  // StakingVault.stake() reverts with TooManyPositions once a user holds
  // 50 active positions. Guard against it so the tx doesn't revert.
  const MAX_POSITIONS_PER_USER = 50;
  const activePositionCount = positions.filter((p) => p.active).length;
  const tooManyPositions = activePositionCount >= MAX_POSITIONS_PER_USER;
  const canStake =
    isConnected &&
    !isWrongChain &&
    stakeAmountWei > 0n &&
    stakeAmountWei <= balance &&
    seasonActive &&
    !tooManyPositions &&
    unverifiedTx === null;

  const refetchAll = useCallback(async () => {
    await Promise.allSettled([
      refetchBalAllow(),
      refetchIds(),
      refetchPositions(),
      refetchSeasonId(),
      refetchSeasonData(),
      queryClient.invalidateQueries({
        queryKey: ["subgraph", "stakers", campaignAddress.toLowerCase()],
      }),
      Promise.resolve(onMutated?.()),
    ]);
  }, [
    campaignAddress,
    onMutated,
    queryClient,
    refetchBalAllow,
    refetchIds,
    refetchPositions,
    refetchSeasonData,
    refetchSeasonId,
  ]);

  function successKey(kind: StakeActionKind) {
    if (kind === "approve") return "approval" as const;
    if (kind === "claim") return "claimYield" as const;
    return kind;
  }

  function successBody(kind: StakeActionKind) {
    if (kind === "approve") return t("approvalReadyBody", { symbol });
    if (kind === "stake") return t("stakeConfirmedBody", { symbol });
    if (kind === "claim") return t("claimConfirmedBody");
    if (kind === "unstake") return t("unstakeConfirmedBody");
    return t("restakeConfirmedBody");
  }

  // Auto-resolve an unverified tx banner if background polling confirms the
  // expected on-chain transition.
  useEffect(() => {
    if (!unverifiedTx) return;
    const approveConfirmed =
      unverifiedTx.kind === "approve" &&
      unverifiedTx.targetAmount !== undefined &&
      allowance >= unverifiedTx.targetAmount;
    const stakeConfirmed =
      unverifiedTx.kind === "stake" &&
      unverifiedTx.prevPositionCount !== undefined &&
      (positionIds?.length ?? 0) > unverifiedTx.prevPositionCount;

    if (approveConfirmed || stakeConfirmed) {
      const { kind, hash } = unverifiedTx;
      setUnverifiedTx(null);
      setUnverifiedNote(null);
      setLastSuccess({ kind, hash });
      if (kind === "stake") setStakeAmount("");
      notify.success(tx(`${successKey(kind)}Confirmed`), hash);
      void refetchAll();
    }
  }, [allowance, notify, positionIds, refetchAll, tx, unverifiedTx]);

  const handleCheckUnverified = async () => {
    if (!unverifiedTx || checkingStatus) return;
    setCheckingStatus(true);
    setUnverifiedNote(null);
    try {
      const confirmed = await unverifiedTx.verifyOnChain();
      await refetchAll();
      if (confirmed) {
        const { kind, hash } = unverifiedTx;
        setUnverifiedTx(null);
        setLastSuccess({ kind, hash });
        if (kind === "stake") setStakeAmount("");
        notify.success(tx(`${successKey(kind)}Confirmed`), hash);
      } else {
        setUnverifiedNote(tx("statusStillPending"));
      }
    } catch {
      setUnverifiedNote(tx("statusStillPending"));
    } finally {
      setCheckingStatus(false);
    }
  };

  /**
   * Imperative tx flow: sig → chain → on-chain reconciliation → await refetch → done.
   * Guards against double submission and verifies actual on-chain state when
   * receipt polling fails transiently or a Smart Account / Gas Station relayer
   * executes the transaction.
   */
  const runTx = async (
    kind: StakeActionKind,
    args: Parameters<typeof writeContractAsync>[0],
    opts: {
      verifyOnChain: () => Promise<boolean>;
      targetAmount?: bigint;
      prevPositionCount?: number;
    },
  ) => {
    if (inFlightRef.current || pending !== null || unverifiedTx !== null) {
      return;
    }
    if (isWrongChain) {
      try {
        await switchToExpectedChain();
      } catch (err) {
        if (!isUserRejection(err)) setTxError(shortenTxError(err));
      }
      return;
    }

    inFlightRef.current = true;
    setTxError(null);
    setLastSuccess(null);
    setUnverifiedNote(null);
    setPending({ kind, phase: "sig" });
    try {
      const hash = await writeContractAsync({
        ...args,
        chainId: WAGMI_CHAIN_ID,
      });
      setPending({ kind, phase: "chain" });
      await confirmTxWithReconciliation({
        hash,
        waitReceipt: (txHash, signal) => waitForTx(txHash, { signal }),
        verifyOnChain: opts.verifyOnChain,
        onSynced: refetchAll,
      });
      if (kind === "stake") setStakeAmount("");
      setLastSuccess({ kind, hash });
      notify.success(tx(`${successKey(kind)}Confirmed`), hash);
    } catch (err) {
      if (err instanceof TxStatusUnverifiedError) {
        setUnverifiedTx({
          kind,
          hash: err.hash,
          verifyOnChain: opts.verifyOnChain,
          targetAmount: opts.targetAmount,
          prevPositionCount: opts.prevPositionCount,
        });
        setTxError(null);
        notify.info(tx("unverifiedTitle"), tx("unverifiedBody"));
      } else if (!isUserRejection(err)) {
        setTxError(shortenTxError(err));
        notify.error(tx(`${successKey(kind)}Failed`), err);
      }
      console.error(err);
    } finally {
      inFlightRef.current = false;
      setPending(null);
    }
  };

  const pendingKind = pending?.kind ?? null;
  const pendingPhase = pending?.phase ?? null;
  const actionsLocked = pendingKind !== null || unverifiedTx !== null || isSwitching;

  const handleApprove = () => {
    if (!user || stakeAmountWei <= 0n) return;
    const targetAmount = stakeAmountWei;
    return runTx(
      "approve",
      {
        address: campaignToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [stakingVault, targetAmount],
      },
      {
        targetAmount,
        verifyOnChain: async () => {
          const currentAllowance = (await readContract(config, {
            address: campaignToken,
            abi: erc20Abi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "allowance",
            args: [user, stakingVault],
          })) as bigint;
          return currentAllowance >= targetAmount;
        },
      },
    );
  };

  const handleStake = () => {
    if (!user || stakeAmountWei <= 0n) return;
    const targetAmount = stakeAmountWei;
    const prevPositionCount = positionIds?.length ?? 0;
    return runTx(
      "stake",
      {
        address: stakingVault,
        abi: stakingAbi,
        functionName: "stake",
        args: [targetAmount],
      },
      {
        targetAmount,
        prevPositionCount,
        verifyOnChain: async () => {
          const latestIds = (await readContract(config, {
            address: stakingVault,
            abi: stakingAbi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "getPositions",
            args: [user],
          })) as bigint[];
          return latestIds.length > prevPositionCount;
        },
      },
    );
  };

  const handleClaim = async (pos: Position) => {
    if (!user) return;
    let prevYieldBalance: bigint | null = null;
    if (pos.earned > 0n) {
      try {
        prevYieldBalance = (await readContract(config, {
          address: yieldToken,
          abi: erc20Abi,
          chainId: WAGMI_CHAIN_ID,
          functionName: "balanceOf",
          args: [user],
        })) as bigint;
      } catch {
        prevYieldBalance = null;
      }
    }
    return runTx(
      "claim",
      {
        address: stakingVault,
        abi: stakingAbi,
        functionName: "claimYield",
        args: [pos.id],
      },
      {
        verifyOnChain: async () => {
          if (prevYieldBalance === null) return false;
          const latestYieldBalance = (await readContract(config, {
            address: yieldToken,
            abi: erc20Abi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "balanceOf",
            args: [user],
          })) as bigint;
          return latestYieldBalance > prevYieldBalance;
        },
      },
    );
  };

  const handleUnstake = (positionId: bigint) =>
    runTx(
      "unstake",
      {
        address: stakingVault,
        abi: stakingAbi,
        functionName: "unstake",
        args: [positionId],
      },
      {
        verifyOnChain: async () => {
          const latestPos = (await readContract(config, {
            address: stakingVault,
            abi: stakingAbi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "positions",
            args: [positionId],
          })) as readonly [Address, bigint, bigint, bigint, bigint, boolean];
          return latestPos[5] === false;
        },
      },
    );

  const handleRestake = (positionId: bigint) => {
    const targetSeasonId = currentSeasonId;
    return runTx(
      "restake",
      {
        address: stakingVault,
        abi: stakingAbi,
        functionName: "restake",
        args: [positionId],
      },
      {
        verifyOnChain: async () => {
          if (targetSeasonId === undefined) return false;
          const latestPos = (await readContract(config, {
            address: stakingVault,
            abi: stakingAbi,
            chainId: WAGMI_CHAIN_ID,
            functionName: "positions",
            args: [positionId],
          })) as readonly [Address, bigint, bigint, bigint, bigint, boolean];
          return latestPos[4] === targetSeasonId;
        },
      },
    );
  };

  const approveButtonLabel =
    pendingKind === "approve"
      ? pendingPhase === "sig"
        ? t("approvingSig")
        : t("approvingChain")
      : isWrongChain
        ? tx("switchNetworkToContinue", { network: expectedChain.name })
        : t("approveToStake", { symbol });

  const stakeButtonLabel =
    pendingKind === "stake"
      ? pendingPhase === "sig"
        ? t("stakingSig")
        : t("stakingChain")
      : isWrongChain
        ? tx("switchNetworkToContinue", { network: expectedChain.name })
        : !isConnected
          ? t("connectFirst")
          : stakeAmountWei > balance
            ? t("insufficientBalance")
            : t("newStake", { symbol });

  return (
    <div className="bg-surface-container-lowest rounded-2xl p-8 border border-outline-variant/15">
      <h2 className="text-2xl font-bold tracking-tight text-on-surface mb-2">
        {t("title")}
      </h2>
      <p className="text-sm text-on-surface-variant mb-6">
        {t("subtitleTokens", { stake: symbol, yield: yieldSymbol })}
      </p>

      {showNoSeasonBanner && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-6 flex items-start gap-3">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="currentColor"
            className="text-amber-600 shrink-0 mt-0.5"
          >
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
          </svg>
          <div>
            <div className="font-semibold text-amber-900 text-sm">
              {t("noActiveSeason")}
            </div>
            <p className="text-xs text-amber-800 mt-0.5">
              {t("noActiveSeasonHint")}
            </p>
          </div>
        </div>
      )}

      {lastSuccess && (
        <TxConfirmedBanner
          title={tx(`${successKey(lastSuccess.kind)}Confirmed`)}
          body={successBody(lastSuccess.kind)}
          hash={lastSuccess.hash}
          onDismiss={() => setLastSuccess(null)}
          className="mb-4"
        />
      )}

      {unverifiedTx && (
        <TxUnverifiedBanner
          hash={unverifiedTx.hash}
          checking={checkingStatus}
          statusNote={unverifiedNote}
          onCheckStatus={handleCheckUnverified}
          onAllowRetry={() => {
            setUnverifiedTx(null);
            setUnverifiedNote(null);
          }}
          className="mb-4"
        />
      )}

      {txError && (
        <div className="bg-red-50 border border-red-200 text-error rounded-xl p-3 mb-4 text-xs break-words">
          {txError}
        </div>
      )}

      {/* New stake form */}
      <div className="bg-surface-container-low rounded-xl p-5 mb-6 border border-outline-variant/15">
        <div className="flex justify-between items-center mb-2">
          <label className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant">
            {t("newStakeAmount")}
          </label>
          <button
            type="button"
            onClick={() => setStakeAmount(formatUnits(balance, 18))}
            disabled={actionsLocked}
            className="inline-flex items-center min-h-[32px] px-2 -mx-2 text-xs text-on-surface-variant hover:text-primary transition-colors disabled:opacity-50"
          >
            {t("availableBalance", {
              amount: Number(formatUnits(balance, 18)).toFixed(2),
              symbol,
            })}
          </button>
        </div>
        <div className="flex justify-between items-center mb-3">
          <input
            type="number"
            value={stakeAmount}
            onChange={(e) => setStakeAmount(e.target.value)}
            disabled={actionsLocked}
            placeholder="0.00"
            className="bg-transparent border-none outline-none text-3xl font-bold text-on-surface w-full p-0 focus:ring-0 disabled:opacity-60"
          />
          <div className="bg-surface-container-highest rounded-full px-3 py-1 ml-2">
            <span className="text-sm font-semibold text-on-surface">
              ${symbol}
            </span>
          </div>
        </div>
        {isWrongChain ? (
          <button
            type="button"
            onClick={() => void switchToExpectedChain()}
            disabled={!isConnected || actionsLocked}
            className="w-full regen-gradient text-white rounded-xl h-12 font-semibold hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isSwitching && <Spinner size={18} />}
            {tx("switchNetworkToContinue", { network: expectedChain.name })}
          </button>
        ) : needsApproval ? (
          <button
            type="button"
            onClick={handleApprove}
            disabled={!canStake || actionsLocked}
            className="w-full regen-gradient text-white rounded-xl h-12 font-semibold hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {pendingKind === "approve" && <Spinner size={18} />}
            {approveButtonLabel}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStake}
            disabled={!canStake || actionsLocked}
            className="w-full regen-gradient text-white rounded-xl h-12 font-semibold hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {pendingKind === "stake" && <Spinner size={18} />}
            {stakeButtonLabel}
          </button>
        )}
      </div>

      {/* Existing positions */}
      {positions.length === 0 ? (
        <p className="text-sm text-on-surface-variant text-center py-8">
          {t("noPositions")}
        </p>
      ) : (
        <div className="space-y-3">
          {positions.map((pos) => (
            <PositionCard
              key={String(pos.id)}
              pos={pos}
              symbol={symbol}
              yieldSymbol={yieldSymbol}
              seasonDuration={seasonDuration}
              currentSeasonId={currentSeasonId}
              pendingKind={pendingKind}
              actionsLocked={actionsLocked || isWrongChain}
              onClaim={() => void handleClaim(pos)}
              onUnstake={() => void handleUnstake(pos.id)}
              onRestake={() => void handleRestake(pos.id)}
            />
          ))}
        </div>
      )}

      <CampaignStakersList campaignAddress={campaignAddress} symbol={symbol} />
    </div>
  );
}

function CampaignStakersList({
  campaignAddress,
  symbol,
}: {
  campaignAddress: string;
  symbol: string;
}) {
  const t = useTranslations("detail.stake");
  const tProducer = useTranslations("grower");
  const { data: stakers, isLoading } = useCampaignStakers(campaignAddress);
  const addresses = (stakers ?? []).map((staker) => staker.user);
  const { data: profiles } = useBatchProducerProfiles(addresses);
  const { data: ensNames } = useBatchEnsNames(addresses);

  return (
    <div className="mt-8 border-t border-outline-variant/15 pt-6">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h3 className="text-xs font-bold uppercase tracking-[0.16em] text-on-surface">
          {t("stakersTitle")}
        </h3>
        <span className="text-xs text-on-surface-variant">
          {t("stakersCount", { count: stakers?.length ?? 0 })}
        </span>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="h-9 w-9 animate-pulse rounded-full bg-surface-container-high" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3 w-36 animate-pulse rounded bg-surface-container-high" />
                <div className="h-2.5 w-24 animate-pulse rounded bg-surface-container-high" />
              </div>
              <div className="h-4 w-20 animate-pulse rounded bg-surface-container-high" />
            </div>
          ))}
        </div>
      ) : !stakers || stakers.length === 0 ? (
        <div className="rounded-xl bg-surface-container-low p-5 text-center text-sm text-on-surface-variant">
          {t("stakersEmpty")}
        </div>
      ) : (
        <ol className="divide-y divide-outline-variant/10">
          {stakers.slice(0, 25).map((staker, i) => {
            const profile = profiles?.get(staker.user.toLowerCase());
            const ensName = ensNames?.get(staker.user.toLowerCase()) ?? null;
            const displayName = profile?.name || ensName || tProducer("anonymous");
            const amount = Number(formatUnits(staker.totalStaked, 18)).toLocaleString(
              undefined,
              { maximumFractionDigits: 0 },
            );
            return (
              <li key={staker.user} className="flex items-center gap-3 py-3">
                <div className="w-6 shrink-0 text-right font-mono text-xs text-on-surface-variant">
                  {i + 1}
                </div>
                {profile?.avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={profile.avatar}
                    alt={displayName}
                    className="h-9 w-9 shrink-0 rounded-full border border-outline-variant/15 object-cover"
                  />
                ) : (
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-fixed text-[11px] font-bold text-on-primary-fixed-variant">
                    {staker.user.slice(2, 4).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-sm font-semibold text-on-surface">
                    <span className="truncate">{displayName}</span>
                    <SocialVerificationBadge
                      verified={isSocialVerificationActive(profile)}
                      size={12}
                    />
                  </div>
                  <div className="text-[11px] text-on-surface-variant">
                    {t("activePositions", {
                      count: staker.activePositionCount,
                    })}
                  </div>
                </div>
                <div className="shrink-0 text-right text-sm font-bold text-on-surface">
                  {amount}{" "}
                  <span className="text-xs text-on-surface-variant">
                    ${symbol}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function PositionCard({
  pos,
  symbol,
  yieldSymbol,
  seasonDuration,
  currentSeasonId,
  pendingKind,
  actionsLocked,
  onClaim,
  onUnstake,
  onRestake,
}: {
  pos: Position;
  symbol: string;
  yieldSymbol: string;
  seasonDuration: bigint;
  currentSeasonId: bigint | undefined;
  pendingKind: string | null;
  actionsLocked: boolean;
  onClaim: () => void;
  onUnstake: () => void;
  onRestake: () => void;
}) {
  const t = useTranslations("detail.stake");

  const now = BigInt(Math.floor(Date.now() / 1000));
  const elapsed = now - pos.startTime;
  const penaltyPct =
    seasonDuration > 0n && elapsed < seasonDuration
      ? Math.max(0, 100 - Number((elapsed * 100n) / seasonDuration))
      : 0;

  const stakeDate = new Date(Number(pos.startTime) * 1000).toLocaleDateString();
  const isStalePosition =
    currentSeasonId !== undefined && pos.seasonId !== currentSeasonId;

  const locked = actionsLocked;

  return (
    <div className="bg-surface-container-low rounded-xl p-5 border border-outline-variant/15">
      <div className="flex justify-between items-start mb-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant mb-1">
            {t("position", { id: String(pos.id) })}
          </div>
          <div className="text-2xl font-bold text-on-surface">
            {Number(formatUnits(pos.amount, 18)).toLocaleString()} ${symbol}
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant mb-1">
            {t("yieldAccrued")}
          </div>
          <div className="text-2xl font-bold text-primary">
            {Number(formatUnits(pos.earned, 18)).toFixed(4)} ${yieldSymbol}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4 mb-4 pt-4 border-t border-outline-variant/15 text-sm">
        <div>
          <div className="text-xs text-on-surface-variant">
            {t("stakeDate")}
          </div>
          <div className="font-semibold text-on-surface">{stakeDate}</div>
        </div>
        <div>
          <div className="text-xs text-on-surface-variant">
            {t("unstakePenalty")}
          </div>
          <div className={`font-semibold ${penaltyPct > 0 ? "text-error" : "text-primary"}`}>
            {penaltyPct}%
          </div>
        </div>
        <div>
          <div className="text-xs text-on-surface-variant">
            {t("positionSeason")}
          </div>
          <div className="font-semibold text-on-surface">
            #{String(pos.seasonId)}
            {isStalePosition && (
              <span className="ml-1 text-xs text-on-surface-variant">
                ({t("oldSeason")})
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onClaim}
          disabled={locked || pos.earned === 0n}
          className="flex-1 bg-primary text-white rounded-full py-2.5 text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {pendingKind === "claim" && <Spinner size={14} />}
          {pendingKind === "claim" ? t("claiming") : t("claim")}
        </button>
        {isStalePosition && (
          <button
            type="button"
            onClick={onRestake}
            disabled={locked}
            className="flex-1 bg-surface-container-high text-on-surface rounded-full py-2.5 text-sm font-semibold hover:bg-surface-container-highest transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {pendingKind === "restake" && <Spinner size={14} />}
            {pendingKind === "restake" ? t("restaking") : t("restake")}
          </button>
        )}
        <button
          type="button"
          onClick={onUnstake}
          disabled={locked}
          className="flex-1 bg-transparent border border-outline-variant text-on-surface-variant rounded-full py-2.5 text-sm font-semibold hover:bg-surface-container-low transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {pendingKind === "unstake" && <Spinner size={14} />}
          {pendingKind === "unstake" ? t("unstaking") : t("unstake")}
        </button>
      </div>
    </div>
  );
}
