import { NextRequest } from 'next/server';
import { validateDepositRequest } from '@/lib/validation';
import { successResponse, ApiErrors } from '@/lib/api-response';
import { prepareDeposit } from '@/lib/privacy-service';

export async function POST(request: NextRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    return ApiErrors.validationError('Invalid JSON body');
  }

  const validation = validateDepositRequest(body);

  if (!validation.valid || !validation.data) {
    return ApiErrors.validationError(validation.error || 'Invalid request');
  }

  const { wallet, amount, signature, mint } = validation.data;

  try {
    const result = await prepareDeposit(wallet, signature, amount, mint);

    return successResponse({
      transaction: result.transaction,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    if (errorMessage.includes('Insufficient balance')) {
      return ApiErrors.insufficientBalance(errorMessage);
    }

    if (errorMessage.includes('limit')) {
      return ApiErrors.validationError(errorMessage);
    }

    return ApiErrors.transactionFailed(errorMessage);
  }
}

export const runtime = 'nodejs';
export const maxDuration = 300;
