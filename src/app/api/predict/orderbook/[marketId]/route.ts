import { NextRequest, NextResponse } from 'next/server';

const JUPITER_PREDICT_API = 'https://prediction-market-api.jup.ag';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ marketId: string }> }
) {
  const { marketId } = await params;

  if (!marketId || typeof marketId !== 'string' || marketId.length === 0) {
    return NextResponse.json(
      { error: 'Invalid marketId parameter' },
      { status: 400 }
    );
  }

  try {
    const response = await fetch(
      `${JUPITER_PREDICT_API}/api/v1/orderbook/${encodeURIComponent(marketId)}`,
      {
        headers: {
          'Accept': 'application/json',
        },
        next: { revalidate: 2 },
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
      { error: 'Failed to fetch orderbook' },
      { status: 500 }
    );
  }
}
