import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "근거 매칭 — 근거 기반 기업 매칭 도우미",
  description: "희망 직무, GitHub 레포, 자기소개서를 대기업·공기업의 사업보고서 문장과 비교해 맞는 점과 부족한 점을 양쪽 원문 근거로 보여 줍니다.",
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
