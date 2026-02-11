import { NextRequest, NextResponse } from 'next/server';

const JUPITER_LITE_API = 'https://lite-api.jup.ag/swap/v1';
const JUPITER_MAIN_API = 'https://api.jup.ag/swap/v1';

export async function POST(request: NextRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Request body must be an object' },
      { status: 400 }
    );
  }

  const apiKey = process.env.JUPITER_API_KEY;
  let liteError = '';

  try {
    const liteResponse = await fetch(`${JUPITER_LITE_API}/swap`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (liteResponse.ok) {
      const data = await liteResponse.json();
      return NextResponse.json(data);
    }

    liteError = await liteResponse.text();
  } catch (error) {
    liteError = error instanceof Error ? error.message : 'Network error';
  }

  if (apiKey) {
    try {
      const mainResponse = await fetch(`${JUPITER_MAIN_API}/swap`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });

      if (mainResponse.ok) {
        const data = await mainResponse.json();
        return NextResponse.json(data);
      }

      const errorText = await mainResponse.text();
      return NextResponse.json(
        { error: `Jupiter API error: ${errorText}` },
        { status: mainResponse.status }
      );
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Failed to build swap' },
        { status: 500 }
      );
    }
  }

  return NextResponse.json(
    { error: `Jupiter Lite API failed: ${liteError}. Set JUPITER_API_KEY for main API.` },
    { status: 503 }
  );
}
