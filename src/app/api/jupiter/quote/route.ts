import { NextRequest, NextResponse } from 'next/server';

const JUPITER_LITE_API = 'https://lite-api.jup.ag/swap/v1';
const JUPITER_MAIN_API = 'https://api.jup.ag/swap/v1';

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const inputMint = searchParams.get('inputMint');
  const outputMint = searchParams.get('outputMint');
  const amount = searchParams.get('amount');
  const slippageBps = searchParams.get('slippageBps') || '50';

  if (!inputMint || !outputMint || !amount) {
    return NextResponse.json(
      { error: 'Missing required parameters: inputMint, outputMint, amount' },
      { status: 400 }
    );
  }

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(inputMint)) {
    return NextResponse.json(
      { error: 'Invalid inputMint format' },
      { status: 400 }
    );
  }

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(outputMint)) {
    return NextResponse.json(
      { error: 'Invalid outputMint format' },
      { status: 400 }
    );
  }

  if (!/^\d+$/.test(amount) || BigInt(amount) <= 0) {
    return NextResponse.json(
      { error: 'Invalid amount: must be a positive integer' },
      { status: 400 }
    );
  }

  const queryString = `inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`;
  const apiKey = process.env.JUPITER_API_KEY;

  let liteError = '';

  try {
    const liteUrl = `${JUPITER_LITE_API}/quote?${queryString}`;
    const liteResponse = await fetch(liteUrl, {
      headers: { 'Accept': 'application/json' },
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
      const mainUrl = `${JUPITER_MAIN_API}/quote?${queryString}`;
      const mainResponse = await fetch(mainUrl, {
        headers: {
          'Accept': 'application/json',
          'x-api-key': apiKey,
        },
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
        { error: error instanceof Error ? error.message : 'Failed to fetch quote' },
        { status: 500 }
      );
    }
  }

  return NextResponse.json(
    { error: `Jupiter Lite API failed: ${liteError}. Set JUPITER_API_KEY for main API.` },
    { status: 503 }
  );
}
