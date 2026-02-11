import { NextRequest, NextResponse } from 'next/server';

const API_BASE_URL = 'https://api3.privacycash.org';

interface TransactionRequest {
  type: 'deposit' | 'withdraw';
  wallet: string;
  mint: string;
  amount: number;
  recipient?: string;
  proof?: string;
  commitment?: string;
  nullifier?: string;
  signature?: string;
}

function isValidTransactionRequest(body: unknown): body is TransactionRequest {
  if (!body || typeof body !== 'object') return false;
  const req = body as Record<string, unknown>;
  return (
    (req.type === 'deposit' || req.type === 'withdraw') &&
    typeof req.wallet === 'string' &&
    typeof req.mint === 'string' &&
    typeof req.amount === 'number'
  );
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body' },
      { status: 400 }
    );
  }

  if (!isValidTransactionRequest(body)) {
    return NextResponse.json(
      { error: 'Missing required fields: type, wallet, mint, amount' },
      { status: 400 }
    );
  }

  if (body.type === 'deposit') {
    try {
      const response = await fetch(`${API_BASE_URL}/deposit/prepare`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          wallet: body.wallet,
          mint: body.mint,
          amount: body.amount,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        return NextResponse.json(
          {
            error: errorData.message || 'Failed to prepare deposit',
            details: errorData,
          },
          { status: response.status }
        );
      }

      const data = await response.json();
      return NextResponse.json({
        success: true,
        transaction: data.transaction,
        commitment: data.commitment,
        instructions: data.instructions,
      });
    } catch {
      return NextResponse.json(
        { error: 'Failed to prepare deposit' },
        { status: 500 }
      );
    }
  }

  if (body.type === 'withdraw') {
    if (!body.proof || !body.nullifier) {
      return NextResponse.json(
        { error: 'Withdrawal requires proof and nullifier' },
        { status: 400 }
      );
    }

    try {
      const response = await fetch(`${API_BASE_URL}/withdraw/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          wallet: body.wallet,
          mint: body.mint,
          amount: body.amount,
          recipient: body.recipient || body.wallet,
          proof: body.proof,
          nullifier: body.nullifier,
          commitment: body.commitment,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        return NextResponse.json(
          {
            error: errorData.message || 'Failed to submit withdrawal',
            details: errorData,
          },
          { status: response.status }
        );
      }

      const data = await response.json();
      return NextResponse.json({
        success: true,
        signature: data.signature,
        amount: data.amount,
        fee: data.fee,
      });
    } catch {
      return NextResponse.json(
        { error: 'Failed to submit withdrawal' },
        { status: 500 }
      );
    }
  }

  return NextResponse.json(
    { error: 'Invalid transaction type' },
    { status: 400 }
  );
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const signature = searchParams.get('signature');

  if (!signature || typeof signature !== 'string' || signature.length === 0) {
    return NextResponse.json(
      { error: 'Transaction signature is required' },
      { status: 400 }
    );
  }

  try {
    const response = await fetch(`${API_BASE_URL}/transaction/${encodeURIComponent(signature)}`, {
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!response.ok) {
      return NextResponse.json(
        { error: 'Transaction not found' },
        { status: 404 }
      );
    }

    const data = await response.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: 'Failed to fetch transaction status' },
      { status: 500 }
    );
  }
}
