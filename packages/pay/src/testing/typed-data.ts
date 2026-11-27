// Test support only: EIP-712 typed data of an EIP-3009 transfer authorization on Base Sepolia test USDC.
import { PAYMENT_ASSET } from '@trick-or-trust/seal';

export function typedData(from: string) {
  return {
    domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: PAYMENT_ASSET },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from,
      to: '0x2222222222222222222222222222222222222222',
      value: 10_000n,
      validAfter: 0n,
      validBefore: 9_999_999_999n,
      nonce: `0x${'11'.repeat(32)}`,
    },
  };
}
