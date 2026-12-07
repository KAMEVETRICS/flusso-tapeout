import type { Metadata } from "next";
import { Instrument_Serif, Plus_Jakarta_Sans } from "next/font/google";
import { AccountProvider } from "@/components/account/account-context";
import "./globals.css";
import "./theme.css";
import "./account.css";

const sans = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-sans" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-serif" });

export const metadata: Metadata = {
  title: "Flusso",
  description: "Flusso writes campaigns that back every claim with a source, and a TapeOut circuit on X Layer decides what ships. Each approved campaign gets a public receipt."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={sans.variable + " " + serif.variable}>
      <body>
        <AccountProvider>{children}</AccountProvider>
      </body>
    </html>
  );
}
