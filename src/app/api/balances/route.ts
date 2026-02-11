import { NextRequest } from 'next/server';
import { validatePublicKey, validateSignature } from '@/lib/validation';
import { successResponse, ApiErrors } from '@/lib/api-response';
import { getPrivateBalance } from '@/lib/privacy-service';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const wallet = searchParams.get('wallet');
  const signature = searchParams.get('signature');

  const walletValidation = validatePublicKey(wallet || '');
  if (!walletValidation.valid) {
    return ApiErrors.validationError(walletValidation.error || 'Invalid wallet');
  }

  if (!signature) {
    return successResponse({ balances: { SOL: 0 }, utxos: 0 });
  }

  const signatureValidation = validateSignature(signature);
  if (!signatureValidation.valid) {
    return ApiErrors.validationError(signatureValidation.error || 'Invalid signature');
  }

  try {
    const result = await getPrivateBalance(wallet!, signature);

    return successResponse({
      balances: { SOL: result.lamports },
      utxos: result.utxoCount,
    });
  } catch {
    return successResponse({ balances: { SOL: 0 }, utxos: 0 });
  }
}

export const runtime = 'nodejs';
export const maxDuration = 300;
