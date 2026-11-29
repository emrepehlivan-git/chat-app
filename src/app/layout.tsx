import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk, Instrument_Serif } from "next/font/google";
import { connection } from "next/server";
import { Providers } from "@/components/providers";
import "./globals.css";

const body = Hanken_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--font-body",
  display: "swap",
});

const serif = Instrument_Serif({
  subsets: ["latin", "latin-ext"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Sohbet",
  description: "Birebir ve grup mesajlaşma uygulaması.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#2f5d52",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // CSP nonce'u istek başına üretilir (src/proxy.ts); statik önceden render edilen sayfa nonce taşıyamaz.
  await connection();
  return (
    <html lang="tr" className={`${body.variable} ${serif.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
