import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken } from '@/lib/security/timing-safe';
import { enqueueIndexRefresh } from '@/lib/index/refresh-queue';

/**
 * POST /api/cron/index-refresh
 *
 * Enqueues the weekly own-index refresh (OAI → RePEc → sitemaps → ECB →
 * reembed) as one durable Job row, idempotent per ISO week. The durable
 * worker executes it; sources are failure-isolated. Protected by CRON_SECRET.
 */
export async function POST(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!verifyBearerToken(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const result = await enqueueIndexRefresh();
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || String(error) }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
