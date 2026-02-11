import { NextResponse } from 'next/server';

const JUPITER_PREDICT_API = 'https://prediction-market-api.jup.ag';

export async function GET() {
  try {
    const response = await fetch(
      `${JUPITER_PREDICT_API}/api/v1/trading-status`,
      {
        headers: {
          'Accept': 'application/json',
        },
        next: { revalidate: 30 },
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
      { error: 'Failed to fetch trading status' },
      { status: 500 }
    );
  }
}
