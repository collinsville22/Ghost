import { NextRequest, NextResponse } from 'next/server';

const PRIVACY_CASH_API = 'https://api3.privacycash.org';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;

  if (!path || !Array.isArray(path) || path.length === 0) {
    return NextResponse.json(
      { error: 'Invalid path parameter' },
      { status: 400 }
    );
  }

  const pathString = path.join('/');
  const searchParams = request.nextUrl.searchParams;
  const queryString = searchParams.toString();
  const url = `${PRIVACY_CASH_API}/${pathString}${queryString ? `?${queryString}` : ''}`;

  try {
    const response = await fetch(url, {
      headers: {
        'Accept': 'application/json',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const error = await response.text();
      return NextResponse.json(
        { error: `Privacy Cash API error: ${response.status} ${error}` },
        { status: response.status }
      );
    }

    const data = await response.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: 'Failed to proxy request to Privacy Cash API' },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;

  if (!path || !Array.isArray(path) || path.length === 0) {
    return NextResponse.json(
      { error: 'Invalid path parameter' },
      { status: 400 }
    );
  }

  const pathString = path.join('/');
  const url = `${PRIVACY_CASH_API}/${pathString}`;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body' },
      { status: 400 }
    );
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.text();
      return NextResponse.json(
        { error: `Privacy Cash API error: ${response.status} ${error}` },
        { status: response.status }
      );
    }

    const data = await response.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: 'Failed to proxy POST request to Privacy Cash API' },
      { status: 500 }
    );
  }
}
