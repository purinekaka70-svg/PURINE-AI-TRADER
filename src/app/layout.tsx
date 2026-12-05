import type { Metadata } from "next";
import "./globals.css";
import "./terminal.css";
import "./dashboard-redesign.css";
import "./dashboard-organization.css";
import "./pwa.css";
import "./trade.css";
import "./chart-tools.css";
import "./trade-layout.css";
import "./trade-simple.css";
import InstallAppButton from "@/components/pwa/install-app-button";

export const metadata: Metadata = { title: { default: "PURINE AI TRADER", template: "%s | PURINE AI TRADER" }, applicationName: "PURINE AI TRADER", description: "THINK. ANALYSE. TRADE. A personal market analysis workspace for Deriv synthetic indices.", manifest: "/manifest.webmanifest" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}<InstallAppButton /></body></html>;
}
