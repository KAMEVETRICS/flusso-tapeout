"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Role } from "@/lib/accounts/permissions";
import { api, ApiError } from "@/lib/client/api";
import { signInWithWallet } from "@/lib/client/wallet";

export type WorkspaceSummary = { id: string; name: string; kind: "individual" | "team"; role: Role };
type Me = { wallet: string; workspaces: WorkspaceSummary[] };

type AccountState = {
  // undefined while loading; null when signed out.
  me: Me | null | undefined;
  workspace: WorkspaceSummary | null;
  selectWorkspace(id: string): void;
  refresh(): Promise<void>;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
};

const AccountContext = createContext<AccountState | null>(null);
const STORED_WORKSPACE = "flusso.workspace";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORED_WORKSPACE);
  } catch {
    return null;
  }
}

function store(id: string) {
  try {
    window.localStorage.setItem(STORED_WORKSPACE, id);
  } catch {
    // Private windows may refuse storage; the choice then lasts for this page only.
  }
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/auth/me"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setMe(null);
      else throw error;
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => setMe(null));
    setWorkspaceId(readStored());
  }, [refresh]);

  const workspace = useMemo(() => {
    if (!me) return null;
    return me.workspaces.find((item) => item.id === workspaceId) ?? me.workspaces[0] ?? null;
  }, [me, workspaceId]);

  const value = useMemo<AccountState>(() => ({
    me,
    workspace,
    selectWorkspace(id) {
      store(id);
      setWorkspaceId(id);
    },
    refresh,
    async signIn() {
      await signInWithWallet();
      await refresh();
    },
    async signOut() {
      await api("/api/auth/logout", { body: {} });
      setMe(null);
    }
  }), [me, workspace, refresh]);

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount(): AccountState {
  const state = useContext(AccountContext);
  if (!state) throw new Error("useAccount must be used inside AccountProvider.");
  return state;
}
