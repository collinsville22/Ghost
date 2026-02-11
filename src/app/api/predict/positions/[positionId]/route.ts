import { NextRequest, NextResponse } from 'next/server';

const JUPITER_PREDICT_API = 'https://prediction-market-api.jup.ag';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ positionId: string }> }
) {
  const { positionId } = await params;

  if (!positionId || typeof positionId !== 'string' || positionId.length === 0) {
    return NextResponse.json(
      { error: 'Invalid positionId parameter' },
      { status: 400 }
    );
  }

  try {
    const response = await fetch(
      `${JUPITER_PREDICT_API}/api/v1/positions/${encodeURIComponent(positionId)}`,
      {
        headers: {
          'Accept': 'application/json',
        },
        cache: 'no-store',
      }
    );

    if (!response.ok) {
      const error = await response.text();
      return NextResponse.json(
        { error: `Jupiter API error: ${response.status} ${error}` },
        { status: response.status }
      );
    }

    const data = await response.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: 'Failed to fetch position' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ positionId: string }> }
) {
  const { positionId } = await params;

  if (!positionId || typeof positionId !== 'string' || positionId.length === 0) {
    return NextResponse.json(
      { error: 'Invalid positionId parameter' },
      { status: 400 }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body' },
      { status: 400 }
    );
  }

  const { ownerPubkey, minSellPriceUsd } = body;

  if (!ownerPubkey || typeof ownerPubkey !== 'string') {
    return NextResponse.json(
      { error: 'ownerPubkey is required' },
      { status: 400 }
    );
  }

  try {
    const response = await fetch(
      `${JUPITER_PREDICT_API}/api/v1/positions/${encodeURIComponent(positionId)}`,
      {
        method: 'DELETE',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ownerPubkey, minSellPriceUsd }),
      }
    );

    if (!response.ok) {
      const error = await response.text();
      return NextResponse.json(
        { error: `Jupiter API error: ${response.status} ${error}` },
        { status: response.status }
      );
    }

    const data = await response.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: 'Failed to close position' },
      { status: 500 }
    );
  }
}
