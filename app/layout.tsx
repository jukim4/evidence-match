import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "매출 성장 가능성 확인",
  description: "관심 회사의 다음 해 매출 성장 가능성을 DART 공시 재무 근거와 함께 보여 줍니다. 투자 권유가 아닙니다.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Source+Serif+4:ital,opsz,wght@0,8..60,400;1,8..60,400&family=Noto+Serif+KR:wght@400&family=Inter:wght@400;500&family=Noto+Sans+KR:wght@400;500&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
