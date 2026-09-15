import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hafflix",
  description: "Personal cinema streaming and offline video ingestion platform",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#08080A] text-white antialiased selection:bg-zinc-800 selection:text-white">
        {children}
      </body>
    </html>
  );
}
