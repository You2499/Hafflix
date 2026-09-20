import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hafflix",
  description: "Your movies, ready to watch.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="bg-obsidian text-white">
      <body className="min-h-screen bg-obsidian text-text-primary font-sans antialiased selection:bg-white/20 selection:text-white">
        {children}
      </body>
    </html>
  );
}

