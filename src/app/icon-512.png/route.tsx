import { ImageResponse } from 'next/og';
import { AppIcon } from '@/lib/appIcon';

// Use the WebAssembly renderer across platforms, including Windows builds.
export const runtime = 'edge';

// radius=0 — see icon-192.png/route.tsx: this file is also declared
// "maskable", so the shape has to be Android's to crop, not ours.
export function GET() {
  return new ImageResponse(<AppIcon size={512} radius={0} />, { width: 512, height: 512 });
}
