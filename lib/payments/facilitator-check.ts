// The x402 launch gate (deploy/smoke-test.sh, scripts/check-okx-facilitator.ts): OKX's facilitator must
// list exact payments on X Layer and answer a deliberately invalid payment with a well-formed refusal.
// OKX wraps every answer as { code, msg, data }, with code "0" for success.
import { X402_NETWORK } from "./x402";

export type FacilitatorAnswer = { status: number; body: unknown } | { error: string };

type Wrapped = { code?: string | number; msg?: string; data?: unknown };

// The answer's data, or the problem with it.
function unwrap(name: string, answer: FacilitatorAnswer): { data: unknown } | { problem: string } {
  if ("error" in answer) return { problem: `${name} could not be reached: ${answer.error}` };
  const body = answer.body as Wrapped | null;
  if (answer.status !== 200) return { problem: `${name} answered HTTP ${answer.status}` };
  if (!body || typeof body !== "object") return { problem: `${name} answered with no JSON` };
  if (String(body.code) !== "0") return { problem: `${name} refused the request: ${body.msg || "code " + String(body.code)}` };
  return { data: body.data };
}

// The problems that stop a launch on x402; none means the facilitator is ready.
export function assessFacilitator(supported: FacilitatorAnswer, verify: FacilitatorAnswer): string[] {
  const problems: string[] = [];

  const kinds = unwrap("GET /supported", supported);
  if ("problem" in kinds) {
    problems.push(kinds.problem);
  } else {
    const listed = (kinds.data as { kinds?: Array<{ scheme?: string; network?: string }> } | null)?.kinds;
    if (!Array.isArray(listed) || !listed.some((kind) => kind.scheme === "exact" && kind.network === X402_NETWORK)) {
      problems.push(`GET /supported does not list exact payments on ${X402_NETWORK}`);
    }
  }

  const refusal = unwrap("POST /verify", verify);
  if ("problem" in refusal) {
    problems.push(refusal.problem);
  } else {
    const result = refusal.data as { isValid?: unknown; invalidReason?: string; invalidMessage?: string } | null;
    const reason = result?.invalidReason ?? result?.invalidMessage ?? "";
    if (result?.isValid !== false) problems.push("POST /verify accepted a payment that cannot be valid (a zero signature)");
    else if (/unsupported|not supported/i.test(reason)) problems.push(`POST /verify refused the payment as ${reason}: X Layer or USD₮0 is not supported for this key`);
  }
  return problems;
}
