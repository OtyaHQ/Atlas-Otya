import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Atlas — Business workspace",
  description: "Private Otya workspace. Retail and mobile-money agency operations, with clear financial separation.",
  applicationName: "Atlas",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false, noarchive: true } },
  icons: { icon: { url: "/otya-master-icon.png", type: "image/png" }, apple: "/otya-master-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#08265C",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

