import { ImageResponse } from 'next/og';
import { AppIcon } from '@/lib/appIcon';

// Use the WebAssembly renderer across platforms, including Windows builds.
export const runtime = 'edge';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(<AppIcon size={32} radius={7} />, size);
}
