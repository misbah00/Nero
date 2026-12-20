import type { Profile } from '@nero/core';
import brandDev from '../assets/brand-dev.webp';
import brandOffensive from '../assets/brand-offensive.webp';
import brandDefensive from '../assets/brand-defensive.webp';

/** Profile crests: cyan dragon (dev), red demon mask (offensive), green dragon (defensive). */
export const BRAND_ART: Record<Profile, string> = {
  dev: brandDev,
  offensive: brandOffensive,
  defensive: brandDefensive,
};
