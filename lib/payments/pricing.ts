import { formatUnits, parseUnits } from "viem";
import { PRICING } from "../../config/pricing";
import { VISUAL_FIRST_PLATFORMS } from "../schemas";

export const USDT_DECIMALS = 6;

const VISUAL = new Set<string>(VISUAL_FIRST_PLATFORMS);

// The fee for one campaign: a fee per distinct platform, higher for the image-led ones.
export function quoteFee(brief: { platforms: string[] }): { usdt: string; atomic: bigint } {
  let atomic = 0n;
  for (const platform of new Set(brief.platforms)) {
    atomic += parseUnits(VISUAL.has(platform) ? PRICING.visualPlatformUsdt : PRICING.perPlatformUsdt, USDT_DECIMALS);
  }
  return { usdt: formatUnits(atomic, USDT_DECIMALS), atomic };
}

// The fee for one order: the campaign, plus the publisher's one-time setup fee while it has no
// receipt site yet.
export function quoteOrder(brief: { platforms: string[] }, opts: { setup: boolean; setupUsdt?: string }): { usdt: string; atomic: bigint; campaignUsdt: string; setupUsdt: string } {
  const campaign = quoteFee(brief);
  const setup = opts.setup ? parseUnits(opts.setupUsdt ?? PRICING.publisherSetupUsdt, USDT_DECIMALS) : 0n;
  const atomic = campaign.atomic + setup;
  return { usdt: formatUnits(atomic, USDT_DECIMALS), atomic, campaignUsdt: campaign.usdt, setupUsdt: formatUnits(setup, USDT_DECIMALS) };
}

// The server may override the setup fee (PUBLISHER_SETUP_USDT, e.g. "0" to waive it); a value that
// isn't a plain USD₮0 amount is refused rather than ignored.
export function setupFeeUsdt(env: Record<string, string | undefined>): string {
  const raw = env.PUBLISHER_SETUP_USDT?.trim();
  if (!raw) return PRICING.publisherSetupUsdt;
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) throw new Error(`PUBLISHER_SETUP_USDT must be a USD₮0 amount such as "10" or "0"; it is "${raw}"`);
  return raw;
}
