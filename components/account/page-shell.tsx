"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAccount } from "./account-context";
import { SignInButton } from "./sign-in-button";
import { WorkspaceSwitcher } from "./workspace-switcher";

// The account controls for any page's top bar.
export function AccountMenu() {
  return (
    <span className="account-menu">
      <WorkspaceSwitcher />
      <SignInButton />
    </span>
  );
}

// A full page with Flusso's top bar, for the account and publisher screens.
export function PageShell({ title, subtitle, children, requireSignIn = true }: { title: string; subtitle?: string; children: ReactNode; requireSignIn?: boolean }) {
  const { me } = useAccount();
  return (
    <div className="account-page">
      <header className="top-nav">
        <Link className="nav-left" href="/">
          <div className="logo-box" aria-hidden="true" />
          <span>Flusso</span>
        </Link>
        <nav className="account-links" aria-label="Account">
          <Link href="/campaigns">Campaigns</Link>
          <Link href="/publishers">Publishers</Link>
          <Link href="/settings">Team</Link>
          <Link href="/verify">Verify</Link>
        </nav>
        <div className="nav-right">
          <AccountMenu />
        </div>
      </header>
      <main className="account-main">
        <div className="account-heading">
          <h1>{title}</h1>
          {subtitle ? <p className="muted">{subtitle}</p> : null}
        </div>
        {!requireSignIn ? (
          children
        ) : me === null ? (
          <div className="card account-card">
            <p>Sign in with your wallet to continue. Your wallet is your account: there is no password and no identity check.</p>
            <SignInButton />
          </div>
        ) : me === undefined ? (
          <p className="muted">Loading…</p>
        ) : (
          children
        )}
      </main>
    </div>
  );
}

// A small "self-declared" label for names, websites and handles nobody verified.
export function SelfDeclared() {
  return <span className="self-declared" title="Given by the publisher; Flusso does not verify it.">self-declared</span>;
}
