import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "@/components/providers/Providers";

export const metadata: Metadata = {
  title: "Ghost | Privacy Layer for Solana",
  description: "Privacy-preserving transactions on Solana. Zero-knowledge proofs shield your activity across deposits, withdrawals, and more.",
  keywords: ["privacy", "solana", "crypto", "zero-knowledge", "zkp", "defi"],
  openGraph: {
    title: "Ghost | Privacy Layer for Solana",
    description: "Privacy-preserving transactions on Solana. Zero-knowledge proofs shield your activity across deposits, withdrawals, and more.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Ghost | Privacy Layer for Solana",
    description: "Privacy-preserving transactions on Solana.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
