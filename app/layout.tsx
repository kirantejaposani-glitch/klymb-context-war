import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Context War - placement eligibility agent",
  description: "Decides placement eligibility from messy records and cites the minimal proof set.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
