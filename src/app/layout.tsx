import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Streamlah Watch Party",
  description: "Join a Streamlah watch party directly from your browser with synchronized playback, chat, and reactions.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#000000",
};

const MEDIA_DEVICES_GUARD = `
try {
  const md = navigator.mediaDevices;
  if (md) {
    Object.defineProperty(md, "getUserMedia", { value: undefined, configurable: true });
    Object.defineProperty(md, "enumerateDevices", { value: async () => [], configurable: true });
    Object.defineProperty(md, "selectAudioOutput", { value: undefined, configurable: true });
  }
} catch {}
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link
          rel="icon"
          href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23e50914'/%3E%3Cpath d='M13 10.5v11l9-5.5z' fill='white'/%3E%3C/svg%3E"
        />
        <script dangerouslySetInnerHTML={{ __html: MEDIA_DEVICES_GUARD }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
