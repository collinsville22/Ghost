import { NextRequest } from 'next/server';
import { validateWithdrawRequest } from '@/lib/validation';
import { successResponse, ApiErrors } from '@/lib/api-response';
import { executeWithdraw } from '@/lib/privacy-service';

export async function POST(request: NextRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    return ApiErrors.validationError('Invalid JSON body');
  }

  const validation = validateWithdrawRequest(body);

  if (!validation.valid || !validation.data) {
    return ApiErrors.validationError(validation.error || 'Invalid request');
  }

  const { wallet, amount, recipient, signature } = validation.data;

  try {
    const result = await executeWithdraw(wallet, signature, amount, recipient);

    return successResponse({
      signature: result.signature,
      amount: result.amount,
      fee: result.fee,
      isPartial: result.isPartial,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    if (errorMessage.includes('no balance') || errorMessage.includes('Need at least')) {
      return ApiErrors.insufficientBalance();
    }

    if (errorMessage.includes('ForceEqualIfEnabled') || errorMessage.includes('Assert Failed')) {
      return ApiErrors.transactionFailed('High pool activity. Please try again.');
    }

    if (errorMessage.includes('Minimum')) {
      return ApiErrors.validationError(errorMessage);
    }

    return ApiErrors.transactionFailed(errorMessage);
  }
}

export const runtime = 'nodejs';
export const maxDuration = 300;
