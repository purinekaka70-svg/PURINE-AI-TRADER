import type { Metadata } from "next";
import "./globals.css";
import "./terminal.css";

export const metadata: Metadata = { title: { default: "PURINE AI TRADER", template: "%s | PURINE AI TRADER" }, applicationName: "PURINE AI TRADER", description: "THINK. ANALYSE. TRADE. A personal market analysis workspace for Deriv synthetic indices." };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
