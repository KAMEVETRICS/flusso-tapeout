// The receipt's "Check it yourself" script (spec §6.9), inlined into the page so it loads nothing.
// It reads the receipt-data block, asks a public X Layer RPC for each check's transaction, replays
// step() from the zero state through eth_call, compares the rule circuit on chain with the one the
// stated limits build, and hashes text a reader pastes exactly as lib/receipt/hash.ts does.
import { toEventSelector, toFunctionSelector } from "viem";

export const STEP_SELECTOR = toFunctionSelector("step(uint256,bytes,bytes)");
export const NETLIST_SELECTOR = toFunctionSelector("netlist(uint256)");
export const CHECKED_TOPIC = toEventSelector("Checked(bytes16,uint8,uint256,bytes,bytes)");

// Plain browser JavaScript; keep it free of "</" so it can sit inside a script element.
const SCRIPT = String.raw`(function () {
  "use strict";
  var STEP = "__STEP__";
  var NETLIST = "__NETLIST__";
  var CHECKED = "__CHECKED__";
  var DECISIONS = ["PUBLISH", "REPAIR", "STRIP", "HOLD"];
  var N_OUT = 7;

  function normalize(text) {
    return String(text).normalize("NFC").replace(/\r\n?/g, "\n").split("\n")
      .map(function (line) { return line.replace(/\s+$/, ""); }).join("\n").replace(/\s+$/, "");
  }
  function stripLinks(text) { return String(text).replace(/https?:\/\/\S+/g, ""); }
  function hex(bytes) {
    var out = "0x";
    for (var i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
    return out;
  }
  function toBytes(value) {
    var body = String(value).replace(/^0x/, "");
    var out = new Uint8Array(body.length / 2);
    for (var i = 0; i < out.length; i += 1) out[i] = parseInt(body.substr(i * 2, 2), 16);
    return out;
  }
  async function sha256(text) {
    var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return hex(new Uint8Array(digest));
  }
  async function hashes(text) {
    return { full: await sha256(normalize(text)), textOnly: await sha256(normalize(stripLinks(text))) };
  }

  // Bit k is bit (k mod 8) of byte floor(k / 8), as the circuits pack them.
  function packBits(bits) {
    var bytes = new Uint8Array(Math.max(1, Math.ceil(bits.length / 8)));
    bits.forEach(function (bit, k) { if (bit) bytes[k >> 3] |= 1 << (k & 7); });
    return hex(bytes);
  }
  function unpackBits(value, n) {
    var bytes = toBytes(value);
    var bits = [];
    for (var k = 0; k < n; k += 1) bits.push(((bytes[k >> 3] || 0) >> (k & 7)) & 1);
    return bits;
  }
  function decisionOf(output) {
    var bits = unpackBits(output, N_OUT);
    var set = DECISIONS.filter(function (_, k) { return bits[k] === 1; });
    return set.length === 1 ? set[0] : null;
  }

  // Minimal ABI encoding: 32-byte words, and bytes as a length word plus padded data.
  function word(value) { return BigInt(value).toString(16).padStart(64, "0"); }
  function encodeBytes(value) {
    var body = String(value).replace(/^0x/, "");
    return word(body.length / 2) + body.padEnd(Math.ceil(body.length / 64) * 64, "0");
  }
  function readWord(data, index) { return data.substr(index * 64, 64); }
  function readBytes(data, offset) {
    var start = offset * 2;
    var length = parseInt(data.substr(start, 64), 16);
    return "0x" + data.substr(start + 64, length * 2);
  }
  function stepData(rule, state, input) {
    var stateBytes = encodeBytes(state);
    return STEP + word(rule) + word(96) + word(96 + stateBytes.length / 2) + stateBytes + encodeBytes(input);
  }

  var nextId = 1;
  async function rpc(url, method, params) {
    var response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: method, params: params })
    });
    if (!response.ok) throw new Error(method + " answered HTTP " + response.status);
    var body = await response.json();
    if (body.error) throw new Error(method + ": " + (body.error.message || JSON.stringify(body.error)));
    return body.result;
  }
  async function call(chain, data) {
    var result = await rpc(chain.rpcUrl, "eth_call", [{ to: chain.processor, data: data }, "latest"]);
    return String(result).replace(/^0x/, "");
  }

  function readData() { return JSON.parse(document.getElementById("receipt-data").textContent); }

  function counts(claims) {
    var by = function (status) { return Math.min(3, claims.filter(function (claim) { return claim.status === status; }).length); };
    return [by("unsupported"), by("conflict"), by("time-sensitive")];
  }

  async function verify() {
    var data = readData();
    var chain = data.chain;
    var lines = [];
    var ok = true;
    var pass = function (line) { lines.push("✓ " + line); };
    var fail = function (line) { ok = false; lines.push("✗ " + line); };
    var campaignTopic = "0x" + String(data.campaignId).toLowerCase().replace(/^0x/, "").padEnd(64, "0");
    try {
      for (var i = 0; i < data.checks.length; i += 1) {
        var check = data.checks[i];
        var receipt = await rpc(chain.rpcUrl, "eth_getTransactionReceipt", [check.txHash]);
        var log = receipt && (receipt.logs || []).find(function (entry) {
          return String(entry.address).toLowerCase() === chain.keeper.toLowerCase() && entry.topics && String(entry.topics[0]).toLowerCase() === CHECKED;
        });
        if (!log) { fail("Check " + check.attempt + ": " + check.txHash + " has no Checked event from the keeper"); continue; }
        if (String(log.topics[1] || "").toLowerCase() !== campaignTopic) { fail("Check " + check.attempt + ": the event belongs to another campaign"); continue; }
        var fields = String(log.data).replace(/^0x/, "");
        var matches = parseInt(readWord(fields, 0), 16) === check.attempt &&
          BigInt("0x" + readWord(fields, 1)) === BigInt(chain.ruleCircuitId) &&
          readBytes(fields, parseInt(readWord(fields, 2), 16)) === packBits(check.inputBits) &&
          decisionOf(readBytes(fields, parseInt(readWord(fields, 3), 16))) === check.decision;
        if (!matches) { fail("Check " + check.attempt + ": the event on chain does not match this receipt"); continue; }
        pass("Check " + check.attempt + " is on X Layer in " + check.txHash + ": inputs " + check.inputBits.join("") + ", decision " + check.decision);
      }

      var state = "0x00";
      for (var j = 0; j < data.checks.length; j += 1) {
        var replayed = data.checks[j];
        var result = await call(chain, stepData(chain.ruleCircuitId, state, packBits(replayed.inputBits)));
        var decision = decisionOf(readBytes(result, parseInt(readWord(result, 1), 16)));
        if (decision !== replayed.decision) { fail("Replaying check " + replayed.attempt + " through step() gives " + decision + ", not " + replayed.decision); break; }
        pass("Replayed check " + replayed.attempt + " through step() from the zero state: " + decision);
        state = readBytes(result, parseInt(readWord(result, 0), 16));
      }
      var last = data.checks[data.checks.length - 1];
      if (last && last.decision === "PUBLISH") pass("The last check passed the rule: PUBLISH");
      else fail("The last check is not a PUBLISH");

      var netlistResult = await call(chain, NETLIST + word(chain.ruleCircuitId));
      var onChain = readBytes(netlistResult, parseInt(readWord(netlistResult, 0), 16));
      if (onChain.toLowerCase() === String(chain.ruleNetlist).toLowerCase()) pass("Circuit #" + chain.ruleCircuitId + " on chain is the circuit the stated limits build");
      else fail("Circuit #" + chain.ruleCircuitId + " on chain is not the circuit the stated limits build");

      if (last) {
        var shown = counts(data.claims);
        var measured = [0, 2, 4].map(function (k) { return last.inputBits[k] + 2 * last.inputBits[k + 1]; });
        if (shown.join() === measured.join()) pass("The last check's claim counts match the claims shown on this page");
        else fail("The last check's claim counts (" + measured.join(", ") + ") do not match the claims shown (" + shown.join(", ") + ")");
      }
    } catch (error) {
      fail("Could not finish the check: " + (error && error.message ? error.message : String(error)));
    }
    return { ok: ok, lines: lines };
  }

  if (typeof document !== "undefined") {
    var run = document.getElementById("verify-run");
    var output = document.getElementById("verify-output");
    if (run && output) {
      run.addEventListener("click", async function () {
        run.disabled = true;
        output.textContent = "";
        var result = await verify();
        result.lines.concat(result.ok ? "Everything checks out." : "Something did not check out; see the lines above.").forEach(function (line) {
          var item = document.createElement("li");
          item.textContent = line;
          output.appendChild(item);
        });
        run.disabled = false;
      });
    }
    var input = document.getElementById("hash-input");
    var shownHash = document.getElementById("hash-output");
    if (input && shownHash) {
      input.addEventListener("input", async function () {
        var text = input.value;
        if (!text.trim()) { shownHash.textContent = ""; return; }
        var h = await hashes(text);
        var found = readData().deliverables.find(function (d) { return d.full === h.full || d.textOnly === h.textOnly; });
        shownHash.textContent = "SHA-256 " + h.full + "\nText only " + h.textOnly + "\n" +
          (found ? "Matches " + found.id + " (" + found.platform + ")" + (found.full === h.full ? "." : ", ignoring links.") : "No deliverable on this receipt has this hash.");
      });
    }
  }

  globalThis.FlussoVerifier = { normalize: normalize, hashes: hashes, verify: verify };
})();`;

export function verifierScript(): string {
  const script = SCRIPT.replace("__STEP__", STEP_SELECTOR).replace("__NETLIST__", NETLIST_SELECTOR).replace("__CHECKED__", CHECKED_TOPIC);
  if (script.includes("</")) throw new Error("the verifier script cannot contain </");
  return script;
}
