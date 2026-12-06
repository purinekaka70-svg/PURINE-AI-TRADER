"use client";

import { useEffect, useState } from "react";

type Account = { account_id: string; account_type?: string; type?: string; is_virtual?: boolean; account_name?: string; currency?: string; balance?: number };

export default function TradingSettings() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/deriv/account", { cache: "no-store" }).then(async response => {
      const result = await response.json() as { connected?: boolean; accounts?: Account[] };
      if (!active) return;
      setConnected(Boolean(result.connected));
      setAccounts((result.accounts ?? []).filter(item => item.account_type?.toLowerCase() === "demo" || item.type?.toLowerCase() === "demo" || item.is_virtual === true));
    }).catch(() => { if (active) setMessage("Deriv account status could not be loaded."); });
    return () => { active = false; };
  }, []);

  const disconnect = async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/deriv/disconnect", { method: "POST" });
      if (!response.ok) throw new Error("Deriv could not be disconnected.");
      setConnected(false); setAccounts([]); setMessage("Deriv disconnected.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Deriv could not be disconnected."); }
    finally { setBusy(false); }
  };

  return <div className="settings-workspace">
    <section className="settings-card">
      <div className="auth-kicker">BROKER CONNECTION</div>
      <h2>Deriv Demo</h2>
      <p>{connected ? "Your Deriv account is connected. Orders on the Trade page use Demo accounts only; Live orders remain locked." : "Connect Deriv securely. Choose your stake and trade limits on the Trade page."}</p>
      {accounts.map(account => <div className="settings-account-row" key={account.account_id}><div><b>{account.account_name ?? account.account_id}</b><span>DEMO · {account.currency ?? "Currency unavailable"}</span></div><strong>{typeof account.balance === "number" ? `${account.currency ?? ""} ${account.balance.toLocaleString()}` : "Balance unavailable"}</strong></div>)}
      <div className="settings-actions">{connected ? <button className="quiet-button" onClick={() => void disconnect()} disabled={busy}>{busy ? "Disconnecting…" : "Disconnect Deriv"}</button> : <a className="auth-submit settings-connect" href="/api/deriv/oauth/start">Connect Deriv securely</a>}</div>
      {message && <p className="settings-feedback" role="status">{message}</p>}
    </section>
    <section className="settings-card"><div className="auth-kicker">PRIVACY</div><h2>Screen sharing</h2><p>Screen observation starts only after browser permission. Frames are analysed transiently and are not stored by this app. Stop sharing to end observation. Never share a screen showing credentials.</p><p className="settings-note">The Trade page asks you to choose a specific screen, window, or tab. Audio is not captured.</p></section>
  </div>;
}
