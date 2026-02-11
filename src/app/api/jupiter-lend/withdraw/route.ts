import { NextRequest, NextResponse } from 'next/server';

const JUPITER_LEND_API = 'https://lite-api.jup.ag/lend/v1/earn';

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

  try {
    const response = await fetch(`${JUPITER_LEND_API}/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.ok) {
      const data = await response.json();
      return NextResponse.json(data);
    }

    const errorText = await response.text();
    return NextResponse.json(
      { error: `Jupiter Lend API error: ${errorText}` },
      { status: response.status }
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to build withdraw transaction' },
      { status: 500 }
    );
  }
}
