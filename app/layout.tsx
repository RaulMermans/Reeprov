import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Reeprov",
  description: "Local-first debugging and reproducibility infrastructure for AI agents.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("reeprov.os.theme");if(t==="light"){document.documentElement.classList.remove("dark");document.documentElement.classList.add("light");}else{document.documentElement.classList.add("dark");}}catch(e){document.documentElement.classList.add("dark");}`,
          }}
        />
        {children}
      </body>
    </html>
  );
}
