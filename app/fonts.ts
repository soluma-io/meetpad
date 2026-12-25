import { Geist, Geist_Mono } from "next/font/google";

/** The app's two typefaces, for the root layout and for global-error.tsx, which replaces it. */
export const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
export const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
