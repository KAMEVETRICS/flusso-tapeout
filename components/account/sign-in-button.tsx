"use client";

import { useState } from "react";
import { SignOut, Wallet } from "@phosphor-icons/react";
import { errorText } from "@/lib/client/api";
import { shortAddress } from "@/lib/client/wallet";
import { useAccount } from "./account-context";

export function SignInButton() {
  const { me, signIn, signOut } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  if (me === undefined) return <span className="muted">…</span>;
  if (!me) {
    return (
      <span className="sign-in">
        <button className="btn btn-primary" onClick={() => run(signIn)} disabled={busy}>
          <Wallet size={15} /> {busy ? "Check your wallet…" : "Sign in with wallet"}
        </button>
        {error ? <span className="form-error" role="alert">{error}</span> : null}
      </span>
    );
  }
  return (
    <span className="sign-in">
      <span className="wallet-chip" title={me.wallet}>{shortAddress(me.wallet)}</span>
      <button className="btn btn-outline" onClick={() => run(signOut)} disabled={busy} aria-label="Sign out">
        <SignOut size={15} />
      </button>
    </span>
  );
}
