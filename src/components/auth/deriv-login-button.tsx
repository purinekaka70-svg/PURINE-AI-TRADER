"use client";

import { useState } from "react";
import { ArrowUpRight } from "lucide-react";

export function DerivLoginButton() {
  const [loading, setLoading] = useState(false);
  return <button type="button" className="deriv-login-button" disabled={loading} onClick={() => { setLoading(true); window.location.assign("/api/deriv/oauth/start?intent=login"); }}>
    <span>{loading ? "Connecting to Deriv…" : "Continue with Deriv"}</span><ArrowUpRight size={16}/>
  </button>;
}
