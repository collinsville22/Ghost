import { NextRequest, NextResponse } from 'next/server';

const JUPITER_PREDICT_API = 'https://prediction-market-api.jup.ag';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { eventId } = await params;

  if (!eventId || typeof eventId !== 'string' || eventId.length === 0) {
    return NextResponse.json(
      { error: 'Invalid eventId parameter' },
      { status: 400 }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const queryString = searchParams.toString();

  try {
    const response = await fetch(
      `${JUPITER_PREDICT_API}/api/v1/events/${encodeURIComponent(eventId)}${queryString ? `?${queryString}` : ''}`,
      {
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        next: { revalidate: 10 },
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
      { error: 'Failed to fetch event' },
      { status: 500 }
    );
  }
}
