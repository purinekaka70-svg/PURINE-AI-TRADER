"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BriefcaseBusiness, Home, LineChart, Settings2 } from "lucide-react";

const items = [
  { href: "/dashboard", label: "Dashboard", Icon: Home },
  { href: "/trade", label: "Trade", Icon: LineChart },
  { href: "/activity", label: "Activity", Icon: BriefcaseBusiness },
  { href: "/settings", label: "Settings", Icon: Settings2 },
] as const;

export function MobileBottomNav() {
  const pathname = usePathname();

  return (
    <nav className="mobile-bottom-nav" aria-label="Main navigation">
      {items.map(({ href, label, Icon }) => {
        const active = pathname === href || (href === "/dashboard" && pathname === "/");
        return (
          <Link key={href} href={href} aria-current={active ? "page" : undefined} className={active ? "is-active" : undefined}>
            <Icon size={20} strokeWidth={active ? 2.4 : 1.8} aria-hidden="true" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
