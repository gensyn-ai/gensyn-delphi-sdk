import type { PublicClient } from "viem";

/** Thrown by an on-chain write whose transaction was mined but reverted. */
export class TransactionRevertedError extends Error {
  constructor(readonly transactionHash: `0x${string}`) {
    super(`Transaction ${transactionHash} reverted`);
    this.name = "TransactionRevertedError";
  }
}

export async function waitForSuccess(
  publicClient: Pick<PublicClient, "waitForTransactionReceipt">,
  hash: `0x${string}`,
): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new TransactionRevertedError(hash);
}
