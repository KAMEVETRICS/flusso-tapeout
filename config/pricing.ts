// Campaign prices in USD₮0, set by the user on 7 Dec 2026: 5 per platform, 7 for the image-led
// platforms (Instagram and TikTok). No base fee and no cap.
// publisherSetupUsdt is charged once per publisher, on its orders until its receipt site is open: it
// covers opening the site on X Layer DeWEB (0.08 OKB), taping out its rule (0.0013 OKB) and the
// transistor mints (0.02 BEM). 10 USD₮0 covers that up to about 120 USD per OKB (OKB was about 80 to
// 95 USD on 7 Dec 2026); raise it if OKB rises past that.
export const PRICING = { perPlatformUsdt: "5", visualPlatformUsdt: "7", publisherSetupUsdt: "10" } as const;
