import { PublicKey } from '@solana/web3.js';

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validatePublicKey(address: string): ValidationResult {
  if (!address || typeof address !== 'string') {
    return { valid: false, error: 'Address is required' };
  }

  try {
    new PublicKey(address);
    return { valid: true };
  } catch {
    return { valid: false, error: 'Invalid Solana address' };
  }
}

export function validateSignature(signature: string): ValidationResult {
  if (!signature || typeof signature !== 'string') {
    return { valid: false, error: 'Signature is required' };
  }

  if (!/^[a-fA-F0-9]+$/.test(signature)) {
    return { valid: false, error: 'Invalid signature format' };
  }

  const buffer = Buffer.from(signature, 'hex');
  if (buffer.length !== 64) {
    return { valid: false, error: 'Invalid signature length' };
  }

  return { valid: true };
}

export function validateAmount(amount: unknown, min = 0): ValidationResult {
  if (amount === undefined || amount === null) {
    return { valid: false, error: 'Amount is required' };
  }

  const numAmount = Number(amount);
  if (isNaN(numAmount) || !isFinite(numAmount)) {
    return { valid: false, error: 'Amount must be a valid number' };
  }

  if (numAmount < min) {
    return { valid: false, error: `Amount must be at least ${min}` };
  }

  return { valid: true };
}

export function validateMintAddress(mint: string | null | undefined): ValidationResult {
  if (mint === null || mint === undefined) {
    return { valid: true };
  }

  return validatePublicKey(mint);
}

export interface WithdrawRequestValidation {
  wallet: string;
  amount: number;
  recipient: string;
  signature: string;
  mint?: string | null;
}

export function validateWithdrawRequest(body: unknown): ValidationResult & { data?: WithdrawRequestValidation } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Request body is required' };
  }

  const { wallet, amount, recipient, signature, mint } = body as Record<string, unknown>;

  const walletValidation = validatePublicKey(wallet as string);
  if (!walletValidation.valid) {
    return { valid: false, error: `Invalid wallet: ${walletValidation.error}` };
  }

  const recipientValidation = validatePublicKey(recipient as string);
  if (!recipientValidation.valid) {
    return { valid: false, error: `Invalid recipient: ${recipientValidation.error}` };
  }

  const signatureValidation = validateSignature(signature as string);
  if (!signatureValidation.valid) {
    return { valid: false, error: signatureValidation.error };
  }

  const amountValidation = validateAmount(amount, 1);
  if (!amountValidation.valid) {
    return { valid: false, error: amountValidation.error };
  }

  if (mint !== null && mint !== undefined) {
    const mintValidation = validateMintAddress(mint as string);
    if (!mintValidation.valid) {
      return { valid: false, error: `Invalid mint: ${mintValidation.error}` };
    }
  }

  return {
    valid: true,
    data: {
      wallet: wallet as string,
      amount: Number(amount),
      recipient: recipient as string,
      signature: signature as string,
      mint: mint as string | null | undefined,
    },
  };
}

export interface DepositRequestValidation {
  wallet: string;
  amount: number;
  signature: string;
  mint?: string | null;
}

export function validateDepositRequest(body: unknown): ValidationResult & { data?: DepositRequestValidation } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Request body is required' };
  }

  const { wallet, amount, signature, mint } = body as Record<string, unknown>;

  const walletValidation = validatePublicKey(wallet as string);
  if (!walletValidation.valid) {
    return { valid: false, error: `Invalid wallet: ${walletValidation.error}` };
  }

  const signatureValidation = validateSignature(signature as string);
  if (!signatureValidation.valid) {
    return { valid: false, error: signatureValidation.error };
  }

  const amountValidation = validateAmount(amount, 1);
  if (!amountValidation.valid) {
    return { valid: false, error: amountValidation.error };
  }

  if (mint !== null && mint !== undefined) {
    const mintValidation = validateMintAddress(mint as string);
    if (!mintValidation.valid) {
      return { valid: false, error: `Invalid mint: ${mintValidation.error}` };
    }
  }

  return {
    valid: true,
    data: {
      wallet: wallet as string,
      amount: Number(amount),
      signature: signature as string,
      mint: mint as string | null | undefined,
    },
  };
}
