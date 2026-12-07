// Flusso campaign IDs are UUIDs; on-chain they are bytes16 (the UUID's 16 bytes).
import type { Hex } from "viem";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function campaignIdToBytes16(uuid: string): Hex {
  if (!UUID.test(uuid)) throw new Error(`campaign id must be a UUID, got "${uuid}"`);
  return ("0x" + uuid.replace(/-/g, "").toLowerCase()) as Hex;
}

export function bytes16ToCampaignId(hex: Hex): string {
  const h = hex.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{32}$/.test(h)) throw new Error(`not a bytes16 campaign id: ${hex}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
