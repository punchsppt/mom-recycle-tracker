import type { Metadata } from "next";
import { Prompt } from "next/font/google";
import "./globals.css";

const prompt = Prompt({
  subsets: ["thai", "latin"],
  variable: "--font-prompt",
  weight: ["300", "400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "บันทึกรายได้ขายขยะ — แอปบันทึกยอดขายขยะรีไซเคิล",
  description: "แอปบันทึกรายได้ขายขยะรีไซเคิล ใช้งานง่าย สะดวก รวดเร็ว",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="th" className={prompt.variable}>
      <body className={`${prompt.className} antialiased`}>{children}</body>
    </html>
  );
}
