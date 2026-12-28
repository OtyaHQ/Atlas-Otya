import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Atlas Web — Staff Management",
  description: "Private Otya workspace. Retail and mobile-money agency operations, with clear financial separation.",
  applicationName: "Atlas",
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
