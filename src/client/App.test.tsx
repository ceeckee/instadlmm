// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./App.js";
import type { ApiClient, PositionView } from "./api.js";

const mint = "Mint111111111111111111111111111111111111111";

afterEach(cleanup);

function clientFixture(): ApiClient {
  return {
    session: vi.fn().mockResolvedValue({
      sessionToken: "session",
      wallet: {
        publicKey: "Wallet11111111111111111111111111111111111111",
        source: "environment"
      },
      mainnetEnabled: true,
      supportedBinSteps: [125, 200, 400],
      requestedUnsupportedBinStep: 500,
      rangePresets: [500, 1000, 2000, 5000],
      feePresets: [100, 200],
      quoteMint: "So11111111111111111111111111111111111111112"
    }),
    costEstimate: vi.fn().mockResolvedValue({
      inspection: {
        mint,
        tokenProgram: "spl-token",
        decimals: 6,
        walletTokenBalanceUi: "1000",
        walletTokenBalanceRaw: "1000000000",
        walletSol: "0.145",
        warnings: []
      },
      marketPrice: {
        priceSolPerToken: "0.000001",
        tokenUsdPrice: "0.0002",
        solUsdPrice: "200",
        tokenBlockId: 123456,
        solBlockId: 123457,
        source: "jupiter-v3"
      },
      plan: {
        tokenMint: mint,
        amountRaw: "1000000000",
        initialPriceSol: "0.000001",
        actualInitialPriceSol: "0.000000999",
        upperPriceSol: "0.000011",
        actualUpperPriceSol: "0.00001101",
        upperMultiplier: 11,
        activeBinId: -111,
        minBinId: -111,
        maxBinId: 83,
        binCount: 195,
        positionCount: 1,
        feeBps: 100,
        binStep: 125,
        strategy: { type: "BidAsk", singleSidedX: true, totalYAmount: "0" }
      },
      estimate: {
        poolStatus: "new" as const,
        poolAddress: "Pool111111111111111111111111111111111111111",
        capturedPriceSolPerToken: "0.000001",
        walletBalanceLamports: 145_000_000,
        walletBalanceSol: "0.145",
        estimatedSetupLamports: 366_418_320,
        estimatedSetupSol: "0.36641832",
        minimumWalletLamports: 368_457_600,
        minimumWalletSol: "0.3684576",
        maxAccelerationLamports: 100_000_000,
        maxAccelerationSol: "0.1",
        safeWalletLamports: 468_457_600,
        safeWalletSol: "0.4684576",
        shortfallLamports: 323_457_600,
        shortfallSol: "0.3234576",
        components: {
          poolAccountRentLamports: 7_182_720,
          poolAccountRentSol: "0.00718272",
          oracleAccountRentLamports: 23_385_600,
          oracleAccountRentSol: "0.0233856",
          reserveTokenAccountsRentLamports: 4_078_560,
          reserveTokenAccountsRentSol: "0.00407856",
          positionAccountRentLamports: 117_429_120,
          positionAccountRentSol: "0.11742912",
          binArrayAccountsRentLamports: 214_312_320,
          binArrayAccountsRentSol: "0.21431232",
          bitmapExtensionRentLamports: 0,
          bitmapExtensionRentSol: "0",
          baseTransactionFeesLamports: 30_000,
          baseTransactionFeesSol: "0.00003",
          temporaryWrappedSolRentLamports: 2_039_280,
          temporaryWrappedSolRentSol: "0.00203928"
        },
        counts: { binArrays: 3, liquidityTransactions: 3, totalTransactions: 5, signatures: 6 }
      }
    }),
    instantLaunch: vi.fn().mockResolvedValue({
      inspection: {
        mint,
        tokenProgram: "spl-token",
        decimals: 6,
        walletTokenBalanceUi: "1000",
        walletTokenBalanceRaw: "1000000000",
        walletSol: "5",
        warnings: []
      },
      marketPrice: {
        priceSolPerToken: "0.000001",
        tokenUsdPrice: "0.0002",
        solUsdPrice: "200",
        tokenBlockId: 123456,
        solBlockId: 123457,
        source: "jupiter-v3"
      },
      plan: {
        tokenMint: mint,
        amountRaw: "1000000000",
        initialPriceSol: "0.000001",
        actualInitialPriceSol: "0.000000999",
        upperPriceSol: "0.000011",
        actualUpperPriceSol: "0.00001101",
        upperMultiplier: 11,
        activeBinId: -111,
        minBinId: -111,
        maxBinId: 83,
        binCount: 195,
        positionCount: 1,
        feeBps: 100,
        binStep: 125,
        strategy: { type: "BidAsk", singleSidedX: true, totalYAmount: "0" }
      },
      record: {
        id: "abcdefabcdefabcdefabcdef",
        phase: "complete",
        poolAddress: "Pool111111111111111111111111111111111111111",
        poolCreateSignature: "sig-pool",
        positionCreateSignature: "sig-position",
        liquiditySignatures: ["sig-liquidity"],
        poolAction: "created",
        launchCost: {
          status: "complete",
          totalLamports: "12345",
          transactionCount: 3,
          missingTransactionCount: 0,
          calculatedAt: "2026-08-22T12:00:00.000Z"
        }
      }
    }),
    launchStatus: vi.fn(),
    positions: vi.fn().mockResolvedValue({ positions: [], exits: [] }),
    exitPreview: vi.fn(),
    exitPosition: vi.fn(),
    exitStatus: vi.fn(),
    resumeExit: vi.fn(),
    retrySale: vi.fn()
  };
}

describe("App", () => {
  it("shows only public mainnet wallet status and no manual price, FDV, or network control", async () => {
    render(<App client={clientFixture()} />);
    expect(await screen.findByText(/Wallet1111/)).toBeTruthy();
    expect(screen.getByText("MAINNET")).toBeTruthy();
    expect(screen.queryByLabelText(/initial price/i)).toBeNull();
    expect(screen.queryByText(/starting fdv/i)).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: /network/i })).toBeNull();
    expect(screen.queryByText(/secret/i)).toBeNull();
  });

  it("shows the requested 500 option but blocks it with the on-chain limit", async () => {
    render(<App client={clientFixture()} />);
    await screen.findByText(/Wallet1111/);
    const binStepGroup = screen.getByRole("radiogroup", { name: "Bin step" });
    await userEvent.click(within(binStepGroup).getByRole("radio", { name: "500" }));
    expect(screen.getByText(/caps bin step at 400/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /launch now/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("captures price and launches from one action", async () => {
    const client = clientFixture();
    render(<App client={client} />);
    await screen.findByText(/Wallet1111/);
    await userEvent.type(screen.getByLabelText(/token ca/i), mint);
    await userEvent.click(screen.getByRole("button", { name: /launch now/i }));

    await waitFor(() => expect(client.instantLaunch).toHaveBeenCalledWith({
      tokenMint: mint,
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    }));
    expect(await screen.findByText(/Launch complete/i)).toBeTruthy();
    expect(screen.getByText("0.000001 SOL")).toBeTruthy();
    expect(screen.getByText("Block 123456")).toBeTruthy();
    expect(screen.getByText(/195 bins/i)).toBeTruthy();
    expect(screen.getByText("Total launch cost")).toBeTruthy();
    expect(screen.getByText("0.000012345 SOL")).toBeTruthy();
    expect(screen.getByText("Pool source")).toBeTruthy();
    expect(screen.getByText("Created by this launch")).toBeTruthy();
  });

  it("calculates and shows a clean fresh-pool cost ledger before launch", async () => {
    const client = clientFixture();
    render(<App client={client} />);
    await screen.findByText(/Wallet1111/);
    await userEvent.type(screen.getByLabelText(/token ca/i), mint);
    await userEvent.click(screen.getByRole("button", { name: /calculate cost/i }));

    await waitFor(() => expect(client.costEstimate).toHaveBeenCalledWith({
      tokenMint: mint,
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    }));
    expect(await screen.findByText("0.36641832 SOL")).toBeTruthy();
    expect(screen.getByText(/estimated setup cost/i)).toBeTruthy();
    expect(screen.getByText(/0.3234576 SOL short/i)).toBeTruthy();
    expect(screen.getByText(/up to 0.1 SOL/i)).toBeTruthy();
    expect(screen.getByText(/3 bin arrays · 5 transactions/i)).toBeTruthy();
  });

  it("labels a cost-only quote when the wallet has no token balance", async () => {
    const client = clientFixture();
    const base = await vi.mocked(client.costEstimate).getMockImplementation()!({
      tokenMint: mint,
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    });
    vi.mocked(client.costEstimate).mockResolvedValueOnce({
      ...base,
      usesNominalTokenAmount: true
    });
    render(<App client={client} />);
    await screen.findByText(/Wallet1111/);
    await userEvent.type(screen.getByLabelText(/token ca/i), mint);
    await userEvent.click(screen.getByRole("button", { name: /calculate cost/i }));

    expect(await screen.findByText(/cost-only quote.*wallet currently holds zero/i)).toBeTruthy();
  });

  it("removes a stale cost estimate after launch inputs change", async () => {
    const client = clientFixture();
    render(<App client={client} />);
    await screen.findByText(/Wallet1111/);
    await userEvent.type(screen.getByLabelText(/token ca/i), mint);
    await userEvent.click(screen.getByRole("button", { name: /calculate cost/i }));
    expect(await screen.findByText("0.36641832 SOL")).toBeTruthy();

    const range = screen.getByRole("radiogroup", { name: "Ask range" });
    await userEvent.click(within(range).getByRole("radio", { name: "+2000%" }));
    expect(screen.queryByText("0.36641832 SOL")).toBeNull();
  });

  it("shows only add-liquidity setup costs when the exact pool is reused", async () => {
    const client = clientFixture();
    const base = await vi.mocked(client.costEstimate).getMockImplementation()!({
      tokenMint: mint,
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    });
    vi.mocked(client.costEstimate).mockResolvedValueOnce({
      ...base,
      estimate: {
        ...base.estimate,
        poolStatus: "existing-compatible",
        poolAddress: "Pool111111111111111111111111111111111111111",
        estimatedSetupLamports: 331_766_440,
        estimatedSetupSol: "0.33176644",
        minimumWalletLamports: 331_766_440,
        minimumWalletSol: "0.33176644",
        safeWalletLamports: 431_766_440,
        safeWalletSol: "0.43176644",
        shortfallLamports: 286_766_440,
        shortfallSol: "0.28676644",
        components: {
          ...base.estimate.components,
          poolAccountRentLamports: 0,
          poolAccountRentSol: "0",
          oracleAccountRentLamports: 0,
          oracleAccountRentSol: "0",
          reserveTokenAccountsRentLamports: 0,
          reserveTokenAccountsRentSol: "0",
          temporaryWrappedSolRentLamports: 0,
          temporaryWrappedSolRentSol: "0"
        },
        counts: { binArrays: 3, liquidityTransactions: 3, totalTransactions: 4, signatures: 5 },
        message: "This compatible Meteora pool will be reused; only a new position and missing bin arrays are included."
      }
    });
    render(<App client={client} />);
    await screen.findByText(/Wallet1111/);
    await userEvent.type(screen.getByLabelText(/token ca/i), mint);
    await userEvent.click(screen.getByRole("button", { name: /calculate cost/i }));

    expect(await screen.findByText("REUSE POOL")).toBeTruthy();
    expect(screen.getByText(/estimated add-liquidity setup/i)).toBeTruthy();
    expect(screen.getByText("0.33176644 SOL")).toBeTruthy();
    expect(screen.queryByText("Pool account")).toBeNull();
    expect(screen.queryByText("Oracle account")).toBeNull();
  });

  it("states the accepted drift behavior and total acceleration ceiling", async () => {
    render(<App client={clientFixture()} />);
    await screen.findByText(/Wallet1111/);
    expect(screen.getByText(/0.1 SOL total acceleration budget/i)).toBeTruthy();
    expect(screen.queryByText(/max acceleration \/ tx/i)).toBeNull();
    expect(screen.getByText(/pool still launches at the captured bin if the market moves/i)).toBeTruthy();
  });

  it("restores an on-chain position after bootstrap without submitting anything", async () => {
    const client = clientFixture();
    vi.mocked(client.positions).mockResolvedValueOnce({
      positions: [positionFixture()],
      exits: []
    });

    render(<App client={client} />);

    expect(await screen.findByText(/active position/i)).toBeTruthy();
    expect(screen.getByText(/538517\.208346/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /sell all/i })).toBeTruthy();
    expect(client.positions).toHaveBeenCalledOnce();
    expect(client.exitPreview).not.toHaveBeenCalled();
    expect(client.exitPosition).not.toHaveBeenCalled();
    expect(client.retrySale).not.toHaveBeenCalled();
  });

  it("shows reused pool source and an honest incomplete-cost state", async () => {
    const client = clientFixture();
    const position = positionFixture();
    position.launch = {
      ...position.launch!,
      poolAction: "reused",
      launchCostStatus: "incomplete",
      missingLaunchTransactions: 1
    };
    vi.mocked(client.positions).mockResolvedValueOnce({ positions: [position], exits: [] });

    render(<App client={client} />);

    expect(await screen.findByText("Existing pool reused")).toBeTruthy();
    expect(screen.getByText("Cost incomplete · 1 transaction unavailable")).toBeTruthy();
  });

  it("reviews the selected position and requires explicit confirmation before Sell all", async () => {
    const client = clientFixture();
    const position = positionFixture();
    vi.mocked(client.positions).mockResolvedValue({ positions: [position], exits: [] });
    vi.mocked(client.exitPreview).mockResolvedValue({
      previewId: "abcdefabcdefabcdefabcdef",
      positionPublicKey: position.positionPublicKey,
      poolAddress: position.poolAddress,
      tokenMint: position.tokenMint,
      preBalanceRaw: "10",
      preBalanceUi: "0.00001",
      amounts: position.amounts,
      fees: position.fees,
      rewards: [{ mint: "Reward1111111111111111111111111111111111111", amountRaw: "25" }],
      transactionCount: 2,
      estimatedFeeLamports: 10000,
      estimatedFeeSol: "0.00001",
      feeOwner: position.feeOwner,
      locked: false,
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    });
    vi.mocked(client.exitPosition).mockResolvedValue({
      id: "1234567890abcdef12345678",
      phase: "withdrawn-awaiting-route",
      positionPublicKey: position.positionPublicKey,
      poolAddress: position.poolAddress,
      tokenMint: position.tokenMint,
      preBalanceRaw: "10",
      postBalanceRaw: "50",
      sellAmountRaw: "40",
      withdrawalSignatures: ["remove-signature"],
      message: "Liquidity withdrawn; tokens are safe in wallet; no executable SOL route exists.",
      updatedAt: new Date().toISOString()
    });

    render(<App client={client} />);
    await userEvent.click(await screen.findByRole("button", { name: /sell all/i }));

    expect(await screen.findByRole("dialog", { name: /review sell all/i })).toBeTruthy();
    expect(screen.getByText(/pre-existing wallet balance.*preserved/i)).toBeTruthy();
    expect(screen.getByText(/other claimed rewards stay in wallet/i)).toBeTruthy();
    expect(client.exitPosition).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /withdraw and sell/i }));

    await waitFor(() => expect(client.exitPosition).toHaveBeenCalledWith(
      position.positionPublicKey,
      "abcdefabcdefabcdefabcdef"
    ));
    expect(await screen.findByText(/no executable sol route exists/i)).toBeTruthy();
  });

  it("retries only the sale from an awaiting-route exit", async () => {
    const client = clientFixture();
    const position = positionFixture();
    const awaiting = {
      id: "1234567890abcdef12345678",
      phase: "withdrawn-awaiting-route",
      positionPublicKey: position.positionPublicKey,
      poolAddress: position.poolAddress,
      tokenMint: position.tokenMint,
      preBalanceRaw: "10",
      postBalanceRaw: "50",
      sellAmountRaw: "40",
      withdrawalSignatures: ["remove-signature"],
      message: "Liquidity withdrawn; tokens are safe in wallet; no executable SOL route exists.",
      updatedAt: new Date().toISOString()
    };
    vi.mocked(client.positions).mockResolvedValueOnce({ positions: [], exits: [awaiting] });
    vi.mocked(client.retrySale).mockResolvedValue({ ...awaiting, phase: "complete" });

    render(<App client={client} />);
    await userEvent.click(await screen.findByRole("button", { name: /retry sale/i }));

    await waitFor(() => expect(client.retrySale).toHaveBeenCalledWith(awaiting.id));
    expect(client.exitPosition).not.toHaveBeenCalled();
  });

  it("surfaces Retry sale when a post-withdrawal swap is paused", async () => {
    const client = clientFixture();
    const position = positionFixture();
    const paused = {
      id: "abcdef1234567890abcdef12",
      phase: "failed",
      canRetrySale: true,
      positionPublicKey: position.positionPublicKey,
      poolAddress: position.poolAddress,
      tokenMint: position.tokenMint,
      preBalanceRaw: "10",
      postBalanceRaw: "50",
      sellAmountRaw: "5",
      withdrawalSignatures: ["remove-signature"],
      message: "Exit paused. Review the error and resume from verified on-chain state.",
      updatedAt: new Date().toISOString()
    };
    vi.mocked(client.positions).mockResolvedValue({ positions: [position], exits: [paused] });
    vi.mocked(client.retrySale).mockResolvedValue({ ...paused, phase: "complete", canRetrySale: false });

    render(<App client={client} />);

    const retry = await screen.findByRole("button", { name: /retry sale/i });
    expect(screen.queryByRole("button", { name: /^sell all$/i })).toBeNull();
    await userEvent.click(retry);
    await waitFor(() => expect(client.retrySale).toHaveBeenCalledWith(paused.id));
  });

  it("surfaces Resume exit when a failed withdrawal already closed the position", async () => {
    const client = clientFixture();
    const remainingPosition = positionFixture();
    const paused = {
      id: "fedcba0987654321fedcba09",
      phase: "failed",
      canResumeExit: true,
      positionPublicKey: "ClosedPosition1111111111111111111111111111111",
      poolAddress: "Pool111111111111111111111111111111111111111",
      tokenMint: mint,
      preBalanceRaw: "10",
      withdrawalSignatures: ["ambiguous-signature"],
      message: "Exit paused. Review the error and resume from verified on-chain state.",
      updatedAt: new Date().toISOString()
    };
    vi.mocked(client.positions).mockResolvedValue({ positions: [remainingPosition], exits: [paused] });
    vi.mocked(client.resumeExit).mockResolvedValue({ ...paused, phase: "complete", canResumeExit: false });

    render(<App client={client} />);

    await userEvent.click(await screen.findByRole("button", { name: /resume exit/i }));
    await waitFor(() => expect(client.resumeExit).toHaveBeenCalledWith(paused.id));
    expect(client.exitPosition).not.toHaveBeenCalled();
  });
});

function positionFixture(): PositionView {
  return {
    positionPublicKey: "Position11111111111111111111111111111111111",
    poolAddress: "Pool111111111111111111111111111111111111111",
    tokenMint: mint,
    tokenDecimals: 6,
    owner: "Wallet11111111111111111111111111111111111111",
    feeOwner: "Wallet11111111111111111111111111111111111111",
    activeBinId: -605,
    lowerBinId: -605,
    upperBinId: -460,
    amounts: {
      tokenRaw: "538517208346",
      tokenUi: "538517.208346",
      solRaw: "0",
      solUi: "0"
    },
    fees: {
      tokenRaw: "7148988",
      tokenUi: "7.148988",
      solRaw: "4799",
      solUi: "0.000004799"
    },
    rewards: [],
    lastUpdatedAt: "123",
    launch: {
      launchId: "abcdefabcdefabcdefabcdef",
      phase: "complete",
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125,
      poolAction: "created",
      launchCostStatus: "complete",
      totalLaunchCostLamports: "12345",
      totalLaunchCostSol: "0.000012345",
      missingLaunchTransactions: 0,
      updatedAt: new Date().toISOString()
    }
  };
}
